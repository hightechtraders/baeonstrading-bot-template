// ==========================================
// FILE: src/pages/main/main.tsx
// ==========================================
import React, { lazy, Suspense, useEffect, useState } from 'react';
import classNames from 'classnames';
import { observer } from 'mobx-react-lite';
import { useLocation, useNavigate } from 'react-router-dom';
import ChunkLoader from '@/components/loader/chunk-loader';
import { generateOAuthURL } from '@/components/shared';
import DesktopWrapper from '@/components/shared_ui/desktop-wrapper';
import Dialog from '@/components/shared_ui/dialog';
import MobileWrapper from '@/components/shared_ui/mobile-wrapper';
import Tabs from '@/components/shared_ui/tabs/tabs';
import TradeTypeConfirmationModal from '@/components/trade-type-confirmation-modal';
import TradingViewModal from '@/components/trading-view-chart/trading-view-modal';
import { DBOT_TABS } from '@/constants/bot-contents';
import { api_base, updateWorkspaceName } from '@/external/bot-skeleton';
import { CONNECTION_STATUS } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { isDbotRTL } from '@/external/bot-skeleton/utils/workspace';
import { useApiBase } from '@/hooks/useApiBase';
import { useStore } from '@/hooks/useStore';
import { AudioAlerts } from '../../Aiscanner/audioAlerts';
import {
    disableUrlParameterApplication,
    enableUrlParameterApplication,
    setupTradeTypeChangeListener,
} from '@/utils/blockly-url-param-handler';
import {
    checkAndShowTradeTypeModal,
    getModalState,
    handleTradeTypeCancel,
    handleTradeTypeConfirm,
    resetUrlParamProcessing,
    setModalStateChangeCallback,
} from '@/utils/trade-type-modal-handler';
import {
    LabelPairedChartLineCaptionRegularIcon,
    LabelPairedObjectsColumnCaptionRegularIcon,
    LabelPairedPuzzlePieceTwoCaptionBoldIcon,
    LabelPairedBookmarkCaptionRegularIcon,
    LabelPairedUsersCaptionRegularIcon,
    LabelPairedLaptopCaptionRegularIcon,
} from '@deriv/quill-icons/LabelPaired';
import { Localize, localize } from '@deriv-com/translations';
import { useDevice } from '@deriv-com/ui';
import RunPanel from '../../components/run-panel';
import ChartModal from '../chart/chart-modal';
import Dashboard from '../dashboard';
import RunStrategy from '../dashboard/run-strategy';
import ManualTraderTab from './ManualTraderTab';
import './main.scss';

const ChartWrapper = lazy(() => import('../chart/chart-wrapper'));

const VOLATILITY_OPTIONS = [
    { value: 'R_10', label: 'Volatility 10' },
    { value: '1HZ10V', label: 'Volatility 10 (1s)' },
    { value: 'R_25', label: 'Volatility 25' },
    { value: '1HZ25V', label: 'Volatility 25 (1s)' },
    { value: 'R_50', label: 'Volatility 50' },
    { value: '1HZ50V', label: 'Volatility 50 (1s)' },
    { value: 'R_75', label: 'Volatility 75' },
    { value: '1HZ75V', label: 'Volatility 75 (1s)' },
    { value: 'R_100', label: 'Volatility 100' },
    { value: '1HZ100V', label: 'Volatility 100 (1s)' },
];

const DEFAULT_DASHBOARD_BOT_ID = 'traderscore_default_split_sniper';

type TFreeBotStrategy = {
    id: string;
    strategyName: string;
    contractType: string;
    confidence: string;
    barrierLabel?: string;
    durationLabel?: string;
    prediction?: number;
    comingSoon?: boolean;
};

const getBlocklyNumberVar = (
    blockId: string,
    fallback: number,
    varName?: string
): number => {
    try {
        const Blockly = (window as any).Blockly;
        const ws = Blockly?.derivWorkspace || Blockly?.mainWorkspace;
        if (!ws) return fallback;

        let targetBlock = ws.getBlockById?.(blockId);

        if (!targetBlock && varName && typeof ws.getAllBlocks === 'function') {
            const allBlocks = ws.getAllBlocks(false) || [];
            targetBlock = allBlocks.find((b: any) => {
                if (b?.type !== 'variables_set') return false;
                const fieldVar = b.getField?.('VAR');
                const name = fieldVar?.getText?.() || b.getFieldValue?.('VAR');
                return name === varName;
            });
        }

        const valueInput = targetBlock?.getInputTargetBlock?.('VALUE');
        const num = Number(valueInput?.getFieldValue?.('NUM'));
        return Number.isFinite(num) && num > 0 ? num : fallback;
    } catch {
        return fallback;
    }
};

