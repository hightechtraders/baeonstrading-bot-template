// ==========================================
// FILE: src/Aiscanner/scannerBridge.ts
// ==========================================
import { RiskManager } from './riskManager';
import { ScannerLogic, DerivTickResponse } from './scannerLogic';

export interface AIScannerPayload {
  stake: number;
  maxStake?: number;
  duration: number;
  symbol: string;
  tradeType?: string;
  durationUnit?: string;
  stopLoss?: number;
  takeProfit?: number;
  recoveryStep?: number;
}

export class ScannerBridge {
  private static isScannerActive: boolean = false;
  private static scannerLogicInstance = new ScannerLogic();

  static {
    if (typeof window !== 'undefined') {
      const navEntries = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
      const isFreshPageLoad = navEntries.length > 0 && navEntries[0].type === 'navigate';

      if (isFreshPageLoad) {
        ScannerBridge.isScannerActive = false;
        try {
          sessionStorage.removeItem('AI_SCANNER_SESSION_ACTIVE');
        } catch (e) {}
      } else {
        const sessionStarted = sessionStorage.getItem('AI_SCANNER_SESSION_ACTIVE');
        ScannerBridge.isScannerActive = !!sessionStarted;
      }
    }
  }

  private static translateSymbol(rawSymbol: string): string {
    if (!rawSymbol || typeof rawSymbol !== 'string') return 'R_10';
    return rawSymbol;
  }

  public static recordTradeOutcome(isWin: boolean) {
    ScannerBridge.scannerLogicInstance.recordTradeOutcome(isWin);
  }

