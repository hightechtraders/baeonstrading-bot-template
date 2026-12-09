import { useCallback, useEffect, useRef, useState } from 'react';
import classNames from 'classnames';
import { observer } from 'mobx-react-lite';
import { addComma, getCurrencyDisplayCode, getDecimalPlaces } from '@/components/shared';
import Text from '@/components/shared_ui/text';
import { api_base } from '@/external/bot-skeleton/services/api/api-base';
import { useApiBase } from '@/hooks/useApiBase';
import { useStore } from '@/hooks/useStore';
import { isDemoAccount } from '@/utils/account-helpers';
import { Localize } from '@deriv-com/translations';
import { TAccountSwitcher } from './common/types';
import AccountInfoWrapper from './account-info-wrapper';
import './account-switcher.scss';

const parseNumericBalance = (val: unknown): number | null => {
    if (val === null || typeof val === 'undefined') return null;
    const cleaned = String(val).replace(/,/g, '').trim();
    if (!cleaned) return null;
    const num = Number(cleaned);
    return Number.isFinite(num) ? num : null;
};

const extractBalanceMap = (source: any): Record<string, number> => {
    const map: Record<string, number> = {};
    if (!source || typeof source !== 'object') return map;

    for (const [id, info] of Object.entries(source)) {
        if (!id) continue;
        if (info && typeof info === 'object' && 'balance' in info) {
            const parsed = parseNumericBalance((info as any).balance);
            if (parsed !== null) map[id] = parsed;
        } else {
            const parsed = parseNumericBalance(info);
            if (parsed !== null) map[id] = parsed;
        }
    }
    return map;
};

const readCachedAccountDetailsMap = (): Record<string, number> => {
    const map: Record<string, number> = {};
    try {
        const raw = localStorage.getItem('client_account_details');
        if (!raw) return map;
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
            for (const item of parsed) {
                if (item?.loginid) {
                    const num = parseNumericBalance(item.balance);
                    if (num !== null) map[item.loginid] = num;
                }
            }
        }
    } catch {
        // Ignore storage errors
    }
    return map;
};

type TMergeOptions = {
    preferExistingStream?: boolean;
};