const buildSplitSniperXml = (symbol: string, predictionDigit = 1) => {
    const safeSymbol = symbol && symbol.trim() ? symbol.trim() : 'R_10';
    const safePrediction = Number.isInteger(predictionDigit) ? predictionDigit : 1;
    const cooldownSeconds = safeSymbol.startsWith('1HZ') ? 3 : 6;
    return `<xml xmlns="https://developers.google.com/blockly/xml" is_dbot="true" collection="false">
  <variables>
    <variable id="var_stake">stake</variable>
    <variable id="var_maxStake">maxStake</variable>
    <variable id="var_takeProfit">takeProfit</variable>
    <variable id="var_stopLoss">stopLoss</variable>
    <variable id="var_currentStake">currentStake</variable>
    <variable id="var_lossStreak">lossStreak</variable>
    <variable id="var_totalProfit">totalProfit</variable>
    <variable id="var_negativeDeficit">negativeDeficit</variable>
    <variable id="var_recoveryRunsLeft">recoveryRunsLeft</variable>
    <variable id="var_predictionDigit">predictionDigit</variable>
    <variable id="var_winStreak">winStreak</variable>
    <variable id="var_maxWinStreak">maxWinStreak</variable>
    <variable id="var_wasInRecovery">wasInRecovery</variable>
  </variables>
  <block type="trade_definition" id="trade_def_sniper" deletable="false" x="0" y="60">
    <statement name="TRADE_OPTIONS">
      <block type="trade_definition_market" id="market_sniper" deletable="false" movable="false">
        <field name="MARKET_LIST">synthetic_index</field>
        <field name="SUBMARKET_LIST">random_index</field>
        <field name="SYMBOL_LIST">${safeSymbol}</field>
        <next>
          <block type="trade_definition_tradetype" id="tradetype_sniper" deletable="false" movable="false">
            <field name="TRADETYPECAT_LIST">digits</field>
            <field name="TRADETYPE_LIST">overunder</field>
            <next>
              <block type="trade_definition_contracttype" id="contracttype_sniper" deletable="false" movable="false">
                <field name="TYPE_LIST">both</field>
                <next>
                  <block type="trade_definition_candleinterval" id="candle_sniper" deletable="false" movable="false">
                    <field name="CANDLEINTERVAL_LIST">60</field>
                    <next>
                      <block type="trade_definition_restartbuysell" id="restart_sniper" deletable="false" movable="false">
                        <field name="TIME_MACHINE_ENABLED">FALSE</field>
                        <next>
                          <block type="trade_definition_restartonerror" id="restart_err_sniper" deletable="false" movable="false">
                            <field name="RESTARTONERROR">TRUE</field>
                          </block>
                        </next>
                      </block>
                    </next>
                  </block>
                </next>
              </block>
            </next>
          </block>
        </next>
      </block>
    </statement>
    <statement name="INITIALIZATION">
      <block type="variables_set" id="init_stake">
        <field name="VAR" id="var_stake">stake</field>
        <value name="VALUE"><shadow type="math_number"><field name="NUM">0.35</field></shadow></value>
        <next>
          <block type="variables_set" id="init_maxStake">
            <field name="VAR" id="var_maxStake">maxStake</field>
            <value name="VALUE"><shadow type="math_number"><field name="NUM">0.75</field></shadow></value>
            <next>
              <block type="variables_set" id="init_tp">
                <field name="VAR" id="var_takeProfit">takeProfit</field>
                <value name="VALUE"><shadow type="math_number"><field name="NUM">0.80</field></shadow></value>
                <next>
                  <block type="variables_set" id="init_sl">
                    <field name="VAR" id="var_stopLoss">stopLoss</field>
                    <value name="VALUE"><shadow type="math_number"><field name="NUM">1.80</field></shadow></value>
                    <next>
                      <block type="variables_set" id="init_currStake">
                        <field name="VAR" id="var_currentStake">currentStake</field>
                        <value name="VALUE"><block type="variables_get"><field name="VAR" id="var_stake">stake</field></block></value>
                        <next>
                          <block type="variables_set" id="init_streak">
                            <field name="VAR" id="var_lossStreak">lossStreak</field>
                            <value name="VALUE"><shadow type="math_number"><field name="NUM">0</field></shadow></value>
                            <next>
                              <block type="variables_set" id="init_profit">
                                <field name="VAR" id="var_totalProfit">totalProfit</field>
                                <value name="VALUE"><shadow type="math_number"><field name="NUM">0</field></shadow></value>
                                <next>
                                  <block type="variables_set" id="init_deficit">
                                    <field name="VAR" id="var_negativeDeficit">negativeDeficit</field>
                                    <value name="VALUE"><shadow type="math_number"><field name="NUM">0</field></shadow></value>
                                    <next>
                                      <block type="variables_set" id="init_runs_left">
                                        <field name="VAR" id="var_recoveryRunsLeft">recoveryRunsLeft</field>
                                        <value name="VALUE"><shadow type="math_number"><field name="NUM">0</field></shadow></value>
                                        <next>
                                          <block type="variables_set" id="init_pred_digit">
                                            <field name="VAR" id="var_predictionDigit">predictionDigit</field>
                                            <value name="VALUE"><shadow type="math_number"><field name="NUM">${safePrediction}</field></shadow></value>
                                            <next>
                                              <block type="variables_set" id="init_win_streak">
                                                <field name="VAR" id="var_winStreak">winStreak</field>
                                                <value name="VALUE"><shadow type="math_number"><field name="NUM">0</field></shadow></value>
                                                <next>
                                                  <block type="variables_set" id="init_max_win_streak">
                                                    <field name="VAR" id="var_maxWinStreak">maxWinStreak</field>
                                                    <value name="VALUE"><shadow type="math_number"><field name="NUM">10</field></shadow></value>
                                                    <next>
                                                      <block type="variables_set" id="init_was_in_recovery">
                                                        <field name="VAR" id="var_wasInRecovery">wasInRecovery</field>
                                                        <value name="VALUE"><shadow type="math_number"><field name="NUM">0</field></shadow></value>
                                                      </block>
                                                    </next>
                                                  </block>
                                                </next>
                                              </block>
                                            </next>
                                          </block>
                                        </next>
                                      </block>
                                    </next>
                                  </block>
                                </next>
                              </block>
                            </next>
                          </block>
                        </next>
                      </block>
                    </next>
                  </block>
                </next>
              </block>
            </next>
          </block>
        </next>
      </block>
    </statement>
    <statement name="SUBMARKET">
      <block type="trade_definition_tradeoptions" id="opts_single_sniper">
        <mutation xmlns="http://www.w3.org/1999/xhtml" has_first_barrier="false" has_second_barrier="false" has_prediction="true"></mutation>
        <field name="DURATIONTYPE_LIST">t</field>
        <value name="DURATION"><shadow type="math_number"><field name="NUM">1</field></shadow></value>
        <value name="AMOUNT"><block type="variables_get"><field name="VAR" id="var_currentStake">currentStake</field></block></value>
        <value name="PREDICTION"><block type="variables_get"><field name="VAR" id="var_predictionDigit">predictionDigit</field></block></value>
      </block>
    </statement>
  </block>
  <block type="before_purchase" id="before_sniper" deletable="false" x="0" y="760">
    <statement name="BEFOREPURCHASE_STACK">
      <block type="purchase" id="buy_over_sniper">
        <field name="PURCHASE_LIST">DIGITOVER</field>
      </block>
    </statement>
  </block>
  <block type="after_purchase" id="after_sniper" x="760" y="60">
    <statement name="AFTERPURCHASE_STACK">
      <block type="math_change" id="add_profit">
        <field name="VAR" id="var_totalProfit">totalProfit</field>
        <value name="DELTA"><block type="read_details"><field name="DETAIL_INDEX">4</field></block></value>
        <next>
          <block type="controls_if" id="win_loss_branch">
            <mutation xmlns="http://www.w3.org/1999/xhtml" else="1"></mutation>
            <value name="IF0">
              <block type="contract_check_result"><field name="CHECK_RESULT">win</field></block>
            </value>
            <statement name="DO0">
              <block type="math_change" id="inc_win_streak">
                <field name="VAR" id="var_winStreak">winStreak</field>
                <value name="DELTA"><shadow type="math_number"><field name="NUM">1</field></shadow></value>
                <next>
                  <block type="variables_set" id="reset_streak_immediate">
                    <field name="VAR" id="var_lossStreak">lossStreak</field>
                    <value name="VALUE"><shadow type="math_number"><field name="NUM">0</field></shadow></value>
                    <next>
                      <block type="math_change" id="sub_deficit_win">
                        <field name="VAR" id="var_negativeDeficit">negativeDeficit</field>
                        <value name="DELTA">
                          <block type="math_single">
                            <field name="OP">NEG</field>
                            <value name="NUM"><block type="read_details"><field name="DETAIL_INDEX">4</field></block></value>
                          </block>
                        </value>
                        <next>
                          <block type="math_change" id="dec_recovery_runs">
                            <field name="VAR" id="var_recoveryRunsLeft">recoveryRunsLeft</field>
                            <value name="DELTA"><shadow type="math_number"><field name="NUM">-1</field></shadow></value>
                            <next>
                              <block type="controls_if" id="check_recovery_complete">
                                <value name="IF0">
                                  <block type="logic_compare">
                                    <field name="OP">LTE</field>
                                    <value name="A"><block type="variables_get"><field name="VAR" id="var_recoveryRunsLeft">recoveryRunsLeft</field></block></value>
                                    <value name="B"><shadow type="math_number"><field name="NUM">0</field></shadow></value>
                                  </block>
                                </value>
                                <statement name="DO0">
                                  <block type="variables_set" id="reset_stake_complete">
                                    <field name="VAR" id="var_currentStake">currentStake</field>
                                    <value name="VALUE"><block type="variables_get"><field name="VAR" id="var_stake">stake</field></block></value>
                                    <next>
                                      <block type="variables_set" id="reset_deficit_complete">
                                        <field name="VAR" id="var_negativeDeficit">negativeDeficit</field>
                                        <value name="VALUE"><shadow type="math_number"><field name="NUM">0</field></shadow></value>
                                        <next>
                                          <block type="variables_set" id="reset_runs_zero">
                                            <field name="VAR" id="var_recoveryRunsLeft">recoveryRunsLeft</field>
                                            <value name="VALUE"><shadow type="math_number"><field name="NUM">0</field></shadow></value>
                                          </block>
                                        </next>
                                      </block>
                                    </next>
                                  </block>
                                </statement>
                              </block>
                            </next>
                          </block>
                        </next>
                      </block>
                    </next>
                  </block>
                </next>
              </block>
            </statement>
            <statement name="ELSE">
              <block type="variables_set" id="reset_win_streak_on_loss">
                <field name="VAR" id="var_winStreak">winStreak</field>
                <value name="VALUE"><shadow type="math_number"><field name="NUM">0</field></shadow></value>
                <next>
                  <block type="variables_set" id="set_was_in_recovery">
                    <field name="VAR" id="var_wasInRecovery">wasInRecovery</field>
                    <value name="VALUE"><shadow type="math_number"><field name="NUM">1</field></shadow></value>
                    <next>
                      <block type="math_change" id="inc_streak">
                        <field name="VAR" id="var_lossStreak">lossStreak</field>
                        <value name="DELTA"><shadow type="math_number"><field name="NUM">1</field></shadow></value>
                        <next>
                          <block type="controls_if" id="handle_consecutive_losses">
                            <value name="IF0">
                              <block type="logic_compare">
                                <field name="OP">LTE</field>
                                <value name="A"><block type="variables_get"><field name="VAR" id="var_lossStreak">lossStreak</field></block></value>
                                <value name="B"><shadow type="math_number"><field name="NUM">2</field></shadow></value>
                              </block>
                            </value>
                            <statement name="DO0">
                              <block type="math_change" id="add_deficit_loss">
                                <field name="VAR" id="var_negativeDeficit">negativeDeficit</field>
                                <value name="DELTA"><block type="variables_get"><field name="VAR" id="var_currentStake">currentStake</field></block></value>
                                <next>
                                  <block type="variables_set" id="set_recovery_runs_3">
                                    <field name="VAR" id="var_recoveryRunsLeft">recoveryRunsLeft</field>
                                    <value name="VALUE"><shadow type="math_number"><field name="NUM">3</field></shadow></value>
                                    <next>
                                      <block type="variables_set" id="calc_recovery_stake">
                                        <field name="VAR" id="var_currentStake">currentStake</field>
                                        <value name="VALUE">
                                          <block type="math_arithmetic">
                                            <field name="OP">DIVIDE</field>
                                            <value name="A">
                                              <block type="math_round">
                                                <field name="OP">ROUND</field>
                                                <value name="NUM">
                                                  <block type="math_arithmetic">
                                                    <field name="OP">MULTIPLY</field>
                                                    <value name="A">
                                                      <block type="math_arithmetic">
                                                        <field name="OP">DIVIDE</field>
                                                        <value name="A">
                                                          <block type="math_arithmetic">
                                                            <field name="OP">ADD</field>
                                                            <value name="A"><block type="variables_get"><field name="VAR" id="var_negativeDeficit">negativeDeficit</field></block></value>
                                                            <value name="B">
                                                              <block type="math_arithmetic">
                                                                <field name="OP">MULTIPLY</field>
                                                                <value name="A"><block type="variables_get"><field name="VAR" id="var_stake">stake</field></block></value>
                                                                <value name="B"><shadow type="math_number"><field name="NUM">0.19</field></shadow></value>
                                                              </block>
                                                            </value>
                                                          </block>
                                                        </value>
                                                        <value name="B"><shadow type="math_number"><field name="NUM">0.57</field></shadow></value>
                                                      </block>
                                                    </value>
                                                    <value name="B"><shadow type="math_number"><field name="NUM">100</field></shadow></value>
                                                  </block>
                                                </value>
                                              </block>
                                            </value>
                                            <value name="B"><shadow type="math_number"><field name="NUM">100</field></shadow></value>
                                          </block>
                                        </value>
                                        <next>
                                          <block type="controls_if" id="cap_at_max_stake">
                                            <value name="IF0">
                                              <block type="logic_compare">
                                                <field name="OP">GT</field>
                                                <value name="A"><block type="variables_get"><field name="VAR" id="var_currentStake">currentStake</field></block></value>
                                                <value name="B"><block type="variables_get"><field name="VAR" id="var_maxStake">maxStake</field></block></value>
                                              </block>
                                            </value>
                                            <statement name="DO0">
                                              <block type="variables_set" id="reset_stake_over_max">
                                                <field name="VAR" id="var_currentStake">currentStake</field>
                                                <value name="VALUE"><block type="variables_get"><field name="VAR" id="var_stake">stake</field></block></value>
                                                <next>
                                                  <block type="variables_set" id="reset_deficit_over_max">
                                                    <field name="VAR" id="var_negativeDeficit">negativeDeficit</field>
                                                    <value name="VALUE"><shadow type="math_number"><field name="NUM">0</field></shadow></value>
                                                    <next>
                                                      <block type="variables_set" id="reset_runs_over_max">
                                                        <field name="VAR" id="var_recoveryRunsLeft">recoveryRunsLeft</field>
                                                        <value name="VALUE"><shadow type="math_number"><field name="NUM">0</field></shadow></value>
                                                      </block>
                                                    </next>
                                                  </block>
                                                </next>
                                              </block>
                                            </statement>
                                          </block>
                                        </next>
                                      </block>
                                    </next>
                                  </block>
                                </next>
                              </block>
                            </statement>
                            <next>
                              <block type="timeout" id="cooldown_3_ticks">
                                <statement name="TIMEOUTSTACK"></statement>
                                <value name="SECONDS"><shadow type="math_number"><field name="NUM">${cooldownSeconds}</field></shadow></value>
                              </block>
                            </next>
                          </block>
                        </next>
                      </block>
                    </next>
                  </block>
                </next>
              </block>
            </statement>
            <next>
              <block type="controls_if" id="guard_trade_again">
                <value name="IF0">
                  <block type="logic_operation">
                    <field name="OP">AND</field>
                    <value name="A">
                      <block type="logic_operation">
                        <field name="OP">AND</field>
                        <value name="A">
                          <block type="logic_compare">
                            <field name="OP">LT</field>
                            <value name="A"><block type="variables_get"><field name="VAR" id="var_totalProfit">totalProfit</field></block></value>
                            <value name="B"><block type="variables_get"><field name="VAR" id="var_takeProfit">takeProfit</field></block></value>
                          </block>
                        </value>
                        <value name="B">
                          <block type="logic_compare">
                            <field name="OP">GT</field>
                            <value name="A"><block type="variables_get"><field name="VAR" id="var_totalProfit">totalProfit</field></block></value>
                            <value name="B">
                              <block type="math_single">
                                <field name="OP">NEG</field>
                                <value name="NUM"><block type="variables_get"><field name="VAR" id="var_stopLoss">stopLoss</field></block></value>
                              </block>
                            </value>
                          </block>
                        </value>
                      </block>
                    </value>
                    <value name="B">
                      <block type="logic_operation">
                        <field name="OP">AND</field>
                        <value name="A">
                          <block type="logic_operation">
                            <field name="OP">AND</field>
                            <value name="A">
                              <block type="logic_compare">
                                <field name="OP">LT</field>
                                <value name="A"><block type="variables_get"><field name="VAR" id="var_lossStreak">lossStreak</field></block></value>
                                <value name="B"><shadow type="math_number"><field name="NUM">3</field></shadow></value>
                              </block>
                            </value>
                            <value name="B">
                              <block type="logic_compare">
                                <field name="OP">LT</field>
                                <value name="A"><block type="variables_get"><field name="VAR" id="var_winStreak">winStreak</field></block></value>
                                <value name="B"><block type="variables_get"><field name="VAR" id="var_maxWinStreak">maxWinStreak</field></block></value>
                              </block>
                            </value>
                          </block>
                        </value>
                        <value name="B">
                          <block type="logic_negate">
                            <value name="BOOL">
                              <block type="logic_operation">
                                <field name="OP">AND</field>
                                <value name="A">
                                  <block type="logic_compare">
                                    <field name="OP">EQ</field>
                                    <value name="A"><block type="variables_get"><field name="VAR" id="var_wasInRecovery">wasInRecovery</field></block></value>
                                    <value name="B"><shadow type="math_number"><field name="NUM">1</field></shadow></value>
                                  </block>
                                </value>
                                <value name="B">
                                  <block type="logic_compare">
                                    <field name="OP">GTE</field>
                                    <value name="A"><block type="variables_get"><field name="VAR" id="var_totalProfit">totalProfit</field></block></value>
                                    <value name="B"><block type="variables_get"><field name="VAR" id="var_stake">stake</field></block></value>
                                  </block>
                                </value>
                              </block>
                            </value>
                          </block>
                        </value>
                      </block>
                    </value>
                  </block>
                </value>
                <statement name="DO0">
                  <block type="trade_again" id="trade_again_sniper"></block>
                </statement>
              </block>
            </next>
          </block>
        </next>
      </block>
    </statement>
  </block>
</xml>`;
};

