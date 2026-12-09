// ==========================================
// FILE: src/hooks/useManualMultiStream.ts
// ==========================================
import { useState, useEffect, useRef } from 'react';
import { api_base } from '@/external/bot-skeleton/services/api/api-base';

export type StrategyPreset =
  | 'OVER_1_UNDER_8_RECOVERY'
  | 'OVER_2_UNDER_7_RED_CURSOR'
  | 'OVER_3_UNDER_6_CONSECUTIVE'
  | 'OVER_4_UNDER_5_MOMENTUM';

export interface StrategySignal {
  isReady: boolean;
  recommendedSide: 'OVER' | 'UNDER' | null;
  recommendedDigit?: number | null;
  headline: string;
  subtext: string;
}

export interface MarketAvailability {
  status: 'READY' | 'ARMED' | 'BLOCKED';
  side: 'OVER' | 'UNDER' | null;
  digit: number | null;
}

const ALL_MANUAL_SYMBOLS = [
  'R_10',
  '1HZ10V',
  'R_25',
  '1HZ25V',
  'R_50',
  '1HZ50V',
  'R_75',
  '1HZ75V',
  'R_100',
  '1HZ100V',
];

const MIN_STAKE = 0.35;

// Global module-level cache so switching tabs or markets keeps all 1,000-tick buffers warm
const globalTickBuffers: Record<string, number[]> = {};
const globalPipSizes: Record<string, number> = {};
const subscribedSymbols = new Set<string>();
const lastTickTime: Record<string, number> = {};
const globalTickIntervals: Record<string, number[]> = {};
let activeSocket: WebSocket | null = null;
let isPoolBootstrapped = false;

const extractLastDigit = (quote: number, pipSize: number): number => {
  const formatted = Number(quote).toFixed(pipSize);
  return parseInt(formatted.charAt(formatted.length - 1), 10);
};

// Deterministic instant payout estimate while live Deriv proposal is in flight
const computeInstantEstimate = (stakeVal: number, winningDigits: number, currency: string): string => {
  if (winningDigits <= 0 || winningDigits >= 10) return 'Unwinnable (0%)';
  const estProfit = stakeVal * (9.62 / winningDigits - 1);
  return `~+${estProfit.toFixed(2)} ${currency}`;
};

// Helper: computes zone percentage over a given slice of digits
const computeZonePct = (slice: number[], targetDigits: number[]): number => {
  if (!slice.length) return 30;
  let hits = 0;
  for (const d of slice) {
    if (targetDigits.includes(d)) hits++;
  }
  return Number(((hits / slice.length) * 100).toFixed(1));
};

// Helper: checks if cursor tick cadence is calm/steady (not whipping rapidly)
const isCursorPaceCalm = (symbol?: string): { calm: boolean; avgMs: number } => {
  if (!symbol || !globalTickIntervals[symbol] || globalTickIntervals[symbol].length < 3) {
    return { calm: true, avgMs: 1000 };
  }
  const intervals = globalTickIntervals[symbol];
  const avgMs = Math.round(intervals.reduce((a, b) => a + b, 0) / intervals.length);
  return { calm: avgMs >= 820, avgMs };
};

