/* [AI] - Analytics removed - utility functions moved to @/utils/account-helpers */
import { getAccountId, getAccountType, isDemoAccount, removeUrlParameter } from '@/utils/account-helpers';
/* [/AI] */
import CommonStore from '@/stores/common-store';
import { DerivWSAccountsService } from '@/services/derivws-accounts.service';
import { TAuthData } from '@/types/api-types';
import { clearAuthData } from '@/utils/auth-utils';
import { handleBackendError, isBackendError } from '@/utils/error-handler';
import { activeSymbolsProcessorService } from '../../../../services/active-symbols-processor.service';
import { observer as globalObserver } from '../../utils/observer';
import { doUntilDone, socket_state } from '../tradeEngine/utils/helpers';
import { ScannerBridge } from '@/Aiscanner/scannerBridge';
import {
    CONNECTION_STATUS,
    setAccountList,
    setAuthData,
    setConnectionStatus,
    setIsAuthorized,
    setIsAuthorizing,
} from './observables/connection-status-stream';
import ApiHelpers from './api-helpers';
import { generateDerivApiInstance, V2GetActiveAccountId } from './appId';
import chart_api from './chart-api';

type CurrentSubscription = {
    id: string;
    unsubscribe: () => void;
};

type SubscriptionPromise = Promise<{
    subscription: CurrentSubscription;
}>;

export type SettledTradeRecord = {
    contract_id: number;
    symbol: string;
    contract_type: string;
    buy_price: number;
    profit: number;
    currency: string;
    settled_at: number;
};

type TApiBaseApi = {
    connection: {
        readyState: keyof typeof socket_state;
        addEventListener: (event: string, callback: () => void) => void;
        removeEventListener: (event: string, callback: () => void) => void;
        onmessage?: (event: MessageEvent) => void;
    };
    send: (data: unknown) => void;
    disconnect: () => void;
    authorize: (token: string) => Promise<{ authorize: TAuthData; error: unknown }>;

    onMessage: () => {
        subscribe: (callback: (message: unknown) => void) => {
            unsubscribe: () => void;
        };
    };
} & ReturnType<typeof generateDerivApiInstance>;

class APIBase {
    api: TApiBaseApi | null = null;
    token: string = '';
    account_id: string = '';
    pip_sizes = {};
    account_info = {};
    is_running = false;
    subscriptions: CurrentSubscription[] = [];
    time_interval: ReturnType<typeof setInterval> | null = null;
    has_active_symbols = false;
    is_stopping = false;
    active_symbols: any[] = [];
    current_auth_subscriptions: SubscriptionPromise[] = [];
    is_authorized = false;
    active_symbols_promise: Promise<any[] | undefined> | null = null;
    common_store: CommonStore | undefined;
    reconnection_attempts: number = 0;

    // Tracking timestamp for active R_10 live feed ticks
    last_r10_tick_timestamp: number = 0;

    // Cumulative session P&L tracking
    session_pnl: number = 0;
    session_currency: string = 'USD';
    session_trades: SettledTradeRecord[] = [];
    settled_contract_ids: Set<number> = new Set();

    private readonly ACTIVE_SYMBOLS_TIMEOUT_MS = 10000;
    private readonly ENRICHMENT_TIMEOUT_MS = 10000;
    private readonly MAX_RECONNECTION_ATTEMPTS = 5;

    private getSessionStorageKey(loginid: string): string {
        return `deriv_session_trades_${loginid}`;
    }