const AccountSwitcher = observer(({ activeAccount }: TAccountSwitcher) => {
    const [isOpen, setIsOpen] = useState(false);
    const [streamedBalances, setStreamedBalances] = useState<Record<string, number>>(() =>
        readCachedAccountDetailsMap()
    );
    const wrapperRef = useRef<HTMLDivElement>(null);
    const { accountList, activeLoginid } = useApiBase();
    const { client, run_panel } = useStore() ?? {};

    const is_bot_running = run_panel?.is_running || api_base.is_running;
    const isSingleAccount = !accountList || accountList.length <= 1;
    const currentLoginid = activeLoginid || (activeAccount as any)?.loginid;

    const mergeBalances = useCallback((updates: Record<string, unknown>, options?: TMergeOptions) => {
        const preferExistingStream = options?.preferExistingStream ?? false;
        setStreamedBalances(prev => {
            let changed = false;
            const next = { ...prev };
            for (const [id, rawVal] of Object.entries(updates)) {
                if (!id) continue;
                if (preferExistingStream && typeof prev[id] === 'number') continue;
                const parsed = parseNumericBalance(rawVal);
                if (parsed !== null && next[id] !== parsed) {
                    next[id] = parsed;
                    changed = true;
                }
            }
            return changed ? next : prev;
        });
    }, []);

    // Seed store/hook/cached balances without overwriting newer live streamed balances
    useEffect(() => {
        const clientAny = client as any;
        const activeAccAny = activeAccount as any;
        const updates: Record<string, unknown> = {
            ...readCachedAccountDetailsMap(),
        };

        (accountList || []).forEach(acc => {
            if (acc?.loginid) {
                updates[acc.loginid] = acc.balance;
            }
        });

        Object.assign(updates, extractBalanceMap(clientAny?.accounts));
        Object.assign(updates, extractBalanceMap(clientAny?.all_accounts_balance?.accounts));

        if (clientAny?.loginid && typeof clientAny?.balance !== 'undefined') {
            updates[clientAny.loginid] = clientAny.balance;
        }

        if (currentLoginid && typeof clientAny?.balance !== 'undefined') {
            updates[currentLoginid] = clientAny.balance;
        }

        if (activeAccAny?.loginid && typeof activeAccAny?.balance !== 'undefined') {
            updates[activeAccAny.loginid] = activeAccAny.balance;
        }

        mergeBalances(updates, { preferExistingStream: true });
    }, [accountList, activeAccount, client, currentLoginid, mergeBalances]);

    // Always reflect fresh accountList changes (updated live by api-base.ts via setAccountList)
    useEffect(() => {
        if (!Array.isArray(accountList) || accountList.length === 0) return;
        const freshMap: Record<string, unknown> = {};
        for (const acc of accountList) {
            if (acc?.loginid && typeof acc?.balance !== 'undefined') {
                freshMap[acc.loginid] = acc.balance;
            }
        }
        if (Object.keys(freshMap).length > 0) {
            mergeBalances(freshMap);
        }
    }, [accountList, mergeBalances]);

    const getLiveBalance = useCallback(
        (loginid?: string, fallbackBalance?: number | string) => {
            const clientAny = client as any;
            const activeAccAny = activeAccount as any;
            const cachedMap = readCachedAccountDetailsMap();

            const fromStream = loginid ? streamedBalances[loginid] : undefined;
            const fromCachedDetails = loginid ? cachedMap[loginid] : undefined;
            const fromActiveClient =
                loginid && loginid === (clientAny?.loginid || currentLoginid)
                    ? parseNumericBalance(clientAny?.balance)
                    : null;
            const fromActiveProp =
                loginid && loginid === activeAccAny?.loginid
                    ? parseNumericBalance(activeAccAny?.balance)
                    : null;
            const fromClientAccounts = loginid
                ? parseNumericBalance(clientAny?.accounts?.[loginid]?.balance)
                : null;
            const fromAllBalances = loginid
                ? parseNumericBalance(clientAny?.all_accounts_balance?.accounts?.[loginid]?.balance)
                : null;
            const fromFallback = parseNumericBalance(fallbackBalance);

            return (
                fromStream ??
                fromCachedDetails ??
                fromActiveClient ??
                fromActiveProp ??
                fromClientAccounts ??
                fromAllBalances ??
                fromFallback ??
                0
            );
        },
        [activeAccount, client, currentLoginid, streamedBalances]
    );

    const requestBalanceSync = useCallback(
        (targetLoginid?: string) => {
            const loginidToSync = targetLoginid || currentLoginid;
            mergeBalances(readCachedAccountDetailsMap());

            try {
                const clientAny = client as any;
                const apiAny = api_base?.api as any;

                if (typeof clientAny?.fetchAllAccountsBalance === 'function') {
                    const req = clientAny.fetchAllAccountsBalance();
                    if (req && typeof req.then === 'function') {
                        req.then((data: any) => {
                            const map = {
                                ...extractBalanceMap(data?.all_accounts_balance?.accounts),
                                ...extractBalanceMap(data?.accounts),
                            };
                            if (Object.keys(map).length > 0) {
                                mergeBalances(map);
                            }
                        }).catch(() => {});
                    }
                }

                if (typeof clientAny?.updateBalance === 'function') {
                    clientAny.updateBalance();
                }

                if (typeof apiAny?.send === 'function') {
                    const allReq = apiAny.send({ balance: 1, account: 'all', subscribe: 1 });
                    if (allReq && typeof allReq.then === 'function') {
                        allReq.then((res: any) => {
                            const multiMap = extractBalanceMap(res?.balance?.accounts);
                            if (Object.keys(multiMap).length > 0) {
                                mergeBalances(multiMap);
                            } else if (res?.balance) {
                                const id = res.balance.loginid || loginidToSync;
                                if (id) mergeBalances({ [id]: res.balance.balance });
                            }
                        }).catch(() => {
                            const activeReq = apiAny.send({ balance: 1, subscribe: 1 });
                            if (activeReq && typeof activeReq.then === 'function') {
                                activeReq.then((res: any) => {
                                    if (res?.balance) {
                                        const id = res.balance.loginid || loginidToSync;
                                        if (id) mergeBalances({ [id]: res.balance.balance });
                                    }
                                }).catch(() => {});
                            }
                        });
                    }
                }
            } catch {
                // Ignore transient socket errors
            }
        },
        [client, currentLoginid, mergeBalances]
    );

    // Attach directly to native WebSocket message events + trade settlement events for instant updates
    useEffect(() => {
        if (!currentLoginid) return;

        let isCancelled = false;
        let rxSubscription: { unsubscribe?: () => void } | null = null;
        let attachedWs: WebSocket | null = null;

        const handleRawMessage = (rawData: unknown) => {
            if (isCancelled || !rawData) return;
            try {
                const msg = typeof rawData === 'string' ? JSON.parse(rawData) : rawData;
                if (!msg || typeof msg !== 'object') return;

                if ((msg as any).msg_type === 'balance' && (msg as any).balance) {
                    const balObj = (msg as any).balance;
                    if (balObj?.accounts && typeof balObj.accounts === 'object') {
                        mergeBalances(extractBalanceMap(balObj.accounts));
                    }
                    const balValue = parseNumericBalance(balObj?.balance);
                    const loginid = balObj?.loginid || currentLoginid;
                    if (balValue !== null && loginid) {
                        mergeBalances({ [loginid]: balValue });
                    }
                } else if ((msg as any).msg_type === 'transaction' && (msg as any).transaction) {
                    const tx = (msg as any).transaction;
                    const txBalance = parseNumericBalance(tx?.balance);
                    if (txBalance !== null) {
                        mergeBalances({ [currentLoginid]: txBalance });
                    }
                } else if ((msg as any).authorize?.loginid) {
                    const auth = (msg as any).authorize;
                    const authUpdates: Record<string, unknown> = {};
                    if (auth.balance !== undefined) {
                        authUpdates[auth.loginid] = auth.balance;
                    }
                    if (Array.isArray(auth.account_list)) {
                        for (const acc of auth.account_list) {
                            if (acc?.loginid && acc?.balance !== undefined) {
                                authUpdates[acc.loginid] = acc.balance;
                            }
                        }
                    }
                    if (Object.keys(authUpdates).length > 0) {
                        mergeBalances(authUpdates);
                    }
                }
            } catch {
                // Ignore non-JSON frames
            }
        };

        const onWsMessageEvent = (event: MessageEvent) => handleRawMessage(event.data);

        const bindSocketListener = () => {
            const apiAny = api_base?.api as any;
            const ws = apiAny?.connection as WebSocket | undefined;
            if (ws && ws !== attachedWs && typeof ws.addEventListener === 'function') {
                if (attachedWs) {
                    attachedWs.removeEventListener('message', onWsMessageEvent);
                }
                attachedWs = ws;
                attachedWs.addEventListener('message', onWsMessageEvent);
            }

            if (!rxSubscription && typeof apiAny?.onMessage === 'function') {
                try {
                    const observable = apiAny.onMessage();
                    if (observable && typeof observable.subscribe === 'function') {
                        rxSubscription = observable.subscribe((msg: any) => handleRawMessage(msg));
                    }
                } catch {
                    // Ignore if RxJS stream not yet ready
                }
            }
        };

        // Immediately force a balance pull whenever a trade opens/settles
        const onPnlUpdate = () => {
            mergeBalances(readCachedAccountDetailsMap());
            const apiAny = api_base?.api as any;
            if (typeof apiAny?.send === 'function') {
                const req = apiAny.send({ balance: 1 });
                if (req && typeof req.then === 'function') {
                    req.then((res: any) => {
                        if (res?.balance?.balance !== undefined) {
                            mergeBalances({
                                [res.balance.loginid || currentLoginid]: res.balance.balance,
                            });
                        }
                    }).catch(() => {});
                }
            }
        };

        bindSocketListener();
        const rebindTimer = window.setInterval(bindSocketListener, 1000);
        window.addEventListener('deriv_pnl_update', onPnlUpdate);
        requestBalanceSync(currentLoginid);

        return () => {
            isCancelled = true;
            window.clearInterval(rebindTimer);
            window.removeEventListener('deriv_pnl_update', onPnlUpdate);
            if (attachedWs) {
                attachedWs.removeEventListener('message', onWsMessageEvent);
            }
            try {
                rxSubscription?.unsubscribe?.();
            } catch {
                // Ignore cleanup errors
            }
        };
    }, [currentLoginid, mergeBalances, requestBalanceSync]);

    useEffect(() => {
        const handleClickOutside = (e: MouseEvent) => {
            if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
                setIsOpen(false);
            }
        };
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setIsOpen(false);
        };
        document.addEventListener('mousedown', handleClickOutside);
        document.addEventListener('keydown', handleKeyDown);
        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
            document.removeEventListener('keydown', handleKeyDown);
        };
    }, []);

    const toggleDropdown = useCallback(() => {
        if (is_bot_running || isSingleAccount) return;
        const nextOpen = !isOpen;
        setIsOpen(nextOpen);
        if (nextOpen) {
            requestBalanceSync(currentLoginid);
        }
    }, [is_bot_running, isSingleAccount, isOpen, requestBalanceSync, currentLoginid]);

    const handleAccountSelect = useCallback(
        async (loginid: string) => {
            localStorage.setItem('active_loginid', loginid);

            const clientAny = client as any;
            if (typeof clientAny?.switchAccount === 'function') {
                await clientAny.switchAccount(loginid);
            } else {
                await client?.checkAndRegenerateWebSocket?.();
            }

            try {
                const apiAny = api_base?.api as any;
                if (typeof apiAny?.send === 'function') {
                    const res = await apiAny.send({ balance: 1, subscribe: 1 });
                    if (res?.balance?.balance !== undefined) {
                        const targetId = res.balance.loginid || loginid;
                        mergeBalances({ [targetId]: res.balance.balance });
                    }
                }
            } catch {
                // Ignore transient socket errors
            }

            requestBalanceSync(loginid);
            setIsOpen(false);
        },
        [client, mergeBalances, requestBalanceSync]
    );

    if (!activeAccount) return null;

    const { currency, isVirtual, balance } = activeAccount;
    const effectiveActiveLoginid = currentLoginid || (activeAccount as any)?.loginid;
    const formattedActiveBalance = addComma(
        getLiveBalance(effectiveActiveLoginid, balance).toFixed(getDecimalPlaces(currency))
    );
    const showChevron = !isSingleAccount && !is_bot_running;

    const baseList = Array.isArray(accountList) && accountList.length > 0 ? accountList : [activeAccount];
    const hasCurrentInList = baseList.some(acc => acc?.loginid === effectiveActiveLoginid);
    const mergedSourceList = hasCurrentInList
        ? baseList
        : [
              ...baseList,
              {
                  loginid: effectiveActiveLoginid,
                  currency,
                  balance,
                  isVirtual,
              },
          ];

    const formattedAccounts = mergedSourceList
        .filter(account => Boolean(account?.loginid))
        .map(account => {
            const isCurrent = account.loginid === effectiveActiveLoginid;
            const accCurrency = isCurrent ? currency || account.currency : account.currency;
            const fallbackBal = isCurrent ? balance ?? account.balance : account.balance;
            const liveBal = getLiveBalance(account.loginid, fallbackBal);

            return {
                loginid: account.loginid,
                currency: accCurrency,
                balance: addComma(liveBal.toFixed(getDecimalPlaces(accCurrency))),
                isVirtual: typeof account.isVirtual === 'boolean' ? account.isVirtual : isDemoAccount(account.loginid),
                isActive: isCurrent,
            };
        })
        .sort((a, b) => (a.isActive ? -1 : b.isActive ? 1 : 0));

    return (
        <div className='acc-info__wrapper' ref={wrapperRef} style={{ marginRight: '14px' }}>
            <AccountInfoWrapper>
                <div
                    data-testid='dt_acc_info'
                    id='dt_core_account-info_acc-info'
                    role={showChevron ? 'button' : undefined}
                    tabIndex={showChevron ? 0 : -1}
                    aria-expanded={showChevron ? isOpen : undefined}
                    aria-haspopup={showChevron ? 'listbox' : undefined}
                    className={classNames('acc-info', {
                        'acc-info--is-virtual': isVirtual,
                        'acc-info--interactive': showChevron,
                    })}
                    onClick={toggleDropdown}
                    onKeyDown={e => {
                        if (showChevron && (e.key === 'Enter' || e.key === ' ')) {
                            e.preventDefault();
                            toggleDropdown();
                        }
                    }}
                    style={{ display: 'flex', alignItems: 'center', gap: '4px', paddingRight: '2px' }}
                >
                    <div
                        style={{
                            width: '28px',
                            height: '28px',
                            borderRadius: '50%',
                            overflow: 'hidden',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            flexShrink: 0,
                            backgroundColor: isVirtual ? '#fef3c7' : '#f3e8ff',
                            fontSize: isVirtual ? '14px' : '9.5px',
                            fontWeight: 'bold',
                            color: '#6022bd',
                        }}
                    >
                        {isVirtual ? '🧪' : 'USD'}
                    </div>

                    <div
                        className='acc-info__content'
                        style={{
                            display: 'flex',
                            flexDirection: 'column',
                            alignItems: 'flex-start',
                            justifyContent: 'center',
                            textAlign: 'left',
                            gap: '1px',
                        }}
                    >
                        <div
                            className='acc-info__account-type-header'
                            style={{ display: 'flex', justifyContent: 'flex-start', width: '100%' }}
                        >
                            <Text
                                as='p'
                                size='xs'
                                className='acc-info__account-type'
                                style={{
                                    fontSize: '8.5px',
                                    fontWeight: 700,
                                    letterSpacing: '0.05em',
                                    lineHeight: 1,
                                    margin: 0,
                                    textAlign: 'left',
                                }}
                            >
                                {isVirtual ? (
                                    <Localize i18n_default_text='DEMO' />
                                ) : (
                                    <Localize i18n_default_text='REAL' />
                                )}
                            </Text>
                        </div>
                        {(typeof balance !== 'undefined' || !currency) && (
                            <div className='acc-info__balance-section'>
                                <p
                                    data-testid='dt_balance'
                                    className={classNames('acc-info__balance', {
                                        'acc-info__balance--no-currency': !currency && !isVirtual,
                                    })}
                                    style={{
                                        fontWeight: 700,
                                        fontSize: '10.5px',
                                        lineHeight: 1.15,
                                        margin: 0,
                                        whiteSpace: 'nowrap',
                                        textAlign: 'left',
                                    }}
                                >
                                    {!currency ? (
                                        <Localize i18n_default_text='No currency assigned' />
                                    ) : (
                                        `${formattedActiveBalance} ${getCurrencyDisplayCode(currency)}`
                                    )}
                                </p>
                            </div>
                        )}
                    </div>

                    {showChevron && (
                        <span
                            className={classNames('acc-info__select-arrow', {
                                'acc-info__select-arrow--invert': isOpen,
                            })}
                            style={{ marginLeft: '4px', display: 'flex', alignItems: 'center', flexShrink: 0 }}
                        >
                            <svg width='10' height='10' viewBox='0 0 12 12' fill='none'>
                                <path
                                    d='M2 4L6 8L10 4'
                                    stroke='currentColor'
                                    strokeWidth='1.5'
                                    strokeLinecap='round'
                                    strokeLinejoin='round'
                                />
                            </svg>
                        </span>
                    )}
                </div>
            </AccountInfoWrapper>

            {isOpen && (
                <div className='acc-dropdown' role='listbox'>
                    {formattedAccounts.map(account => (
                        <div
                            key={account.loginid}
                            role='option'
                            aria-selected={account.isActive}
                            tabIndex={0}
                            className={classNames('acc-dropdown__account', {
                                'acc-dropdown__account--selected': account.isActive,
                                'acc-dropdown__account--virtual': account.isVirtual,
                            })}
                            onClick={() => !account.isActive && handleAccountSelect(account.loginid)}
                            onKeyDown={e => {
                                if (!account.isActive && (e.key === 'Enter' || e.key === ' ')) {
                                    e.preventDefault();
                                    handleAccountSelect(account.loginid);
                                }
                            }}
                            style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '8px 12px' }}
                        >
                            <div
                                style={{
                                    width: '28px',
                                    height: '28px',
                                    borderRadius: '50%',
                                    overflow: 'hidden',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    flexShrink: 0,
                                    fontSize: account.isVirtual ? '14px' : '10px',
                                    fontWeight: 'bold',
                                    backgroundColor: account.isVirtual ? '#fef3c7' : '#f3e8ff',
                                    color: '#6022bd',
                                }}
                            >
                                {account.isVirtual ? '🧪' : 'USD'}
                            </div>
                            <div className='acc-dropdown__account-type-and-balance'>
                                <Text
                                    size='xxxs'
                                    className='acc-dropdown__account-type'
                                    style={{ fontSize: '9px', fontWeight: 700, letterSpacing: '0.06em' }}
                                >
                                    {account.isVirtual ? (
                                        <Localize i18n_default_text='DEMO' />
                                    ) : (
                                        <Localize i18n_default_text='REAL' />
                                    )}
                                </Text>
                                <Text size='xs' weight='bold' className='acc-dropdown__balance'>
                                    {account.currency ? (
                                        `${account.balance} ${getCurrencyDisplayCode(account.currency)}`
                                    ) : (
                                        <Localize i18n_default_text='No currency assigned' />
                                    )}
                                </Text>
                            </div>
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
});

export default AccountSwitcher;
