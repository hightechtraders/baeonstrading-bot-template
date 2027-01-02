// src/Aiscanner/audioAlerts.ts

export type BreakerTriggerReason =
  | 'TARGET_PROFIT'
  | 'POST_RECOVERY_LOCK'
  | 'STOP_LOSS';

export interface BreakerModalOptions {
  reason?: BreakerTriggerReason;
  triggerLabel?: string;
  postRecoveryFloor?: number;
  reachedLockFloor?: boolean;
  /** Bypass the cooldown guard (e.g., manual test trigger) */
  force?: boolean;
}

export class AudioAlerts {
  private static audioContext: AudioContext | null = null;
  private static lastChimeAt: number = 0;
  private static lastChimeStyle: string = '';
  private static readonly CHIME_COOLDOWN_MS: number = 220;

  private static lastModalSignature: string = '';
  private static lastModalShownAt: number = 0;
  private static readonly MODAL_COOLDOWN_MS: number = 1500;

  private static getAudioContext(): AudioContext | null {
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;

      if (!this.audioContext || this.audioContext.state === 'closed') {
        this.audioContext = new AudioCtx();
      }

      if (this.audioContext.state === 'suspended') {
        void this.audioContext.resume();
      }

      return this.audioContext;
    } catch {
      return null;
    }
  }

  public static resetModalGuard(): void {
    this.lastModalSignature = '';
    this.lastModalShownAt = 0;
  }

  public static playChime(style: 'SUCCESS_RISE' | 'ALERT_ECHO' | 'STRONG_SIGNAL_LOCK'): void {
    try {
      const nowMs = Date.now();
      if (this.lastChimeStyle === style && nowMs - this.lastChimeAt < this.CHIME_COOLDOWN_MS) {
        return;
      }
      this.lastChimeAt = nowMs;
      this.lastChimeStyle = style;

      const ctx = this.getAudioContext();
      if (!ctx) return;

      const osc = ctx.createOscillator();
      const gainNode = ctx.createGain();

      osc.connect(gainNode);
      gainNode.connect(ctx.destination);
      const now = ctx.currentTime;

      if (style === 'SUCCESS_RISE') {
        osc.type = 'sine';
        osc.frequency.setValueAtTime(587.33, now);
        osc.frequency.exponentialRampToValueAtTime(1174.66, now + 0.15);
        gainNode.gain.setValueAtTime(0.25, now);
        gainNode.gain.linearRampToValueAtTime(0.001, now + 0.55);
        osc.start(now);
        osc.stop(now + 0.55);
      } else if (style === 'STRONG_SIGNAL_LOCK') {
        // Distinct upbeat chime for 3-tick high-confidence signal lock
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(523.25, now); // C5
        osc.frequency.setValueAtTime(659.25, now + 0.1); // E5
        osc.frequency.setValueAtTime(783.99, now + 0.2); // G5
        gainNode.gain.setValueAtTime(0.3, now);
        gainNode.gain.linearRampToValueAtTime(0.001, now + 0.45);
        osc.start(now);
        osc.stop(now + 0.45);
      } else {
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(220.0, now);
        gainNode.gain.setValueAtTime(0.35, now);
        gainNode.gain.linearRampToValueAtTime(0.001, now + 0.45);
        osc.start(now);
        osc.stop(now + 0.45);
      }
    } catch {
      // Ignore audio errors when autoplay or hardware is unavailable
    }
  }

  public static showModal(
    type: 'PROFIT' | 'LOSS',
    balance: number,
    limit: number,
    activeRunsCount: number | string,
    options?: BreakerModalOptions
  ): void {
    const isProfit = type === 'PROFIT';
    const inferredPostRecovery =
      isProfit && !options?.reason && balance > 0 && limit > 0 && balance + 0.005 < limit;

    const resolvedReason: BreakerTriggerReason = !isProfit
      ? 'STOP_LOSS'
      : options?.reason ?? (inferredPostRecovery ? 'POST_RECOVERY_LOCK' : 'TARGET_PROFIT');

    const signature = `${type}:${resolvedReason}:${String(activeRunsCount)}:${balance.toFixed(2)}`;
    const nowMs = Date.now();

    if (!options?.force) {
      const existingModal = document.getElementById('traderscore-circuit-breaker-modal');
      const isDismissing = existingModal?.getAttribute('data-dismissing') === 'true';

      if (
        (existingModal && !isDismissing && existingModal.getAttribute('data-signature') === signature) ||
        (this.lastModalSignature === signature && nowMs - this.lastModalShownAt < this.MODAL_COOLDOWN_MS)
      ) {
        return;
      }
    }

    this.lastModalSignature = signature;
    this.lastModalShownAt = nowMs;

    const existingModal = document.getElementById('traderscore-circuit-breaker-modal');
    if (existingModal) existingModal.remove();

    const isPostRecovery = resolvedReason === 'POST_RECOVERY_LOCK';
    const dynamicFloor = options?.postRecoveryFloor;
    const isAtOrAboveFloor =
      options?.reachedLockFloor !== undefined
        ? options.reachedLockFloor
        : dynamicFloor !== undefined
          ? balance + 1e-6 >= dynamicFloor
          : true;

    const primaryColor = isProfit ? '#2ed479' : '#ff4a62';
    const accentBadgeColor = isPostRecovery ? '#00f0ff' : primaryColor;
    const glowColor = isProfit ? 'rgba(46, 212, 121, 0.2)' : 'rgba(255, 74, 98, 0.2)';

    const titleText = !isProfit
      ? 'Drawdown Breached'
      : isPostRecovery
        ? 'Post-Recovery Circuit Breaker'
        : 'Target Profit Breach';

    const subtitleText = !isProfit
      ? `Max drawdown limit (-$${Math.abs(limit).toFixed(2)}) reached — trading halted.`
      : isPostRecovery
        ? dynamicFloor !== undefined
          ? isAtOrAboveFloor
            ? `Stopped after recovery (+$${balance.toFixed(2)} at or above $${dynamicFloor.toFixed(2)} floor) before $${limit.toFixed(2)} target.`
            : `Stopped after recovery (+$${balance.toFixed(2)}, below $${dynamicFloor.toFixed(2)} floor) before $${limit.toFixed(2)} target.`
          : `Profit locked after recovery (+$${balance.toFixed(2)}) before $${limit.toFixed(2)} target.`
        : `Session take-profit target ($${limit.toFixed(2)}) reached.`;

    const triggerDisplay =
      options?.triggerLabel ??
      (isPostRecovery
        ? dynamicFloor !== undefined
          ? `Post-Recovery Floor $${dynamicFloor.toFixed(2)} (Cap $${limit.toFixed(2)})`
          : `Post-Recovery Lock (Cap $${limit.toFixed(2)})`
        : `$${limit.toFixed(2)}`);

    this.playChime(isProfit ? 'SUCCESS_RISE' : 'ALERT_ECHO');

    const backdrop = document.createElement('div');
    backdrop.id = 'traderscore-circuit-breaker-modal';
    backdrop.setAttribute('data-signature', signature);
    backdrop.setAttribute('data-dismissing', 'false');
    Object.assign(backdrop.style, {
      position: 'fixed',
      top: '0',
      left: '0',
      width: '100vw',
      height: '100vh',
      backgroundColor: 'rgba(5, 7, 13, 0.85)',
      backdropFilter: 'blur(6px)',
      zIndex: '100000',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      padding: '20px',
      boxSizing: 'border-box',
      opacity: '0',
      transition: 'opacity 0.25s ease',
    });

    const card = document.createElement('div');
    Object.assign(card.style, {
      background: '#0e111a',
      border: `1px solid ${primaryColor}`,
      borderRadius: '14px',
      width: '100%',
      maxWidth: '340px',
      padding: '24px 20px',
      boxSizing: 'border-box',
      textAlign: 'center',
      boxShadow: `0 10px 40px ${glowColor}`,
      transform: 'scale(0.9)',
      transition: 'transform 0.25s cubic-bezier(0.4, 0, 0.2, 1)',
      fontFamily: '-apple-system, sans-serif',
    });

    const modeBadgeHtml = isPostRecovery
      ? `<div style="display: inline-block; margin-bottom: 10px; padding: 3px 8px; border-radius: 999px; font-size: 10px; font-weight: 700; letter-spacing: 0.6px; text-transform: uppercase; color: ${accentBadgeColor}; background: rgba(0, 240, 255, 0.1); border: 1px solid rgba(0, 240, 255, 0.35);">
           Post-Recovery Profit Lock
         </div>`
      : '';

    card.innerHTML = `
      <div style="color: #6c718c; font-size: 10px; font-weight: bold; letter-spacing: 1px; text-transform: uppercase; margin-bottom: 6px;">
        🌐 traderscore.pro says:
      </div>
      <div style="font-size: 32px; margin-bottom: 10px;">${isProfit ? '🛡️' : '🛑'}</div>
      ${modeBadgeHtml}
      <h2 style="color: #ffffff; font-size: 18px; font-weight: 800; margin: 0 0 4px 0; text-transform: uppercase;">
        ${titleText}
      </h2>
      <p style="color: #6c718c; font-size: 11px; margin: 0 0 20px 0;">${subtitleText}</p>
      <div style="background: #141824; border: 1px solid #1e2335; border-radius: 8px; padding: 12px; margin-bottom: 20px; display: flex; flex-direction: column; gap: 8px;">
        <div style="display: flex; justify-content: space-between; align-items: baseline; gap: 10px; font-size: 12px;">
          <span style="color: #6c718c; white-space: nowrap; flex-shrink: 0;">Session Balance:</span>
          <span style="font-weight: bold; color: ${primaryColor}; text-align: right;">${isProfit ? '+' : '-'}$${Math.abs(balance).toFixed(2)}</span>
        </div>
        <div style="display: flex; justify-content: space-between; align-items: baseline; gap: 10px; font-size: 12px;">
          <span style="color: #6c718c; white-space: nowrap; flex-shrink: 0;">Stop Reason:</span>
          <span style="font-weight: bold; color: #ffffff; text-align: right;">${triggerDisplay}</span>
        </div>
        <div style="display: flex; justify-content: space-between; align-items: baseline; gap: 10px; font-size: 12px;">
          <span style="color: #6c718c; white-space: nowrap; flex-shrink: 0;">Total Cycle Runs:</span>
          <span style="font-weight: bold; color: #f5a623; text-align: right;">${activeRunsCount} Cycles</span>
        </div>
      </div>
      <button id="close-breaker-modal-btn" style="width: 100%; background: #1c2035; border: 1px solid #2d3450; color: #ffffff; padding: 12px; font-size: 12px; font-weight: bold; border-radius: 6px; cursor: pointer;">
        ACKNOWLEDGE & DISMISS
      </button>
    `;

    backdrop.appendChild(card);
    document.body.appendChild(backdrop);
    setTimeout(() => {
      backdrop.style.opacity = '1';
      card.style.transform = 'scale(1)';
    }, 10);

    const dismissModal = () => {
      backdrop.setAttribute('data-dismissing', 'true');
      backdrop.style.opacity = '0';
      card.style.transform = 'scale(0.9)';
      setTimeout(() => {
        backdrop.remove();
      }, 250);
    };

    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) dismissModal();
    });
    card.querySelector('#close-breaker-modal-btn')?.addEventListener('click', dismissModal);
  }
}
