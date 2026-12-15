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
  lastBufferLen: number;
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
const READY_CONFIDENCE_THRESHOLD = 82;

// Global module-level cache so switching tabs or markets keeps all 1,000-tick buffers warm
const globalTickBuffers: Record<string, number[]> = {};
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

// Helper: computes zone percentage over a given slice of digits
const computeZonePct = (slice: number[], targetDigits: number[]): number => {
  if (!slice.length) return 30;
  let hits = 0;
  for (const d of slice) {
    if (targetDigits.includes(d)) hits++;
  }
  return Number(((hits / slice.length) * 100).toFixed(1));
};

// Helper: measures tick interval cadence (used as confidence bonus, never a hard block)
const getCursorPaceInfo = (symbol?: string): { calm: boolean; avgMs: number } => {
  if (!symbol || !globalTickIntervals[symbol] || globalTickIntervals[symbol].length < 3) {
    return { calm: true, avgMs: 1000 };
  }
  const intervals = globalTickIntervals[symbol];
  const avgMs = Math.round(intervals.reduce((a, b) => a + b, 0) / intervals.length);
  return { calm: avgMs >= 800, avgMs };
};

// Helper: computes setup quality score (0-98) so READY fires only on strong alignment
const computeSetupConfidence = (
  skew100: number,
  referenceCap: number,
  pre15Pct: number,
  pre15Cap: number,
  triggerFired: boolean,
  calmPace: boolean
): number => {
  if (!triggerFired) {
    const armedBase = 62 + Math.max(0, referenceCap - skew100) * 1.3 + Math.max(0, pre15Cap - pre15Pct) * 0.4;
    return Math.min(79, Math.max(55, Math.round(armedBase)));
  }

  const regimeEdge = Math.max(0, referenceCap - skew100) * 1.8;
  const antiClusterEdge = Math.max(0, pre15Cap - pre15Pct) * 0.7;
  const paceBonus = calmPace ? 4 : 0;
  return Math.min(98, Math.max(65, Math.round(68 + regimeEdge + antiClusterEdge + 14 + paceBonus)));
};