const MASTER_MANUAL_TOKEN = process.env.PUBLIC_MASTER_MANUAL_TOKEN || '';

const extractDerivErrorMessage = (err: any, fallback: string): string => {
    if (!err) return fallback;
    if (typeof err === 'string') return err;
    if (err?.error?.message) {
        return `Deriv Error (${err.error.code || 'API'}): ${err.error.message}`;
    }
    if (err?.message) return err.message;
    try {
        return JSON.stringify(err);
    } catch {
        return fallback;
    }
};

const sendRawDerivRequest = async (
    payload: Record<string, any>,
    requireReal = false,
    overrideToken?: string
): Promise<any> => {
    const cleanOverride = overrideToken?.trim();
    const apiInstance = (api_base as any)?.api;

    if (apiInstance?.send) {
        const loginId =
            (api_base as any)?.account_info?.loginid ||
            sessionStorage.getItem('active_loginid') ||
            localStorage.getItem('active_loginid') ||
            '';

        if (requireReal && loginId.startsWith('VRTC')) {
            throw new Error('Demo account detected. Switch to your REAL (CR...) account first.');
        }

        try {
            if (cleanOverride) {
                const authRes = await apiInstance.send({ authorize: cleanOverride });
                if (authRes?.error) {
                    throw new Error(
                        `Authorize Error (${authRes.error.code}): ${authRes.error.message}`
                    );
                }
                if (requireReal && authRes?.authorize?.is_virtual === 1) {
                    throw new Error('Demo account detected. Switch to your REAL (CR...) account first.');
                }
            }

            const res = await apiInstance.send(payload);
            if (res?.error) {
                throw new Error(`Deriv Error (${res.error.code}): ${res.error.message}`);
            }
            return res;
        } catch (err: any) {
            throw new Error(extractDerivErrorMessage(err, 'Deriv API request failed.'));
        }
    }

    throw new Error('Active Deriv API connection is not ready yet. Wait a moment and try again.');
};