    private syncAccountBalanceAcrossStores(loginid: string, balanceValue: number, currency?: string) {
        if (!loginid || Number.isNaN(balanceValue)) return;

        const currentClientStore = globalObserver.getState('client.store') as any;

        if (currentClientStore?.all_accounts_balance?.accounts?.[loginid]) {
            currentClientStore.all_accounts_balance = {
                ...currentClientStore.all_accounts_balance,
                accounts: {
                    ...currentClientStore.all_accounts_balance.accounts,
                    [loginid]: {
                        ...currentClientStore.all_accounts_balance.accounts[loginid],
                        balance: balanceValue,
                    },
                },
            };
        }

        if (currentClientStore?.accounts?.[loginid]) {
            currentClientStore.accounts[loginid] = {
                ...currentClientStore.accounts[loginid],
                balance: balanceValue,
            };
        }

        if (this.account_id && loginid === this.account_id) {
            this.account_info = {
                ...this.account_info,
                balance: balanceValue,
                currency: currency || (this.account_info as any)?.currency || this.session_currency || 'USD',
                loginid,
            };

            if (currentClientStore) {
                if (typeof currentClientStore.setBalance === 'function') {
                    currentClientStore.setBalance(balanceValue.toFixed(2));
                } else if ('balance' in currentClientStore) {
                    currentClientStore.balance = balanceValue.toFixed(2);
                }
            }
        }

        // Keep client_account_details and connection-status-stream accountList synced
        try {
            const rawDetails = localStorage.getItem('client_account_details');
            let parsedList: any[] = rawDetails ? JSON.parse(rawDetails) : [];

            if (!Array.isArray(parsedList) || parsedList.length === 0) {
                const storedAccounts = DerivWSAccountsService.getStoredAccounts();
                if (Array.isArray(storedAccounts) && storedAccounts.length > 0) {
                    parsedList = storedAccounts
                        .filter(a => !a.status || a.status === 'active')
                        .map(a => ({
                            balance: parseFloat(a.balance) || 0,
                            currency: a.currency || 'USD',
                            is_virtual: a.account_type === 'demo' ? 1 : 0,
                            loginid: a.account_id,
                        }));
                }
            }

            if (Array.isArray(parsedList) && parsedList.length > 0) {
                const updatedList = parsedList.map((acc: any) =>
                    acc?.loginid === loginid
                        ? {
                              ...acc,
                              balance: balanceValue,
                              currency: currency || acc.currency || 'USD',
                          }
                        : acc
                );
                localStorage.setItem('client_account_details', JSON.stringify(updatedList));
                setAccountList(updatedList);
            }
        } catch {
            // Ignore storage errors
        }

        // Also update deriv_accounts in sessionStorage if present
        try {
            const rawSessionAccounts = sessionStorage.getItem('deriv_accounts');
            if (rawSessionAccounts) {
                const sessionAccounts = JSON.parse(rawSessionAccounts);
                if (Array.isArray(sessionAccounts)) {
                    const updatedSession = sessionAccounts.map((acc: any) =>
                        acc?.account_id === loginid || acc?.loginid === loginid
                            ? { ...acc, balance: String(balanceValue) }
                            : acc
                    );
                    sessionStorage.setItem('deriv_accounts', JSON.stringify(updatedSession));
                }
            }
        } catch {
            // Ignore sessionStorage errors
        }
    }

    private loadSessionPnl(loginid: string, currency = 'USD') {
        this.session_currency = currency;
        this.session_trades = [];
        this.settled_contract_ids.clear();
        this.session_pnl = 0;

        if (loginid) {
            try {
                sessionStorage.removeItem(this.getSessionStorageKey(loginid));
            } catch {
                // Ignore storage errors
            }
        }

        this.emitPnlUpdate(0, currency, true);
    }

    private saveSessionPnl(loginid: string) {
        if (!loginid) return;
        try {
            sessionStorage.setItem(this.getSessionStorageKey(loginid), JSON.stringify(this.session_trades));
        } catch (error) {
            console.warn('[APIBase] Failed to persist session trades:', error);
        }
    }

    resetSessionPnl(currency = this.session_currency || 'USD') {
        this.session_pnl = 0;
        this.session_trades = [];
        this.settled_contract_ids.clear();

        if (this.account_id) {
            try {
                sessionStorage.removeItem(this.getSessionStorageKey(this.account_id));
            } catch {
                // Ignore storage errors
            }
        }

        this.emitPnlUpdate(0, currency, true);
    }

    private emitPnlUpdate(totalPnl: number, currency: string, isSold: boolean) {
        const formattedPnl = `${totalPnl >= 0 ? '+' : ''}${totalPnl.toFixed(2)} ${currency}`;
        window.dispatchEvent(
            new CustomEvent('deriv_pnl_update', {
                detail: {
                    pnl: formattedPnl,
                    rawPnl: totalPnl,
                    currency,
                    isSold,
                    tradeCount: this.session_trades.length,
                },
            })
        );
    }