// Unified 3-Layer Strategy Evaluator with +3% Arming Hysteresis & 82% READY Gate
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

  const slice100 = digits.slice(-100);
  // Layer 2 window: 15 ticks BEFORE the last 2 trigger ticks so trigger hits don't self-block
  const preTrigger15 = digits.slice(-17, -2);

  const counts = new Array(10).fill(0);
  slice100.forEach(d => {
    if (d >= 0 && d <= 9) counts[d]++;
  });

  const pct = (d: number) => Number(((counts[d] / slice100.length) * 100).toFixed(1));
  const sumPct = (arr: number[]) => Number(arr.reduce((acc, d) => acc + pct(d), 0).toFixed(1));
  const [d3, prev, curr] = slice100.slice(-3);
  const { calm, avgMs } = getCursorPaceInfo(symbol);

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

  // =========================================================================
  // STRATEGY 1: SAFE RECOVERY — Over 1 / Under 8
  // =========================================================================
  if (preset === 'OVER_1_UNDER_8_RECOVERY') {
    const low100 = sumPct([0, 1]);
    const high100 = sumPct([8, 9]);
    const low15Pre = computeZonePct(preTrigger15, [0, 1]);
    const high15Pre = computeZonePct(preTrigger15, [8, 9]);

    const overCap = wasArmed?.side === 'OVER' ? 23 : 20;
    const underCap = wasArmed?.side === 'UNDER' ? 23 : 20;

    const overOpen = low100 <= overCap && low15Pre <= 20;
    const underOpen = high100 <= underCap && high15Pre <= 20;
    const twoLowHits = [0, 1].includes(prev) && [0, 1].includes(curr);
    const twoHighHits = [8, 9].includes(prev) && [8, 9].includes(curr);

    const sidePref = preferredDigit === 8 ? 'UNDER' : 'OVER';

    if (sidePref === 'OVER' && overOpen) {
      const score = computeSetupConfidence(low100, 23, low15Pre, 20, twoLowHits, calm);
      const ready = twoLowHits && score >= READY_CONFIDENCE_THRESHOLD;
      return finish({
        status: ready ? 'READY' : 'ARMED',
        side: 'OVER',
        digit: 1,
        confidence: score,
        headline: ready
          ? `⚡ FIRE OVER 1 (${score}%)! 2x dip (${prev}->${curr}) | 100t: ${low100}%`
          : `Armed OVER 1 (${score}%): 100t=${low100}%, pre-15t=${low15Pre}%. Waiting for 2x [0,1] dip`,
        subtext: `0: ${pct(0)}% | 1: ${pct(1)}% | Pace: ${avgMs}ms`,
      });
    }

    if (sidePref === 'UNDER' && underOpen) {
      const score = computeSetupConfidence(high100, 23, high15Pre, 20, twoHighHits, calm);
      const ready = twoHighHits && score >= READY_CONFIDENCE_THRESHOLD;
      return finish({
        status: ready ? 'READY' : 'ARMED',
        side: 'UNDER',
        digit: 8,
        confidence: score,
        headline: ready
          ? `⚡ FIRE UNDER 8 (${score}%)! 2x spike (${prev}->${curr}) | 100t: ${high100}%`
          : `Armed UNDER 8 (${score}%): 100t=${high100}%, pre-15t=${high15Pre}%. Waiting for 2x [8,9] spike`,
        subtext: `8: ${pct(8)}% | 9: ${pct(9)}% | Pace: ${avgMs}ms`,
      });
    }

    if (sidePref === 'OVER' && underOpen) {
      return finish({
        status: 'ARMED',
        side: 'UNDER',
        digit: 8,
        confidence: 78,
        headline: `Over 1 Blocked (100t=${low100}%), UNDER 8 Open (${high100}%) — Switch to 8`,
        subtext: `8: ${pct(8)}% | 9: ${pct(9)}%`,
      });
    }

    if (sidePref === 'UNDER' && overOpen) {
      return finish({
        status: 'ARMED',
        side: 'OVER',
        digit: 1,
        confidence: 78,
        headline: `Under 8 Blocked (100t=${high100}%), OVER 1 Open (${low100}%) — Switch to 1`,
        subtext: `0: ${pct(0)}% | 1: ${pct(1)}%`,
      });
    }

    return finish({
      status: 'BLOCKED',
      side: null,
      digit: null,
      confidence: 0,
      headline: `Scanning: [0-1] 100t=${low100}% | [8-9] 100t=${high100}% (Need <= 20%)`,
      subtext: 'Check Market Mode dropdown for OPEN indices',
    });
  }

  // =========================================================================
  // STRATEGY 2: RED RING + SKEW — Over 2 / Under 7
  // =========================================================================
  if (preset === 'OVER_2_UNDER_7_RED_CURSOR') {
    const high100 = sumPct([7, 8, 9]);
    const low100 = sumPct([0, 1, 2]);
    const high15Pre = computeZonePct(preTrigger15, [7, 8, 9]);
    const low15Pre = computeZonePct(preTrigger15, [0, 1, 2]);

    const underCap = wasArmed?.side === 'UNDER' ? 32 : 29;
    const overCap = wasArmed?.side === 'OVER' ? 32 : 29;

    const underOpen = (high100 <= underCap && high15Pre <= 28) || (high100 <= 33 && high15Pre <= 20);
    const overOpen = (low100 <= overCap && low15Pre <= 28) || (low100 <= 33 && low15Pre <= 20);

    const underBounceTrigger = [7, 8, 9].includes(prev) && curr !== undefined && curr <= 6;
    const overBounceTrigger = [0, 1, 2].includes(prev) && curr !== undefined && curr >= 3;

    const sidePref = preferredDigit === 2 ? 'OVER' : 'UNDER';

    if (sidePref === 'UNDER' && underOpen) {
      const score = computeSetupConfidence(high100, 33, high15Pre, 28, underBounceTrigger, calm);
      const ready = underBounceTrigger && score >= READY_CONFIDENCE_THRESHOLD;
      return finish({
        status: ready ? 'READY' : 'ARMED',
        side: 'UNDER',
        digit: 7,
        confidence: score,
        headline: ready
          ? `⚡ FIRE UNDER 7 (${score}%)! Bounce (${prev}->${curr}) | 100t: ${high100}%`
          : `Armed UNDER 7 (${score}%): 100t=${high100}%, pre-15t=${high15Pre}%. Waiting for [7-9] touch + <=6 bounce`,
        subtext: `Last: ${prev ?? '-'} -> ${curr ?? '-'} | Pace: ${avgMs}ms`,
      });
    }

    if (sidePref === 'OVER' && overOpen) {
      const score = computeSetupConfidence(low100, 33, low15Pre, 28, overBounceTrigger, calm);
      const ready = overBounceTrigger && score >= READY_CONFIDENCE_THRESHOLD;
      return finish({
        status: ready ? 'READY' : 'ARMED',
        side: 'OVER',
        digit: 2,
        confidence: score,
        headline: ready
          ? `⚡ FIRE OVER 2 (${score}%)! Bounce (${prev}->${curr}) | 100t: ${low100}%`
          : `Armed OVER 2 (${score}%): 100t=${low100}%, pre-15t=${low15Pre}%. Waiting for [0-2] touch + >=3 bounce`,
        subtext: `Last: ${prev ?? '-'} -> ${curr ?? '-'} | Pace: ${avgMs}ms`,
      });
    }

    if (sidePref === 'UNDER' && overOpen) {
      return finish({
        status: 'ARMED',
        side: 'OVER',
        digit: 2,
        confidence: 76,
        headline: `UNDER 7 Blocked ([7-9]=${high100}%), OVER 2 Open ([0-2]=${low100}%) — Switch to 2`,
        subtext: `Pre-15t [0-2]: ${low15Pre}%`,
      });
    }

    if (sidePref === 'OVER' && underOpen) {
      return finish({
        status: 'ARMED',
        side: 'UNDER',
        digit: 7,
        confidence: 76,
        headline: `OVER 2 Blocked ([0-2]=${low100}%), UNDER 7 Open ([7-9]=${high100}%) — Switch to 7`,
        subtext: `Pre-15t [7-9]: ${high15Pre}%`,
      });
    }

    return finish({
      status: 'BLOCKED',
      side: null,
      digit: null,
      confidence: 0,
      headline: `Scanning: [7-9] 100t=${high100}% | [0-2] 100t=${low100}% (Need <= 29%)`,
      subtext: 'Check Market Mode dropdown for OPEN indices',
    });
  }

  // =========================================================================
  // STRATEGY 3: STREAK + SKEW — Over 3 / Under 6
  // =========================================================================
  if (preset === 'OVER_3_UNDER_6_CONSECUTIVE') {
    const low100 = sumPct([0, 1, 2, 3]);
    const high100 = sumPct([6, 7, 8, 9]);
    const low15Pre = computeZonePct(preTrigger15, [0, 1, 2, 3]);
    const high15Pre = computeZonePct(preTrigger15, [6, 7, 8, 9]);

    const overCap = wasArmed?.side === 'OVER' ? 40 : 37;
    const underCap = wasArmed?.side === 'UNDER' ? 40 : 37;

    const overOpen = low100 <= overCap && low15Pre <= 38;
    const underOpen = high100 <= underCap && high15Pre <= 38;
    const twoLow = [0, 1, 2, 3].includes(prev) && [0, 1, 2, 3].includes(curr);
    const twoHigh = [6, 7, 8, 9].includes(prev) && [6, 7, 8, 9].includes(curr);

    const sidePref = preferredDigit === 6 ? 'UNDER' : 'OVER';

    if (sidePref === 'OVER' && overOpen) {
      const score = computeSetupConfidence(low100, 40, low15Pre, 38, twoLow, calm);
      const ready = twoLow && score >= READY_CONFIDENCE_THRESHOLD;
      return finish({
        status: ready ? 'READY' : 'ARMED',
        side: 'OVER',
        digit: 3,
        confidence: score,
        headline: ready
          ? `⚡ FIRE OVER 3 (${score}%)! 2x Streak (${prev}->${curr}) | 100t: ${low100}%`
          : `Armed OVER 3 (${score}%): 100t=${low100}%, pre-15t=${low15Pre}%. Waiting for 2x [0-3] streak`,
        subtext: `Last: ${prev ?? '-'} -> ${curr ?? '-'}`,
      });
    }

    if (sidePref === 'UNDER' && underOpen) {
      const score = computeSetupConfidence(high100, 40, high15Pre, 38, twoHigh, calm);
      const ready = twoHigh && score >= READY_CONFIDENCE_THRESHOLD;
      return finish({
        status: ready ? 'READY' : 'ARMED',
        side: 'UNDER',
        digit: 6,
        confidence: score,
        headline: ready
          ? `⚡ FIRE UNDER 6 (${score}%)! 2x Streak (${prev}->${curr}) | 100t: ${high100}%`
          : `Armed UNDER 6 (${score}%): 100t=${high100}%, pre-15t=${high15Pre}%. Waiting for 2x [6-9] streak`,
        subtext: `Last: ${prev ?? '-'} -> ${curr ?? '-'}`,
      });
    }

    if (sidePref === 'OVER' && underOpen) {
      return finish({
        status: 'ARMED',
        side: 'UNDER',
        digit: 6,
        confidence: 75,
        headline: `Over 3 Blocked ([0-3]=${low100}%), UNDER 6 Open ([6-9]=${high100}%) — Switch to 6`,
        subtext: `Pre-15t [6-9]: ${high15Pre}%`,
      });
    }

    if (sidePref === 'UNDER' && overOpen) {
      return finish({
        status: 'ARMED',
        side: 'OVER',
        digit: 3,
        confidence: 75,
        headline: `Under 6 Blocked ([6-9]=${high100}%), OVER 3 Open ([0-3]=${low100}%) — Switch to 3`,
        subtext: `Pre-15t [0-3]: ${low15Pre}%`,
      });
    }

    return finish({
      status: 'BLOCKED',
      side: null,
      digit: null,
      confidence: 0,
      headline: `Scanning: [0-3] 100t=${low100}% | [6-9] 100t=${high100}% (Need <= 37%)`,
      subtext: 'Check Market Mode dropdown for OPEN indices',
    });
  }

  // =========================================================================
  // STRATEGY 4: MOMENTUM BREAK — Over 4 / Under 5
  // =========================================================================
  const upper100 = sumPct([5, 6, 7, 8, 9]);
  const lower100 = sumPct([0, 1, 2, 3, 4]);
  const upper15Pre = computeZonePct(preTrigger15, [5, 6, 7, 8, 9]);
  const lower15Pre = computeZonePct(preTrigger15, [0, 1, 2, 3, 4]);

  const overFloor = wasArmed?.side === 'OVER' ? 52 : 55;
  const underFloor = wasArmed?.side === 'UNDER' ? 52 : 55;

  const overMomOpen = upper100 >= overFloor && upper15Pre >= 50;
  const underMomOpen = lower100 >= underFloor && lower15Pre >= 50;
  const upperBreak =
    d3 !== undefined && prev !== undefined && curr !== undefined && d3 <= 4 && prev <= 4 && curr >= 5;
  const lowerBreak =
    d3 !== undefined && prev !== undefined && curr !== undefined && d3 >= 5 && prev >= 5 && curr <= 4;

  const sidePref = preferredDigit === 5 ? 'UNDER' : 'OVER';

  if (sidePref === 'OVER' && overMomOpen) {
    // Invert dominance deficit so higher dominance gives a higher score
    const deficitCap = Math.max(0, 65 - upper100);
    const score = computeSetupConfidence(deficitCap, 13, Math.max(0, 60 - upper15Pre), 10, upperBreak, calm);
    const ready = upperBreak && score >= READY_CONFIDENCE_THRESHOLD;
    return finish({
      status: ready ? 'READY' : 'ARMED',
      side: 'OVER',
      digit: 4,
      confidence: score,
      headline: ready
        ? `⚡ FIRE OVER 4 (${score}%)! Break (${d3}->${prev}->${curr}) | 100t: ${upper100}%`
        : `Armed OVER 4 (${score}%): [5-9] 100t=${upper100}%, pre-15t=${upper15Pre}%. Waiting for 2 low + break >=5`,
      subtext: `Last 3: ${d3 ?? '-'} -> ${prev ?? '-'} -> ${curr ?? '-'}`,
    });
  }

  if (sidePref === 'UNDER' && underMomOpen) {
    const deficitCap = Math.max(0, 65 - lower100);
    const score = computeSetupConfidence(deficitCap, 13, Math.max(0, 60 - lower15Pre), 10, lowerBreak, calm);
    const ready = lowerBreak && score >= READY_CONFIDENCE_THRESHOLD;
    return finish({
      status: ready ? 'READY' : 'ARMED',
      side: 'UNDER',
      digit: 5,
      confidence: score,
      headline: ready
        ? `⚡ FIRE UNDER 5 (${score}%)! Break (${d3}->${prev}->${curr}) | 100t: ${lower100}%`
        : `Armed UNDER 5 (${score}%): [0-4] 100t=${lower100}%, pre-15t=${lower15Pre}%. Waiting for 2 high + break <=4`,
      subtext: `Last 3: ${d3 ?? '-'} -> ${prev ?? '-'} -> ${curr ?? '-'}`,
    });
  }

  if (sidePref === 'OVER' && underMomOpen) {
    return finish({
      status: 'ARMED',
      side: 'UNDER',
      digit: 5,
      confidence: 75,
      headline: `Over 4 Blocked ([5-9]=${upper100}%), UNDER 5 Open ([0-4]=${lower100}%) — Switch to 5`,
      subtext: `Pre-15t [0-4]: ${lower15Pre}%`,
    });
  }

  if (sidePref === 'UNDER' && overMomOpen) {
    return finish({
      status: 'ARMED',
      side: 'OVER',
      digit: 4,
      confidence: 75,
      headline: `Under 5 Blocked ([0-4]=${lower100}%), OVER 4 Open ([5-9]=${upper100}%) — Switch to 4`,
      subtext: `Pre-15t [5-9]: ${upper15Pre}%`,
    });
  }

  return finish({
    status: 'BLOCKED',
    side: null,
    digit: null,
    confidence: 0,
    headline: `Scanning: [5-9] 100t=${upper100}% | [0-4] 100t=${lower100}% (Need >= 55%)`,
    subtext: 'Check Market Mode dropdown for OPEN indices',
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

  // 2.2-second mobile network-lag circuit breaker: locks entries & signals if ticks stall
  const lastTickAgeMs = lastTickTime[activeSymbol]
    ? Date.now() - lastTickTime[activeSymbol]
    : 0;
  const isStreamLagging = lastTickAgeMs > 2200;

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

  // 4. Evaluate active strategy signal with 1-Tick Hold Latch (avoids stale late entries)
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
        signalLatchRef.current.preset !== preset ||
        signalLatchRef.current.digit !== targetDigit)
    ) {
      signalLatchRef.current = null;
    }

    const res = evaluatePresetCore(fullBuffer, preset, targetDigit, activeSymbol);

    // Latch fresh signal for 1 extra tick (~2s on plain indices) so you don't click late
    if (res.status === 'READY' && res.side && res.digit !== null) {
      signalLatchRef.current = {
        symbol: activeSymbol,
        preset,
        digit: res.digit,
        side: res.side,
        confidence: res.confidence,
        headline: res.headline,
        subtext: res.subtext,
        ticksLeft: 1,
        lastBufferLen: fullBuffer.length,
      };
    } else if (signalLatchRef.current) {
      const newTicksArrived = fullBuffer.length - signalLatchRef.current.lastBufferLen;
      if (newTicksArrived > 0) {
        signalLatchRef.current.ticksLeft -= newTicksArrived;
        signalLatchRef.current.lastBufferLen = fullBuffer.length;
      }

      const latestDigit = fullBuffer[fullBuffer.length - 1];
      const isAdverseTick =
        (signalLatchRef.current.side === 'OVER' && latestDigit <= signalLatchRef.current.digit) ||
        (signalLatchRef.current.side === 'UNDER' && latestDigit >= signalLatchRef.current.digit);

      if (signalLatchRef.current.ticksLeft <= 0 || isAdverseTick) {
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
    marketStatuses,
    isStakeValid,
    stakeError,
    canBuyOver,
    canBuyUnder,
    allBuffers: globalTickBuffers,
    tickVersion,
  };
}
