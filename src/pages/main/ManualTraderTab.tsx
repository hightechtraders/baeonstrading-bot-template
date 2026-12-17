// ==========================================
// FILE: src/pages/main/ManualTraderTab.tsx
// ==========================================
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { api_base } from '@/external/bot-skeleton/services/api/api-base';
import { useManualMultiStream, StrategyPreset } from '../../hooks/useManualMultiStream';
import './ManualTraderTab.scss';

interface TradeToast {
  id: string;
  type: 'opened' | 'won' | 'lost' | 'error';
  title: string;
  subtitle: string;
}

interface LatchedSignal {
  side: 'OVER' | 'UNDER';
  digit: number;
  confidence: number;
}

const BLUEPRINT_OPTIONS: {
  id: StrategyPreset;
  label: string;
  defaultDigit: number;
  defaultDuration: number;
}[] = [
  {
    id: 'OVER_1_UNDER_8_RECOVERY',
    label: 'Over 1 / Under 8 (Safe Recovery)',
    defaultDigit: 1,
    defaultDuration: 1,
  },
  {
    id: 'OVER_2_UNDER_7_RED_CURSOR',
    label: 'Over 2 / Under 7 (Red Ring + Skew)',
    defaultDigit: 7,
    defaultDuration: 1,
  },
  {
    id: 'OVER_3_UNDER_6_CONSECUTIVE',
    label: 'Over 3 / Under 6 (Streak + Skew)',
    defaultDigit: 3,
    defaultDuration: 1,
  },
  {
    id: 'OVER_4_UNDER_5_MOMENTUM',
    label: 'Over 4 / Under 5 (Momentum Break)',
    defaultDigit: 4,
    defaultDuration: 3,
  },
];

function ProfessionalDigitGauge({ digit, percentage, isSelected, trendMode }) {
  const circleRadius = 36;
  const lineThickness = 6;
  const pathCircumference = 2 * Math.PI * circleRadius;

  const operationalScale = 15;
  const scaledValue = Math.min(percentage, operationalScale);
  const strokeOffsetProgress = pathCircumference - (scaledValue / operationalScale) * pathCircumference;

  let themeConfig = {
    labelColor: 'var(--text-general)',
    valueColor: 'var(--text-prominent)',
    trackColor: 'rgba(255, 255, 255, 0.1)',
    activeColor: '#64748b',
    background: 'transparent',
    glow: 'none',
  };

  if (trendMode === 'selected' || isSelected) {
    themeConfig = {
      labelColor: '#6366f1',
      valueColor: '#ffffff',
      trackColor: 'rgba(99, 102, 241, 0.2)',
      activeColor: '#6366f1',
      background: 'rgba(99, 102, 241, 0.12)',
      glow: '0 0 16px rgba(99, 102, 241, 0.35)',
    };
  } else if (trendMode === 'high') {
    themeConfig = {
      labelColor: '#10b981',
      valueColor: '#34d399',
      trackColor: 'rgba(16, 185, 129, 0.2)',
      activeColor: '#10b981',
      background: 'rgba(16, 185, 129, 0.08)',
      glow: '0 0 12px rgba(16, 185, 129, 0.25)',
    };
  } else if (trendMode === 'low') {
    themeConfig = {
      labelColor: '#f43f5e',
      valueColor: '#fb7185',
      trackColor: 'rgba(244, 63, 94, 0.2)',
      activeColor: '#f43f5e',
      background: 'rgba(244, 63, 94, 0.08)',
      glow: '0 0 12px rgba(244, 63, 94, 0.25)',
    };
  }

  return (
    <div className="manual-digit-gauge">
      <span className="manual-digit-label" style={{ color: themeConfig.labelColor }}>
        {digit}
      </span>
      <div className="manual-gauge-circle" style={{ background: themeConfig.background, boxShadow: themeConfig.glow }}>
        <svg viewBox="0 0 88 88">
          <circle cx="44" cy="44" r={circleRadius} fill="none" stroke={themeConfig.trackColor} strokeWidth={lineThickness} />
          <circle
            cx="44"
            cy="44"
            r={circleRadius}
            fill="none"
            stroke={themeConfig.activeColor}
            strokeWidth={lineThickness}
            strokeDasharray={pathCircumference}
            strokeDashoffset={strokeOffsetProgress}
            strokeLinecap="round"
          />
        </svg>
        <div className="manual-gauge-value" style={{ color: themeConfig.valueColor }}>
          {percentage}%
        </div>
      </div>
    </div>
  );
}