    unsubscribeAllSubscriptions = () => {
        this.current_auth_subscriptions?.forEach(subscription_promise => {
            Promise.resolve(subscription_promise)
                .then(({ subscription }) => {
                    if (subscription?.id) {
                        this.api?.send({
                            forget: subscription.id,
                        });
                    }
                })
                .catch(() => {
                    // Ignore already-failed subscription promises during teardown
                });
        });
        this.current_auth_subscriptions = [];
    };

    onsocketopen() {
        setConnectionStatus(CONNECTION_STATUS.OPENED);
        this.reconnection_attempts = 0;

        const currentClientStore = globalObserver.getState('client.store');
        if (currentClientStore) {
            currentClientStore.setIsAccountRegenerating(false);
        }

        void this.handleTokenExchangeIfNeeded().catch(err => {
            console.warn('[APIBase] Token exchange/authorization handled safely:', err);
        });
    }

    private async handleTokenExchangeIfNeeded() {
        const urlParams = new URLSearchParams(window.location.search);
        const account_id = urlParams.get('account_id');
        const accountType = urlParams.get('account_type');

        if (account_id) {
            localStorage.setItem('active_loginid', account_id);
            removeUrlParameter('account_id');
        }
        if (accountType) {
            localStorage.setItem('account_type', accountType);
            removeUrlParameter('account_type');
        }

        let activeAccountId: string | null = getAccountId();

        if (!activeAccountId) {
            try {
                const storedAccounts = sessionStorage.getItem('deriv_accounts');
                if (storedAccounts) {
                    const accounts = JSON.parse(storedAccounts);
                    if (accounts && accounts.length > 0 && accounts[0].account_id) {
                        const accountId = accounts[0].account_id as string;
                        activeAccountId = accountId;
                        localStorage.setItem('active_loginid', accountId);

                        const isDemo = accountId.startsWith('VRT') || accountId.startsWith('VRTC');
                        localStorage.setItem('account_type', isDemo ? 'demo' : 'real');
                    }
                }
            } catch (error) {
                console.error('[APIBase] Error reading accounts from sessionStorage:', error);
            }
        }

        if (activeAccountId) {
            setIsAuthorizing(true);
            await this.authorizeAndSubscribe();
        }
    }

    onsocketclose() {
        setConnectionStatus(CONNECTION_STATUS.CLOSED);
        this.reconnectIfNotConnected();
    }

