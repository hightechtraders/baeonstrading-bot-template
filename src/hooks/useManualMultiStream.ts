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

      if (!globalTickBuffers[sym]) globalTickBuffers[sym] = [];
      globalTickBuffers[sym] = [...globalTickBuffers[sym].slice(-999), digit];
      lastTickTime[sym] = Date.now();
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

  // 4. Evaluate strategy entry rules (Streak + 100-Tick Distribution Skew)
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
      const lowEdgeSkew = sumPct([0, 1]); // Baseline 20%, require <= 18%
      const highEdgeSkew = sumPct([8, 9]); // Baseline 20%, require <= 18%
      const twoLowEdgeHits =
        prev !== undefined && curr !== undefined && [0, 1].includes(prev) && [0, 1].includes(curr);
      const twoHighEdgeHits =
        prev !== undefined && curr !== undefined && [8, 9].includes(prev) && [8, 9].includes(curr);

      if (targetDigit === 1) {
        if (lowEdgeSkew <= 18) {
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
            headline: `Armed OVER 1 ([0-1] skew ${lowEdgeSkew}% <= 18%). Waiting for 2 hits in [0, 1] (Last: ${prev ?? '-'} -> ${curr ?? '-'})`,
            subtext: `0: ${pct(0)}% | 1: ${pct(1)}%`,
          };
        }
        if (highEdgeSkew <= 18) {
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
          headline: `Both Sides Blocked ([0-1]: ${lowEdgeSkew}% | [8-9]: ${highEdgeSkew}% — need <= 18%)`,
          subtext: 'Switch to another Volatility index',
        };
      }

      if (targetDigit === 8) {
        if (highEdgeSkew <= 18) {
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
            headline: `Armed UNDER 8 ([8-9] skew ${highEdgeSkew}% <= 18%). Waiting for 2 hits in [8, 9] (Last: ${prev ?? '-'} -> ${curr ?? '-'})`,
            subtext: `8: ${pct(8)}% | 9: ${pct(9)}%`,
          };
        }
        if (lowEdgeSkew <= 18) {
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
          headline: `Both Sides Blocked ([8-9]: ${highEdgeSkew}% | [0-1]: ${lowEdgeSkew}% — need <= 18%)`,
          subtext: 'Switch to another Volatility index',
        };
      }
    }

    // =========================================================================
    // STRATEGY 2: RED RING + SKEW — Over 2 / Under 7
    // =========================================================================
    if (preset === 'OVER_2_UNDER_7_RED_CURSOR' && (targetDigit === 7 || targetDigit === 2)) {
      const highZoneSkew = sumPct([7, 8, 9]); // Baseline 30%, require <= 26%
      const lowZoneSkew = sumPct([0, 1, 2]); // Baseline 30%, require <= 26%
      const highZoneCold = highZoneSkew <= 26 && pct(7) <= 10 && pct(8) <= 10 && pct(9) <= 10;
      const lowZoneCold = lowZoneSkew <= 26 && pct(0) <= 10 && pct(1) <= 10 && pct(2) <= 10;

      const twoUpperHits =
        prev !== undefined &&
        curr !== undefined &&
        [7, 8, 9].includes(prev) &&
        [7, 8, 9].includes(curr);

      const twoLowerHits =
        prev !== undefined &&
        curr !== undefined &&
        [0, 1, 2].includes(prev) &&
        [0, 1, 2].includes(curr);

      if (targetDigit === 7) {
        if (highZoneCold) {
          if (twoUpperHits) {
            return {
              isReady: true,
              recommendedSide: 'UNDER',
              recommendedDigit: 7,
              headline: `EXECUTE UNDER 7 NOW! 2x hits (${prev} -> ${curr}) + [7-9] skew ${highZoneSkew}%`,
              subtext: '7, 8, 9 cold + cumulative skew <= 26% confirmed',
            };
          }
          return {
            isReady: false,
            recommendedSide: 'UNDER',
            recommendedDigit: 7,
            headline: `Armed UNDER 7 ([7-9] skew ${highZoneSkew}% <= 26%). Waiting for 2 hits in [7, 8, 9] (Last: ${prev ?? '-'} -> ${curr ?? '-'})`,
            subtext: `7: ${pct(7)}% | 8: ${pct(8)}% | 9: ${pct(9)}%`,
          };
        }

        if (lowZoneCold) {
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
          headline: `Both Sides Blocked ([7-9]: ${highZoneSkew}% | [0-2]: ${lowZoneSkew}% — need <= 26%)`,
          subtext: 'Switch to another Volatility index',
        };
      }

      if (targetDigit === 2) {
        if (lowZoneCold) {
          if (twoLowerHits) {
            return {
              isReady: true,
              recommendedSide: 'OVER',
              recommendedDigit: 2,
              headline: `EXECUTE OVER 2 NOW! 2x hits (${prev} -> ${curr}) + [0-2] skew ${lowZoneSkew}%`,
              subtext: '0, 1, 2 cold + cumulative skew <= 26% confirmed',
            };
          }
          return {
            isReady: false,
            recommendedSide: 'OVER',
            recommendedDigit: 2,
            headline: `Armed OVER 2 ([0-2] skew ${lowZoneSkew}% <= 26%). Waiting for 2 hits in [0, 1, 2] (Last: ${prev ?? '-'} -> ${curr ?? '-'})`,
            subtext: `0: ${pct(0)}% | 1: ${pct(1)}% | 2: ${pct(2)}%`,
          };
        }

        if (highZoneCold) {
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
          headline: `Both Sides Blocked ([0-2]: ${lowZoneSkew}% | [7-9]: ${highZoneSkew}% — need <= 26%)`,
          subtext: 'Switch to another Volatility index',
        };
      }
    }

    // =========================================================================
    // STRATEGY 3: COMBINED STREAK + DISTRIBUTION SKEW — Over 3 / Under 6
    // Requires: 2 consecutive ticks in [0..3] (or [6..9]) + 100-tick skew <= 35%
    // =========================================================================
    if (preset === 'OVER_3_UNDER_6_CONSECUTIVE' && (targetDigit === 3 || targetDigit === 6)) {
      const lowZoneSkew = sumPct([0, 1, 2, 3]); // Baseline 40%, require <= 35%
      const highZoneSkew = sumPct([6, 7, 8, 9]); // Baseline 40%, require <= 35%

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

      const lowSkewValid = lowZoneSkew <= 35;
      const highSkewValid = highZoneSkew <= 35;

      if (targetDigit === 3) {
        if (twoLowInRow && lowSkewValid) {
          return {
            isReady: true,
            recommendedSide: 'OVER',
            recommendedDigit: 3,
            headline: `EXECUTE OVER 3 NOW! Streak (${prev} -> ${curr}) + [0-3] skew at ${lowZoneSkew}% (<= 35%)`,
            subtext: 'Streak + 100-tick skew alignment confirmed',
          };
        }
        if (!lowSkewValid && highSkewValid) {
          return {
            isReady: false,
            recommendedSide: 'UNDER',
            recommendedDigit: 6,
            headline: `Over 3 Skew Blocked ([0-3]=${lowZoneSkew}%), but UNDER 6 is Open ([6-9]=${highZoneSkew}%)! Click Digit 6`,
            subtext: `6-9 Skew: ${highZoneSkew}% <= 35%`,
          };
        }
        return {
          isReady: false,
          recommendedSide: 'OVER',
          recommendedDigit: 3,
          headline: `Scanning Over 3: [0-3] skew=${lowZoneSkew}% (need <=35%) | Streak: ${prev ?? '-'} -> ${curr ?? '-'}`,
          subtext: `0-3: ${lowZoneSkew}% | 6-9: ${highZoneSkew}%`,
        };
      }

      if (targetDigit === 6) {
        if (twoHighInRow && highSkewValid) {
          return {
            isReady: true,
            recommendedSide: 'UNDER',
            recommendedDigit: 6,
            headline: `EXECUTE UNDER 6 NOW! Streak (${prev} -> ${curr}) + [6-9] skew at ${highZoneSkew}% (<= 35%)`,
            subtext: 'Streak + 100-tick skew alignment confirmed',
          };
        }
        if (!highSkewValid && lowSkewValid) {
          return {
            isReady: false,
            recommendedSide: 'OVER',
            recommendedDigit: 3,
            headline: `Under 6 Skew Blocked ([6-9]=${highZoneSkew}%), but OVER 3 is Open ([0-3]=${lowZoneSkew}%)! Click Digit 3`,
            subtext: `0-3 Skew: ${lowZoneSkew}% <= 35%`,
          };
        }
        return {
          isReady: false,
          recommendedSide: 'UNDER',
          recommendedDigit: 6,
          headline: `Scanning Under 6: [6-9] skew=${highZoneSkew}% (need <=35%) | Streak: ${prev ?? '-'} -> ${curr ?? '-'}`,
          subtext: `6-9: ${highZoneSkew}% | 0-3: ${lowZoneSkew}%`,
        };
      }
    }

    // =========================================================================
    // STRATEGY 4: MOMENTUM BREAK — Over 4 / Under 5 (~95% Payout Profile)
    // Requires: Half-ring dominance >= 58% + 2-tick counter-pullback breaking back
    // =========================================================================
    if (preset === 'OVER_4_UNDER_5_MOMENTUM' && (targetDigit === 4 || targetDigit === 5)) {
      const upperHalfSkew = sumPct([5, 6, 7, 8, 9]); // Baseline 50%, require >= 58%
      const lowerHalfSkew = sumPct([0, 1, 2, 3, 4]); // Baseline 50%, require >= 58%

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
        if (upperHalfSkew >= 58) {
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
            headline: `Armed OVER 4 ([5-9]=${upperHalfSkew}% >= 58%). Waiting for 2 low ticks + break >= 5`,
            subtext: `Last 3: ${d3 ?? '-'} -> ${prev ?? '-'} -> ${curr ?? '-'}`,
          };
        }
        if (lowerHalfSkew >= 58) {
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
          headline: `Scanning Momentum: [5-9]=${upperHalfSkew}% vs [0-4]=${lowerHalfSkew}% (Need >= 58%)`,
          subtext: 'Switch to Volatility 75 (1s) or 100 for stronger skew',
        };
      }

      if (targetDigit === 5) {
        if (lowerHalfSkew >= 58) {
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
            headline: `Armed UNDER 5 ([0-4]=${lowerHalfSkew}% >= 58%). Waiting for 2 high ticks + break <= 4`,
            subtext: `Last 3: ${d3 ?? '-'} -> ${prev ?? '-'} -> ${curr ?? '-'}`,
          };
        }
        if (upperHalfSkew >= 58) {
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
          headline: `Scanning Momentum: [0-4]=${lowerHalfSkew}% vs [5-9]=${upperHalfSkew}% (Need >= 58%)`,
          subtext: 'Switch to Volatility 75 (1s) or 100 for stronger skew',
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

  return {
    digitStats,
    cursorDigit,
    recentDigits,
    payouts,
    signal: evaluateSignal(),
    isStakeValid,
    stakeError,
    canBuyOver,
    canBuyUnder,
    allBuffers: globalTickBuffers,
    tickVersion,
  };
}