  public static pushTick(assetName: string, quote: number, strategies?: any[]) {
    if (!assetName) return;

    const tickPayload: DerivTickResponse = {
      msg_type: 'tick',
      tick: {
        symbol: assetName,
        quote: quote,
        epoch: Date.now(),
        id: Math.random().toString(),
      },
    };

    const updatedStrategies = ScannerBridge.scannerLogicInstance.handleIncomingMessage(tickPayload);

    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('ai-tick-received', {
          detail: { assetName, quote, strategies: updatedStrategies },
        })
      );
      window.dispatchEvent(
        new CustomEvent('deriv_scanner_updated', {
          detail: { assetName, quote, strategies: updatedStrategies },
        })
      );
      window.dispatchEvent(
        new CustomEvent('ai-strategies-updated', {
          detail: { strategies: updatedStrategies },
        })
      );
    }
  }

  public static loadXmlToWorkspace(xmlString: string, selectedSymbol?: string): boolean {
    if (!xmlString || typeof window === 'undefined') return false;

    const Blockly = (window as any).Blockly;
    const workspace = Blockly?.derivWorkspace || Blockly?.mainWorkspace;

    if (!workspace || !Blockly?.Xml) {
      console.warn('[ScannerBridge] Blockly workspace not ready.');
      return false;
    }

    try {
      const strictSymbol = selectedSymbol ? ScannerBridge.translateSymbol(selectedSymbol) : null;
      const xmlDom = Blockly.Xml.textToDom(xmlString);

      if (strictSymbol) {
        const fields = xmlDom.getElementsByTagName('field');
        for (let i = 0; i < fields.length; i++) {
          if (fields[i].getAttribute('name') === 'SYMBOL_LIST') {
            fields[i].textContent = strictSymbol;
          }
        }
      }

      if (typeof Blockly.Xml.clearWorkspaceAndLoadFromXml === 'function') {
        Blockly.Xml.clearWorkspaceAndLoadFromXml(xmlDom, workspace);
      } else {
        workspace.clear();
        Blockly.Xml.domToWorkspace(xmlDom, workspace);
      }

      workspace.cleanUp?.();
      workspace.render?.();
      return true;
    } catch (error) {
      console.error('[ScannerBridge] Failed to load XML strategy to workspace:', error);
      return false;
    }
  }

  public static loadStrategyToWorkspace(strategy: any, options?: any) {
    ScannerBridge.isScannerActive = true;
    if (typeof window !== 'undefined') {
      sessionStorage.setItem('AI_SCANNER_SESSION_ACTIVE', 'true');
    }

    const rawMarket = options?.symbol || strategy?.market || strategy?.symbol || 'R_10';
    const strictDerivSymbol = ScannerBridge.translateSymbol(rawMarket);
    const strategyDirection =
      options?.contractType || strategy?.contractType || strategy?.direction || strategy?.tradeType || 'rise';

    const payload: AIScannerPayload = {
      symbol: strictDerivSymbol,
      stake: options?.stake ?? strategy?.recommendedStake ?? strategy?.stake ?? 1.0,
      maxStake: options?.maxStake ?? strategy?.recommendedMaxStake ?? strategy?.maxStake ?? 5.0,
      duration: options?.duration || strategy?.duration || 5,
      tradeType: strategyDirection,
      durationUnit: options?.durationUnit || 't',
      stopLoss: options?.stopLoss ?? strategy?.recommendedStopLoss ?? strategy?.stopLoss ?? 5.0,
      takeProfit: options?.takeProfit ?? strategy?.recommendedTakeProfit ?? strategy?.takeProfit ?? 3.5,
      recoveryStep: options?.recoveryStep || strategy?.recoveryStep || 3,
    };

    RiskManager.configure(payload.stopLoss, payload.takeProfit);

    const rootStore = (window as any).derivBotAppStore;
    const rawTradeType = (payload.tradeType || 'rise').toLowerCase();
    const isFall = rawTradeType.includes('down') || rawTradeType.includes('put') || rawTradeType.includes('fall');

    const storeContractType = isFall ? 'PUT' : 'CALL';
    const storeType = isFall ? 'fall' : 'rise';

    const martingaleMultiplier = 1.4;
    const recoveryStep = payload.recoveryStep;

    const applyBlockMutations = () => {
      try {
        const Blockly = (window as any).Blockly;
        const workspace = Blockly?.mainWorkspace || Blockly?.derivWorkspace;

        if (workspace && typeof workspace.getAllBlocks === 'function') {
          const blocks = workspace.getAllBlocks(false);
          if (Array.isArray(blocks)) {
            let updated = false;

            // Pass 1: Update Market, Duration, and Trade Definition Contract Type (TYPE_LIST) first
            // so Deriv's dynamic dropdown generators populate valid options for the purchase block.
            blocks.forEach((block: any) => {
              if (!block) return;

              // 1. Force symbol field update
              if (typeof block.getField === 'function') {
                const symbolField = block.getField('SYMBOL_LIST');
                if (symbolField && symbolField.getValue() !== strictDerivSymbol) {
                  if (symbolField.menuGenerator_ && Array.isArray(symbolField.menuGenerator_)) {
                    const exists = symbolField.menuGenerator_.some(
                      (opt: any) => opt[1] === strictDerivSymbol || opt[0] === strictDerivSymbol
                    );
                    if (!exists) {
                      symbolField.menuGenerator_.push([strictDerivSymbol, strictDerivSymbol]);
                    }
                  }
                  symbolField.setValue(strictDerivSymbol);
                  updated = true;
                }
              }

              // 2. Force duration and duration unit updates on trade definition blocks
              if (
                block.type === 'trade_definition' ||
                block.type === 'trade_definition_duration' ||
                block.type?.includes('duration')
              ) {
                const durationFields = ['DURATION', 'BARRIEROFFSET', 'DURATION_VALUE'];
                durationFields.forEach(fieldName => {
                  const field = block.getField(fieldName);
                  if (field && typeof field.setValue === 'function') {
                    if (Number(field.getValue()) !== Number(payload.duration)) {
                      field.setValue(String(payload.duration));
                      updated = true;
                    }
                  }
                });

                const unitFieldNames = ['DURATION_UNITS_LIST', 'DURATION_UNIT'];
                unitFieldNames.forEach(unitName => {
                  const unitField = block.getField(unitName);
                  if (unitField && typeof unitField.setValue === 'function') {
                    if (unitField.getValue() !== payload.durationUnit) {
                      unitField.setValue(payload.durationUnit);
                      updated = true;
                    }
                  }
                });
              }

              // 3. Force Trade Parameters -> Contract Type (TYPE_LIST) from 'both' to 'CALL' or 'PUT'
              if (block.type === 'trade_definition_contracttype') {
                const typeField = block.getField('TYPE_LIST');
                if (typeField && typeof typeField.setValue === 'function') {
                  const options = typeof typeField.getOptions === 'function' ? typeField.getOptions() : [];
                  const targetMatch = options.find((opt: any) => {
                    const label = String(opt[0] || '').toLowerCase();
                    const val = String(opt[1] || '').toLowerCase();
                    if (isFall) {
                      return label.includes('fall') || label.includes('put') || val === 'put' || val === 'fall';
                    }
                    return label.includes('rise') || label.includes('call') || val === 'call' || val === 'rise';
                  });

                  const desiredType = targetMatch ? targetMatch[1] : storeContractType;
                  if (typeField.getValue() !== desiredType) {
                    typeField.setValue(desiredType);
                    updated = true;
                  }
                }
              }
            });

            // Pass 2: Force Purchase block (PURCHASE_LIST) to match Rise ('CALL') or Fall ('PUT')
            blocks.forEach((block: any) => {
              if (!block) return;

              if (
                block.type === 'purchase' ||
                block.type?.includes('purchase') ||
                block.type === 'trade_definition_purchase'
              ) {
                const fieldNames = ['PURCHASE_LIST', 'PURCHASE_TYPE', 'PURCHASE_CONDITIONS_LIST', 'CONTRACT_TYPE'];
                fieldNames.forEach(name => {
                  const field = block.getField(name);
                  if (field && typeof field.setValue === 'function') {
                    const options = typeof field.getOptions === 'function' ? field.getOptions() : [];

                    const targetMatch = options.find((opt: any) => {
                      const label = String(opt[0] || '').toLowerCase();
                      const val = String(opt[1] || '').toLowerCase();
                      if (isFall) {
                        return (
                          label.includes('fall') ||
                          label.includes('put') ||
                          label.includes('lower') ||
                          val.includes('fall') ||
                          val.includes('put') ||
                          val.includes('lower')
                        );
                      } else {
                        return (
                          label.includes('rise') ||
                          label.includes('call') ||
                          label.includes('higher') ||
                          val.includes('rise') ||
                          val.includes('call') ||
                          val.includes('higher')
                        );
                      }
                    });

                    const desiredVal = targetMatch ? targetMatch[1] : storeContractType;

                    if (field.getValue() !== desiredVal) {
                      field.setValue(desiredVal);
                      updated = true;
                    }
                  }
                });
              }
            });

            // Pass 3: Sync Stake, Max Stake, Stop Loss, and Take Profit Blockly variables
            const updateNumericVar = (varNames: string[], newValue?: number) => {
              if (newValue === undefined || !Number.isFinite(newValue) || newValue <= 0) return;
              blocks.forEach((b: any) => {
                if (b?.type !== 'variables_set') return;
                const fieldVar = b.getField?.('VAR');
                const name = String(fieldVar?.getText?.() || b.getFieldValue?.('VAR') || '').toLowerCase();
                if (varNames.includes(name)) {
                  const valBlock = b.getInputTargetBlock?.('VALUE');
                  const numField = valBlock?.getField?.('NUM');
                  if (numField && Number(numField.getValue()) !== newValue) {
                    numField.setValue(String(newValue));
                    updated = true;
                  }
                }
              });
            };

            updateNumericVar(['stake', 'initial stake', 'initial_stake', 'amount'], payload.stake);
            updateNumericVar(['max stake', 'maxstake', 'max_stake', 'maximum stake'], payload.maxStake);
            updateNumericVar(['stop loss', 'stoploss', 'stop_loss', 'max loss', 'loss'], payload.stopLoss);
            updateNumericVar(['take profit', 'takeprofit', 'take_profit', 'expected profit', 'profit'], payload.takeProfit);

            if (updated && typeof workspace.render === 'function') {
              workspace.render();
            }
          }
        }
      } catch (e) {}
    };

    if (rootStore?.quick_strategy) {
      const quickStrategy = rootStore.quick_strategy;
      try {
        if (typeof quickStrategy.setValue === 'function') {
          quickStrategy.setValue('symbol', strictDerivSymbol);
          quickStrategy.setValue('duration', payload.duration);
          quickStrategy.setValue('duration_unit', payload.durationUnit);
          quickStrategy.setValue('amount', payload.stake);
          quickStrategy.setValue('contract_type', storeContractType);
          quickStrategy.setValue('type', storeType);
          quickStrategy.setValue('size', martingaleMultiplier);
          quickStrategy.setValue('recovery_step', recoveryStep);

          if (payload.maxStake !== undefined) {
            quickStrategy.setValue('max_stake', payload.maxStake);
            quickStrategy.setValue('maxStake', payload.maxStake);
          }
          if (payload.stopLoss !== undefined) {
            quickStrategy.setValue('loss', payload.stopLoss);
            quickStrategy.setValue('stop_loss', payload.stopLoss);
          }
          if (payload.takeProfit !== undefined) {
            quickStrategy.setValue('profit', payload.takeProfit);
            quickStrategy.setValue('take_profit', payload.takeProfit);
          }
        }

        const mockFormData = {
          symbol: strictDerivSymbol,
          durationtype: payload.durationUnit || 't',
          duration: payload.duration,
          stake: payload.stake,
          amount: payload.stake,
          max_stake: payload.maxStake,
          tradetype: 'rise_fall',
          contract_type: storeContractType,
          type: storeType,
          size: martingaleMultiplier,
          recovery_step: recoveryStep,
          loss: payload.stopLoss,
          stop_loss: payload.stopLoss,
          profit: payload.takeProfit,
          take_profit: payload.takeProfit,
        };

        const submitAction = quickStrategy.onSubmit || quickStrategy.createStrategy;
        if (typeof submitAction === 'function') {
          Promise.resolve(submitAction.call(quickStrategy, mockFormData))
            .then(() => {
              applyBlockMutations();
              setTimeout(applyBlockMutations, 200);
              setTimeout(applyBlockMutations, 500);
            })
            .catch(() => {});
        }
      } catch (error) {}
    }

    applyBlockMutations();
    setTimeout(applyBlockMutations, 100);
    setTimeout(applyBlockMutations, 300);
    setTimeout(applyBlockMutations, 600);
    setTimeout(applyBlockMutations, 1000);
    setTimeout(applyBlockMutations, 1500);

    return true;
  }
}

export const scannerBridge = ScannerBridge;