    async init(force_create_connection = false) {
        this.toggleRunButton(true);

        if (this.api) {
            this.unsubscribeAllSubscriptions();
        }

        if (!force_create_connection) {
            this.reconnection_attempts = 0;
        }

        if (!this.api || this.api?.connection.readyState !== 1 || force_create_connection) {
            if (this.api?.connection) {
                ApiHelpers.disposeInstance();
                setConnectionStatus(CONNECTION_STATUS.CLOSED);
                this.api.disconnect();
                this.api.connection.removeEventListener('open', this.onsocketopen.bind(this));
                this.api.connection.removeEventListener('close', this.onsocketclose.bind(this));
            }

            this.api = await generateDerivApiInstance();

            this.api?.connection.addEventListener('open', this.onsocketopen.bind(this));
            this.api?.connection.addEventListener('close', this.onsocketclose.bind(this));

            // [AI] - Direct Native WebSocket Interceptor for Ticks, Balance & Cumulative Session P&L
            if (this.api && this.api.connection) {
                const originalOnMessage = this.api.connection.onmessage;
                this.api.connection.onmessage = (event: MessageEvent) => {
                    if (originalOnMessage) {
                        if (typeof originalOnMessage === 'function') {
                            originalOnMessage.call(this.api.connection, event);
                        }
                    }

                    try {
                        const data = JSON.parse(event.data);

                        // Sync live balance updates directly into account_info, client.store, and accountList
                        if (data && data.msg_type === 'balance' && data.balance) {
                            const balData = data.balance;
                            const nextBalance = Number(balData.balance);
                            const nextCurrency = balData.currency || this.session_currency || 'USD';
                            const nextLoginId = balData.loginid || this.account_id || '';

                            if (!Number.isNaN(nextBalance) && nextLoginId) {
                                this.syncAccountBalanceAcrossStores(nextLoginId, nextBalance, nextCurrency);
                            }

                            // Also handle multi-account balance payloads if returned
                            if (balData.accounts && typeof balData.accounts === 'object') {
                                Object.entries(balData.accounts).forEach(([accId, info]: [string, any]) => {
                                    const accBal = Number(info?.balance);
                                    if (accId && !Number.isNaN(accBal)) {
                                        this.syncAccountBalanceAcrossStores(accId, accBal, info?.currency);
                                    }
                                });
                            }
                        }

                        // Capture proposal open contract stream for cumulative session P&L (Wins & Losses)
                        if (data && data.msg_type === 'proposal_open_contract' && data.proposal_open_contract) {
                            const contract = data.proposal_open_contract;
                            const contractId = Number(contract.contract_id);
                            const isSold = Number(contract.is_sold) === 1;
                            const profit = Number(contract.profit ?? 0);
                            const currency = contract.currency || this.session_currency || 'USD';

                            if (isSold && contractId && !this.settled_contract_ids.has(contractId)) {
                                this.settled_contract_ids.add(contractId);
                                this.session_pnl += profit;

                                this.session_trades.push({
                                    contract_id: contractId,
                                    symbol: contract.underlying || contract.symbol || '',
                                    contract_type: contract.contract_type || '',
                                    buy_price: Number(contract.buy_price || 0),
                                    profit,
                                    currency,
                                    settled_at: Date.now(),
                                });

                                this.saveSessionPnl(this.account_id);
                            }

                            const openUnrealized = !isSold ? profit : 0;
                            const displayTotal = this.session_pnl + openUnrealized;
                            this.emitPnlUpdate(displayTotal, currency, isSold);
                        }

                        if (data && data.msg_type === 'tick' && data.tick) {
                            if (data.tick.symbol === 'R_10') {
                                this.last_r10_tick_timestamp = Date.now();
                            }

                            ScannerBridge.pushTick(data.tick.symbol, Number(data.tick.quote));

                            window.dispatchEvent(
                                new CustomEvent('deriv_live_tick', {
                                    detail: {
                                        symbol: data.tick.symbol,
                                        price: data.tick.quote,
                                    },
                                })
                            );
                        }
                    } catch (err) {
                        // Ignore parse errors from non-JSON frames
                    }
                };
            }
            // [/AI]

            const currentClientStore = globalObserver.getState('client.store');
            if (currentClientStore) {
                const active_login_id = getAccountId();
                if (active_login_id) {
                    currentClientStore.setWebSocketLoginId(active_login_id);
                }
            }
        }

        const hasAccountID = V2GetActiveAccountId();

        if (!this.has_active_symbols && !hasAccountID) {
            this.active_symbols_promise = this.getActiveSymbols()
                .then(() => undefined)
                .catch(err => {
                    console.warn('[APIBase] Initial getActiveSymbols rejected safely:', err);
                    return undefined;
                });
        }

        this.initEventListeners();

        if (this.time_interval) clearInterval(this.time_interval);
        this.time_interval = null;

        chart_api.init(force_create_connection);
    }

    getConnectionStatus() {
        if (this.api?.connection) {
            const ready_state = this.api.connection.readyState;
            return socket_state[ready_state as keyof typeof socket_state] || 'Unknown';
        }
        return 'Socket not initialized';
    }

    // Helper method for HeaderMetrics to check if R_10 feed is actively streaming
    isR10FeedLive(): boolean {
        return Date.now() - this.last_r10_tick_timestamp < 3000;
    }

    terminate() {
        if (this.api) this.api.disconnect();
    }

    initEventListeners() {
        if (window) {
            window.addEventListener('online', this.reconnectIfNotConnected);
            window.addEventListener('focus', this.reconnectIfNotConnected);
        }
    }

    async createNewInstance(account_id: string) {
        if (this.account_id !== account_id) {
            await this.init();
        }
    }

    reconnectIfNotConnected = () => {
        if (this.api?.connection?.readyState && this.api?.connection?.readyState > 1) {
            this.reconnection_attempts += 1;

            if (this.reconnection_attempts >= this.MAX_RECONNECTION_ATTEMPTS) {
                this.reconnection_attempts = 0;
                setIsAuthorized(false);
                setAccountList([]);
                setAuthData(null);

                localStorage.removeItem('active_loginid');
                localStorage.removeItem('account_type');
                localStorage.removeItem('accountsList');
                localStorage.removeItem('clientAccounts');
            }

            void this.init(true).catch(err => {
                console.warn('[APIBase] Reconnect init rejected safely:', err);
            });
        }
    };

