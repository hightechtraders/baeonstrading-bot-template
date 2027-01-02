// ==========================================
// FILE: src/Aiscanner/riskManager.ts
// ==========================================
import { AudioAlerts } from './audioAlerts';
import { ScannerBridge } from './scannerBridge';

export interface RiskManagerConfig {
  stake?: number;
  maxStake?: number;
  takeProfit?: number;
  stopLoss?: number;
  recoveryRunsTarget?: number;
  cooldownTicks?: number;
  maxConsecutiveLosses?: number;
}

export class RiskManager {
  private static monitoredStopLoss: number = 3.5;
  private static monitoredTakeProfit: number = 3.0;
  private static baseStake: number = 0.35;
  private static maxStakeCap: number = 2.0;
  private static currentStakeValue: number = 0.35;
  private static recoveryRunsTarget: number = 3;
  private static cooldownTicks: number = 3;
  private static cooldownRemaining: number = 0;
  private static maxConsecutiveLosses: number = 3;
  private static readonly MAX_MARTINGALE_STEPS: number = 3;
  private static readonly MAX_PROCESSED_CONTRACTS: number = 500;

  private static cumulativeSessionPnL: number = 0;
  private static totalCycles: number = 0;
  private static consecutiveLosses: number = 0;
  private static processedContractIds: Set<string> = new Set();
  public static liveExecutionLock: boolean = false;
  private static isInitialized: boolean = false;
  private static isAlertHookInstalled: boolean = false;
  private static boundMessageHandler: ((event: MessageEvent) => void) | null = null;

  public static configure(
    stopLoss?: number,
    takeProfit?: number,
    extraConfig?: RiskManagerConfig
  ): void {
    if (stopLoss !== undefined && Number.isFinite(Number(stopLoss))) {
      this.monitoredStopLoss = Number(stopLoss);
    }
    if (takeProfit !== undefined && Number.isFinite(Number(takeProfit))) {
      this.monitoredTakeProfit = Number(takeProfit);
    }
    if (extraConfig?.stake !== undefined && Number(extraConfig.stake) > 0) {
      this.baseStake = Number(extraConfig.stake);
    }
    if (extraConfig?.maxStake !== undefined && Number(extraConfig.maxStake) > 0) {
      this.maxStakeCap = Number(extraConfig.maxStake);
    }
    if (extraConfig?.takeProfit !== undefined && Number.isFinite(Number(extraConfig.takeProfit))) {
      this.monitoredTakeProfit = Number(extraConfig.takeProfit);
    }
    if (extraConfig?.stopLoss !== undefined && Number.isFinite(Number(extraConfig.stopLoss))) {
      this.monitoredStopLoss = Number(extraConfig.stopLoss);
    }
    if (extraConfig?.recoveryRunsTarget !== undefined && Number(extraConfig.recoveryRunsTarget) > 0) {
      this.recoveryRunsTarget = Number(extraConfig.recoveryRunsTarget);
    }
    if (extraConfig?.cooldownTicks !== undefined && Number(extraConfig.cooldownTicks) >= 0) {
      this.cooldownTicks = Number(extraConfig.cooldownTicks);
    }
    if (extraConfig?.maxConsecutiveLosses !== undefined && Number(extraConfig.maxConsecutiveLosses) > 0) {
      this.maxConsecutiveLosses = Number(extraConfig.maxConsecutiveLosses);
    }

    this.cumulativeSessionPnL = 0;
    this.totalCycles = 0;
    this.consecutiveLosses = 0;
    this.cooldownRemaining = 0;
    this.currentStakeValue = this.baseStake;
    this.processedContractIds.clear();
    this.liveExecutionLock = false;

    this.initPipeline();
  }

  public static loadWorkspaceConfig(config: RiskManagerConfig): void {
    this.configure(config.stopLoss, config.takeProfit, config);
  }

