// ==========================================
// FILE: src/hooks/useManualMultiStream.ts
// ==========================================
import { useState, useEffect, useRef } from 'react';
import { api_base } from '@/external/bot-skeleton/services/api/api-base';

export type StrategyPreset =
  | 'OVER_1_UNDER_8_RECOVERY'
  | 'OVER_2_UNDER_7_RED_CURSOR'
  | 'OVER_3_UNDER_6_CONSECUTIVE'
  | 'OVER_4_UNDER_5_MOMENTUM'
  | 'EVEN_ODD_STREAK_FADE';

export interface StrategySignal {
  isReady: boolean;
  recommendedSide: 'OVER' | 'UNDER' | null;
  recommendedDigit?: number | null;
  confidence: number;
  headline: string;
  subtext: string;
}

export interface ParitySignal {
  evenPct: number;
  oddPct: number;
  streakType: 'E' | 'O' | null;
  streakLength: number;
  recommendedSide: 'EVEN' | 'ODD' | null;
  confidence: number;
  headline: string;
  subtext: string;
}

export interface MarketAvailability {
  status: 'READY' | 'ARMED' | 'BLOCKED';
  side: 'OVER' | 'UNDER' | null;
  digit: number | null;
  confidence: number;
}

interface LatchedSignalState {
  symbol: string;
  preset: StrategyPreset;
  digit: number;
  side: 'OVER' | 'UNDER';
  confidence: number;
  headline: string;
  subtext: string;
  ticksLeft: number;
  lastTickSeq: number;
}