    async authorizeAndSubscribe() {
        if (!this.api) return;

        const previousAccountId = this.account_id;
        this.account_id = getAccountId() || '';
        setIsAuthorizing(true);

        try {
            const { balance, error } = await this.api.balance();

            if (error) {
                const errorMessage = isBackendError(error)
                    ? handleBackendError(error)
                    : error.message || 'Authorization failed';

                console.error('Authorization error:', errorMessage);
                setIsAuthorizing(false);
                return { ...error, localizedMessage: errorMessage };
            }

            const resolvedLoginId = balance?.loginid || this.account_id;
            const resolvedCurrency = balance?.currency || 'USD';
            const liveActiveBalance =
                typeof balance?.balance !== 'undefined' && !Number.isNaN(Number(balance.balance))
                    ? Number(balance.balance)
                    : undefined;
            this.account_id = resolvedLoginId;

            if (resolvedLoginId !== previousAccountId || this.settled_contract_ids.size === 0) {
                this.loadSessionPnl(resolvedLoginId, resolvedCurrency);
            }

            this.account_info = {
                balance: liveActiveBalance ?? balance?.balance,
                currency: resolvedCurrency,
                loginid: resolvedLoginId,
            };
            this.token = resolvedLoginId;

            const account_type = getAccountType(resolvedLoginId);
            const currentAccount = resolvedLoginId
                ? {
                      balance: liveActiveBalance ?? balance?.balance ?? 0,
                      currency: resolvedCurrency,
                      is_virtual: account_type === 'real' ? 0 : 1,
                      loginid: resolvedLoginId,
                  }
                : null;

            // Merge previously cached client_account_details with DerivWSAccountsService and override active account with fresh liveActiveBalance
            let cachedDetailsMap: Record<string, number> = {};
            try {
                const rawCached = localStorage.getItem('client_account_details');
                if (rawCached) {
                    const parsedCached = JSON.parse(rawCached);
                    if (Array.isArray(parsedCached)) {
                        parsedCached.forEach((item: any) => {
                            if (item?.loginid && typeof item?.balance === 'number' && !Number.isNaN(item.balance)) {
                                cachedDetailsMap[item.loginid] = item.balance;
                            }
                        });
                    }
                }
            } catch {
                // Ignore parse errors
            }

            const storedAccounts = DerivWSAccountsService.getStoredAccounts();
            const accountList =
                storedAccounts && storedAccounts.length > 0
                    ? storedAccounts
                          .filter(a => !a.status || a.status === 'active')
                          .map(a => {
                              const isCurrent = a.account_id === resolvedLoginId;
                              const resolvedBal =
                                  isCurrent && typeof liveActiveBalance === 'number'
                                      ? liveActiveBalance
                                      : typeof cachedDetailsMap[a.account_id] === 'number'
                                        ? cachedDetailsMap[a.account_id]
                                        : parseFloat(a.balance) || 0;

                              return {
                                  balance: resolvedBal,
                                  currency: (isCurrent ? resolvedCurrency : a.currency) || 'USD',
                                  is_virtual: a.account_type === 'demo' ? 1 : 0,
                                  loginid: a.account_id,
                              };
                          })
                    : currentAccount
                      ? [currentAccount]
                      : [];

            setAccountList(accountList);
            setAuthData({
                balance: liveActiveBalance ?? balance?.balance,
                currency: resolvedCurrency,
                loginid: resolvedLoginId,
                is_virtual: account_type === 'real' ? 0 : 1,
                account_list: accountList,
            });

            if (typeof liveActiveBalance === 'number' && resolvedLoginId) {
                this.syncAccountBalanceAcrossStores(resolvedLoginId, liveActiveBalance, resolvedCurrency);
            }

            const isDemo = isDemoAccount(resolvedLoginId);

            if (isDemo) {
                localStorage.setItem('account_type', 'demo');
            } else {
                localStorage.setItem('account_type', 'real');
            }

            globalObserver.emit('api.authorize', {
                account_list: accountList,
                current_account: {
                    loginid: resolvedLoginId,
                    currency: resolvedCurrency,
                    is_virtual: account_type === 'real' ? 0 : 1,
                    balance: liveActiveBalance,
                },
            });

            const currentClientStore = globalObserver.getState('client.store');
            if (currentClientStore && resolvedLoginId) {
                currentClientStore.setWebSocketLoginId(resolvedLoginId);
            }

            setIsAuthorized(true);
            this.is_authorized = true;
            localStorage.setItem('client_account_details', JSON.stringify(accountList));
            localStorage.setItem('client.country', balance?.country);

            if (resolvedLoginId) {
                localStorage.setItem('active_loginid', resolvedLoginId);
            }

            if (this.has_active_symbols) {
                this.toggleRunButton(false);
            } else {
                this.active_symbols_promise = this.getActiveSymbols().catch(err => {
                    console.warn('[APIBase] Post-auth getActiveSymbols rejected safely:', err);
                    return undefined;
                });
            }
            void this.subscribe().catch(err => {
                console.warn('[APIBase] Stream subscribe rejected safely:', err);
            });
        } catch (e) {
            this.is_authorized = false;
            clearAuthData();
            setIsAuthorized(false);
            globalObserver.emit('Error', e);
        } finally {
            setIsAuthorizing(false);
        }
    }