  public static onTick(): void {
    if (this.cooldownRemaining > 0) {
      this.cooldownRemaining = Math.max(0, this.cooldownRemaining - 1);
    }
  }

  public static getNextStake(): number {
    const cappedStake = Math.min(this.currentStakeValue, this.maxStakeCap);
    return Number(Math.max(0.35, cappedStake).toFixed(2));
  }

  public static getState() {
    return {
      isHalted: this.liveExecutionLock,
      cooldownRemaining: this.cooldownRemaining,
      consecutiveLosses: this.consecutiveLosses,
      currentStake: this.getNextStake(),
      recoveryRunsTarget: this.recoveryRunsTarget,
      cooldownTicks: this.cooldownTicks,
      maxConsecutiveLosses: this.maxConsecutiveLosses,
      cumulativeSessionPnL: Number(this.cumulativeSessionPnL.toFixed(2)),
      totalCycles: this.totalCycles,
      takeProfit: this.monitoredTakeProfit,
      stopLoss: this.monitoredStopLoss,
    };
  }

  public static initPipeline(): void {
    this.suppressNativeAlerts();

    if (this.isInitialized) {
      return;
    }
    this.isInitialized = true;

    if (!this.boundMessageHandler) {
      this.boundMessageHandler = (event: MessageEvent) => {
        if (typeof event.data !== 'string') return;
        try {
          const incomingFrame = JSON.parse(event.data);

          if (incomingFrame.msg_type === 'tick' && incomingFrame.tick) {
            this.onTick();
          }

          if (incomingFrame.msg_type === 'proposal_open_contract') {
            const contract = incomingFrame.proposal_open_contract;
            const isSettled = Boolean(
              contract && (contract.is_expired || contract.is_sold || contract.status !== 'open')
            );
            if (isSettled) {
              this.handleSettlement(contract);
            }
          }
        } catch (_e) {}
      };

      const originalSend = window.WebSocket.prototype.send;
      window.WebSocket.prototype.send = function (...args) {
        if (!((this as any).__tredaHooked)) {
          (this as any).__tredaHooked = true;
          this.addEventListener('message', RiskManager.boundMessageHandler!);
        }
        return originalSend.apply(this, args);
      };
    }
  }

  private static suppressNativeAlerts(): void {
    if (typeof window === 'undefined' || this.isAlertHookInstalled) return;
    this.isAlertHookInstalled = true;

    const originalAlert = window.alert.bind(window);
    window.alert = function (message?: any) {
      const msgStr = String(message || '').toLowerCase();
      if (
        msgStr.includes('profit threshold') ||
        msgStr.includes('drawdown') ||
        msgStr.includes('circuit breaker')
      ) {
        console.log('[RiskManager] Suppressed native browser alert:', message);
        return;
      }
      return originalAlert(message);
    };
  }

  private static recordProcessedContract(contractId: string): void {
    if (!contractId) return;
    if (this.processedContractIds.size >= this.MAX_PROCESSED_CONTRACTS) {
      const oldest = this.processedContractIds.values().next().value;
      if (oldest !== undefined) {
        this.processedContractIds.delete(oldest);
      }
    }
    this.processedContractIds.add(contractId);
  }