const AppWrapper = observer(() => {
    const { connectionStatus } = useApiBase();
    const { dashboard, load_modal, run_panel, quick_strategy, summary_card, blockly_store, transactions } = useStore();
    const { is_loading } = blockly_store;
    const {
        active_tab,
        active_tour,
        is_chart_modal_visible,
        is_trading_view_modal_visible,
        setActiveTab,
        setWebSocketState,
        setActiveTour,
        setTourDialogVisibility,
    } = dashboard;
    const { dashboard_strategies } = load_modal;
    const {
        is_dialog_open,
        is_drawer_open,
        dialog_options,
        onCancelButtonClick,
        onCloseDialog,
        onOkButtonClick,
        stopBot,
    } = run_panel;
    const { is_open } = quick_strategy;
    const { cancel_button_text, ok_button_text, title, message, dismissable, is_closed_on_cancel } = dialog_options as {
        [key: string]: string;
    };
    const { clear } = summary_card;
    const { DASHBOARD, BOT_BUILDER } = DBOT_TABS;
    const init_render = React.useRef(true);
    const hash = ['dashboard', 'bot_builder', 'free_bots', 'manual_trader', 'copy_trading', 'chart', 'tutorial'];
    const { isDesktop } = useDevice();
    const location = useLocation();
    const navigate = useNavigate();
    const [left_tab_shadow, setLeftTabShadow] = useState<boolean>(false);
    const [right_tab_shadow, setRightTabShadow] = useState<boolean>(false);

    const [is_card_visible, setIsCardVisible] = useState<boolean>(true);
    const [selected_free_bot_market, setSelectedFreeBotMarket] = useState<string>('R_10');
    const [active_free_bot_id, setActiveFreeBotId] = useState<string | null>(null);
    const [pending_free_bot_load, setPendingFreeBotLoad] = useState<{
        id: string;
        symbol: string;
        prediction: number;
        strategyName: string;
    } | null>(null);
    const has_cleared_initial_workspace = React.useRef<boolean>(false);
    const free_bot_alert_fired = React.useRef<boolean>(false);
    const prev_bot_runs = React.useRef<number>(0);
    const prev_bot_running = React.useRef<boolean>(false);

    const parseXmlToDom = React.useCallback((xmlString: string, BlocklyInstance: any): Element | null => {
        if (!xmlString) return null;
        if (typeof BlocklyInstance?.utils?.xml?.textToDom === 'function') {
            return BlocklyInstance.utils.xml.textToDom(xmlString);
        }
        if (typeof BlocklyInstance?.Xml?.textToDom === 'function') {
            return BlocklyInstance.Xml.textToDom(xmlString);
        }
        if (typeof DOMParser !== 'undefined') {
            const doc = new DOMParser().parseFromString(xmlString, 'text/xml');
            return doc?.documentElement || null;
        }
        return null;
    }, []);

    const ensureDefaultDashboardBot = React.useCallback(() => {
        try {
            const lm = load_modal as any;
            const defaultXml = buildSplitSniperXml(selected_free_bot_market || 'R_10', 1);
            const defaultStrategy = {
                id: DEFAULT_DASHBOARD_BOT_ID,
                name: 'Over 1 Under 8 - 3 Run Split Sniper (Default)',
                xml: defaultXml,
                save_type: 'local',
                timestamp: Date.now(),
            };

            if (Array.isArray(lm?.dashboard_strategies)) {
                const existsInStore = lm.dashboard_strategies.some(
                    (item: any) => item?.id === DEFAULT_DASHBOARD_BOT_ID
                );
                if (!existsInStore && typeof lm?.setDashboardStrategies === 'function') {
                    lm.setDashboardStrategies([defaultStrategy, ...lm.dashboard_strategies]);
                }
            }

            const rawSaved = localStorage.getItem('saved_workspaces');
            const parsedSaved = rawSaved ? JSON.parse(rawSaved) : [];
            if (Array.isArray(parsedSaved)) {
                const existsInStorage = parsedSaved.some(
                    (item: any) => item?.id === DEFAULT_DASHBOARD_BOT_ID
                );
                if (!existsInStorage) {
                    parsedSaved.unshift(defaultStrategy);
                    localStorage.setItem('saved_workspaces', JSON.stringify(parsedSaved));
                }
            }
        } catch (err) {
            console.warn('[Dashboard] Could not seed default bot:', err);
        }
    }, [load_modal, selected_free_bot_market]);

    React.useEffect(() => {
        if (has_cleared_initial_workspace.current) return;

        // 1. Clear only active/autosave canvas keys — NEVER wipe saved Dashboard strategies
        const wipeActiveCanvasKeys = (storage: Storage) => {
            try {
                Object.keys(storage).forEach(key => {
                    const lower = key.toLowerCase();
                    if (
                        lower.includes('dbot_auto_save') ||
                        lower.includes('recent_strategies') ||
                        lower.includes('active_workspace') ||
                        lower === 'recent_workspace'
                    ) {
                        storage.removeItem(key);
                    }
                });
            } catch {
                // Ignore restricted storage contexts
            }
        };
        wipeActiveCanvasKeys(localStorage);
        wipeActiveCanvasKeys(sessionStorage);

        // 2. Clear active canvas recovery DBs while leaving saved Dashboard storage intact
        try {
            if (typeof indexedDB !== 'undefined') {
                ['dbot_workspace_db', 'DerivBotWorkspace', 'bot_workspace'].forEach(dbName => {
                    try {
                        indexedDB.deleteDatabase(dbName);
                    } catch {
                        // Ignore per-DB errors
                    }
                });
            }
        } catch {
            // Ignore IndexedDB errors
        }

        if (is_loading) return;

        // 3. Clear stale run statistics and transactions from previous session
        clear?.();
        try {
            (transactions as any)?.clear?.();
        } catch {
            // Ignore if unavailable
        }

        // 4. Seed default bot into Dashboard list without loading it into the Blockly builder
        ensureDefaultDashboardBot();

        // 5. Reset Blockly canvas to clean default starter blocks once DBot finishes async restore
        let cancelled = false;
        let attempts = 0;
        const maxAttempts = 12;

        const resetToCleanDefaultBlocks = async () => {
            if (cancelled || pending_free_bot_load) return;

            const Blockly = (window as any).Blockly;
            const ws = Blockly?.derivWorkspace || Blockly?.mainWorkspace;
            const blocks = ws?.getAllBlocks?.(false) || [];

            const hasStaleBlocks =
                blocks.some((b: any) => b?.id === 'trade_def_sniper') ||
                blocks.length > 10;

            if (hasStaleBlocks && ws) {
                const lm = load_modal as any;
                const bs = blockly_store as any;

                if (typeof bs?.resetWorkspace === 'function') {
                    await bs.resetWorkspace();
                } else if (typeof lm?.resetBotBuilder === 'function') {
                    await lm.resetBotBuilder();
                } else if (typeof lm?.onResetComplete === 'function') {
                    lm.onResetComplete();
                } else {
                    const defaultXml =
                        (window as any).__DBOT_DEFAULT_XML__ ||
                        bs?.default_xml ||
                        lm?.default_strategy_xml;
                    const xmlDom = defaultXml ? parseXmlToDom(defaultXml, Blockly) : null;
                    if (xmlDom && typeof Blockly?.Xml?.domToWorkspace === 'function') {
                        ws.clear?.();
                        Blockly.Xml.domToWorkspace(xmlDom, ws);
                        ws.cleanUp?.();
                        ws.render?.();
                    }
                }
                setActiveFreeBotId(null);
            }

            attempts += 1;
            if (attempts < maxAttempts && !cancelled) {
                setTimeout(resetToCleanDefaultBlocks, 250);
            }
        };

        resetToCleanDefaultBlocks();
        has_cleared_initial_workspace.current = true;

        return () => {
            cancelled = true;
        };
    }, [
        is_loading,
        pending_free_bot_load,
        clear,
        transactions,
        load_modal,
        blockly_store,
        parseXmlToDom,
        ensureDefaultDashboardBot,
    ]);

    const stats = (transactions as any)?.statistics || {};
    const is_bot_running = Boolean(
        (run_panel as any)?.is_running ||
        (run_panel as any)?.is_stop_button_visible ||
        document.getElementById('db-animation__stop-button') !== null
    );
    const current_bot_profit = Number(
        stats.total_profit ?? (summary_card as any)?.total_profit ?? (summary_card as any)?.profit ?? 0
    );
    const current_bot_runs = Number(
        stats.total_runs ?? (transactions as any)?.transactions?.length ?? (summary_card as any)?.total_runs ?? 0
    );

    React.useEffect(() => {
        const Blockly = (window as any).Blockly;
        const ws = Blockly?.derivWorkspace || Blockly?.mainWorkspace;
        const hasSniperLoaded = Boolean(
            active_free_bot_id ||
            ws?.getAllBlocks?.(false)?.some((b: any) => b?.id === 'trade_def_sniper')
        );

        if (!hasSniperLoaded) {
            free_bot_alert_fired.current = false;
            prev_bot_runs.current = 0;
            prev_bot_running.current = is_bot_running;
            return;
        }

        const justStarted = !prev_bot_running.current && is_bot_running;
        const justStopped = prev_bot_running.current && !is_bot_running;
        prev_bot_running.current = is_bot_running;

        if (justStarted || current_bot_runs === 0) {
            free_bot_alert_fired.current = false;
        }
        prev_bot_runs.current = current_bot_runs;

        const takeProfitTarget = getBlocklyNumberVar('init_tp', 0.80, 'takeProfit');
        const stopLossLimit = getBlocklyNumberVar('init_sl', 1.80, 'stopLoss');

        if (free_bot_alert_fired.current || current_bot_runs === 0) return;

        if (current_bot_profit >= takeProfitTarget) {
            free_bot_alert_fired.current = true;
            if (is_bot_running) stopBot?.();
            AudioAlerts.showModal('PROFIT', current_bot_profit, takeProfitTarget, current_bot_runs);
            return;
        }

        if (current_bot_profit <= -stopLossLimit) {
            free_bot_alert_fired.current = true;
            if (is_bot_running) stopBot?.();
            AudioAlerts.showModal('LOSS', current_bot_profit, stopLossLimit, current_bot_runs);
            return;
        }

        if (justStopped) {
            const timer = setTimeout(() => {
                if (free_bot_alert_fired.current) return;
                const latestStats = (transactions as any)?.statistics || {};
                const txList = (transactions as any)?.transactions || [];
                const finalProfit = Number(
                    latestStats.total_profit ?? (summary_card as any)?.total_profit ?? current_bot_profit
                );
                const finalRuns = Number(
                    latestStats.total_runs ?? txList.length ?? current_bot_runs
                );
                if (finalRuns === 0) return;

                const baseStake = getBlocklyNumberVar('init_stake', 0.35, 'stake');
                const hadRecoveryLoss =
                    Number(latestStats.lost_contracts ?? 0) > 0 ||
                    txList.some((tx: any) => Number(tx?.profit ?? tx?.contract_info?.profit ?? 0) < 0);

                if (finalProfit >= takeProfitTarget || (hadRecoveryLoss && finalProfit >= baseStake)) {
                    free_bot_alert_fired.current = true;
                    AudioAlerts.showModal('PROFIT', finalProfit, takeProfitTarget, finalRuns);
                } else if (finalProfit <= -stopLossLimit) {
                    free_bot_alert_fired.current = true;
                    AudioAlerts.showModal('LOSS', finalProfit, stopLossLimit, finalRuns);
                }
            }, 350);

            return () => clearTimeout(timer);
        }
    }, [active_free_bot_id, is_bot_running, current_bot_profit, current_bot_runs, stopBot, transactions, summary_card]);

    const [working_strategies] = useState<TFreeBotStrategy[]>([
        {
            id: 'strat_1',
            strategyName: 'Over 1 Under 8 - 3 Run Split Sniper',
            contractType: 'DIGITOVER',
            barrierLabel: 'Over 1 Under 8',
            durationLabel: '1 tick',
            prediction: 1,
            confidence: '80%',
            comingSoon: false,
        },
        {
            id: 'strat_2',
            strategyName: 'Bollinger Band Squeeze',
            contractType: 'CALL',
            confidence: '79%',
            comingSoon: true,
        },
        {
            id: 'strat_3',
            strategyName: 'Only Ups / Only Downs Momentum',
            contractType: 'CALL',
            confidence: '91%',
            comingSoon: true,
        },
        {
            id: 'strat_4',
            strategyName: 'Over 2 Under 7 - Turbo Split Sniper',
            contractType: 'DIGITOVER',
            barrierLabel: 'Over 2 Under 7',
            durationLabel: '1 tick',
            prediction: 2,
            confidence: '70%',
            comingSoon: false,
        },
        {
            id: 'strat_5',
            strategyName: 'Even Botter Strategy',
            contractType: 'EVEN',
            confidence: '82%',
            comingSoon: true,
        },
        {
            id: 'strat_6',
            strategyName: 'Over 1, Recovery Under 7',
            contractType: 'DIGITOVER',
            barrierLabel: 'Over 1 Under 7',
            confidence: '85%',
            comingSoon: true,
        },
        {
            id: 'strat_7',
            strategyName: 'Rise and Fall Copier',
            contractType: 'CALL',
            confidence: '90%',
            comingSoon: true,
        },
    ]);

    const [copy_sub_tab, setCopySubTab] = useState<'discover' | 'portfolio' | 'history'>('discover');
    const [copy_status_msg, setCopyStatusMsg] = useState<string>('');
    const [is_copy_success, setIsCopySuccess] = useState<boolean>(false);
    const [is_copying_busy, setIsCopyingBusy] = useState<boolean>(false);
    const [temp_admin_token, setTempAdminToken] = useState<string>('');
    const [multiplier, setMultiplier] = useState<number>(1.0);
    const [maxStake, setMaxStake] = useState<string>('50');
    const [stopLoss, setStopLoss] = useState<string>('20');
    const [riskFilter, setRiskFilter] = useState<'ALL' | 'Low' | 'Medium' | 'High'>('ALL');

    const [master_traders] = useState([
        {
            id: 'master_1',
            name: 'Barons AI Momentum Master',
            creator: 'Barons Tech Lab',
            winRate: '78.5%',
            roi30d: '+34.2%',
            maxDrawdown: '-4.1%',
            asset: 'Volatility 10 Index',
            risk: 'Medium',
            copiersCount: 142,
        },
        {
            id: 'master_2',
            name: 'Synthetic Scalper Pro V2',
            creator: 'AlphaQuant',
            winRate: '82.1%',
            roi30d: '+48.9%',
            maxDrawdown: '-6.8%',
            asset: 'Volatility 10 Index',
            risk: 'High',
            copiersCount: 289,
        },
        {
            id: 'master_3',
            name: 'Low-Risk Digit Defender',
            creator: 'SafeGrid Algos',
            winRate: '91.4%',
            roi30d: '+18.5%',
            maxDrawdown: '-1.5%',
            asset: 'Volatility 10 Index',
            risk: 'Low',
            copiersCount: 94,
        },
    ]);

    const [active_portfolios, setActivePortfolios] = useState([
        {
            id: 'active_1',
            name: 'Barons AI Momentum Master',
            allocation: '$10.00 / trade',
            pnl: '+14.50 USD',
            status: 'Active',
        },
    ]);

    const [trade_history] = useState([
        { id: 'tx_1', time: '12:04:12', master: 'Barons AI Momentum Master', type: 'CALL', stake: '$10.00', pnl: '+$4.50', status: 'Won' },
        { id: 'tx_2', time: '11:58:30', master: 'Barons AI Momentum Master', type: 'PUT', stake: '$10.00', pnl: '-$10.00', status: 'Lost' },
        { id: 'tx_3', time: '11:42:05', master: 'Synthetic Scalper Pro V2', type: 'DIGITOVER', stake: '$15.00', pnl: '+$20.00', status: 'Won' },
    ]);

    const handleStartCopy = async (trader: typeof master_traders[number]) => {
        if (!MASTER_MANUAL_TOKEN) {
            setIsCopySuccess(false);
            setCopyStatusMsg('Missing PUBLIC_MASTER_MANUAL_TOKEN in Vercel environment variables.');
            return;
        }

        setIsCopyingBusy(true);
        setCopyStatusMsg('');
        setIsCopySuccess(false);

        try {
            await sendRawDerivRequest({
                copy_start: MASTER_MANUAL_TOKEN,
                max_trade_stake: Number(maxStake) || 50,
                min_trade_stake: Number((0.35 * multiplier).toFixed(2)),
            });

            setActivePortfolios(prev => [
                ...prev,
                {
                    id: `active_${Date.now()}`,
                    name: trader.name,
                    allocation: `$${(0.35 * multiplier).toFixed(2)} / trade`,
                    pnl: '+0.00 USD',
                    status: 'Active',
                },
            ]);
            setCopySubTab('portfolio');
        } catch (err: any) {
            setIsCopySuccess(false);
            setCopyStatusMsg(extractDerivErrorMessage(err, 'Failed to start copy trading.'));
        } finally {
            setIsCopyingBusy(false);
        }
    };

    const handleStopCopy = async (portfolioId: string) => {
        if (MASTER_MANUAL_TOKEN) {
            try {
                await sendRawDerivRequest({ copy_stop: MASTER_MANUAL_TOKEN });
            } catch {
                // Keep UI responsive even if session already unlinked
            }
        }
        setActivePortfolios(prev => prev.filter(p => p.id !== portfolioId));
    };

    const handleEnableCopiers = async () => {
        const cleanToken = temp_admin_token.trim();
        if (!cleanToken) {
            setIsCopySuccess(false);
            setCopyStatusMsg('Paste your Account management token into the box first.');
            return;
        }

        const storedAppId =
            new URLSearchParams(window.location.search).get('app_id') ||
            localStorage.getItem('config.app_id') ||
            sessionStorage.getItem('config.app_id');

        const candidateUrls = [
            ...(storedAppId ? [`wss://ws.derivws.com/websockets/v3?app_id=${storedAppId}`] : []),
            'wss://ws.derivws.com/websockets/v3?app_id=36300',
            'wss://blue.derivws.com/websockets/v3?app_id=36300',
            'wss://ws.derivws.com/websockets/v3?app_id=16929',
        ];

        const tryEnableOnUrl = (wsUrl: string): Promise<void> =>
            new Promise((resolve, reject) => {
                const ws = new WebSocket(wsUrl);
                let settled = false;

                const timer = setTimeout(() => {
                    if (!settled) {
                        settled = true;
                        ws.close();
                        reject(new Error(`Timed out on ${wsUrl}`));
                    }
                }, 8000);

                ws.onopen = () => {
                    ws.send(JSON.stringify({ authorize: cleanToken }));
                };

                ws.onmessage = event => {
                    const res = JSON.parse(event.data);

                    if (res.error) {
                        settled = true;
                        clearTimeout(timer);
                        ws.close();
                        reject(new Error(`Deriv Error (${res.error.code}): ${res.error.message}`));
                        return;
                    }

                    if (res.msg_type === 'authorize') {
                        if (res.authorize?.is_virtual === 1) {
                            settled = true;
                            clearTimeout(timer);
                            ws.close();
                            reject(new Error('Demo token detected. Paste a token created under your REAL (CR...) account.'));
                            return;
                        }
                        ws.send(JSON.stringify({ set_settings: 1, allow_copiers: 1 }));
                        return;
                    }

                    if (res.msg_type === 'set_settings') {
                        settled = true;
                        clearTimeout(timer);
                        ws.close();
                        resolve();
                    }
                };

                ws.onerror = () => {
                    if (!settled) {
                        settled = true;
                        clearTimeout(timer);
                        reject(new Error(`Socket blocked on ${wsUrl}`));
                    }
                };
            });

        setIsCopyingBusy(true);
        setCopyStatusMsg('');
        setIsCopySuccess(false);

        let lastError = 'Failed to enable copiers.';
        for (const url of candidateUrls) {
            try {
                await tryEnableOnUrl(url);
                setIsCopyingBusy(false);
                setIsCopySuccess(true);
                setTempAdminToken('');
                setCopyStatusMsg('SUCCESS: allow_copiers is now enabled (1) on your Real account! You can now remove this temporary button.');
                return;
            } catch (err: any) {
                lastError = err?.message || lastError;
                if (lastError.startsWith('Deriv Error') || lastError.startsWith('Demo token')) {
                    break;
                }
            }
        }

        setIsCopyingBusy(false);
        setIsCopySuccess(false);
        setCopyStatusMsg(lastError);
    };

    const [tradeTypeModalState, setTradeTypeModalState] = useState(getModalState());

    const getTradeTypeModalProps = () => {
        const { tradeTypeData } = tradeTypeModalState;

        return {
            is_visible: tradeTypeModalState.isVisible,
            trade_type_display_name: tradeTypeData?.displayName || '',
            current_trade_type: tradeTypeData?.currentTradeType
                ? `${tradeTypeData.currentTradeType.tradeTypeCategory}/${tradeTypeData.currentTradeType.tradeType}`
                : 'N/A',
            current_trade_type_display_name: tradeTypeData?.currentTradeTypeDisplayName || 'N/A',
            onConfirm: handleTradeTypeConfirm,
            onCancel: handleTradeTypeCancel,
        };
    };

    let tab_value: number | string = active_tab;
    const GetHashedValue = (tab: number) => {
        tab_value = location.hash?.split('#')[1];
        if (!tab_value) return tab;
        const idx = hash.indexOf(String(tab_value));
        return idx >= 0 ? idx : tab;
    };
    const active_hash_tab = GetHashedValue(active_tab);

    React.useEffect(() => {
        setModalStateChangeCallback(new_state => {
            setTradeTypeModalState(new_state);
        });
    }, [is_loading]);

    React.useEffect(() => {
        resetUrlParamProcessing();
    }, [location.search]);

    React.useEffect(() => {
        const el_dashboard = document.getElementById('id-dbot-dashboard');
        const el_bot_builder = document.getElementById('id-bot-builder');

        const observer_dashboard = new window.IntersectionObserver(
            ([entry]) => {
                if (entry.isIntersecting) {
                    setLeftTabShadow(false);
                    return;
                }
                setLeftTabShadow(true);
            },
            { root: null, threshold: 0.5 }
        );

        const observer_bot_builder = new window.IntersectionObserver(
            ([entry]) => {
                if (entry.isIntersecting) {
                    setRightTabShadow(false);
                    return;
                }
                setRightTabShadow(true);
            },
            { root: null, threshold: 0.5 }
        );
        if (el_dashboard) observer_dashboard.observe(el_dashboard);
        if (el_bot_builder) observer_bot_builder.observe(el_bot_builder);
    }, []);

    React.useEffect(() => {
        if (connectionStatus !== CONNECTION_STATUS.OPENED) {
            const is_bot_running = document.getElementById('db-animation__stop-button') !== null;
            if (is_bot_running) {
                clear();
                stopBot();
                api_base.setIsRunning(false);
                setWebSocketState(false);
            }
        }
    }, [clear, connectionStatus, setWebSocketState, stopBot]);

    const updateTabShadowsHeight = () => {
        const botBuilderEl = document.getElementById('id-bot-builder');
        const leftShadow = document.querySelector('.tabs-shadow--left') as HTMLElement;
        const rightShadow = document.querySelector('.tabs-shadow--right') as HTMLElement;

        if (botBuilderEl && leftShadow && rightShadow) {
            const height = botBuilderEl.offsetHeight;
            leftShadow.style.height = `${height}px`;
            rightShadow.style.height = `${height}px`;
        }
    };

    React.useEffect(() => {
        let pollTimeoutId: ReturnType<typeof setTimeout> | null = null;

        if (active_tab === BOT_BUILDER) {
            requestAnimationFrame(() => {
                disableUrlParameterApplication();
                setupTradeTypeChangeListener();

                const handleTradeTypeModal = () => {
                    checkAndShowTradeTypeModal(
                        () => {
                            enableUrlParameterApplication();
                        },
                        () => {}
                    );
                };

                if (!blockly_store.is_loading) {
                    setTimeout(() => {
                        handleTradeTypeModal();
                    }, 500);
                } else {
                    let pollAttempts = 0;
                    const maxPollAttempts = 10;

                    const checkBlocklyLoaded = () => {
                        if (!blockly_store.is_loading) {
                            handleTradeTypeModal();
                            return;
                        }

                        if (pollAttempts < maxPollAttempts) {
                            pollAttempts++;
                            pollTimeoutId = setTimeout(checkBlocklyLoaded, 500);
                        } else {
                            console.warn('Blockly loading timeout after 5 seconds');
                        }
                    };

                    checkBlocklyLoaded();
                }
            });
        }

        return () => {
            if (pollTimeoutId) {
                clearTimeout(pollTimeoutId);
                pollTimeoutId = null;
            }
        };
    }, [active_tab, is_loading]);

    const injectCustomFreeBotXml = React.useCallback(
        async (
            symbol: string,
            prediction = 1,
            strategyName = 'Over 1 Under 8 - 3 Run Split Sniper'
        ): Promise<boolean> => {
            try {
                const safeSymbol = symbol && symbol.trim() ? symbol.trim() : 'R_10';
                const xmlText = buildSplitSniperXml(safeSymbol, prediction);
                const Blockly = (window as any).Blockly;
                const workspace =
                    Blockly?.derivWorkspace ||
                    Blockly?.mainWorkspace ||
                    (typeof Blockly?.getMainWorkspace === 'function' ? Blockly.getMainWorkspace() : null);

                const xmlDom = parseXmlToDom(xmlText, Blockly);
                if (!xmlDom) {
                    console.warn('[FreeBots] Unable to parse XML string into DOM.');
                    return false;
                }

                const lm = load_modal as any;
                if (typeof lm?.loadStrategyToWorkspace === 'function') {
                    await lm.loadStrategyToWorkspace({
                        id: `free_bot_${Date.now()}`,
                        name: strategyName,
                        xml: xmlText,
                        save_type: 'unsaved',
                        timestamp: Date.now(),
                    });
                }

                const activeWs =
                    Blockly?.derivWorkspace ||
                    Blockly?.mainWorkspace ||
                    (typeof Blockly?.getMainWorkspace === 'function' ? Blockly.getMainWorkspace() : workspace);

                if (activeWs && typeof Blockly?.Xml?.domToWorkspace === 'function') {
                    const currentBlocks = activeWs.getAllBlocks?.(false) || [];
                    const alreadyLoaded = currentBlocks.some((b: any) => b?.id === 'trade_def_sniper');
                    if (!alreadyLoaded) {
                        activeWs.clear?.();
                        Blockly.Xml.domToWorkspace(xmlDom, activeWs);
                    }
                    activeWs.cleanUp?.();
                    activeWs.render?.();
                    return (activeWs.getAllBlocks?.(false) || []).some(
                        (b: any) => b?.id === 'trade_def_sniper'
                    );
                }

                return false;
            } catch (e) {
                console.error('[FreeBots] Failed to inject custom Split Sniper XML:', e);
                return false;
            }
        },
        [load_modal, parseXmlToDom]
    );

    React.useEffect(() => {
        if (!pending_free_bot_load || active_tab !== BOT_BUILDER || is_loading) return;

        let cancelled = false;
        let attempts = 0;
        const maxAttempts = 15;
        let timerId: ReturnType<typeof setTimeout> | null = null;

        const tryInject = async () => {
            if (cancelled) return;
            const loaded = await injectCustomFreeBotXml(
                pending_free_bot_load.symbol,
                pending_free_bot_load.prediction,
                pending_free_bot_load.strategyName
            );
            if (cancelled) return;

            if (loaded) {
                setTimeout(async () => {
                    if (cancelled) return;
                    const Blockly = (window as any).Blockly;
                    const ws = Blockly?.derivWorkspace || Blockly?.mainWorkspace;
                    const survived = ws
                        ?.getAllBlocks?.(false)
                        ?.some((b: any) => b?.id === 'trade_def_sniper');
                    if (!survived) {
                        await injectCustomFreeBotXml(
                            pending_free_bot_load.symbol,
                            pending_free_bot_load.prediction,
                            pending_free_bot_load.strategyName
                        );
                    }
                    setActiveFreeBotId(pending_free_bot_load.id);
                    setPendingFreeBotLoad(null);
                }, 700);
                return;
            }

            attempts += 1;
            if (attempts < maxAttempts) {
                timerId = setTimeout(tryInject, 300);
            } else {
                setPendingFreeBotLoad(null);
            }
        };

        timerId = setTimeout(tryInject, 600);

        return () => {
            cancelled = true;
            if (timerId) clearTimeout(timerId);
        };
    }, [pending_free_bot_load, active_tab, is_loading, injectCustomFreeBotXml]);

    React.useEffect(() => {
        updateTabShadowsHeight();

        if (is_open) {
            setTourDialogVisibility(false);
        }
        if (init_render.current) {
            setActiveTab(Number(active_hash_tab));
            handleTabChange(Number(active_hash_tab));
            init_render.current = false;
        } else {
            const currentSearch = window.location.search;
            navigate(`${currentSearch}#${hash[active_tab] || hash[0]}`);
        }
        if (active_tour !== '') {
            setActiveTour('');
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [active_tab]);

    React.useEffect(() => {
        const trashcan_init_id = setTimeout(() => {
            const BlocklyInstance = (window as any).Blockly;
            if (active_tab === BOT_BUILDER && BlocklyInstance?.derivWorkspace?.trashcan) {
                const trashcanY = window.innerHeight - 250;
                let trashcanX;
                if (is_drawer_open) {
                    trashcanX = isDbotRTL() ? 380 : window.innerWidth - 460;
                } else {
                    trashcanX = isDbotRTL() ? 20 : window.innerWidth - 100;
                }
                BlocklyInstance.derivWorkspace.trashcan.setTrashcanPosition(trashcanX, trashcanY);
            }
        }, 100);

        return () => {
            clearTimeout(trashcan_init_id);
        };
        //eslint-disable-next-line react-hooks/exhaustive-deps
    }, [active_tab, is_drawer_open]);

    useEffect(() => {
        let timer: ReturnType<typeof setTimeout>;
        if (dashboard_strategies.length > 0) {
            timer = setTimeout(() => {
                updateWorkspaceName();
            });
        }
        return () => {
            if (timer) clearTimeout(timer);
        };
    }, [dashboard_strategies, active_tab]);

    const centerTabInContainer = React.useCallback((tab_index: number, behavior: ScrollBehavior = 'smooth') => {
        const scrollToPosition = (overrideBehavior?: ScrollBehavior) => {
            const container = document.querySelector('.dc-tabs__list') as HTMLElement | null;
            if (!container) return;

            if (tab_index === 0) {
                container.scrollLeft = 0;
                container.scrollTo({
                    left: 0,
                    behavior: overrideBehavior ?? behavior,
                });
                return;
            }

            const tabItems = Array.from(container.querySelectorAll('.dc-tabs__item')) as HTMLElement[];
            const el_tab =
                tabItems[tab_index] || (container.querySelector('.dc-tabs__active') as HTMLElement | null);

            if (!el_tab) return;

            const containerRect = container.getBoundingClientRect();
            const tabRect = el_tab.getBoundingClientRect();
            const tabCenterInList = tabRect.left - containerRect.left + tabRect.width / 2;
            const desiredScrollLeft = container.scrollLeft + tabCenterInList - containerRect.width / 2;
            const maxScrollLeft = Math.max(0, container.scrollWidth - container.clientWidth);
            const clampedScrollLeft = Math.max(0, Math.min(desiredScrollLeft, maxScrollLeft));

            container.scrollTo({
                left: clampedScrollLeft,
                behavior: overrideBehavior ?? behavior,
            });
        };

        requestAnimationFrame(() => {
            setTimeout(() => scrollToPosition(), 30);
            if (tab_index === 0) {
                setTimeout(() => scrollToPosition('auto'), 200);
            }
        });
    }, []);

    const handleTabChange = React.useCallback(
        (tab_index: number) => {
            setActiveTab(tab_index);
            if (!isDesktop) {
                centerTabInContainer(tab_index, 'smooth');
            }
        },
        [centerTabInContainer, isDesktop, setActiveTab]
    );

    useEffect(() => {
        if (!isDesktop) {
            centerTabInContainer(active_tab, 'smooth');
        }
    }, [active_tab, centerTabInContainer, isDesktop]);

    const handleLoginGeneration = async () => {
        const oauthUrl = await generateOAuthURL();
        if (oauthUrl) {
            window.location.replace(oauthUrl);
        } else {
            console.error('Failed to generate OAuth URL');
        }
    };

    const handleRunFreeBot = (bot: TFreeBotStrategy) => {
        if (bot.comingSoon) return;

        const targetSymbol = selected_free_bot_market || 'R_10';
        free_bot_alert_fired.current = false;
        prev_bot_runs.current = 0;

        const Blockly = (window as any).Blockly;
        const ws = Blockly?.derivWorkspace || Blockly?.mainWorkspace;
        if (ws?.getAllBlocks?.(false)?.some((b: any) => b?.id === 'trade_def_sniper')) {
            ws.clear?.();
        }

        setPendingFreeBotLoad({
            id: bot.id,
            symbol: targetSymbol,
            prediction: bot.prediction ?? 1,
            strategyName: bot.strategyName,
        });
        setActiveTab(BOT_BUILDER);
    };

    return (
        <React.Fragment>
            <div className='main'>
                <div
                    className={classNames('main__container', {
                        'main__container--active': active_tour && active_tab === DASHBOARD && !isDesktop,
                    })}
                >
                    <div>
                        {!isDesktop && left_tab_shadow && <span className='tabs-shadow tabs-shadow--left' />}
                        <Tabs active_index={active_tab} className='main__tabs' onTabItemClick={handleTabChange} top>
                            <div
                                label={
                                    <>
                                        <LabelPairedObjectsColumnCaptionRegularIcon
                                            height='24px'
                                            width='24px'
                                            fill='var(--text-general)'
                                        />
                                        <Localize i18n_default_text='Dashboard' />
                                    </>
                                }
                                id='id-dbot-dashboard'
                            >
                                <Dashboard handleTabChange={handleTabChange} />
                            </div>
                            <div
                                label={
                                    <>
                                        <LabelPairedPuzzlePieceTwoCaptionBoldIcon
                                            height='24px'
                                            width='24px'
                                            fill='var(--text-general)'
                                        />
                                        <Localize i18n_default_text='Bot Builder' />
                                    </>
                                }
                                id='id-bot-builder'
                            />
                            <div
                                label={
                                    <>
                                        <LabelPairedBookmarkCaptionRegularIcon
                                            height='24px'
                                            width='24px'
                                            fill='var(--text-general)'
                                        />
                                        <Localize i18n_default_text='Free Bots' />
                                    </>
                                }
                                id='id-tutorials'
                            >
                                <div className='free-bots-container'>
                                    <div className='free-bots-toolbar'>
                                        <label
                                            style={{
                                                display: 'flex',
                                                alignItems: 'center',
                                                gap: '10px',
                                                fontSize: '0.9rem',
                                                fontWeight: 600,
                                                color: 'var(--text-prominent)',
                                            }}
                                        >
                                            <span>Market</span>
                                            <select
                                                value={selected_free_bot_market}
                                                onChange={e => setSelectedFreeBotMarket(e.target.value)}
                                                style={{
                                                    padding: '8px 12px',
                                                    borderRadius: '8px',
                                                    background: 'var(--general-section-1)',
                                                    color: 'var(--text-prominent)',
                                                    border: '1px solid rgba(0, 168, 107, 0.4)',
                                                    cursor: 'pointer',
                                                }}
                                            >
                                                {VOLATILITY_OPTIONS.map(opt => (
                                                    <option key={opt.value} value={opt.value}>
                                                        {opt.label}
                                                    </option>
                                                ))}
                                            </select>
                                        </label>
                                    </div>

                                    {is_card_visible ? (
                                        <div className='free-bots-grid'>
                                            {working_strategies.map((bot, index) => {
                                                const isComingSoon = Boolean(bot.comingSoon);
                                                const isSelected = !isComingSoon && active_free_bot_id === bot.id;

                                                return (
                                                    <div
                                                        className={classNames('free-bots-card', {
                                                            'free-bots-card--active': isSelected,
                                                            'free-bots-card--coming-soon': isComingSoon,
                                                        })}
                                                        key={bot.id}
                                                    >
                                                        <div className='free-bots-header'>
                                                            <span className='strategy-tag'>STRATEGY #{index + 1}</span>
                                                            <span className='confidence-badge'>
                                                                {isComingSoon ? 'COMING SOON' : `WIN RATE ${bot.confidence}`}
                                                            </span>
                                                        </div>

                                                        <div className='free-bots-body'>
                                                            <h4 className='strategy-title'>{bot.strategyName}</h4>
                                                            <div className='strategy-details'>
                                                                <span className='market-name'>{bot.contractType}</span>
                                                                {bot.barrierLabel && (
                                                                    <>
                                                                        <span className='dot-separator'>•</span>
                                                                        <span>{bot.barrierLabel}</span>
                                                                    </>
                                                                )}
                                                                {bot.durationLabel && (
                                                                    <>
                                                                        <span className='dot-separator'>•</span>
                                                                        <span>{bot.durationLabel}</span>
                                                                    </>
                                                                )}
                                                            </div>
                                                        </div>

                                                        <button
                                                            type='button'
                                                            disabled={isComingSoon}
                                                            onClick={() => handleRunFreeBot(bot)}
                                                            className={classNames('free-bots-btn', {
                                                                'free-bots-btn--active': isSelected,
                                                                'free-bots-btn--disabled': isComingSoon,
                                                            })}
                                                        >
                                                            {isComingSoon
                                                                ? 'Coming Soon'
                                                                : isSelected
                                                                  ? 'Loaded in Workspace'
                                                                  : 'Load Bot to Workspace'}
                                                        </button>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    ) : (
                                        <div className='free-bots-closed-state'>
                                            <button
                                                type='button'
                                                onClick={() => setIsCardVisible(true)}
                                                className='free-bots-btn rescan-btn'
                                            >
                                                Show Free Bots
                                            </button>
                                        </div>
                                    )}
                                </div>
                            </div>

                            <div
                                label={
                                    <>
                                        <LabelPairedLaptopCaptionRegularIcon
                                            height='24px'
                                            width='24px'
                                            fill='var(--text-general)'
                                        />
                                        <Localize i18n_default_text='Manual Trader' />
                                    </>
                                }
                                id='id-manual-trader'
                            >
                                <ManualTraderTab />
                            </div>

                            <div
                                label={
                                    <>
                                        <LabelPairedUsersCaptionRegularIcon
                                            height='24px'
                                            width='24px'
                                            fill='var(--text-general)'
                                        />
                                        <Localize i18n_default_text='Copy Trading' />
                                    </>
                                }
                                id='id-copy-trading'
                            >
                                <div className='free-bots-container' style={{ padding: '24px' }}>
                                    <div style={{ marginBottom: '2rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1.5rem', borderBottom: '1px solid rgba(0, 168, 107, 0.2)', paddingBottom: '1.2rem' }}>
                                        <div>
                                            <h3 style={{ fontSize: '2rem', fontWeight: 800, marginBottom: '0.4rem', color: 'var(--text-prominent)', letterSpacing: '0.5px' }}>
                                                Copy Trading Hub
                                            </h3>
                                            <p style={{ color: 'var(--text-prominent)', fontSize: '1.05rem', fontWeight: 500, opacity: 0.9 }}>
                                                Mirror verified master traders and automate multi-asset execution in real-time.
                                            </p>
                                        </div>

                                        <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
                                            <input
                                                type='password'
                                                placeholder='Optional: Temp Admin Token'
                                                value={temp_admin_token}
                                                onChange={e => setTempAdminToken(e.target.value)}
                                                style={{
                                                    padding: '9px 12px',
                                                    background: 'var(--general-main-1)',
                                                    border: '1px solid rgba(245, 158, 11, 0.5)',
                                                    color: 'var(--text-prominent)',
                                                    borderRadius: '8px',
                                                    fontSize: '0.85rem',
                                                    width: '190px',
                                                }}
                                            />
                                            <button
                                                type='button'
                                                onClick={handleEnableCopiers}
                                                disabled={is_copying_busy}
                                                style={{
                                                    padding: '10px 16px',
                                                    background: is_copy_success ? '#10b981' : '#f59e0b',
                                                    color: '#000',
                                                    border: 'none',
                                                    borderRadius: '8px',
                                                    cursor: is_copying_busy ? 'wait' : 'pointer',
                                                    fontWeight: 800,
                                                    fontSize: '0.85rem',
                                                }}
                                            >
                                                {is_copying_busy ? 'Enabling...' : is_copy_success ? '✓ Copiers Enabled' : 'TEMP: Enable Copiers'}
                                            </button>

                                            <div style={{ display: 'flex', gap: '8px', background: 'rgba(0, 168, 107, 0.08)', padding: '6px', borderRadius: '12px', border: '1px solid rgba(0, 168, 107, 0.2)' }}>
                                                <button
                                                    onClick={() => setCopySubTab('discover')}
                                                    style={{ padding: '10px 18px', background: copy_sub_tab === 'discover' ? '#00a86b' : 'transparent', border: 'none', color: copy_sub_tab === 'discover' ? '#fff' : 'var(--text-prominent)', borderRadius: '8px', cursor: 'pointer', fontWeight: 700, fontSize: '0.9rem', transition: 'all 0.2s ease' }}
                                                >
                                                    Discover Masters
                                                </button>
                                                <button
                                                    onClick={() => setCopySubTab('portfolio')}
                                                    style={{ padding: '10px 18px', background: copy_sub_tab === 'portfolio' ? '#00a86b' : 'transparent', border: 'none', color: copy_sub_tab === 'portfolio' ? '#fff' : 'var(--text-prominent)', borderRadius: '8px', cursor: 'pointer', fontWeight: 700, fontSize: '0.9rem', transition: 'all 0.2s ease' }}
                                                >
                                                    Active Portfolios ({active_portfolios.length})
                                                </button>
                                                <button
                                                    onClick={() => setCopySubTab('history')}
                                                    style={{ padding: '10px 18px', background: copy_sub_tab === 'history' ? '#00a86b' : 'transparent', border: 'none', color: copy_sub_tab === 'history' ? '#fff' : 'var(--text-prominent)', borderRadius: '8px', cursor: 'pointer', fontWeight: 700, fontSize: '0.9rem', transition: 'all 0.2s ease' }}
                                                >
                                                    Trade Audit Log
                                                </button>
                                            </div>
                                        </div>
                                    </div>

                                    {copy_sub_tab === 'discover' && (
                                        <>
                                            <div style={{ background: 'var(--general-section-1)', border: '1.5px solid rgba(0, 168, 107, 0.3)', borderRadius: '1.4rem', padding: '20px 24px', marginBottom: '2.4rem', display: 'flex', gap: '24px', flexWrap: 'wrap', alignItems: 'center', boxShadow: '0 4px 16px rgba(0,0,0,0.06)' }}>
                                                <div style={{ flex: '1.2', minWidth: '220px' }}>
                                                    <label style={{ display: 'block', fontSize: '0.95rem', color: 'var(--text-prominent)', fontWeight: 700, marginBottom: '8px' }}>Global Stake Multiplier: <strong style={{ color: '#00a86b' }}>{multiplier}x</strong></label>
                                                    <input
                                                        type='range' min='0.1' max='5.0' step='0.1' value={multiplier}
                                                        onChange={(e) => setMultiplier(Number(e.target.value))}
                                                        style={{ cursor: 'pointer' }}
                                                    />
                                                </div>
                                                <div style={{ flex: '1', minWidth: '180px' }}>
                                                    <label style={{ display: 'block', fontSize: '0.9rem', color: 'var(--text-prominent)', fontWeight: 700, marginBottom: '6px' }}>Max Stake Cap ($)</label>
                                                    <input
                                                        type='number' value={maxStake} onChange={(e) => setMaxStake(e.target.value)}
                                                        style={{ width: '100%', padding: '10px 14px', background: 'var(--general-main-1)', border: '1.5px solid rgba(0, 168, 107, 0.35)', color: 'var(--text-prominent)', borderRadius: '8px', fontSize: '1rem', fontWeight: 600 }}
                                                    />
                                                </div>
                                                <div style={{ flex: '1', minWidth: '180px' }}>
                                                    <label style={{ display: 'block', fontSize: '0.9rem', color: 'var(--text-prominent)', fontWeight: 700, marginBottom: '6px' }}>Daily Stop-Loss ($)</label>
                                                    <input
                                                        type='number' value={stopLoss} onChange={(e) => setStopLoss(e.target.value)}
                                                        style={{ width: '100%', padding: '10px 14px', background: 'var(--general-main-1)', border: '1.5px solid rgba(0, 168, 107, 0.35)', color: 'var(--text-prominent)', borderRadius: '8px', fontSize: '1rem', fontWeight: 600 }}
                                                    />
                                                </div>
                                                <div style={{ flex: '1', minWidth: '160px' }}>
                                                    <label style={{ display: 'block', fontSize: '0.9rem', color: 'var(--text-prominent)', fontWeight: 700, marginBottom: '6px' }}>Risk Filter</label>
                                                    <select
                                                        value={riskFilter}
                                                        onChange={(e) => setRiskFilter(e.target.value as any)}
                                                        style={{ width: '100%', padding: '10px 12px', background: 'var(--general-main-1)', border: '1.5px solid rgba(0, 168, 107, 0.35)', color: 'var(--text-prominent)', borderRadius: '8px', fontSize: '0.95rem', fontWeight: 600, cursor: 'pointer' }}
                                                    >
                                                        <option value='ALL'>All Risk Profiles</option>
                                                        <option value='Low'>Low Risk Only</option>
                                                        <option value='Medium'>Medium Risk Only</option>
                                                        <option value='High'>High Risk Only</option>
                                                    </select>
                                                </div>
                                            </div>

                                            {copy_status_msg && (
                                                <div style={{ color: is_copy_success ? '#10b981' : '#f44336', marginBottom: '16px', fontWeight: 700, fontSize: '0.95rem' }}>
                                                    {copy_status_msg}
                                                </div>
                                            )}

                                            <div className='free-bots-grid'>
                                                {master_traders
                                                    .filter(trader => riskFilter === 'ALL' || trader.risk === riskFilter)
                                                    .map((trader, index) => (
                                                        <div
                                                            className='free-bots-card'
                                                            key={trader.id}
                                                            style={{
                                                                background: 'var(--general-section-1)',
                                                                border: '1.5px solid rgba(0, 168, 107, 0.4)',
                                                                borderRadius: '0.75rem',
                                                                padding: '1.1rem 1.3rem',
                                                                display: 'flex',
                                                                flexDirection: 'column',
                                                                justifyContent: 'space-between',
                                                                gap: '0.6rem',
                                                                boxSizing: 'border-box',
                                                                maxHeight: '399px',
                                                                overflow: 'hidden'
                                                            }}
                                                        >
                                                            <div className='free-bots-header' style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.2rem' }}>
                                                                <span className='strategy-tag' style={{ fontSize: '0.75rem', fontWeight: 800 }}>MASTER #{index + 1}</span>
                                                                <span className='confidence-badge' style={{ background: trader.risk === 'Low' ? 'rgba(76, 175, 80, 0.18)' : trader.risk === 'Medium' ? 'rgba(33, 150, 243, 0.18)' : 'rgba(255, 152, 0, 0.18)', color: trader.risk === 'Low' ? '#4caf50' : trader.risk === 'Medium' ? '#2196f3' : '#ff9800', fontSize: '0.75rem', fontWeight: 700, padding: '0.2rem 0.6rem', borderRadius: '6px' }}>
                                                                    {trader.risk} Risk
                                                                </span>
                                                            </div>

                                                            <div className='free-bots-body' style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                                                                <h4 className='strategy-title' style={{ fontSize: '1rem', fontWeight: 700, color: 'var(--text-prominent)', margin: 0, lineHeight: 1.2 }}>{trader.name}</h4>
                                                                <p className='strategy-description' style={{ fontSize: '0.8rem', color: 'var(--text-prominent)', opacity: 0.9, fontWeight: 500, margin: 0 }}>
                                                                    Created by <strong style={{ color: '#00a86b' }}>{trader.creator}</strong> • {trader.copiersCount} copiers
                                                                </p>

                                                                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', marginTop: '6px' }}>
                                                                    <div style={{ background: 'rgba(0, 168, 107, 0.08)', border: '1px solid rgba(0, 168, 107, 0.25)', padding: '6px 10px', borderRadius: '6px', textAlign: 'center' }}>
                                                                        <span style={{ display: 'block', fontSize: '0.65rem', color: 'var(--text-general)', fontWeight: 600, textTransform: 'uppercase' }}>Win Rate</span>
                                                                        <span style={{ fontSize: '0.9rem', fontWeight: 800, color: 'var(--text-prominent)' }}>{trader.winRate}</span>
                                                                    </div>
                                                                    <div style={{ background: 'rgba(76, 175, 80, 0.1)', border: '1px solid rgba(76, 175, 80, 0.3)', padding: '6px 10px', borderRadius: '6px', textAlign: 'center' }}>
                                                                        <span style={{ display: 'block', fontSize: '0.65rem', color: 'var(--text-general)', fontWeight: 600, textTransform: 'uppercase' }}>30D ROI</span>
                                                                        <span style={{ fontSize: '0.9rem', fontWeight: 800, color: '#4caf50' }}>{trader.roi30d}</span>
                                                                    </div>
                                                                </div>

                                                                <div style={{ marginTop: '4px', fontSize: '0.8rem', color: 'var(--text-less-prominent)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                                                    <span>Primary Asset:</span>
                                                                    <strong style={{ color: 'var(--text-prominent)' }}>{trader.asset}</strong>
                                                                </div>
                                                            </div>

                                                            <button
                                                                onClick={() => handleStartCopy(trader)}
                                                                disabled={is_copying_busy}
                                                                className='free-bots-btn'
                                                                style={{
                                                                    marginTop: '0.6rem',
                                                                    background: '#00a86b',
                                                                    color: '#fff',
                                                                    border: 'none',
                                                                    fontWeight: 800,
                                                                    padding: '0.7rem',
                                                                    borderRadius: '0.4rem',
                                                                    cursor: is_copying_busy ? 'not-allowed' : 'pointer',
                                                                    opacity: is_copying_busy ? 0.7 : 1,
                                                                    fontSize: '0.85rem',
                                                                    transition: 'all 0.2s ease',
                                                                    width: '100%',
                                                                    height: '2.2rem'
                                                                }}
                                                            >
                                                                {is_copying_busy ? 'Connecting...' : 'Copy Strategy Now'}
                                                            </button>
                                                        </div>
                                                    ))}
                                            </div>
                                        </>
                                    )}

                                    {copy_sub_tab === 'portfolio' && (
                                        <div>
                                            {active_portfolios.length === 0 ? (
                                                <div className='free-bots-closed-state' style={{ padding: '60px', textAlign: 'center', background: 'var(--general-section-1)', borderRadius: '1.4rem', border: '1.5px dashed rgba(0, 168, 107, 0.3)' }}>
                                                    <p style={{ marginBottom: '16px', fontSize: '1.1rem', fontWeight: 600 }}>You are not currently copying any master traders.</p>
                                                    <button onClick={() => setCopySubTab('discover')} className='free-bots-btn rescan-btn' style={{ background: '#00a86b', color: '#fff', border: 'none', padding: '10px 20px', borderRadius: '8px', fontWeight: 700 }}>
                                                        Discover Strategies
                                                    </button>
                                                </div>
                                            ) : (
                                                <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                                                    {active_portfolios.map(item => (
                                                        <div key={item.id} style={{ background: 'var(--general-section-1)', border: '1.5px solid rgba(0, 168, 107, 0.4)', borderRadius: '1.4rem', padding: '20px 24px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1.5rem', boxShadow: '0 4px 16px rgba(0,0,0,0.06)' }}>
                                                            <div>
                                                                <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '6px' }}>
                                                                    <span style={{ width: '10px', height: '10px', borderRadius: '50%', background: '#4caf50', display: 'inline-block', boxShadow: '0 0 8px #4caf50' }} />
                                                                    <h4 style={{ color: 'var(--text-prominent)', fontSize: '1.2rem', fontWeight: 800 }}>{item.name}</h4>
                                                                </div>
                                                                <p style={{ color: 'var(--text-prominent)', fontSize: '0.95rem', fontWeight: 500, opacity: 0.9 }}>
                                                                    Allocation: <strong>{item.allocation}</strong> • Multiplier: <strong>{multiplier}x</strong> • Max Stake: <strong>${maxStake}</strong>
                                                                </p>
                                                            </div>
                                                            <div style={{ display: 'flex', alignItems: 'center', gap: '24px' }}>
                                                                <div style={{ textAlign: 'right', background: 'rgba(76, 175, 80, 0.08)', padding: '8px 16px', borderRadius: '8px', border: '1px solid rgba(76, 175, 80, 0.2)' }}>
                                                                    <span style={{ display: 'block', fontSize: '0.75rem', color: 'var(--text-general)', fontWeight: 700, textTransform: 'uppercase' }}>Live P&L</span>
                                                                    <span style={{ fontSize: '1.15rem', fontWeight: 800, color: '#4caf50' }}>{item.pnl}</span>
                                                                </div>
                                                                <button
                                                                    onClick={() => handleStopCopy(item.id)}
                                                                    style={{ padding: '10px 18px', background: 'rgba(244, 67, 54, 0.15)', border: '1px solid rgba(244, 67, 54, 0.4)', color: '#f44336', borderRadius: '8px', cursor: 'pointer', fontSize: '0.9rem', fontWeight: 700, transition: 'all 0.2s ease' }}
                                                                >
                                                                    Unlink Master
                                                                </button>
                                                            </div>
                                                        </div>
                                                    ))}
                                                </div>
                                            )}
                                        </div>
                                    )}

                                    {copy_sub_tab === 'history' && (
                                        <div style={{ background: 'var(--general-section-1)', border: '1.5px solid rgba(0, 168, 107, 0.35)', borderRadius: '1.4rem', padding: '24px', boxShadow: '0 4px 16px rgba(0,0,0,0.06)' }}>
                                            <h4 style={{ fontSize: '1.2rem', fontWeight: 800, color: 'var(--text-prominent)', marginBottom: '16px' }}>Executed Mirror Trades Audit Log</h4>
                                            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                                                {trade_history.map(tx => (
                                                    <div key={tx.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 16px', background: 'var(--general-main-1)', borderRadius: '10px', border: '1px solid rgba(255,255,255,0.08)' }}>
                                                        <div>
                                                            <div style={{ display: 'flex', gap: '10px', alignItems: 'center', marginBottom: '4px' }}>
                                                                <span style={{ fontSize: '0.8rem', color: 'var(--text-general)', fontWeight: 700 }}>{tx.time}</span>
                                                                <span style={{ fontSize: '0.85rem', fontWeight: 700, background: 'rgba(0,168,107,0.15)', color: '#00a86b', padding: '2px 8px', borderRadius: '4px' }}>{tx.type}</span>
                                                            </div>
                                                            <span style={{ fontSize: '0.95rem', fontWeight: 700, color: 'var(--text-prominent)' }}>{tx.master}</span>
                                                        </div>
                                                        <div style={{ textAlign: 'right' }}>
                                                            <span style={{ display: 'block', fontSize: '0.85rem', color: 'var(--text-general)', fontWeight: 600 }}>Stake: {tx.stake}</span>
                                                            <span style={{ fontSize: '1rem', fontWeight: 800, color: tx.status === 'Won' ? '#4caf50' : '#f44336' }}>{tx.pnl} ({tx.status})</span>
                                                        </div>
                                                    </div>
                                                ))}
                                            </div>
                                        </div>
                                    )}
                                </div>
                            </div>

                            <div
                                label={
                                    <>
                                        <LabelPairedChartLineCaptionRegularIcon
                                            height='24px'
                                            width='24px'
                                            fill='var(--text-general)'
                                        />
                                        <Localize i18n_default_text='Charts' />
                                    </>
                                }
                                id={
                                    is_chart_modal_visible || is_trading_view_modal_visible
                                        ? 'id-charts--disabled'
                                        : 'id-charts'
                                }
                            >
                                <Suspense
                                    fallback={<ChunkLoader message={localize('Please wait, loading chart...')} />}
                                >
                                    <ChartWrapper show_digits_stats={false} />
                                </Suspense>
                            </div>
                        </Tabs>
                        {!isDesktop && right_tab_shadow && <span className='tabs-shadow tabs-shadow--right' />}
                    </div>
                </div>
            </div>
            <DesktopWrapper>
                <div className='main__run-strategy-wrapper'>
                    <RunStrategy />
                    <RunPanel />
                </div>
                <ChartModal />
                <TradingViewModal />
            </DesktopWrapper>
            <MobileWrapper>{!is_open && <RunPanel />}</MobileWrapper>
            <Dialog
                cancel_button_text={cancel_button_text || localize('Cancel')}
                className='dc-dialog__wrapper--fixed'
                confirm_button_text={ok_button_text || localize('Ok')}
                has_close_icon
                is_mobile_full_width={false}
                is_visible={is_dialog_open}
                onCancel={onCancelButtonClick}
                onClose={onCloseDialog}
                onConfirm={onOkButtonClick || onCloseDialog}
                portal_element_id='modal_root'
                title={title}
                login={handleLoginGeneration}
                dismissable={dismissable}
                is_closed_on_cancel={is_closed_on_cancel}
            >
                {message}
            </Dialog>

            {(() => {
                const modalProps = getTradeTypeModalProps();
                return (
                    <TradeTypeConfirmationModal
                        is_visible={modalProps.is_visible}
                        trade_type_display_name={modalProps.trade_type_display_name}
                        current_trade_type={modalProps.current_trade_type}
                        current_trade_type_display_name={modalProps.current_trade_type_display_name}
                        onConfirm={modalProps.onConfirm}
                        onCancel={modalProps.onCancel}
                    />
                );
            })()}
        </React.Fragment>
    );
});

AppWrapper.displayName = 'AppWrapper';

export default AppWrapper;