    async subscribe() {
        const subscribeToStream = (streamName: string) => {
            return doUntilDone(
                () => {
                    const subscription = this.api?.send({
                        [streamName]: 1,
                        subscribe: 1,
                    });

                    if (subscription) {
                        this.current_auth_subscriptions.push(subscription);
                    }
                    return subscription;
                },
                [],
                this
            );
        };

        const streamsToSubscribe = ['balance', 'transaction', 'proposal_open_contract'];

        await Promise.all(streamsToSubscribe.map(subscribeToStream));
    }

    getActiveSymbols = async () => {
        if (!this.api) {
            throw new Error('API connection not available for fetching active symbols');
        }

        try {
            const timeout = new Promise((_, reject) =>
                setTimeout(() => reject(new Error('Active symbols fetch timeout')), this.ACTIVE_SYMBOLS_TIMEOUT_MS)
            );

            const activeSymbolsPromise = doUntilDone(() => this.api?.send({ active_symbols: 'brief' }), [], this);

            const apiResult = await Promise.race([activeSymbolsPromise, timeout]);

            const { active_symbols = [], error = {} } = apiResult as any;

            if (error && Object.keys(error).length > 0) {
                throw new Error(`Active symbols API error: ${error.message || 'Unknown error'}`);
            }

            if (!active_symbols.length) {
                throw new Error('No active symbols received from API');
            }

            this.has_active_symbols = true;

            try {
                const enrichmentTimeout = new Promise<never>((_, reject) =>
                    setTimeout(() => reject(new Error('Enrichment timeout')), this.ENRICHMENT_TIMEOUT_MS)
                );

                const enrichmentPromise = activeSymbolsProcessorService.processActiveSymbols(active_symbols);
                const processedResult = await Promise.race([enrichmentPromise, enrichmentTimeout]);

                this.active_symbols = processedResult.enrichedSymbols;
                this.pip_sizes = processedResult.pipSizes;
            } catch (enrichmentError) {
                console.warn('Symbol enrichment failed, using raw symbols:', enrichmentError);
                this.active_symbols = active_symbols;
                this.pip_sizes = {};
            }

            this.toggleRunButton(false);
            return this.active_symbols;
        } catch (error) {
            console.error('Failed to fetch and process active symbols:', error);
            throw error;
        }
    };

    toggleRunButton = (toggle: boolean) => {
        const run_button = document.querySelector('#db-animation__run-button');
        if (!run_button) return;
        (run_button as HTMLButtonElement).disabled = toggle;
    };

    setIsRunning(toggle = false) {
        this.is_running = toggle;
    }

    pushSubscription(subscription: CurrentSubscription) {
        this.subscriptions.push(subscription);
    }

    clearSubscriptions() {
        this.subscriptions.forEach(s => s.unsubscribe());
        this.subscriptions = [];

        const global_timeouts = globalObserver.getState('global_timeouts') ?? [];

        global_timeouts.forEach((_: unknown, i: number) => {
            clearTimeout(i);
        });
    }
}

export const api_base = new APIBase();