  private static handleSettlement(contractNode: any): void {
    if (this.liveExecutionLock) return;

    const contractId = String(contractNode.contract_id || '');
    if (contractId && this.processedContractIds.has(contractId)) {
      return;
    }
    this.recordProcessedContract(contractId);

    const rawProfit = Number(contractNode.profit);
    const profit = Number.isFinite(rawProfit) ? rawProfit : 0;
    const isWin = profit > 0;

    ScannerBridge.recordTradeOutcome(isWin);

    const lossCap = Math.min(this.maxConsecutiveLosses, this.MAX_MARTINGALE_STEPS);

    if (isWin) {
      this.consecutiveLosses = 0;
      this.cooldownRemaining = 0;
      this.currentStakeValue = this.baseStake;
    } else {
      this.consecutiveLosses += 1;
      this.cooldownRemaining = this.cooldownTicks;

      if (this.consecutiveLosses >= lossCap) {
        console.warn(
          `[RiskManager] Max consecutive loss / recovery step (${lossCap}) reached! Forcing stake reset.`
        );
        this.currentStakeValue = this.baseStake;
        const globalWin = window as any;
        if (
          globalWin.derivBotAppStore &&
          typeof globalWin.derivBotAppStore.resetMultiplier === 'function'
        ) {
          globalWin.derivBotAppStore.resetMultiplier();
        }
      } else {
        const nextCandidate = this.currentStakeValue * 1.5;
        this.currentStakeValue = Math.min(nextCandidate, this.maxStakeCap);
      }
    }

    // Track authoritative session P&L from settled contracts rather than DOM scraping
    this.cumulativeSessionPnL = Number((this.cumulativeSessionPnL + profit).toFixed(4));
    this.totalCycles += 1;

    console.log(
      `[RiskManager] Cycle ${this.totalCycles} Settled (ID: ${contractId}): $${profit.toFixed(2)} | Session PnL: $${this.cumulativeSessionPnL.toFixed(2)} | Streak Losses: ${this.consecutiveLosses} | Cooldown: ${this.cooldownRemaining} | Next Stake: $${this.getNextStake().toFixed(2)}`
    );

    if (this.monitoredTakeProfit > 0 && this.cumulativeSessionPnL >= this.monitoredTakeProfit) {
      AudioAlerts.showModal('PROFIT', this.cumulativeSessionPnL, this.monitoredTakeProfit, this.totalCycles, {
        reason: 'TARGET_PROFIT',
      });
      this.haltOperations();
    } else if (
      this.monitoredStopLoss > 0 &&
      this.cumulativeSessionPnL <= -Math.abs(this.monitoredStopLoss)
    ) {
      AudioAlerts.showModal('LOSS', this.cumulativeSessionPnL, this.monitoredStopLoss, this.totalCycles, {
        reason: 'STOP_LOSS',
      });
      this.haltOperations();
    }
  }

  private static haltOperations(): void {
    this.liveExecutionLock = true;
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('EDASCORE_SYSTEM_RUN_TERMINATED', 'true');
    }

    const globalWin = window as any;
    const botStore = globalWin.derivBotAppStore || globalWin.DBotStore;
    if (botStore) {
      try {
        if (typeof botStore.stopBot === 'function') botStore.stopBot();
        if (botStore.running_state && typeof botStore.running_state.stop === 'function') {
          botStore.running_state.stop();
        }
      } catch (_e) {}
    }

    const coreApp = globalWin.derivRunner || globalWin.DBot || globalWin.Blockly?.derivWorkspace;
    if (coreApp && typeof coreApp.stopBot === 'function') {
      try {
        coreApp.stopBot();
      } catch (_e) {}
    }

    const stopButtons = document.querySelectorAll(
      'button[class*="stop"], .cq-btn--red, button.run-btn--stop, .dbot-toolbar__stop-button, [data-testid="stop-button"]'
    );
    stopButtons.forEach(btn => (btn as HTMLElement).click());

    const allButtons = document.querySelectorAll('button');
    allButtons.forEach(btn => {
      const text = (btn.textContent || '').trim().toLowerCase();
      if (text === 'stop' || text.includes('stop bot')) {
        (btn as HTMLElement).click();
      }
    });
  }
}

export const unifiedRiskManager = {
  loadWorkspaceConfig: (config: RiskManagerConfig) => RiskManager.loadWorkspaceConfig(config),
  onTick: () => RiskManager.onTick(),
  getNextStake: () => RiskManager.getNextStake(),
  getState: () => RiskManager.getState(),
};

if (typeof window !== 'undefined') {
  (window as any).RiskManager = RiskManager;
  (window as any).unifiedRiskManager = unifiedRiskManager;
}