// Evaluates whether any cached index currently meets the calibrated skew & streak criteria
const checkMarketAvailability = (
  digits: number[],
  preset: StrategyPreset,
  symbol?: string
): MarketAvailability => {
  if (digits.length < 30) return { status: 'BLOCKED', side: null, digit: null };

  const slice100 = digits.slice(-100);
  const slice20 = digits.slice(-20);
  const prevSlice100 = digits.slice(-105, -5);

  const counts = new Array(10).fill(0);
  slice100.forEach(d => {
    if (d >= 0 && d <= 9) counts[d]++;
  });

  const pct = (d: number) => (counts[d] / slice100.length) * 100;
  const sumPct = (arr: number[]) => arr.reduce((acc, d) => acc + pct(d), 0);
  const [d3, prev, curr] = slice100.slice(-3);

  if (preset === 'OVER_1_UNDER_8_RECOVERY') {
    if (sumPct([0, 1]) <= 20) {
      const ready = [0, 1].includes(prev) && [0, 1].includes(curr);
      return { status: ready ? 'READY' : 'ARMED', side: 'OVER', digit: 1 };
    }
    if (sumPct([8, 9]) <= 20) {
      const ready = [8, 9].includes(prev) && [8, 9].includes(curr);
      return { status: ready ? 'READY' : 'ARMED', side: 'UNDER', digit: 8 };
    }
  }

  if (preset === 'OVER_2_UNDER_7_RED_CURSOR') {
    const lowZoneSkew = sumPct([0, 1, 2]);
    const highZoneSkew = sumPct([7, 8, 9]);
    const recent20LowSkew = computeZonePct(slice20, [0, 1, 2]);
    const recent20HighSkew = computeZonePct(slice20, [7, 8, 9]);

    const prevLowSkew = prevSlice100.length >= 30 ? computeZonePct(prevSlice100, [0, 1, 2]) : lowZoneSkew;
    const prevHighSkew = prevSlice100.length >= 30 ? computeZonePct(prevSlice100, [7, 8, 9]) : highZoneSkew;

    const lowSkewNotRebounding = lowZoneSkew - prevLowSkew < 3;
    const highSkewNotRebounding = highZoneSkew - prevHighSkew < 3;
    const { calm } = isCursorPaceCalm(symbol);

    const twoAboveTwo = prev !== undefined && curr !== undefined && prev >= 3 && curr >= 3;
    const twoBelowSeven = prev !== undefined && curr !== undefined && prev <= 6 && curr <= 6;

    // 1. Standard 100-tick playable window (16% - 28%)
    const low100Open = lowZoneSkew <= 28;
    const high100Open = highZoneSkew <= 28;

    // 2. Early 20-tick cool-down detector (catches cool-downs while 100-tick is still 28.1% - 35%)
    const low20EarlyCool = lowZoneSkew > 28 && lowZoneSkew <= 35 && recent20LowSkew <= 20;
    const high20EarlyCool = highZoneSkew > 28 && highZoneSkew <= 35 && recent20HighSkew <= 20;

    if (low100Open || low20EarlyCool) {
      const skewInSweetSpot = (low100Open && lowZoneSkew >= 16) || low20EarlyCool;
      const ready = skewInSweetSpot && twoAboveTwo && lowSkewNotRebounding && calm;
      return { status: ready ? 'READY' : 'ARMED', side: 'OVER', digit: 2 };
    }

    if (high100Open || high20EarlyCool) {
      const skewInSweetSpot = (high100Open && highZoneSkew >= 16) || high20EarlyCool;
      const ready = skewInSweetSpot && twoBelowSeven && highSkewNotRebounding && calm;
      return { status: ready ? 'READY' : 'ARMED', side: 'UNDER', digit: 7 };
    }
  }

  if (preset === 'OVER_3_UNDER_6_CONSECUTIVE') {
    if (sumPct([0, 1, 2, 3]) <= 36) {
      const ready = [0, 1, 2, 3].includes(prev) && [0, 1, 2, 3].includes(curr);
      return { status: ready ? 'READY' : 'ARMED', side: 'OVER', digit: 3 };
    }
    if (sumPct([6, 7, 8, 9]) <= 36) {
      const ready = [6, 7, 8, 9].includes(prev) && [6, 7, 8, 9].includes(curr);
      return { status: ready ? 'READY' : 'ARMED', side: 'UNDER', digit: 6 };
    }
  }

  if (preset === 'OVER_4_UNDER_5_MOMENTUM') {
    if (sumPct([5, 6, 7, 8, 9]) >= 55) {
      const ready = d3 <= 4 && prev <= 4 && curr >= 5;
      return { status: ready ? 'READY' : 'ARMED', side: 'OVER', digit: 4 };
    }
    if (sumPct([0, 1, 2, 3, 4]) >= 55) {
      const ready = d3 >= 5 && prev >= 5 && curr <= 4;
      return { status: ready ? 'READY' : 'ARMED', side: 'UNDER', digit: 5 };
    }
  }

  return { status: 'BLOCKED', side: null, digit: null };
};

// Single global listener for Manual Trader across all 10 volatility indices
const handleManualSocketMessage = (event: MessageEvent) => {
  try {
    const data = JSON.parse(event.data);
    if (data?.msg_type === 'tick' && data?.tick?.symbol) {
      const sym = data.tick.symbol;
      if (!ALL_MANUAL_SYMBOLS.includes(sym)) return;

      if (data.tick.pip_size !== undefined) {
        globalPipSizes[sym] = data.tick.pip_size;
      }
      const pip = globalPipSizes[sym] ?? 2;
      const digit = extractLastDigit(data.tick.quote, pip);

      const now = Date.now();
      if (lastTickTime[sym]) {
        const delta = now - lastTickTime[sym];
        if (delta > 150 && delta < 5000) {
          if (!globalTickIntervals[sym]) globalTickIntervals[sym] = [];
          globalTickIntervals[sym] = [...globalTickIntervals[sym].slice(-5), delta];
        }
      }

      if (!globalTickBuffers[sym]) globalTickBuffers[sym] = [];
      globalTickBuffers[sym] = [...globalTickBuffers[sym].slice(-999), digit];
      lastTickTime[sym] = now;
      subscribedSymbols.add(sym);

      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('ai-tick-received', {
            detail: { assetName: sym, quote: data.tick.quote },
          })
        );
      }
    }
  } catch {
    // Ignore non-JSON messages
  }
};

