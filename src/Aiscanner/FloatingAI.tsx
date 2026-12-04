// ==========================================
// FILE: src/Aiscanner/FloatingAI.tsx
// ==========================================
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { ScannerBridge } from './scannerBridge';
import { Strategy, INITIAL_STRATEGIES } from './strategies';
import { useScannerFeed } from './useScannerFeed';
import { ScannerTickerBar } from './ScannerTickerBar';
import './FloatingAI.css';

const DEFAULT_STAKE = 1.0;
const DEFAULT_STOP_LOSS = 5.0;
const DEFAULT_TAKE_PROFIT = 3.5;
const DEFAULT_TICKS = 3;
const MAX_RUNS = 2;
const MAX_WIN_STREAK = 2;

export const FloatingAI: React.FC = () => {
  useScannerFeed();

  const [isOpen, setIsOpen] = useState(false);
  const [strategies, setStrategies] = useState<Strategy[]>(INITIAL_STRATEGIES);
  const [selectedMarketFilter, setSelectedMarketFilter] = useState<string>('ALL');

  // Persistent Risk Inputs (Stake, Stop Loss, Take Profit)
  const [customStake, setCustomStake] = useState<string>(() => {
    try {
      return localStorage.getItem('traderscore_ai_stake') || '';
    } catch {
      return '';
    }
  });
  const [customStopLoss, setCustomStopLoss] = useState<string>(() => {
    try {
      return localStorage.getItem('traderscore_ai_sl') || '';
    } catch {
      return '';
    }
  });
  const [customTakeProfit, setCustomTakeProfit] = useState<string>(() => {
    try {
      return localStorage.getItem('traderscore_ai_tp') || '';
    } catch {
      return '';
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem('traderscore_ai_stake', customStake);
    } catch {}
  }, [customStake]);

  useEffect(() => {
    try {
      localStorage.setItem('traderscore_ai_sl', customStopLoss);
    } catch {}
  }, [customStopLoss]);

  useEffect(() => {
    try {
      localStorage.setItem('traderscore_ai_tp', customTakeProfit);
    } catch {}
  }, [customTakeProfit]);

  const [signalBannerText, setSignalBannerText] = useState<string>(
    '🔍 Listening for Live Multi-Volatility Ticks...'
  );
  const [isSignalLocked, setIsSignalLocked] = useState<boolean>(false);
  const [isSweetSpot, setIsSweetSpot] = useState<boolean>(false);
  const [isScanningPhase, setIsScanningPhase] = useState<boolean>(true);

  // Freeze card order when user hovers over the strategy list so buttons never shift under cursor
  const [isListHovered, setIsListHovered] = useState<boolean>(false);
  const frozenOrderRef = useRef<string[]>([]);

  // AI Scanner-Only Session Guard Refs (never applied to Free Bots / Manual Trader)
  const isAiScannerSessionRef = useRef<boolean>(false);
  const runsCountRef = useRef<number>(0);
  const winStreakRef = useRef<number>(0);

  // Physics & Drag Refs
  const orbRef = useRef<HTMLDivElement>(null);
  const posRef = useRef<{ x: number; y: number }>({
    x: window.innerWidth - 80,
    y: window.innerHeight - 100,
  });
  const velocityRef = useRef<{ vx: number; vy: number }>({ vx: 0, vy: 0 });
  const lastMousePosRef = useRef<{ x: number; y: number; time: number }>({ x: 0, y: 0, time: 0 });
  const isDraggingRef = useRef<boolean>(false);
  const dragOffsetRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const hasMovedRef = useRef<boolean>(false);
  const animFrameRef = useRef<number | null>(null);

  const isOpenRef = useRef<boolean>(false);
  const isScanningPhaseRef = useRef<boolean>(true);
  const sweetSpotStreakRef = useRef<number>(0);
  const selectedMarketFilterRef = useRef<string>('ALL');

  useEffect(() => {
    isOpenRef.current = isOpen;
  }, [isOpen]);

  useEffect(() => {
    isScanningPhaseRef.current = isScanningPhase;
  }, [isScanningPhase]);

  useEffect(() => {
    selectedMarketFilterRef.current = selectedMarketFilter;
    sweetSpotStreakRef.current = 0;
    frozenOrderRef.current = [];
    setIsSignalLocked(false);
    setIsSweetSpot(false);
    setSignalBannerText(
      selectedMarketFilter === 'ALL'
        ? '✅ Multi-Volatility Alpha Scan Active'
        : `✅ ${selectedMarketFilter} Dedicated Scan Active`
    );
  }, [selectedMarketFilter]);

  const stopAiScannerBotNow = useCallback((reason: string) => {
    if (!isAiScannerSessionRef.current) return;

    const rootStore = (window as any).derivBotAppStore;
    if (typeof rootStore?.run_panel?.onStopButtonClick === 'function') {
      try {
        rootStore.run_panel.onStopButtonClick();
      } catch {}
    }

    const stopBtn = document.getElementById('db-animation__stop-button') as HTMLElement | null;
    if (stopBtn) {
      stopBtn.click();
    }

    isAiScannerSessionRef.current = false;
    setSignalBannerText(reason);
  }, []);

  // Release AI Scanner guard if the user switches tabs/routes (e.g. to Free Bots or Manual Trader)
  useEffect(() => {
    const releaseAiGuard = () => {
      isAiScannerSessionRef.current = false;
      winStreakRef.current = 0;
    };

    window.addEventListener('hashchange', releaseAiGuard);
    window.addEventListener('popstate', releaseAiGuard);
    return () => {
      window.removeEventListener('hashchange', releaseAiGuard);
      window.removeEventListener('popstate', releaseAiGuard);
    };
  }, []);

  useEffect(() => {
    const handleOutcome = (e: CustomEvent) => {
      // Only enforce AI Scanner win streak limits during an active AI Scanner session
      if (!isAiScannerSessionRef.current) return;

      const isWin = Boolean(e.detail?.isWin);
      if (isWin) {
        winStreakRef.current += 1;
        if (winStreakRef.current >= MAX_WIN_STREAK) {
          stopAiScannerBotNow(`🛑 AI Scanner Max Winning Streak (${MAX_WIN_STREAK}) reached — Bot stopped.`);
        }
      } else {
        winStreakRef.current = 0;
      }
    };

    window.addEventListener('ai-trade-outcome', handleOutcome as EventListener);
    return () => {
      window.removeEventListener('ai-trade-outcome', handleOutcome as EventListener);
    };
  }, [stopAiScannerBotNow]);

  // Initialize position on mount
  useEffect(() => {
    if (orbRef.current) {
      orbRef.current.style.left = `${posRef.current.x}px`;
      orbRef.current.style.top = `${posRef.current.y}px`;
    }
  }, []);

  const stopInertia = () => {
    if (animFrameRef.current) {
      cancelAnimationFrame(animFrameRef.current);
      animFrameRef.current = null;
    }
  };

  const handlePointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    stopInertia();
    isDraggingRef.current = true;
    hasMovedRef.current = false;

    dragOffsetRef.current = {
      x: e.clientX - posRef.current.x,
      y: e.clientY - posRef.current.y,
    };

    lastMousePosRef.current = {
      x: e.clientX,
      y: e.clientY,
      time: performance.now(),
    };

    velocityRef.current = { vx: 0, vy: 0 };
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {}
  }, []);

  const handlePointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDraggingRef.current || !orbRef.current) return;

    const now = performance.now();
    const dt = now - lastMousePosRef.current.time;

    if (dt > 0) {
      const dx = e.clientX - lastMousePosRef.current.x;
      const dy = e.clientY - lastMousePosRef.current.y;

      if (Math.abs(dx) > 2 || Math.abs(dy) > 2) {
        hasMovedRef.current = true;
      }

      velocityRef.current = {
        vx: (dx / dt) * 16,
        vy: (dy / dt) * 16,
      };

      lastMousePosRef.current = { x: e.clientX, y: e.clientY, time: now };
    }

    const elementWidth = orbRef.current.offsetWidth || 60;
    const elementHeight = orbRef.current.offsetHeight || 60;
    const padding = 12;

    const newX = Math.max(
      padding,
      Math.min(e.clientX - dragOffsetRef.current.x, window.innerWidth - elementWidth - padding)
    );
    const newY = Math.max(
      padding,
      Math.min(e.clientY - dragOffsetRef.current.y, window.innerHeight - elementHeight - padding)
    );

    posRef.current = { x: newX, y: newY };
    orbRef.current.style.left = `${newX}px`;
    orbRef.current.style.top = `${newY}px`;
  }, []);

  const startInertia = () => {
    const orb = orbRef.current;
    if (!orb) return;

    let { vx, vy } = velocityRef.current;
    const friction = 0.92;
    const elementWidth = orb.offsetWidth || 60;
    const elementHeight = orb.offsetHeight || 60;
    const padding = 12;

    const step = () => {
      if (isDraggingRef.current) return;

      vx *= friction;
      vy *= friction;

      if (Math.abs(vx) < 0.05 && Math.abs(vy) < 0.05) {
        if (animFrameRef.current) {
          cancelAnimationFrame(animFrameRef.current);
          animFrameRef.current = null;
        }
        return;
      }

      let nextX = posRef.current.x + vx;
      let nextY = posRef.current.y + vy;

      const minX = padding;
      const maxX = window.innerWidth - elementWidth - padding;
      const minY = padding;
      const maxY = window.innerHeight - elementHeight - padding;

      if (nextX <= minX || nextX >= maxX) {
        vx = 0;
        nextX = Math.max(minX, Math.min(nextX, maxX));
      }
      if (nextY <= minY || nextY >= maxY) {
        vy = 0;
        nextY = Math.max(minY, Math.min(nextY, maxY));
      }

      posRef.current = { x: nextX, y: nextY };
      orb.style.left = `${nextX}px`;
      orb.style.top = `${nextY}px`;

      animFrameRef.current = requestAnimationFrame(step);
    };

    animFrameRef.current = requestAnimationFrame(step);
  };

  const handlePointerUp = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    isDraggingRef.current = false;
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {}

    startInertia();
  }, []);

  const handleClick = useCallback(() => {
    if (!hasMovedRef.current) {
      setIsOpen(true);
    }
  }, []);

  useEffect(() => {
    const handleStrategiesUpdated = (e: CustomEvent) => {
      const updated = e.detail?.strategies || e.detail?.updatedStrategies;
      if (!Array.isArray(updated) || updated.length === 0) return;

      setStrategies(updated);

      if (isOpenRef.current && !isScanningPhaseRef.current && !isSignalLocked) {
        const activeFilter = selectedMarketFilterRef.current;
        const scopedStrategies =
          activeFilter === 'ALL'
            ? updated
            : updated.filter(
                (s: Strategy) => s.market === activeFilter || s.symbol === activeFilter
              );

        if (scopedStrategies.length === 0) return;

        const sorted = [...scopedStrategies].sort((a, b) => b.confidence - a.confidence);
        const topStrat = sorted[0];
        const isHighConviction =
          topStrat && topStrat.confidence >= 78 && topStrat.confidence <= 96;

        if (isHighConviction) {
          sweetSpotStreakRef.current += 1;
          if (sweetSpotStreakRef.current >= 2) {
            const marketLabel = topStrat.market ? ` (${topStrat.market})` : '';
            setSignalBannerText(
              `🎯 HIGH MOMENTUM: ${topStrat.name}${marketLabel} at ${topStrat.confidence}%! Ready to Load & Run.`
            );
            setIsSweetSpot(true);
          }
        } else {
          sweetSpotStreakRef.current = 0;
          const scopeLabel =
            activeFilter === 'ALL'
              ? `Multi-Volatility Alpha Scan Active${topStrat?.market ? ` | Leader: ${topStrat.market}` : ''}`
              : `${activeFilter} Dedicated Scan Active`;
          setSignalBannerText(`✅ ${scopeLabel}`);
          setIsSweetSpot(false);
        }
      }
    };

    const handleSignalLock = (e: CustomEvent) => {
      if (isOpenRef.current && !isScanningPhaseRef.current) {
        const lockedMarket = e.detail?.market || e.detail?.symbol;
        const activeFilter = selectedMarketFilterRef.current;
        if (activeFilter !== 'ALL' && lockedMarket && lockedMarket !== activeFilter) {
          return;
        }
        setSignalBannerText(e.detail?.message || '🎯 HIGH CONFIDENCE LOCKED: Ready to Execute');
        setIsSignalLocked(true);
        setIsSweetSpot(false);
      }
    };

    window.addEventListener('ai-tick-received' as any, handleStrategiesUpdated as EventListener);
    window.addEventListener('deriv_scanner_updated' as any, handleStrategiesUpdated as EventListener);
    window.addEventListener('ai-strategies-updated' as any, handleStrategiesUpdated as EventListener);
    window.addEventListener('ai-signal-locked', handleSignalLock as EventListener);

    return () => {
      window.removeEventListener('ai-tick-received' as any, handleStrategiesUpdated as EventListener);
      window.removeEventListener('deriv_scanner_updated' as any, handleStrategiesUpdated as EventListener);
      window.removeEventListener('ai-strategies-updated' as any, handleStrategiesUpdated as EventListener);
      window.removeEventListener('ai-signal-locked', handleSignalLock as EventListener);
    };
  }, [isSignalLocked]);

  useEffect(() => {
    if (isOpen) {
      setIsSignalLocked(false);
      setIsSweetSpot(false);
      setIsScanningPhase(true);
      setIsListHovered(false);
      sweetSpotStreakRef.current = 0;
      frozenOrderRef.current = [];
      const activeFilter = selectedMarketFilterRef.current;
      setSignalBannerText(
        activeFilter === 'ALL'
          ? '🔍 Calibrating Multi-Volatility Alpha Ticks...'
          : `🔍 Calibrating ${activeFilter} Alpha Ticks...`
      );

      const timer = setTimeout(() => {
        setIsScanningPhase(false);
        setSignalBannerText(
          selectedMarketFilterRef.current === 'ALL'
            ? '✅ Multi-Volatility Alpha Scan Active'
            : `✅ ${selectedMarketFilterRef.current} Dedicated Scan Active`
        );
      }, 1500);

      return () => clearTimeout(timer);
    }
  }, [isOpen]);

  // Static, predetermined order for all 10 volatility selector pills so they never shift
  const availableMarkets = [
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

  const filteredStrategies =
    selectedMarketFilter === 'ALL'
      ? strategies
      : strategies.filter(
          s => s.market === selectedMarketFilter || s.symbol === selectedMarketFilter
        );

  // Keep order steady when user hovers over cards or when a signal is locked
  const getStrategyKey = (s: Strategy, fallbackIdx = 0) =>
    s.id || `${s.name}-${s.market}-${fallbackIdx}`;

  const sortedStrategies = (() => {
    const naturallySorted = [...filteredStrategies].sort((a, b) => b.confidence - a.confidence);
    const shouldFreezeOrder = (isListHovered || isSignalLocked) && frozenOrderRef.current.length > 0;

    if (!shouldFreezeOrder) {
      frozenOrderRef.current = naturallySorted.map((s, i) => getStrategyKey(s, i));
      return naturallySorted;
    }

    const orderMap = new Map(frozenOrderRef.current.map((id, index) => [id, index]));
    return [...filteredStrategies].sort((a, b) => {
      const idxA = orderMap.get(getStrategyKey(a)) ?? Number.MAX_SAFE_INTEGER;
      const idxB = orderMap.get(getStrategyKey(b)) ?? Number.MAX_SAFE_INTEGER;
      return idxA - idxB;
    });
  })();

  const handleRunBot = (strat: Strategy) => {
    if (runsCountRef.current >= MAX_RUNS) {
      setSignalBannerText(`🛑 AI Scanner Max Runs (${MAX_RUNS}) reached — Reopen scanner for a new session.`);
      return;
    }

    if (winStreakRef.current >= MAX_WIN_STREAK) {
      setSignalBannerText(`🛑 AI Scanner Max Winning Streak (${MAX_WIN_STREAK}) reached.`);
      return;
    }

    isAiScannerSessionRef.current = true;
    runsCountRef.current += 1;

    const parsedStake = parseFloat(customStake);
    const parsedStopLoss = parseFloat(customStopLoss);
    const parsedTakeProfit = parseFloat(customTakeProfit);

    const finalStake =
      Number.isFinite(parsedStake) && parsedStake >= 0.35
        ? parsedStake
        : DEFAULT_STAKE;
    const finalStopLoss =
      Number.isFinite(parsedStopLoss) && parsedStopLoss > 0
        ? parsedStopLoss
        : DEFAULT_STOP_LOSS;
    const finalTakeProfit =
      Number.isFinite(parsedTakeProfit) && parsedTakeProfit > 0
        ? parsedTakeProfit
        : DEFAULT_TAKE_PROFIT;

    ScannerBridge.loadStrategyToWorkspace(strat, {
      symbol: strat.symbol || strat.market,
      contractType: strat.contractType || strat.direction,
      duration: DEFAULT_TICKS,
      maxRuns: MAX_RUNS,
      maxWinStreak: MAX_WIN_STREAK,
      stake: finalStake,
      maxStake: strat.recommendedMaxStake ?? 5.0,
      stopLoss: finalStopLoss,
      takeProfit: finalTakeProfit,
    });
    setIsOpen(false);

    // Poll until Blockly finishes loading & Run button is ready, then trigger immediately
    let attempts = 0;
    const maxAttempts = 20; // up to ~4 seconds max

    const triggerRunWhenReady = () => {
      attempts += 1;
      const rootStore = (window as any).derivBotAppStore;
      const isAlreadyRunning = Boolean(
        rootStore?.run_panel?.is_running ||
        document.getElementById('db-animation__stop-button')
      );
      if (isAlreadyRunning) return;

      const isBlocklyBusy = Boolean(rootStore?.blockly_store?.is_loading);
      const idBtn = document.getElementById('db-animation__run-button') as HTMLButtonElement | null;
      const isBtnReady = idBtn && !idBtn.disabled && !idBtn.classList.contains('dc-btn--disabled');

      // Wait ~1s so quickStrategy + Pass 1-3 finish mutating blocks before starting
      if (attempts >= 5 && !isBlocklyBusy) {
        if (isBtnReady) {
          idBtn.click();
          return;
        }

        if (typeof rootStore?.run_panel?.onRunButtonClick === 'function') {
          rootStore.run_panel.onRunButtonClick();
          return;
        }

        const allButtons = Array.from(document.querySelectorAll('button'));
        const targetRunBtn = allButtons.find(
          b => b.textContent?.trim() === 'Run' && !(b as HTMLButtonElement).disabled
        );
        if (targetRunBtn instanceof HTMLElement) {
          targetRunBtn.click();
          return;
        }
      }

      if (attempts < maxAttempts) {
        setTimeout(triggerRunWhenReady, 200);
      }
    };

    setTimeout(triggerRunWhenReady, 250);
  };

  return (
    <div className="floating-ai-container">
      {/* GPU-accelerated smooth animations: Gentle float with soft pulsing rings */}
      <style>{`
        @keyframes softPulseCyan {
          0% { transform: scale3d(1, 1, 1); opacity: 0.45; }
          100% { transform: scale3d(1.38, 1.38, 1); opacity: 0; }
        }
        @keyframes softPulseGreen {
          0% { transform: scale3d(1, 1, 1); opacity: 0.35; }
          100% { transform: scale3d(1.55, 1.55, 1); opacity: 0; }
        }
        @keyframes silkySlowFloat {
          0%, 100% { transform: translate3d(0, 0px, 0); }
          50% { transform: translate3d(0, -6px, 0); }
        }
      `}</style>

      {/* Physics Wrapper: Strictly handles coordinate placement with zero animation interference */}
      <div
        ref={orbRef}
        className="dancing-orb-wrapper"
        style={{
          position: 'fixed',
          touchAction: 'none',
          cursor: 'grab',
          zIndex: 9999,
          willChange: 'left, top',
          width: '60px',
          height: '60px',
          aspectRatio: '1 / 1',
          boxSizing: 'border-box',
          borderRadius: '50%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          overflow: 'visible',
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onClick={handleClick}
      >
        {/* Floating Container: Silk-smooth GPU-accelerated vertical motion */}
        <div
          style={{
            position: 'absolute',
            width: '100%',
            height: '100%',
            borderRadius: '50%',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            animation: 'silkySlowFloat 5s infinite ease-in-out',
            backfaceVisibility: 'hidden',
            WebkitBackfaceVisibility: 'hidden',
            pointerEvents: 'none',
          }}
        >
          {/* Ring 1: Soft Cyan Pulse Ring */}
          <div
            className="orb-pulse-ring orb-pulse-ring--primary"
            style={{
              position: 'absolute',
              inset: '-8px',
              borderRadius: '50%',
              border: '1.5px solid rgba(0, 242, 254, 0.45)',
              animation: 'softPulseCyan 3.4s infinite cubic-bezier(0.4, 0, 0.6, 1)',
              backfaceVisibility: 'hidden',
              pointerEvents: 'none',
              boxSizing: 'border-box',
            }}
          />

          {/* Ring 2: Soft Emerald Pulse Ring */}
          <div
            className="orb-pulse-ring orb-pulse-ring--secondary"
            style={{
              position: 'absolute',
              inset: '-16px',
              borderRadius: '50%',
              border: '1.5px solid rgba(52, 211, 153, 0.35)',
              animation: 'softPulseGreen 4.2s infinite cubic-bezier(0.4, 0, 0.6, 1) 1.1s',
              backfaceVisibility: 'hidden',
              pointerEvents: 'none',
              boxSizing: 'border-box',
            }}
          />

          {/* Core Solid Circular Orb */}
          <div
            className="dancing-orb-inner"
            style={{
              width: '100%',
              height: '100%',
              aspectRatio: '1 / 1',
              borderRadius: '50%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              boxSizing: 'border-box',
              position: 'relative',
              zIndex: 2,
              pointerEvents: 'auto',
              backfaceVisibility: 'hidden',
              WebkitBackfaceVisibility: 'hidden',
              background:
                'radial-gradient(circle at 35% 35%, #34d399 0%, #00a86b 45%, #022c22 100%)',
              boxShadow:
                'inset 0 6px 12px rgba(255, 255, 255, 0.45), inset 0 -8px 14px rgba(0, 0, 0, 0.6), 0 0 24px rgba(0, 168, 107, 0.45)',
              border: '2px solid rgba(255, 255, 255, 0.5)',
              color: '#ffffff',
              fontWeight: 800,
              fontSize: '15px',
            }}
          >
            🤖 AI
          </div>
        </div>
      </div>

      {isOpen && (
        <div
          className="ai-modal-backdrop"
          style={{
            alignItems: 'flex-start',
            paddingTop: '28px',
          }}
          onClick={() => setIsOpen(false)}
        >
          <div
            className="ai-modal-content"
            style={{
              marginTop: 0,
              overflowAnchor: 'none',
            }}
            onClick={e => e.stopPropagation()}
          >
            <div className="ai-modal-header">
              <h2>
                {selectedMarketFilter === 'ALL'
                  ? 'Multi-Volatility Alpha Engine'
                  : `${selectedMarketFilter} Alpha Engine`}
              </h2>
              <button className="close-btn" onClick={() => setIsOpen(false)}>
                ×
              </button>
            </div>

            <ScannerTickerBar selectedMarket={selectedMarketFilter} />

            {/* Fixed-height banner prevents vertical layout shift when signal text wraps */}
            <div
              id="ai-signal-banner"
              className={`signal-banner ${
                isSignalLocked ? 'locked' : isSweetSpot ? 'sweet-spot' : ''
              }`}
              style={{
                height: '46px',
                minHeight: '46px',
                maxHeight: '46px',
                display: 'flex',
                alignItems: 'center',
                overflow: 'hidden',
                boxSizing: 'border-box',
                lineHeight: 1.25,
              }}
            >
              {signalBannerText}
            </div>

            {isScanningPhase ? (
              <div className="scanner-loading-state">
                <div className="spinner-animation">🛰️</div>
                <p className="loading-title">
                  {selectedMarketFilter === 'ALL'
                    ? 'Syncing with all Volatility Index feeds...'
                    : `Syncing with ${selectedMarketFilter} feed...`}
                </p>
                <p className="loading-sub">
                  Calculating live Bullish/Bearish quant alpha across active synthetic indices.
                </p>
              </div>
            ) : (
              <>
                <p
                  className="scanner-instruction"
                  style={{ minHeight: '34px', margin: '0 0 8px 0' }}
                >
                  {selectedMarketFilter === 'ALL'
                    ? 'Live directional alpha strategies ranked across all active Volatility indices. Click to load and execute.'
                    : `Dedicated directional alpha strategies locked to ${selectedMarketFilter}. Click to load and execute.`}
                </p>

                <div className="volatility-pills-grid">
                  {['ALL', ...availableMarkets].map(mkt => {
                    const active = selectedMarketFilter === mkt;
                    const isAll = mkt === 'ALL';
                    return (
                      <button
                        key={mkt}
                        type="button"
                        onClick={() => setSelectedMarketFilter(mkt)}
                        className={`volatility-pill ${isAll ? 'all-volatilities' : ''} ${
                          active ? 'active' : ''
                        }`}
                      >
                        {isAll ? 'All Volatilities' : mkt}
                      </button>
                    );
                  })}
                </div>

                {/* Custom Stake, Stop Loss & Take Profit Controls */}
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(3, 1fr)',
                    gap: '10px',
                    margin: '10px 0 14px 0',
                    padding: '10px 12px',
                    background: '#0b0f19',
                    border: '1px solid rgba(16, 185, 129, 0.28)',
                    borderRadius: '10px',
                  }}
                >
                  <div>
                    <label
                      style={{
                        display: 'block',
                        fontSize: '10px',
                        fontWeight: 700,
                        letterSpacing: '0.6px',
                        textTransform: 'uppercase',
                        color: '#8b95a5',
                        marginBottom: '4px',
                      }}
                    >
                      Stake ($)
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      min="0.35"
                      placeholder={DEFAULT_STAKE.toFixed(2)}
                      value={customStake}
                      onChange={e => setCustomStake(e.target.value)}
                      style={{
                        width: '100%',
                        padding: '7px 9px',
                        background: '#030712',
                        border: '1px solid rgba(0, 240, 255, 0.35)',
                        borderRadius: '6px',
                        color: '#ffffff',
                        fontSize: '13px',
                        fontWeight: 700,
                        boxSizing: 'border-box',
                      }}
                    />
                  </div>

                  <div>
                    <label
                      style={{
                        display: 'block',
                        fontSize: '10px',
                        fontWeight: 700,
                        letterSpacing: '0.6px',
                        textTransform: 'uppercase',
                        color: '#8b95a5',
                        marginBottom: '4px',
                      }}
                    >
                      Stop Loss ($)
                    </label>
                    <input
                      type="number"
                      step="0.50"
                      min="0.35"
                      placeholder={DEFAULT_STOP_LOSS.toFixed(2)}
                      value={customStopLoss}
                      onChange={e => setCustomStopLoss(e.target.value)}
                      style={{
                        width: '100%',
                        padding: '7px 9px',
                        background: '#030712',
                        border: '1px solid rgba(255, 74, 98, 0.45)',
                        borderRadius: '6px',
                        color: '#ff4a62',
                        fontSize: '13px',
                        fontWeight: 700,
                        boxSizing: 'border-box',
                      }}
                    />
                  </div>

                  <div>
                    <label
                      style={{
                        display: 'block',
                        fontSize: '10px',
                        fontWeight: 700,
                        letterSpacing: '0.6px',
                        textTransform: 'uppercase',
                        color: '#8b95a5',
                        marginBottom: '4px',
                      }}
                    >
                      Take Profit ($)
                    </label>
                    <input
                      type="number"
                      step="0.50"
                      min="0.35"
                      placeholder={DEFAULT_TAKE_PROFIT.toFixed(2)}
                      value={customTakeProfit}
                      onChange={e => setCustomTakeProfit(e.target.value)}
                      style={{
                        width: '100%',
                        padding: '7px 9px',
                        background: '#030712',
                        border: '1px solid rgba(16, 185, 129, 0.45)',
                        borderRadius: '6px',
                        color: '#10b981',
                        fontSize: '13px',
                        fontWeight: 700,
                        boxSizing: 'border-box',
                      }}
                    />
                  </div>
                </div>

                <div
                  className="strategy-list"
                  onMouseEnter={() => setIsListHovered(true)}
                  onMouseLeave={() => setIsListHovered(false)}
                >
                  {sortedStrategies.map((strat, idx) => {
                    const key = getStrategyKey(strat, idx);
                    const isDominant = idx === 0;

                    return (
                      <div
                        key={key}
                        className={`strategy-card ${isDominant ? 'top-card' : ''}`}
                      >
                        {isDominant && (
                          <div className="global-winner-meta">
                            <span>⭐ DOMINANT ALPHA</span>
                            <span>CONFIDENCE {strat.confidence}%</span>
                          </div>
                        )}

                        <div className="card-main-row">
                          <span className="badge-rank">#{idx + 1}</span>
                          <div className="strategy-info">
                            <strong>{strat.name}</strong>
                            <div className="card-tags-row">
                              <span className="market-tag">{strat.market}</span>
                              {strat.direction && (
                                <span
                                  className={`direction-tag ${strat.direction.toLowerCase()}`}
                                >
                                  {strat.direction}
                                </span>
                              )}
                            </div>
                          </div>
                          <span className={isDominant ? 'badge-high' : 'badge-medium'}>
                            {isDominant ? 'ACTIVE' : 'STANDBY'}
                          </span>
                        </div>

                        <div className="card-sub-row">
                          <span>Alpha Score: {strat.score || strat.confidence}%</span>
                          <span>Confidence: {strat.confidence}%</span>
                        </div>

                        <button
                          className="run-manual-btn"
                          onClick={() => handleRunBot(strat)}
                        >
                          Load {strat.name} & Run Instantly
                        </button>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