function isQuietEntryWindow(history: number[], side: 'OVER' | 'UNDER' | null | undefined): boolean {
  if (!side || history.length < 4) return false;

  const recent = history.slice(-6);

  // Count consecutive quiet transitions at the tail (step <= 2, or repeated digit)
  let quietRun = 0;
  for (let i = recent.length - 1; i >= 1; i--) {
    if (Math.abs(recent[i] - recent[i - 1]) <= 2) quietRun++;
    else break;
  }

  // Require at least 2 consecutive quiet transitions so we never fire mid-spike
  if (quietRun < 2) return false;

  // Confirm settled tail digits sit cleanly on the intended side
  const settledTail = recent.slice(-2);
  if (side === 'UNDER') {
    return settledTail.every(d => d <= 3) && settledTail.some(d => d <= 2);
  }

  if (side === 'OVER') {
    return settledTail.every(d => d >= 6) && settledTail.some(d => d >= 7);
  }

  return false;
}

export default function ManualTraderTab() {
  const markets = [
    { name: 'Volatility 10 Index', code: 'R_10' },
    { name: 'Volatility 10 (1s) Index', code: '1HZ10V' },
    { name: 'Volatility 25 Index', code: 'R_25' },
    { name: 'Volatility 25 (1s) Index', code: '1HZ25V' },
    { name: 'Volatility 50 Index', code: 'R_50' },
    { name: 'Volatility 50 (1s) Index', code: '1HZ50V' },
    { name: 'Volatility 75 Index', code: 'R_75' },
    { name: 'Volatility 75 (1s) Index', code: '1HZ75V' },
    { name: 'Volatility 100 Index', code: 'R_100' },
    { name: 'Volatility 100 (1s) Index', code: '1HZ100V' },
  ];

  const [selectedSymbol, setSelectedSymbol] = useState<string>(() => {
    return localStorage.getItem('trader_selected_symbol') || 'Volatility 25 Index';
  });

  const [symbolCode, setSymbolCode] = useState<string>(() => {
    return localStorage.getItem('trader_symbol_code') || 'R_25';
  });

  const [isMarketDropdownOpen, setIsMarketDropdownOpen] = useState(false);
  const [isBlueprintDropdownOpen, setIsBlueprintDropdownOpen] = useState(false);

  const [strategyPreset, setStrategyPreset] = useState<StrategyPreset>(() => {
    return (localStorage.getItem('trader_strategy_preset') as StrategyPreset) || 'OVER_3_UNDER_6_CONSECUTIVE';
  });

  const [targetDigit, setTargetDigit] = useState<number>(() => {
    const saved = localStorage.getItem('trader_target_digit');
    return saved !== null ? parseInt(saved, 10) : 3;
  });

  const [armedDigit, setArmedDigit] = useState<number | null>(() => {
    const saved = localStorage.getItem('trader_target_digit');
    return saved !== null ? parseInt(saved, 10) : 3;
  });

  const [contractDuration, setContractDuration] = useState<number>(() => {
    const savedDuration = localStorage.getItem('trader_contract_duration');
    return savedDuration !== null ? parseInt(savedDuration, 10) : 1;
  });

  const [manualStake, setManualStake] = useState<string>(() => {
    return localStorage.getItem('trader_manual_stake') || '1.00';
  });

  const [isExecuting, setIsExecuting] = useState<boolean>(false);
  const [tradeFeedback, setTradeFeedback] = useState<string | null>(null);
  const [tradeToasts, setTradeToasts] = useState<TradeToast[]>([]);
  const [cooldownTicksRemaining, setCooldownTicksRemaining] = useState<number>(0);
  const [cursorHistory, setCursorHistory] = useState<number[]>([]);
  const [latchedSignal, setLatchedSignal] = useState<LatchedSignal | null>(null);

  const blueprintDropdownRef = useRef<HTMLDivElement | null>(null);
  const marketDropdownRef = useRef<HTMLDivElement | null>(null);
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hasFiredCurrentWindowRef = useRef<boolean>(false);
  const inFlightLockRef = useRef<boolean>(false);
  const trackedContractsRef = useRef<
    Record<number, { side: string; marketName: string; stake: number; currency: string }>
  >({});

  const handleArmDigit = useCallback((digit: number) => {
    setTargetDigit(digit);
    setArmedDigit(digit);
  }, []);

  const pushTradeToast = useCallback((toast: Omit<TradeToast, 'id'>, durationMs = 5500) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setTradeToasts(prev => [...prev.slice(-2), { ...toast, id }]);
    setTimeout(() => {
      setTradeToasts(prev => prev.filter(t => t.id !== id));
    }, durationMs);
  }, []);

  const showTransientFeedback = useCallback((message: string, durationMs = 5000) => {
    setTradeFeedback(message);
    if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
    feedbackTimerRef.current = setTimeout(() => {
      setTradeFeedback(null);
    }, durationMs);
  }, []);

  useEffect(() => {
    const handleOutsideClick = (event: MouseEvent | TouchEvent) => {
      const target = event.target as Node;
      if (blueprintDropdownRef.current && !blueprintDropdownRef.current.contains(target)) {
        setIsBlueprintDropdownOpen(false);
      }
      if (marketDropdownRef.current && !marketDropdownRef.current.contains(target)) {
        setIsMarketDropdownOpen(false);
      }
    };

    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('touchstart', handleOutsideClick);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('touchstart', handleOutsideClick);
    };
  }, []);

  useEffect(() => {
    localStorage.setItem('trader_target_digit', targetDigit.toString());
  }, [targetDigit]);

  useEffect(() => {
    localStorage.setItem('trader_contract_duration', contractDuration.toString());
  }, [contractDuration]);

  useEffect(() => {
    localStorage.setItem('trader_selected_symbol', selectedSymbol);
    localStorage.setItem('trader_symbol_code', symbolCode);
    setCursorHistory([]);
    setLatchedSignal(null);
    hasFiredCurrentWindowRef.current = false;
    if (latchTimerRef.current) clearTimeout(latchTimerRef.current);
  }, [selectedSymbol, symbolCode]);

  useEffect(() => {
    localStorage.setItem('trader_strategy_preset', strategyPreset);
  }, [strategyPreset]);

  useEffect(() => {
    localStorage.setItem('trader_manual_stake', manualStake);
  }, [manualStake]);

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
      if (latchTimerRef.current) clearTimeout(latchTimerRef.current);
    };
  }, []);

  // Decrement active/post-trade cooldown strictly on real incoming market ticks
  useEffect(() => {
    const onRealTick = (e: Event) => {
      const customEvent = e as CustomEvent<{ assetName: string }>;
      if (customEvent.detail?.assetName === symbolCode) {
        setCooldownTicksRemaining(prev => (prev > 0 ? prev - 1 : 0));
      }
    };

    window.addEventListener('ai-tick-received', onRealTick);
    return () => window.removeEventListener('ai-tick-received', onRealTick);
  }, [symbolCode]);

  useEffect(() => {
    let socket: WebSocket | null = null;

    const onContractMessage = (event: MessageEvent) => {
      try {
        const data = JSON.parse(event.data);
        if (data?.msg_type === 'proposal_open_contract' && data?.proposal_open_contract) {
          const poc = data.proposal_open_contract;
          const contractId = Number(poc.contract_id);
          const meta = trackedContractsRef.current[contractId];

          const isSettled =
            Number(poc.is_sold) === 1 ||
            Boolean(poc.is_expired) ||
            Boolean(poc.is_settleable);

          if (meta && isSettled) {
            delete trackedContractsRef.current[contractId];

            const profit = Number(poc.profit ?? 0);
            const isWin = profit > 0;
            const formattedPnL = `${profit >= 0 ? '+' : ''}${profit.toFixed(2)} ${meta.currency}`;

            // Asymmetric cooldown: 3 ticks after a win, 7 ticks after a loss to let digit clusters clear
            setCooldownTicksRemaining(isWin ? 3 : 7);

            pushTradeToast(
              {
                type: isWin ? 'won' : 'lost',
                title: `Trade ${isWin ? 'won' : 'lost'}: ${meta.side} on ${meta.marketName}`,
                subtitle: `Total profit/loss: ${formattedPnL}`,
              },
              6500
            );

            showTransientFeedback(
              `Trade Closed (${meta.side} ${meta.marketName}) | Total profit/loss: ${formattedPnL}`,
              6000
            );

            api_base.api?.send({ balance: 1 }).catch(() => {});

            if (poc.subscription?.id) {
              api_base.api?.send({ forget: poc.subscription.id }).catch(() => {});
            }
          }
        }
      } catch {
        // Ignore non-JSON frames
      }
    };

    const attach = setInterval(() => {
      if (api_base?.api?.connection && socket !== api_base.api.connection) {
        if (socket) socket.removeEventListener('message', onContractMessage);
        socket = api_base.api.connection;
        socket.addEventListener('message', onContractMessage);
      }
    }, 300);

    return () => {
      clearInterval(attach);
      if (socket) socket.removeEventListener('message', onContractMessage);
    };
  }, [pushTradeToast, showTransientFeedback]);

  const {
    digitStats,
    cursorDigit,
    payouts,
    signal,
    marketStatuses,
    isStakeValid,
    stakeError,
    canBuyOver,
    canBuyUnder,
  } = useManualMultiStream(
    symbolCode,
    armedDigit ?? targetDigit,
    contractDuration,
    manualStake,
    strategyPreset,
    cooldownTicksRemaining
  );

  useEffect(() => {
    if (typeof cursorDigit === 'number' && !Number.isNaN(cursorDigit)) {
      setCursorHistory(prev => [...prev.slice(-11), cursorDigit]);
    }
  }, [cursorDigit]);

  const signalDigit: number | null | undefined =
    signal.recommendedDigit !== null && signal.recommendedDigit !== undefined
      ? signal.recommendedDigit
      : targetDigit;

  const isDigitArmed =
    armedDigit !== null &&
    armedDigit === targetDigit &&
    (signalDigit === null || signalDigit === undefined || armedDigit === signalDigit);

  const isEntryWindowOptimal = isQuietEntryWindow(cursorHistory, signal.recommendedSide);

  const isRawEntryConfirmed =
    Boolean(signal.isReady) &&
    Boolean(signal.recommendedSide) &&
    isDigitArmed &&
    isStakeValid &&
    !isExecuting &&
    cooldownTicksRemaining === 0 &&
    isEntryWindowOptimal;

  // One-shot rising-edge latch: fires ONCE when all conditions meet, holds brightly for 3 seconds
  useEffect(() => {
    if (!isRawEntryConfirmed) {
      hasFiredCurrentWindowRef.current = false;
      return;
    }

    if (!hasFiredCurrentWindowRef.current && armedDigit !== null && signal.recommendedSide) {
      hasFiredCurrentWindowRef.current = true;

      setLatchedSignal({
        side: signal.recommendedSide,
        digit: armedDigit,
        confidence: signal.confidence,
      });

      if (latchTimerRef.current) clearTimeout(latchTimerRef.current);
      latchTimerRef.current = setTimeout(() => {
        setLatchedSignal(null);
      }, 3000);
    }
  }, [isRawEntryConfirmed, armedDigit, signal.recommendedSide, signal.confidence]);

  const executeManualOrder = useCallback(
    async (direction: 'DIGITOVER' | 'DIGITUNDER') => {
      // Synchronous ref guard prevents rapid double-clicks within the same render frame
      if (inFlightLockRef.current || isExecuting || !isStakeValid || cooldownTicksRemaining > 0) return;
      if (armedDigit === null) {
        showTransientFeedback(`Please arm Digit ${signalDigit ?? targetDigit} before firing.`);
        return;
      }
      if (signalDigit !== null && signalDigit !== undefined && armedDigit !== signalDigit) {
        showTransientFeedback(`Arm Digit ${signalDigit} before firing (currently armed: ${armedDigit}).`);
        return;
      }
      if (direction === 'DIGITOVER' && !canBuyOver) return;
      if (direction === 'DIGITUNDER' && !canBuyUnder) return;

      const stakeAmount = Number(Number(manualStake).toFixed(2));
      const currency = api_base?.account_info?.currency || 'USD';
      const label = direction === 'DIGITOVER' ? 'OVER' : 'UNDER';
      const sideTitle = direction === 'DIGITOVER' ? 'Over' : 'Under';

      const matchedMarket =
        markets.find(m => m.code === symbolCode) ||
        markets.find(m => m.name === selectedSymbol);
      const activeMarketCode = matchedMarket ? matchedMarket.code : 'R_25';
      const activeMarketName = matchedMarket ? matchedMarket.name : selectedSymbol;

      if (!api_base?.api) {
        showTransientFeedback('Execution Error: Deriv WebSocket not connected.');
        return;
      }

      inFlightLockRef.current = true;
      setIsExecuting(true);
      setTradeFeedback(`Pricing ${label} ${armedDigit} on ${activeMarketCode}...`);

      try {
        const proposalRes = await api_base.api.send({
          proposal: 1,
          amount: stakeAmount,
          basis: 'stake',
          contract_type: direction,
          currency,
          duration: Number(contractDuration),
          duration_unit: 't',
          underlying_symbol: activeMarketCode,
          barrier: String(armedDigit),
        });

        if (proposalRes?.error) {
          const details = proposalRes.error.details ? ` (${JSON.stringify(proposalRes.error.details)})` : '';
          showTransientFeedback(`Order Rejected [${activeMarketCode}]: ${proposalRes.error.message}${details}`);
          return;
        }

        const proposalId = proposalRes?.proposal?.id;
        if (!proposalId) {
          showTransientFeedback(`Execution Error [${activeMarketCode}]: No proposal ID returned.`);
          return;
        }

        setTradeFeedback(`Executing ${label} ${armedDigit} on ${activeMarketCode}...`);
        const buyRes = await api_base.api.send({
          buy: proposalId,
          price: stakeAmount,
        });

        if (buyRes?.error) {
          const details = buyRes.error.details ? ` (${JSON.stringify(buyRes.error.details)})` : '';
          showTransientFeedback(`Order Rejected [${activeMarketCode}]: ${buyRes.error.message}${details}`);
        } else if (buyRes?.buy) {
          const contractId = Number(buyRes.buy.contract_id);

          // Clear latched signal and lock signals for the active trade duration + 3 buffer ticks
          setLatchedSignal(null);
          if (latchTimerRef.current) clearTimeout(latchTimerRef.current);
          setCooldownTicksRemaining(Number(contractDuration) + 3);

          pushTradeToast(
            {
              type: 'opened',
              title: `Trade opened: ${sideTitle} on ${activeMarketName}`,
              subtitle: `Stake: ${stakeAmount.toFixed(2)} ${currency}`,
            },
            4000
          );

          showTransientFeedback(
            `Trade opened: ${sideTitle} ${armedDigit} on ${activeMarketName} | Stake: ${stakeAmount.toFixed(2)} ${currency}`
          );

          trackedContractsRef.current[contractId] = {
            side: sideTitle,
            marketName: activeMarketName,
            stake: stakeAmount,
            currency,
          };

          api_base.api
            .send({
              proposal_open_contract: 1,
              contract_id: contractId,
              subscribe: 1,
            })
            .catch(() => {});
        } else {
          showTransientFeedback(`Order sent for ${label} ${armedDigit} on ${activeMarketCode}.`);
        }
      } catch (err: any) {
        const msg = err?.error?.message || err?.message || 'Order execution failed.';
        const details = err?.error?.details ? ` (${JSON.stringify(err.error.details)})` : '';
        showTransientFeedback(`Execution Error [${activeMarketCode}]: ${msg}${details}`);
      } finally {
        inFlightLockRef.current = false;
        setIsExecuting(false);
      }
    },
    [
      armedDigit,
      canBuyOver,
      canBuyUnder,
      contractDuration,
      cooldownTicksRemaining,
      isExecuting,
      isStakeValid,
      manualStake,
      pushTradeToast,
      selectedSymbol,
      showTransientFeedback,
      signalDigit,
      symbolCode,
      targetDigit,
    ]
  );

  const handleSelectBlueprint = (option: (typeof BLUEPRINT_OPTIONS)[number]) => {
    setStrategyPreset(option.id);
    setTargetDigit(option.defaultDigit);
    setArmedDigit(null);
    setContractDuration(option.defaultDuration);
    setIsBlueprintDropdownOpen(false);
  };

  const activeBlueprint =
    BLUEPRINT_OPTIONS.find(b => b.id === strategyPreset) || BLUEPRINT_OPTIONS[0];

  // Do not gray out buttons when arming a digit; only disable on stream/execution/stake gates
  const isOverDisabled = !canBuyOver || isExecuting || !isStakeValid;
  const isUnderDisabled = !canBuyUnder || isExecuting || !isStakeValid;
  const currency = api_base?.account_info?.currency || 'USD';

  const digitNeedsArming =
    signalDigit !== null && signalDigit !== undefined && armedDigit !== signalDigit
      ? signalDigit
      : armedDigit !== targetDigit
      ? targetDigit
      : null;

  const canFireArmedSignal =
    latchedSignal !== null &&
    isStakeValid &&
    !isExecuting &&
    cooldownTicksRemaining === 0;

  const isBrightOver = canFireArmedSignal && latchedSignal?.side === 'OVER';
  const isBrightUnder = canFireArmedSignal && latchedSignal?.side === 'UNDER';

  const readyOtherMarket = Object.entries(marketStatuses || {}).find(
    ([code, st]) => code !== symbolCode && st.status === 'READY'
  );

  const openMarketsCount = Object.values(marketStatuses || {}).filter(
    m => m.status === 'READY' || m.status === 'ARMED'
  ).length;

  const displayDigit = armedDigit ?? targetDigit;

  return (
    <div className="manual-trader-tab-container">
      {tradeToasts.length > 0 && (
        <div
          style={{
            position: 'fixed',
            top: '16px',
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 9999,
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
            width: 'min(92vw, 420px)',
            pointerEvents: 'none',
          }}
        >
          {tradeToasts.map(t => {
            const accent =
              t.type === 'won'
                ? '#10b981'
                : t.type === 'lost' || t.type === 'error'
                ? '#f43f5e'
                : '#38bdf8';

            return (
              <div
                key={t.id}
                style={{
                  background: 'rgba(15, 23, 42, 0.96)',
                  border: `1px solid ${accent}`,
                  borderLeft: `4px solid ${accent}`,
                  borderRadius: '10px',
                  padding: '10px 14px',
                  boxShadow: '0 10px 28px rgba(0, 0, 0, 0.45)',
                  color: '#f8fafc',
                  backdropFilter: 'blur(10px)',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.82rem', fontWeight: 700 }}>
                  <span>{t.title}</span>
                  <span style={{ fontSize: '0.7rem', color: '#94a3b8' }}>now</span>
                </div>
                <div
                  style={{
                    fontSize: '0.78rem',
                    marginTop: '3px',
                    fontWeight: 600,
                    color: t.type === 'won' ? '#34d399' : t.type === 'lost' ? '#fb7185' : '#cbd5e1',
                  }}
                >
                  {t.subtitle}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div className="manual-trader-wrapper">
        <div className="manual-market-dropdown-bar" ref={marketDropdownRef}>
          <div className="market-dropdown-header" onClick={() => setIsMarketDropdownOpen(!isMarketDropdownOpen)}>
            <div className="market-dropdown-title-group">
              <span className="market-type-icon">📊</span>
              <span className="market-dropdown-label">
                Market Mode: <strong className="banner-highlight">{selectedSymbol}</strong>
                {openMarketsCount > 0 && (
                  <span
                    style={{
                      marginLeft: '8px',
                      fontSize: '0.68rem',
                      fontWeight: 800,
                      color: '#34d399',
                      background: 'rgba(16, 185, 129, 0.16)',
                      padding: '2px 6px',
                      borderRadius: '4px',
                    }}
                  >
                    {openMarketsCount} Open
                  </span>
                )}
              </span>
              <span className={`market-chevron ${isMarketDropdownOpen ? 'open' : ''}`}>›</span>
            </div>
          </div>

          {isMarketDropdownOpen && (
            <div className="market-dropdown-options">
              {markets.map(m => {
                const mState = marketStatuses?.[m.code];
                return (
                  <div
                    key={m.code}
                    className={`market-option-item ${selectedSymbol === m.name ? 'active' : ''}`}
                    style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}
                    onClick={() => {
                      setSelectedSymbol(m.name);
                      setSymbolCode(m.code);
                      if (mState?.digit !== null && mState?.digit !== undefined) {
                        setTargetDigit(mState.digit);
                        setArmedDigit(null);
                      }
                      setIsMarketDropdownOpen(false);
                    }}
                  >
                    <span>{m.name}</span>
                    {mState?.status === 'READY' && (
                      <span
                        style={{
                          fontSize: '0.66rem',
                          fontWeight: 900,
                          color: '#34d399',
                          background: 'rgba(16, 185, 129, 0.2)',
                          border: '1px solid rgba(52, 211, 153, 0.4)',
                          padding: '2px 6px',
                          borderRadius: '4px',
                        }}
                      >
                        ⚡ READY ({mState.side} {mState.digit} · {mState.confidence}%)
                      </span>
                    )}
                    {mState?.status === 'ARMED' && (
                      <span
                        style={{
                          fontSize: '0.66rem',
                          fontWeight: 800,
                          color: '#38bdf8',
                          background: 'rgba(56, 189, 248, 0.15)',
                          padding: '2px 6px',
                          borderRadius: '4px',
                        }}
                      >
                        ● OPEN ({mState.side} {mState.digit})
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div
          className="manual-status-banner"
          style={
            tradeFeedback
              ? {
                  background:
                    tradeFeedback.includes('Error') ||
                    tradeFeedback.includes('Rejected') ||
                    tradeFeedback.includes(':-')
                      ? 'rgba(244, 63, 94, 0.16)'
                      : 'rgba(16, 185, 129, 0.2)',
                  borderColor:
                    tradeFeedback.includes('Error') ||
                    tradeFeedback.includes('Rejected') ||
                    tradeFeedback.includes(':-')
                      ? '#f43f5e'
                      : '#10b981',
                }
              : canFireArmedSignal
              ? {
                  background: 'rgba(16, 185, 129, 0.28)',
                  borderColor: '#34d399',
                  boxShadow: '0 0 24px rgba(16, 185, 129, 0.55)',
                }
              : digitNeedsArming !== null
              ? {
                  background: 'rgba(245, 158, 11, 0.15)',
                  borderColor: '#f59e0b',
                }
              : undefined
          }
        >
          <div className="manual-status-content">
            <span
              className="manual-status-pulse"
              style={
                tradeFeedback?.includes('Error') ||
                tradeFeedback?.includes('Rejected') ||
                tradeFeedback?.includes(':-')
                  ? { background: '#fb7185', boxShadow: '0 0 10px #fb7185' }
                  : canFireArmedSignal || tradeFeedback
                  ? { background: '#34d399', boxShadow: '0 0 16px #34d399' }
                  : digitNeedsArming !== null
                  ? { background: '#fbbf24', boxShadow: '0 0 10px #fbbf24' }
                  : undefined
              }
            />
            <span className="manual-status-text">
              AI Engine:{' '}
              {tradeFeedback ||
                (digitNeedsArming !== null
                  ? `Arm Digit ${digitNeedsArming} before firing (Armed: ${armedDigit ?? 'None'})`
                  : signal.headline)}
            </span>
          </div>

          {canFireArmedSignal && latchedSignal ? (
            <button
              type="button"
              className="manual-fire-btn"
              style={{
                background:
                  latchedSignal.side === 'OVER'
                    ? 'linear-gradient(135deg, #10b981 0%, #00f0ff 100%)'
                    : 'linear-gradient(135deg, #f43f5e 0%, #fb7185 100%)',
                color: latchedSignal.side === 'OVER' ? '#030712' : '#ffffff',
                fontWeight: 900,
                boxShadow:
                  latchedSignal.side === 'OVER'
                    ? '0 0 22px rgba(0, 240, 255, 0.75)'
                    : '0 0 22px rgba(244, 63, 94, 0.75)',
                transform: 'scale(1.03)',
              }}
              onClick={() =>
                executeManualOrder(latchedSignal.side === 'OVER' ? 'DIGITOVER' : 'DIGITUNDER')
              }
            >
              ⚡ FIRE {latchedSignal.side} {latchedSignal.digit} ({latchedSignal.confidence}%)
            </button>
          ) : digitNeedsArming !== null && !isExecuting ? (
            <button
              type="button"
              className="manual-arm-btn"
              onClick={() => handleArmDigit(digitNeedsArming)}
            >
              🎯 ARM DIGIT {digitNeedsArming}
            </button>
          ) : !signal.isReady && readyOtherMarket && !isExecuting ? (
            <button
              type="button"
              className="manual-arm-btn"
              onClick={() => {
                const [code, st] = readyOtherMarket;
                const found = markets.find(m => m.code === code);
                if (found) {
                  setSelectedSymbol(found.name);
                  setSymbolCode(found.code);
                  if (st.digit !== null && st.digit !== undefined) {
                    setTargetDigit(st.digit);
                    setArmedDigit(null);
                  }
                }
              }}
            >
              ⚡ {readyOtherMarket[0]} ({readyOtherMarket[1].side} {readyOtherMarket[1].digit})
            </button>
          ) : (
            <span className="manual-status-badge">
              {isExecuting
                ? 'EXECUTING...'
                : cooldownTicksRemaining > 0
                ? `COOLDOWN (${cooldownTicksRemaining}T)`
                : signal.isReady
                ? `${signal.confidence}% READY`
                : 'LIVE FEED'}
            </span>
          )}
        </div>

        <div className="digit-stats-grid">
          <div className="digit-stats-grid__inner">
            {digitStats.map(item => {
              const isSelected = armedDigit === item.digit;
              const isCursorHere = cursorDigit === item.digit;
              let cardModifier = '';
              if (isSelected) cardModifier = 'digit-gauge-card--selected';
              else if (item.trend === 'high') cardModifier = 'digit-gauge-card--high';
              else if (item.trend === 'low') cardModifier = 'digit-gauge-card--low';

              return (
                <div
                  key={item.digit}
                  onClick={() => handleArmDigit(item.digit)}
                  className={`digit-gauge-card ${cardModifier}`}
                >
                  <ProfessionalDigitGauge
                    digit={item.digit}
                    percentage={item.percent}
                    isSelected={isSelected}
                    trendMode={isSelected ? 'selected' : item.trend}
                  />

                  <div className={`digit-cursor-arrow ${isCursorHere ? 'active' : ''}`}>
                    <span>▲</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="manual-unified-config-card">
          <div ref={blueprintDropdownRef} className="config-item config-blueprint-item">
            <span className="config-label">Blueprint</span>
            <div
              className="config-blueprint-selector"
              onClick={() => setIsBlueprintDropdownOpen(prev => !prev)}
              title="Select trading blueprint"
            >
              <span className="config-value">{activeBlueprint.label}</span>
              <span className="blueprint-chevron">{isBlueprintDropdownOpen ? '▲' : '▼'}</span>
            </div>

            {isBlueprintDropdownOpen && (
              <div className="config-blueprint-dropdown">
                {BLUEPRINT_OPTIONS.map(option => {
                  const isActive = option.id === strategyPreset;
                  return (
                    <div
                      key={option.id}
                      onClick={() => handleSelectBlueprint(option)}
                      className={`blueprint-option-item ${isActive ? 'active' : ''}`}
                    >
                      {option.label}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="config-item">
            <span className="config-label">Target Digit</span>
            <span className="config-value highlight-digit">
              {targetDigit} {isDigitArmed ? `(Armed: ${armedDigit})` : '(Un-armed)'}
            </span>
          </div>

          <div className="config-item">
            <span className="config-label">Duration</span>
            <div className="config-stepper-control">
              <button
                className="stepper-btn"
                onClick={() => setContractDuration(prev => Math.max(1, prev - 1))}
                title="Decrease Ticks"
              >
                −
              </button>
              <span className="config-value">
                {contractDuration} {contractDuration === 1 ? 'Tick' : 'Ticks'}
              </span>
              <button
                className="stepper-btn"
                onClick={() => setContractDuration(prev => Math.min(10, prev + 1))}
                title="Increase Ticks"
              >
                +
              </button>
            </div>
          </div>

          <div className="config-stake-row">
            <div className="config-stake-info">
              <span className="config-label">Risk Capital Allocation</span>

              <div
                className="config-input-wrapper"
                style={
                  !isStakeValid
                    ? {
                        borderColor: '#f43f5e',
                        boxShadow: '0 0 8px rgba(244, 63, 94, 0.25)',
                      }
                    : undefined
                }
              >
                <input
                  type="text"
                  value={manualStake}
                  onChange={e => setManualStake(e.target.value)}
                  className="manual-trader-input"
                  placeholder="1.00"
                />
                <span className="currency-tag">{currency}</span>
              </div>

              {stakeError && (
                <span className="stake-error-text">⚠️ {stakeError}</span>
              )}
            </div>
          </div>
        </div>

        <div className="manual-trader-buttons-grid">
          <button
            type="button"
            disabled={isOverDisabled}
            onClick={() => executeManualOrder('DIGITOVER')}
            style={
              isOverDisabled
                ? {
                    opacity: 0.4,
                    filter: 'grayscale(100%)',
                    cursor: 'not-allowed',
                    boxShadow: 'none',
                  }
                : isBrightOver
                ? {
                    outline: '3px solid #34d399',
                    boxShadow: '0 0 28px rgba(16, 185, 129, 0.9), inset 0 0 12px rgba(255, 255, 255, 0.25)',
                    filter: 'brightness(1.18)',
                    transform: 'translateY(-1px)',
                  }
                : undefined
            }
            className="manual-trader-btn manual-trader-btn--over"
          >
            <span className="manual-trader-btn-label">Purchase Over ({contractDuration} Ticks)</span>
            <span className="manual-trader-btn-main">OVER {displayDigit}</span>
            <span className="manual-trader-btn-payout">Payout: {payouts.over}</span>
          </button>

          <button
            type="button"
            disabled={isUnderDisabled}
            onClick={() => executeManualOrder('DIGITUNDER')}
            style={
              isUnderDisabled
                ? {
                    opacity: 0.4,
                    filter: 'grayscale(100%)',
                    cursor: 'not-allowed',
                    boxShadow: 'none',
                  }
                : isBrightUnder
                ? {
                    outline: '3px solid #fb7185',
                    boxShadow: '0 0 28px rgba(244, 63, 94, 0.9), inset 0 0 12px rgba(255, 255, 255, 0.25)',
                    filter: 'brightness(1.18)',
                    transform: 'translateY(-1px)',
                  }
                : undefined
            }
            className="manual-trader-btn manual-trader-btn--under"
          >
            <span className="manual-trader-btn-label">Purchase Under ({contractDuration} Ticks)</span>
            <span className="manual-trader-btn-main">UNDER {displayDigit}</span>
            <span className="manual-trader-btn-payout">Payout: {payouts.under}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