export function useManualMultiStream(
  activeSymbol: string,
  targetDigit: number,
  duration: number,
  stakeInput: string | number,
  preset: StrategyPreset,
  cooldownTicksRemaining = 0
) {
  const [tickVersion, setTickVersion] = useState(0);
  const [payouts, setPayouts] = useState<{ over: string; under: string }>({
    over: 'Calculating...',
    under: 'Calculating...',
  });

  const activeSymbolRef = useRef(activeSymbol);
  activeSymbolRef.current = activeSymbol;

  // Validate stake input strictly against minimums, zero/empty, and live account balance
  const rawString = String(stakeInput).trim();
  const parsedStake = Number(rawString);
  const accountBalance = Number(api_base?.account_info?.balance ?? Infinity);
  const currency = api_base?.account_info?.currency || 'USD';
  let stakeError: string | null = null;

  if (rawString === '' || Number.isNaN(parsedStake) || parsedStake <= 0) {
    stakeError = 'Stake cannot be 0 or empty.';
  } else if (parsedStake < MIN_STAKE) {
    stakeError = `Minimum stake is ${MIN_STAKE.toFixed(2)} ${currency}.`;
  } else if (parsedStake > accountBalance) {
    stakeError = `Insufficient balance (${accountBalance.toFixed(2)} ${currency} available).`;
  } else if (parsedStake > 50000) {
    stakeError = 'Maximum stake exceeded (50,000.00 USD).';
  }

  const isStakeValid = stakeError === null;
  const isOverWinnable = targetDigit >= 0 && targetDigit < 9;
  const isUnderWinnable = targetDigit > 0 && targetDigit <= 9;

  const canBuyOver = isStakeValid && isOverWinnable && cooldownTicksRemaining === 0;
  const canBuyUnder = isStakeValid && isUnderWinnable && cooldownTicksRemaining === 0;

  // 1. Bootstrap 1,000-tick buffers and live subscriptions across all 10 volatility indices
  useEffect(() => {
    let isMounted = true;

    const ensureSocketListener = () => {
      const socket = api_base?.api?.connection;
      if (socket && socket !== activeSocket) {
        if (activeSocket) {
          activeSocket.removeEventListener('message', handleManualSocketMessage);
        }
        activeSocket = socket;
        activeSocket.addEventListener('message', handleManualSocketMessage);
        subscribedSymbols.clear();
      }
    };

    const initPool = async () => {
      while (!api_base?.api) {
        await new Promise(r => setTimeout(r, 250));
        if (!isMounted) return;
      }

      ensureSocketListener();

      if (!isPoolBootstrapped) {
        isPoolBootstrapped = true;

        for (const sym of ALL_MANUAL_SYMBOLS) {
          if (!isMounted) return;
          try {
            if (!globalTickBuffers[sym] || globalTickBuffers[sym].length < 100) {
              const hist = await api_base.api.send({
                ticks_history: sym,
                adjust_start_time: 1,
                count: 1000,
                end: 'latest',
                style: 'ticks',
              });
              if (hist?.pip_size !== undefined) globalPipSizes[sym] = hist.pip_size;
              if (hist?.history?.prices) {
                const pip = globalPipSizes[sym] ?? 2;
                globalTickBuffers[sym] = hist.history.prices.map((p: number) =>
                  extractLastDigit(p, pip)
                );
              }
            }

            if (!subscribedSymbols.has(sym)) {
              await api_base.api.send({ ticks: sym, subscribe: 1 });
              subscribedSymbols.add(sym);
              lastTickTime[sym] = Date.now();
            }
          } catch (err: any) {
            if (err?.error?.code === 'AlreadySubscribed') {
              subscribedSymbols.add(sym);
              lastTickTime[sym] = Date.now();
            }
          }
          await new Promise(r => setTimeout(r, 250));
        }
      }
    };

    initPool();

    // UI refresh loop + auto-heal if SmartCharts or socket reconnect resets any stream
    const uiInterval = setInterval(async () => {
      setTickVersion(v => v + 1);
      ensureSocketListener();

      const now = Date.now();
      for (const sym of ALL_MANUAL_SYMBOLS) {
        if (subscribedSymbols.has(sym) && lastTickTime[sym] && now - lastTickTime[sym] > 8000) {
          subscribedSymbols.delete(sym);
          try {
            await api_base.api?.send({ ticks: sym, subscribe: 1 });
            subscribedSymbols.add(sym);
            lastTickTime[sym] = Date.now();
          } catch (err: any) {
            if (err?.error?.code === 'AlreadySubscribed') {
              subscribedSymbols.add(sym);
              lastTickTime[sym] = Date.now();
            }
          }
        }
      }
    }, 250);

    return () => {
      isMounted = false;
      clearInterval(uiInterval);
    };
  }, []);

  // 2. Fetch real-time Deriv proposal payouts whenever parameters change
  useEffect(() => {
    let active = true;

    if (!isStakeValid) {
      setPayouts({
        over: isOverWinnable ? 'Invalid Stake' : 'Unwinnable (0%)',
        under: isUnderWinnable ? 'Invalid Stake' : 'Unwinnable (0%)',
      });
      return;
    }

    // Immediately show deterministic calculation so DOM updates with 0ms latency
    setPayouts({
      over: isOverWinnable ? computeInstantEstimate(parsedStake, 9 - targetDigit, currency) : 'Unwinnable (0%)',
      under: isUnderWinnable ? computeInstantEstimate(parsedStake, targetDigit, currency) : 'Unwinnable (0%)',
    });

    const fetchProposals = async () => {
      let retries = 0;
      while (!api_base?.api && retries < 15) {
        await new Promise(r => setTimeout(r, 200));
        retries++;
      }
      if (!active || !api_base?.api) return;

      try {
        const overRes = isOverWinnable
          ? await api_base.api.send({
              proposal: 1,
              amount: parsedStake,
              basis: 'stake',
              contract_type: 'DIGITOVER',
              currency,
              duration,
              duration_unit: 't',
              underlying_symbol: activeSymbol,
              barrier: String(targetDigit),
            })
          : null;

        await new Promise(r => setTimeout(r, 60));

        const underRes = isUnderWinnable
          ? await api_base.api.send({
              proposal: 1,
              amount: parsedStake,
              basis: 'stake',
              contract_type: 'DIGITUNDER',
              currency,
              duration,
              duration_unit: 't',
              underlying_symbol: activeSymbol,
              barrier: String(targetDigit),
            })
          : null;

        if (!active) return;

        const overProfit = !isOverWinnable
          ? 'Unwinnable (0%)'
          : overRes?.proposal
          ? `+${(Number(overRes.proposal.payout) - parsedStake).toFixed(2)} ${currency}`
          : computeInstantEstimate(parsedStake, 9 - targetDigit, currency);

        const underProfit = !isUnderWinnable
          ? 'Unwinnable (0%)'
          : underRes?.proposal
          ? `+${(Number(underRes.proposal.payout) - parsedStake).toFixed(2)} ${currency}`
          : computeInstantEstimate(parsedStake, targetDigit, currency);

        setPayouts({ over: overProfit, under: underProfit });
      } catch {
        // Keep instant calculation fallback if proposal call fails
      }
    };

    const debounce = setTimeout(fetchProposals, 200);
    return () => {
      active = false;
      clearTimeout(debounce);
    };
  }, [activeSymbol, targetDigit, duration, parsedStake, isStakeValid, isOverWinnable, isUnderWinnable, currency]);

  // 3. Compute 100-tick digit distribution
  const fullBuffer = globalTickBuffers[activeSymbol] || [];
  const analysisBuffer = fullBuffer.slice(-100);
  const counts = new Array(10).fill(0);
  analysisBuffer.forEach(d => {
    if (d >= 0 && d <= 9) counts[d]++;
  });
  const total = analysisBuffer.length || 1;
  const percentages = counts.map(c => Number(((c / total) * 100).toFixed(1)));
  const cursorDigit = fullBuffer.length > 0 ? fullBuffer[fullBuffer.length - 1] : 0;
  const recentDigits = fullBuffer.slice(-5);

  let maxPct = -1;
  let minPct = 999;
  let highIdx = 0;
  let lowIdx = 0;
  percentages.forEach((pct, idx) => {
    if (pct > maxPct) {
      maxPct = pct;
      highIdx = idx;
    }
    if (pct < minPct) {
      minPct = pct;
      lowIdx = idx;
    }
  });

  const digitStats = percentages.map((percent, digit) => {
    let trend: 'neutral' | 'high' | 'low' | 'selected' = 'neutral';
    if (digit === highIdx) trend = 'high';
    if (digit === lowIdx) trend = 'low';
    if (digit === targetDigit) trend = 'selected';
    return { digit, percent, trend };
  });

  // 4. Evaluate strategy entry rules (Calibrated Streak + 100-Tick & 20-Tick Distribution Skew)
  const evaluateSignal = (): StrategySignal => {
    if (cooldownTicksRemaining > 0) {
      return {
        isReady: false,
        recommendedSide: null,
        recommendedDigit: null,
        headline: `Cooldown: letting market settle (${cooldownTicksRemaining} ticks left)...`,
        subtext: 'Preventing back-to-back impulsive entries',
      };
    }

    const pct = (d: number) => percentages[d] ?? 10;
    const sumPct = (digits: number[]) =>
      Number(digits.reduce((acc, d) => acc + pct(d), 0).toFixed(1));
    const [d3, prev, curr] = recentDigits.slice(-3);

    // =========================================================================
    // STRATEGY 1: SAFE RECOVERY — Over 1 / Under 8 (~80% Win Rate Profile)
    // =========================================================================
    if (preset === 'OVER_1_UNDER_8_RECOVERY' && (targetDigit === 1 || targetDigit === 8)) {
      const lowEdgeSkew = sumPct([0, 1]); // Baseline 20%, calibrated <= 20%
      const highEdgeSkew = sumPct([8, 9]); // Baseline 20%, calibrated <= 20%
      const twoLowEdgeHits =
        prev !== undefined && curr !== undefined && [0, 1].includes(prev) && [0, 1].includes(curr);
      const twoHighEdgeHits =
        prev !== undefined && curr !== undefined && [8, 9].includes(prev) && [8, 9].includes(curr);

      if (targetDigit === 1) {
        if (lowEdgeSkew <= 20) {
          if (twoLowEdgeHits) {
            return {
              isReady: true,
              recommendedSide: 'OVER',
              recommendedDigit: 1,
              headline: `EXECUTE OVER 1 NOW! 2x edge dip (${prev} -> ${curr}) + [0-1] skew ${lowEdgeSkew}%`,
              subtext: 'Safe Recovery (~80% win rate) confirmed',
            };
          }
          return {
            isReady: false,
            recommendedSide: 'OVER',
            recommendedDigit: 1,
            headline: `Armed OVER 1 ([0-1] skew ${lowEdgeSkew}% <= 20%). Waiting for 2 hits in [0, 1] (Last: ${prev ?? '-'} -> ${curr ?? '-'})`,
            subtext: `0: ${pct(0)}% | 1: ${pct(1)}%`,
          };
        }
        if (highEdgeSkew <= 20) {
          return {
            isReady: false,
            recommendedSide: 'UNDER',
            recommendedDigit: 8,
            headline: `Over 1 Skew Blocked (${lowEdgeSkew}%), but UNDER 8 is Open (${highEdgeSkew}%)! Click Digit 8`,
            subtext: `8: ${pct(8)}% | 9: ${pct(9)}%`,
          };
        }
        return {
          isReady: false,
          recommendedSide: null,
          recommendedDigit: null,
          headline: `Both Sides Blocked ([0-1]: ${lowEdgeSkew}% | [8-9]: ${highEdgeSkew}% — need <= 20%)`,
          subtext: 'Check Market Mode dropdown for OPEN indices',
        };
      }

      if (targetDigit === 8) {
        if (highEdgeSkew <= 20) {
          if (twoHighEdgeHits) {
            return {
              isReady: true,
              recommendedSide: 'UNDER',
              recommendedDigit: 8,
              headline: `EXECUTE UNDER 8 NOW! 2x edge spike (${prev} -> ${curr}) + [8-9] skew ${highEdgeSkew}%`,
              subtext: 'Safe Recovery (~80% win rate) confirmed',
            };
          }
          return {
            isReady: false,
            recommendedSide: 'UNDER',
            recommendedDigit: 8,
            headline: `Armed UNDER 8 ([8-9] skew ${highEdgeSkew}% <= 20%). Waiting for 2 hits in [8, 9] (Last: ${prev ?? '-'} -> ${curr ?? '-'})`,
            subtext: `8: ${pct(8)}% | 9: ${pct(9)}%`,
          };
        }
        if (lowEdgeSkew <= 20) {
          return {
            isReady: false,
            recommendedSide: 'OVER',
            recommendedDigit: 1,
            headline: `Under 8 Skew Blocked (${highEdgeSkew}%), but OVER 1 is Open (${lowEdgeSkew}%)! Click Digit 1`,
            subtext: `0: ${pct(0)}% | 1: ${pct(1)}%`,
          };
        }
        return {
          isReady: false,
          recommendedSide: null,
          recommendedDigit: null,
          headline: `Both Sides Blocked ([8-9]: ${highEdgeSkew}% | [0-1]: ${lowEdgeSkew}% — need <= 20%)`,
          subtext: 'Check Market Mode dropdown for OPEN indices',
        };
      }
    }

    // =========================================================================
    // STRATEGY 2: RED RING + SKEW — Over 2 / Under 7
    // =========================================================================
    if (preset === 'OVER_2_UNDER_7_RED_CURSOR' && (targetDigit === 7 || targetDigit === 2)) {
      const highZoneSkew = sumPct([7, 8, 9]); // Baseline 30%, sweet spot 16% to <= 28%
      const lowZoneSkew = sumPct([0, 1, 2]); // Baseline 30%, sweet spot 16% to <= 28%

      const slice20 = fullBuffer.slice(-20);
      const recent20HighSkew = computeZonePct(slice20, [7, 8, 9]);
      const recent20LowSkew = computeZonePct(slice20, [0, 1, 2]);

      const prevSlice100 = fullBuffer.slice(-105, -5);
      const prevHighSkew =
        prevSlice100.length >= 30 ? computeZonePct(prevSlice100, [7, 8, 9]) : highZoneSkew;
      const prevLowSkew =
        prevSlice100.length >= 30 ? computeZonePct(prevSlice100, [0, 1, 2]) : lowZoneSkew;

      const highNotRebounding = highZoneSkew - prevHighSkew < 3;
      const lowNotRebounding = lowZoneSkew - prevLowSkew < 3;
      const { calm, avgMs } = isCursorPaceCalm(activeSymbol);

      const high100Open = highZoneSkew <= 28;
      const low100Open = lowZoneSkew <= 28;

      const high20EarlyCool = highZoneSkew > 28 && highZoneSkew <= 35 && recent20HighSkew <= 20;
      const low20EarlyCool = lowZoneSkew > 28 && lowZoneSkew <= 35 && recent20LowSkew <= 20;

      const twoBelowSeven = prev !== undefined && curr !== undefined && prev <= 6 && curr <= 6;
      const twoAboveTwo = prev !== undefined && curr !== undefined && prev >= 3 && curr >= 3;

      if (targetDigit === 7) {
        if (high100Open || high20EarlyCool) {
          const skewInSweetSpot = (high100Open && highZoneSkew >= 16) || high20EarlyCool;
          const modeTag = high20EarlyCool
            ? `20-tick cool-down (${recent20HighSkew}% in [7-9])`
            : `[7-9] skew ${highZoneSkew}%`;

          if (skewInSweetSpot && twoBelowSeven && highNotRebounding && calm) {
            return {
              isReady: true,
              recommendedSide: 'UNDER',
              recommendedDigit: 7,
              headline: `EXECUTE UNDER 7 NOW! (${prev}->${curr}) + ${modeTag}`,
              subtext: `Calm cursor (${avgMs}ms/tick) + below-7 window active`,
            };
          }

          const holdReason = !calm
            ? `Cursor fast (${avgMs}ms) — waiting for steady pace`
            : !highNotRebounding
            ? `[7-9] rebounding (${prevHighSkew}% -> ${highZoneSkew}%) — waiting to cool`
            : !skewInSweetSpot
            ? `[7-9] too low (${highZoneSkew}% < 16%) — snapback caution`
            : `Waiting for 2 ticks <= 6 (Last: ${prev ?? '-'}->${curr ?? '-'})`;

          return {
            isReady: false,
            recommendedSide: 'UNDER',
            recommendedDigit: 7,
            headline: `Armed UNDER 7 (${modeTag}). ${holdReason}`,
            subtext: `7: ${pct(7)}% | 8: ${pct(8)}% | 9: ${pct(9)}% | Last-20 [7-9]: ${recent20HighSkew}%`,
          };
        }

        if (low100Open || low20EarlyCool) {
          return {
            isReady: false,
            recommendedSide: 'OVER',
            recommendedDigit: 2,
            headline: `UNDER 7 Blocked ([7-9]=${highZoneSkew}%), but OVER 2 is Open ([0-2]=${lowZoneSkew}%)! Click Digit 2`,
            subtext: `0: ${pct(0)}% | 1: ${pct(1)}% | 2: ${pct(2)}%`,
          };
        }

        return {
          isReady: false,
          recommendedSide: null,
          recommendedDigit: null,
          headline: `Both Sides Blocked ([7-9]: ${highZoneSkew}% | [0-2]: ${lowZoneSkew}% — Last-20 [7-9]: ${recent20HighSkew}%)`,
          subtext: 'Check Market Mode dropdown for OPEN indices',
        };
      }

      if (targetDigit === 2) {
        if (low100Open || low20EarlyCool) {
          const skewInSweetSpot = (low100Open && lowZoneSkew >= 16) || low20EarlyCool;
          const modeTag = low20EarlyCool
            ? `20-tick cool-down (${recent20LowSkew}% in [0-2])`
            : `[0-2] skew ${lowZoneSkew}%`;

          if (skewInSweetSpot && twoAboveTwo && lowNotRebounding && calm) {
            return {
              isReady: true,
              recommendedSide: 'OVER',
              recommendedDigit: 2,
              headline: `EXECUTE OVER 2 NOW! (${prev}->${curr}) + ${modeTag}`,
              subtext: `Calm cursor (${avgMs}ms/tick) + above-2 window active`,
            };
          }

          const holdReason = !calm
            ? `Cursor fast (${avgMs}ms) — waiting for steady pace`
            : !lowNotRebounding
            ? `[0-2] rebounding (${prevLowSkew}% -> ${lowZoneSkew}%) — waiting to cool`
            : !skewInSweetSpot
            ? `[0-2] too low (${lowZoneSkew}% < 16%) — snapback caution`
            : `Waiting for 2 ticks >= 3 (Last: ${prev ?? '-'}->${curr ?? '-'})`;

          return {
            isReady: false,
            recommendedSide: 'OVER',
            recommendedDigit: 2,
            headline: `Armed OVER 2 (${modeTag}). ${holdReason}`,
            subtext: `0: ${pct(0)}% | 1: ${pct(1)}% | 2: ${pct(2)}% | Last-20 [0-2]: ${recent20LowSkew}%`,
          };
        }

        if (high100Open || high20EarlyCool) {
          return {
            isReady: false,
            recommendedSide: 'UNDER',
            recommendedDigit: 7,
            headline: `OVER 2 Blocked ([0-2]=${lowZoneSkew}%), but UNDER 7 is Open ([7-9]=${highZoneSkew}%)! Click Digit 7`,
            subtext: `7: ${pct(7)}% | 8: ${pct(8)}% | 9: ${pct(9)}%`,
          };
        }

        return {
          isReady: false,
          recommendedSide: null,
          recommendedDigit: null,
          headline: `Both Sides Blocked ([0-2]: ${lowZoneSkew}% | [7-9]: ${highZoneSkew}% — Last-20 [0-2]: ${recent20LowSkew}%)`,
          subtext: 'Check Market Mode dropdown for OPEN indices',
        };
      }
    }

    // =========================================================================
    // STRATEGY 3: COMBINED STREAK + DISTRIBUTION SKEW — Over 3 / Under 6
    // Requires: 2 consecutive ticks in [0..3] (or [6..9]) + 100-tick skew <= 36%
    // =========================================================================
    if (preset === 'OVER_3_UNDER_6_CONSECUTIVE' && (targetDigit === 3 || targetDigit === 6)) {
      const lowZoneSkew = sumPct([0, 1, 2, 3]); // Baseline 40%, calibrated <= 36%
      const highZoneSkew = sumPct([6, 7, 8, 9]); // Baseline 40%, calibrated <= 36%

      const twoLowInRow =
        prev !== undefined &&
        curr !== undefined &&
        [0, 1, 2, 3].includes(prev) &&
        [0, 1, 2, 3].includes(curr);

      const twoHighInRow =
        prev !== undefined &&
        curr !== undefined &&
        [6, 7, 8, 9].includes(prev) &&
        [6, 7, 8, 9].includes(curr);

      const lowSkewValid = lowZoneSkew <= 36;
      const highSkewValid = highZoneSkew <= 36;

      if (targetDigit === 3) {
        if (twoLowInRow && lowSkewValid) {
          return {
            isReady: true,
            recommendedSide: 'OVER',
            recommendedDigit: 3,
            headline: `EXECUTE OVER 3 NOW! Streak (${prev} -> ${curr}) + [0-3] skew at ${lowZoneSkew}% (<= 36%)`,
            subtext: 'Streak + 100-tick skew alignment confirmed',
          };
        }
        if (!lowSkewValid && highSkewValid) {
          return {
            isReady: false,
            recommendedSide: 'UNDER',
            recommendedDigit: 6,
            headline: `Over 3 Skew Blocked ([0-3]=${lowZoneSkew}%), but UNDER 6 is Open ([6-9]=${highZoneSkew}%)! Click Digit 6`,
            subtext: `6-9 Skew: ${highZoneSkew}% <= 36%`,
          };
        }
        return {
          isReady: false,
          recommendedSide: 'OVER',
          recommendedDigit: 3,
          headline: `Scanning Over 3: [0-3] skew=${lowZoneSkew}% (need <=36%) | Streak: ${prev ?? '-'} -> ${curr ?? '-'}`,
          subtext: `0-3: ${lowZoneSkew}% | 6-9: ${highZoneSkew}%`,
        };
      }

      if (targetDigit === 6) {
        if (twoHighInRow && highSkewValid) {
          return {
            isReady: true,
            recommendedSide: 'UNDER',
            recommendedDigit: 6,
            headline: `EXECUTE UNDER 6 NOW! Streak (${prev} -> ${curr}) + [6-9] skew at ${highZoneSkew}% (<= 36%)`,
            subtext: 'Streak + 100-tick skew alignment confirmed',
          };
        }
        if (!highSkewValid && lowSkewValid) {
          return {
            isReady: false,
            recommendedSide: 'OVER',
            recommendedDigit: 3,
            headline: `Under 6 Skew Blocked ([6-9]=${highZoneSkew}%), but OVER 3 is Open ([0-3]=${lowZoneSkew}%)! Click Digit 3`,
            subtext: `0-3 Skew: ${lowZoneSkew}% <= 36%`,
          };
        }
        return {
          isReady: false,
          recommendedSide: 'UNDER',
          recommendedDigit: 6,
          headline: `Scanning Under 6: [6-9] skew=${highZoneSkew}% (need <=36%) | Streak: ${prev ?? '-'} -> ${curr ?? '-'}`,
          subtext: `6-9: ${highZoneSkew}% | 0-3: ${lowZoneSkew}%`,
        };
      }
    }

    // =========================================================================
    // STRATEGY 4: MOMENTUM BREAK — Over 4 / Under 5 (~95% Payout Profile)
    // Requires: Half-ring dominance >= 55% + 2-tick counter-pullback breaking back
    // =========================================================================
    if (preset === 'OVER_4_UNDER_5_MOMENTUM' && (targetDigit === 4 || targetDigit === 5)) {
      const upperHalfSkew = sumPct([5, 6, 7, 8, 9]); // Baseline 50%, calibrated >= 55%
      const lowerHalfSkew = sumPct([0, 1, 2, 3, 4]); // Baseline 50%, calibrated >= 55%

      // Pullback of 2 low digits [0..4] followed by immediate break back into [5..9]
      const upperBreakTriggered =
        d3 !== undefined &&
        prev !== undefined &&
        curr !== undefined &&
        d3 <= 4 &&
        prev <= 4 &&
        curr >= 5;

      // Pullback of 2 high digits [5..9] followed by immediate break back into [0..4]
      const lowerBreakTriggered =
        d3 !== undefined &&
        prev !== undefined &&
        curr !== undefined &&
        d3 >= 5 &&
        prev >= 5 &&
        curr <= 4;

      if (targetDigit === 4) {
        if (upperHalfSkew >= 55) {
          if (upperBreakTriggered) {
            return {
              isReady: true,
              recommendedSide: 'OVER',
              recommendedDigit: 4,
              headline: `EXECUTE OVER 4 NOW! [5-9] dominance ${upperHalfSkew}% + pullback break (${d3}->${prev}->${curr})`,
              subtext: 'High-payout momentum continuation confirmed',
            };
          }
          return {
            isReady: false,
            recommendedSide: 'OVER',
            recommendedDigit: 4,
            headline: `Armed OVER 4 ([5-9]=${upperHalfSkew}% >= 55%). Waiting for 2 low ticks + break >= 5`,
            subtext: `Last 3: ${d3 ?? '-'} -> ${prev ?? '-'} -> ${curr ?? '-'}`,
          };
        }
        if (lowerHalfSkew >= 55) {
          return {
            isReady: false,
            recommendedSide: 'UNDER',
            recommendedDigit: 5,
            headline: `Over 4 Blocked ([5-9]=${upperHalfSkew}%), but UNDER 5 is Open ([0-4]=${lowerHalfSkew}%)! Click Digit 5`,
            subtext: `0-4 Dominance: ${lowerHalfSkew}%`,
          };
        }
        return {
          isReady: false,
          recommendedSide: null,
          recommendedDigit: null,
          headline: `Scanning Momentum: [5-9]=${upperHalfSkew}% vs [0-4]=${lowerHalfSkew}% (Need >= 55%)`,
          subtext: 'Check Market Mode dropdown for OPEN indices',
        };
      }

      if (targetDigit === 5) {
        if (lowerHalfSkew >= 55) {
          if (lowerBreakTriggered) {
            return {
              isReady: true,
              recommendedSide: 'UNDER',
              recommendedDigit: 5,
              headline: `EXECUTE UNDER 5 NOW! [0-4] dominance ${lowerHalfSkew}% + pullback break (${d3}->${prev}->${curr})`,
              subtext: 'High-payout momentum continuation confirmed',
            };
          }
          return {
            isReady: false,
            recommendedSide: 'UNDER',
            recommendedDigit: 5,
            headline: `Armed UNDER 5 ([0-4]=${lowerHalfSkew}% >= 55%). Waiting for 2 high ticks + break <= 4`,
            subtext: `Last 3: ${d3 ?? '-'} -> ${prev ?? '-'} -> ${curr ?? '-'}`,
          };
        }
        if (upperHalfSkew >= 55) {
          return {
            isReady: false,
            recommendedSide: 'OVER',
            recommendedDigit: 4,
            headline: `Under 5 Blocked ([0-4]=${lowerHalfSkew}%), but OVER 4 is Open ([5-9]=${upperHalfSkew}%)! Click Digit 4`,
            subtext: `5-9 Dominance: ${upperHalfSkew}%`,
          };
        }
        return {
          isReady: false,
          recommendedSide: null,
          recommendedDigit: null,
          headline: `Scanning Momentum: [0-4]=${lowerHalfSkew}% vs [5-9]=${upperHalfSkew}% (Need >= 55%)`,
          subtext: 'Check Market Mode dropdown for OPEN indices',
        };
      }
    }

    return {
      isReady: false,
      recommendedSide: null,
      recommendedDigit: null,
      headline: `Live 100-tick stream active on ${activeSymbol} (Last digits: ${recentDigits.join(' -> ')})`,
      subtext: 'Select matching target digit for active blueprint',
    };
  };

  // Scan all 10 cached buffers so the Market Dropdown can highlight open/ready markets
  const marketStatuses: Record<string, MarketAvailability> = {};
  for (const sym of ALL_MANUAL_SYMBOLS) {
    marketStatuses[sym] = checkMarketAvailability(globalTickBuffers[sym] || [], preset, sym);
  }

  return {
    digitStats,
    cursorDigit,
    recentDigits,
    payouts,
    signal: evaluateSignal(),
    marketStatuses,
    isStakeValid,
    stakeError,
    canBuyOver,
    canBuyUnder,
    allBuffers: globalTickBuffers,
    tickVersion,
  };
}