interface PresetBlueprintRule {
  overDigit: number;
  underDigit: number;
  overLosingDigits: number[];
  underLosingDigits: number[];
  baseCap: number;
  armedCap: number;
  minReadyScore: number;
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

const BLUEPRINT_RULES: Record<StrategyPreset, PresetBlueprintRule> = {
  OVER_1_UNDER_8_RECOVERY: {
    overDigit: 1,
    underDigit: 8,
    overLosingDigits: [0, 1],
    underLosingDigits: [8, 9],
    baseCap: 20,
    armedCap: 23,
    minReadyScore: 65,
  },
  OVER_2_UNDER_7_RED_CURSOR: {
    overDigit: 2,
    underDigit: 7,
    overLosingDigits: [0, 1, 2],
    underLosingDigits: [7, 8, 9],
    baseCap: 28,
    armedCap: 31,
    minReadyScore: 65,
  },
  OVER_3_UNDER_6_CONSECUTIVE: {
    overDigit: 3,
    underDigit: 6,
    overLosingDigits: [0, 1, 2, 3],
    underLosingDigits: [6, 7, 8, 9],
    baseCap: 37,
    armedCap: 40,
    minReadyScore: 65,
  },
  OVER_4_UNDER_5_MOMENTUM: {
    overDigit: 4,
    underDigit: 5,
    overLosingDigits: [0, 1, 2, 3, 4],
    underLosingDigits: [5, 6, 7, 8, 9],
    baseCap: 46,
    armedCap: 49,
    minReadyScore: 65,
  },
  EVEN_ODD_STREAK_FADE: {
    overDigit: 3,
    underDigit: 6,
    overLosingDigits: [0, 1, 2, 3],
    underLosingDigits: [6, 7, 8, 9],
    baseCap: 37,
    armedCap: 40,
    minReadyScore: 65,
  },
};

// Global module-level cache so switching tabs or markets keeps all 1,000-tick buffers warm
const globalTickBuffers: Record<string, number[]> = {};
const globalTickCounters: Record<string, number> = {};
const globalPipSizes: Record<string, number> = {};
const subscribedSymbols = new Set<string>();
const lastTickTime: Record<string, number> = {};
const globalTickIntervals: Record<string, number[]> = {};
const armedStateCache: Record<string, { side: 'OVER' | 'UNDER'; digit: number }> = {};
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

// Helper: inspects recent tick intervals with forgiving browser/network jitter windows
const getQuietMarketInfo = (
  symbol?: string
): { quiet: boolean; avgMs: number; jitterMs: number } => {
  const is1Hz = symbol?.startsWith('1HZ') ?? false;
  const nominalMs = is1Hz ? 1000 : 2000;

  if (!symbol || !globalTickIntervals[symbol] || globalTickIntervals[symbol].length < 3) {
    return { quiet: true, avgMs: nominalMs, jitterMs: 0 };
  }

  const intervals = globalTickIntervals[symbol].slice(-8);
  const avgMs = Math.round(intervals.reduce((a, b) => a + b, 0) / intervals.length);
  const jitterMs = Math.max(...intervals) - Math.min(...intervals);

  const quiet = is1Hz
    ? avgMs >= 600 && avgMs <= 1650 && jitterMs <= 1200
    : avgMs >= 1400 && avgMs <= 3000 && jitterMs <= 1600;

  return { quiet, avgMs, jitterMs };
};

// Helper: computes setup quality score (0-98) combining 100t skew, 15t micro-skew, and wave flow
const computeSetupConfidence = (
  losing100Pct: number,
  losing15Pct: number,
  referenceCap: number,
  winCount8: number,
  trendTriggered: boolean,
  quietMarket: boolean
): number => {
  const macroEdge = Math.max(0, referenceCap - losing100Pct) * 1.1;
  const microEdge = Math.max(0, referenceCap - losing15Pct) * 0.9;
  const flowEdge = Math.max(0, winCount8 - 4) * 3.5;
  const quietBonus = quietMarket ? 5 : 0;

  if (!trendTriggered) {
    const armedScore = 54 + macroEdge + microEdge * 0.5 + flowEdge * 0.5 + quietBonus;
    return Math.min(64, Math.max(50, Math.round(armedScore)));
  }

  const readyScore = 66 + macroEdge + microEdge + flowEdge + quietBonus;
  return Math.min(98, Math.max(66, Math.round(readyScore)));
};

// Unified Evaluator: Matches naked-eye wave recognition (3-tick clean impulse + 5/8 flow + micro/macro skew)
const evaluatePresetCore = (
  digits: number[],
  preset: StrategyPreset,
  preferredDigit: number | null,
  symbol?: string
): {
  status: 'READY' | 'ARMED' | 'BLOCKED';
  side: 'OVER' | 'UNDER' | null;
  digit: number | null;
  confidence: number;
  headline: string;
  subtext: string;
} => {
  if (digits.length < 40) {
    return {
      status: 'BLOCKED',
      side: null,
      digit: null,
      confidence: 0,
      headline: `Warming up buffer (${digits.length}/40 ticks)...`,
      subtext: 'Collecting initial tick sample',
    };
  }

  const rule = BLUEPRINT_RULES[preset] || BLUEPRINT_RULES.OVER_3_UNDER_6_CONSECUTIVE;
  const slice100 = digits.slice(-100);
  const slice15 = slice100.slice(-15);
  const last8 = slice100.slice(-8);
  const [d3, prev, curr] = slice100.slice(-3);

  const counts = new Array(10).fill(0);
  slice100.forEach(d => {
    if (d >= 0 && d <= 9) counts[d]++;
  });

  const pct = (d: number) => Number(((counts[d] / slice100.length) * 100).toFixed(1));
  const sumPct = (arr: number[]) => Number(arr.reduce((acc, d) => acc + pct(d), 0).toFixed(1));

  const { quiet, avgMs, jitterMs } = getQuietMarketInfo(symbol);
  const cacheKey = `${symbol ?? 'active'}_${preset}`;
  const wasArmed = armedStateCache[cacheKey];

  const finish = (res: {
    status: 'READY' | 'ARMED' | 'BLOCKED';
    side: 'OVER' | 'UNDER' | null;
    digit: number | null;
    confidence: number;
    headline: string;
    subtext: string;
  }) => {
    if ((res.status === 'ARMED' || res.status === 'READY') && res.side && res.digit !== null) {
      armedStateCache[cacheKey] = { side: res.side, digit: res.digit };
    } else if (res.status === 'BLOCKED') {
      delete armedStateCache[cacheKey];
    }
    return res;
  };

  const evaluateSide = (side: 'OVER' | 'UNDER') => {
    const isOver = side === 'OVER';
    const digit = isOver ? rule.overDigit : rule.underDigit;
    const losingDigits = isOver ? rule.overLosingDigits : rule.underLosingDigits;
    const losing100Pct = sumPct(losingDigits);

    const losing15Count = slice15.filter(d => losingDigits.includes(d)).length;
    const losing15Pct = Number(((losing15Count / slice15.length) * 100).toFixed(1));

    const cap = wasArmed?.side === side ? rule.armedCap : rule.baseCap;
    const isOpen = losing100Pct <= cap || (losing15Pct <= rule.baseCap && losing100Pct <= cap + 4);
    if (!isOpen) return null;

    const isWinDigit = (d: number) => (isOver ? d > digit : d < digit);
    const hits8 = last8.filter(isWinDigit).length;
    const lastTwoClean =
      prev !== undefined && curr !== undefined && isWinDigit(prev) && isWinDigit(curr);
    const lastThreeClean =
      d3 !== undefined && isWinDigit(d3) && lastTwoClean;

    const noticeableTrend =
      last8.length === 8 &&
      ((lastThreeClean && hits8 >= 5) || (lastTwoClean && hits8 >= 6));

    const confidence = computeSetupConfidence(
      losing100Pct,
      losing15Pct,
      rule.armedCap,
      hits8,
      noticeableTrend,
      quiet
    );

    const isReady = noticeableTrend && confidence >= rule.minReadyScore;

    const paceTag = quiet
      ? `Quiet (${avgMs}ms, ±${jitterMs}ms)`
      : `Choppy (${avgMs}ms, ±${jitterMs}ms)`;

    const headline = isReady
      ? `CLEAR ENTRY: ${side} ${digit} (${confidence}%) | Trending (${hits8}/8)`
      : `Armed ${side} ${digit} (${confidence}%): 100t=${losing100Pct}% (15t=${losing15Pct}%) | Flow ${hits8}/8`;

    const subtext = `Last 3: ${d3 ?? '-'} -> ${prev ?? '-'} -> ${curr ?? '-'} | ${paceTag}`;

    return {
      status: (isReady ? 'READY' : 'ARMED') as 'READY' | 'ARMED',
      side,
      digit,
      confidence,
      headline,
      subtext,
    };
  };

  const overCandidate = evaluateSide('OVER');
  const underCandidate = evaluateSide('UNDER');

  if (overCandidate && underCandidate) {
    // Respect explicitly armed blueprint barrier when competitive so active setups aren't hijacked
    if (preferredDigit === rule.underDigit && underCandidate.confidence >= overCandidate.confidence - 6) {
      return finish(underCandidate);
    }
    if (preferredDigit === rule.overDigit && overCandidate.confidence >= underCandidate.confidence - 6) {
      return finish(overCandidate);
    }
    if (overCandidate.confidence > underCandidate.confidence) {
      return finish(overCandidate);
    }
    if (underCandidate.confidence > overCandidate.confidence) {
      return finish(underCandidate);
    }
    return finish(preferredDigit === rule.underDigit ? underCandidate : overCandidate);
  }

  if (overCandidate) return finish(overCandidate);
  if (underCandidate) return finish(underCandidate);

  const overLoss = sumPct(rule.overLosingDigits);
  const underLoss = sumPct(rule.underLosingDigits);

  return finish({
    status: 'BLOCKED',
    side: null,
    digit: null,
    confidence: 0,
    headline: `Scanning: OVER ${rule.overDigit} loss=${overLoss}% | UNDER ${rule.underDigit} loss=${underLoss}% (Need <= ${rule.baseCap}%)`,
    subtext: `Cadence: ${avgMs}ms (jitter ±${jitterMs}ms) | Check OPEN indices`,
  });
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
          globalTickIntervals[sym] = [...globalTickIntervals[sym].slice(-7), delta];
        }
      }

      if (!globalTickBuffers[sym]) globalTickBuffers[sym] = [];
      globalTickBuffers[sym] = [...globalTickBuffers[sym].slice(-999), digit];
      globalTickCounters[sym] = (globalTickCounters[sym] ?? 0) + 1;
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

  const signalLatchRef = useRef<LatchedSignalState | null>(null);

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

  // Circuit breaker: 4.0s stall on 1HZ, 6.5s stall on 2-second R_ indices (prevents false lag wipes)
  const lagThresholdMs = activeSymbol.startsWith('1HZ') ? 4000 : 6500;
  const lastTickAgeMs = lastTickTime[activeSymbol]
    ? Date.now() - lastTickTime[activeSymbol]
    : 0;
  const isStreamLagging = lastTickAgeMs > lagThresholdMs;

  const canBuyOver =
    isStakeValid && isOverWinnable && cooldownTicksRemaining === 0 && !isStreamLagging;
  const canBuyUnder =
    isStakeValid && isUnderWinnable && cooldownTicksRemaining === 0 && !isStreamLagging;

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
        Object.keys(lastTickTime).forEach(k => delete lastTickTime[k]);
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
                globalTickCounters[sym] = globalTickBuffers[sym].length;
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
  const currentTickSeq = globalTickCounters[activeSymbol] ?? fullBuffer.length;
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

  // 3b. Compute Even / Odd parity distribution & streak fade from the same buffer
  const paritySignal: ParitySignal = (() => {
    if (analysisBuffer.length < 40) {
      return {
        evenPct: 50,
        oddPct: 50,
        streakType: null,
        streakLength: 0,
        recommendedSide: null,
        confidence: 0,
        headline: `Warming up parity buffer (${analysisBuffer.length}/40 ticks)...`,
        subtext: 'Collecting Even/Odd sample',
      };
    }

    let evenCount = 0;
    for (const d of analysisBuffer) {
      if (d % 2 === 0) evenCount += 1;
    }
    const evenPct = Number(((evenCount / analysisBuffer.length) * 100).toFixed(1));
    const oddPct = Number((100 - evenPct).toFixed(1));

    const lastDigit = analysisBuffer[analysisBuffer.length - 1];
    const streakType: 'E' | 'O' = lastDigit % 2 === 0 ? 'E' : 'O';
    let streakLength = 0;
    for (let i = analysisBuffer.length - 1; i >= 0; i -= 1) {
      const t: 'E' | 'O' = analysisBuffer[i] % 2 === 0 ? 'E' : 'O';
      if (t === streakType) streakLength += 1;
      else break;
    }

    const canFadeOdd = streakType === 'O' && streakLength >= 3 && oddPct >= 54;
    const canFadeEven = streakType === 'E' && streakLength >= 3 && evenPct >= 54;
    const recommendedSide: 'EVEN' | 'ODD' | null = canFadeOdd
      ? 'EVEN'
      : canFadeEven
      ? 'ODD'
      : null;

    const dominantGap = Math.abs(evenPct - oddPct);
    const confidence = recommendedSide
      ? Math.min(92, Math.round(62 + dominantGap * 1.4 + Math.min(streakLength, 6) * 3))
      : Math.max(0, Math.min(59, Math.round(45 + dominantGap)));

    return {
      evenPct,
      oddPct,
      streakType,
      streakLength,
      recommendedSide,
      confidence,
      headline: recommendedSide
        ? `PARITY READY: ${recommendedSide} (${confidence}%) | Fade ${streakLength}x ${streakType}`
        : `Parity Watch: E ${evenPct}% / O ${oddPct}% | Streak ${streakLength}${streakType}`,
      subtext: `Cursor ${cursorDigit} (${cursorDigit % 2 === 0 ? 'EVEN' : 'ODD'}) · Need 3+ streak & 54%+ skew`,
    };
  })();

  // 4. Evaluate active strategy signal with 3-to-4 Tick Latch Window
  const evaluateSignal = (): StrategySignal => {
    if (cooldownTicksRemaining > 0) {
      signalLatchRef.current = null;
      return {
        isReady: false,
        recommendedSide: null,
        recommendedDigit: null,
        confidence: 0,
        headline: `Cooldown active: letting market settle (${cooldownTicksRemaining} ticks left)...`,
        subtext: 'Preventing back-to-back impulsive entries',
      };
    }

    if (isStreamLagging) {
      signalLatchRef.current = null;
      return {
        isReady: false,
        recommendedSide: null,
        recommendedDigit: null,
        confidence: 0,
        headline: `NETWORK LAG DETECTED (${(lastTickAgeMs / 1000).toFixed(1)}s stall) — Entries Locked`,
        subtext: 'Waiting for WebSocket tick stream to stabilize...',
      };
    }

    if (
      signalLatchRef.current &&
      (signalLatchRef.current.symbol !== activeSymbol ||
        signalLatchRef.current.preset !== preset)
    ) {
      signalLatchRef.current = null;
    }

    const res = evaluatePresetCore(fullBuffer, preset, targetDigit, activeSymbol);
    const hasNewTick =
      !signalLatchRef.current || currentTickSeq > signalLatchRef.current.lastTickSeq;

    // Initialize or refresh latch when a new tick confirms READY
    if (res.status === 'READY' && res.side && res.digit !== null && hasNewTick) {
      signalLatchRef.current = {
        symbol: activeSymbol,
        preset,
        digit: res.digit,
        side: res.side,
        confidence: res.confidence,
        headline: res.headline,
        subtext: res.subtext,
        ticksLeft: activeSymbol.startsWith('1HZ') ? 4 : 3,
        lastTickSeq: currentTickSeq,
      };
    } else if (signalLatchRef.current) {
      const newTicksArrived = currentTickSeq - signalLatchRef.current.lastTickSeq;
      if (newTicksArrived > 0) {
        signalLatchRef.current.ticksLeft -= newTicksArrived;
        signalLatchRef.current.lastTickSeq = currentTickSeq;
      }

      if (signalLatchRef.current.ticksLeft <= 0) {
        signalLatchRef.current = null;
      }
    }

    if (signalLatchRef.current) {
      const held = signalLatchRef.current;
      return {
        isReady: true,
        recommendedSide: held.side,
        recommendedDigit: held.digit,
        confidence: held.confidence,
        headline: `${held.headline} [HOLD: ${held.ticksLeft}t]`,
        subtext: held.subtext,
      };
    }

    return {
      isReady: false,
      recommendedSide: res.side,
      recommendedDigit: res.digit,
      confidence: res.confidence,
      headline: res.headline,
      subtext: res.subtext,
    };
  };

  // Scan all 10 cached buffers using the exact same core evaluator
  const marketStatuses: Record<string, MarketAvailability> = {};
  for (const sym of ALL_MANUAL_SYMBOLS) {
    const res = evaluatePresetCore(globalTickBuffers[sym] || [], preset, null, sym);
    const isLatchedOnSym =
      signalLatchRef.current &&
      signalLatchRef.current.symbol === sym &&
      signalLatchRef.current.preset === preset;

    marketStatuses[sym] = {
      status: isLatchedOnSym ? 'READY' : res.status,
      side: isLatchedOnSym ? signalLatchRef.current!.side : res.side,
      digit: isLatchedOnSym ? signalLatchRef.current!.digit : res.digit,
      confidence: isLatchedOnSym ? signalLatchRef.current!.confidence : res.confidence,
    };
  }

  return {
    digitStats,
    cursorDigit,
    recentDigits,
    payouts,
    signal: evaluateSignal(),
    paritySignal,
    marketStatuses,
    isStakeValid,
    stakeError,
    canBuyOver,
    canBuyUnder,
    allBuffers: globalTickBuffers,
    tickVersion,
  };
}
