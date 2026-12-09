import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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

const AccountSwitcher = observer(({ activeAccount }: TAccountSwitcher) => {
    const [isOpen, setIsOpen] = useState(false);
    const wrapperRef = useRef<HTMLDivElement>(null);
    const { accountList, activeLoginid } = useApiBase();
    const { client, run_panel } = useStore() ?? {};

    const is_bot_running = run_panel?.is_running || api_base.is_running;
    const isSingleAccount = !accountList || accountList.length <= 1;

    const getLiveBalance = useCallback(
        (loginid?: string, fallbackBalance?: number | string) => {
            const clientAny = client as any;
            const fromAllBalances = loginid
                ? clientAny?.all_accounts_balance?.accounts?.[loginid]?.balance
                : undefined;
            const fromClientAccounts = loginid
                ? clientAny?.accounts?.[loginid]?.balance
                : undefined;
            const fromActiveClient =
                loginid && loginid === clientAny?.loginid ? clientAny?.balance : undefined;

            const raw =
                fromAllBalances ??
                fromClientAccounts ??
                fromActiveClient ??
                fallbackBalance ??
                0;
            const parsed = Number(String(raw).replace(/,/g, ''));
            return Number.isFinite(parsed) ? parsed : 0;
        },
        [client]
    );

    const requestBalanceSync = useCallback(() => {
        try {
            const clientAny = client as any;
            if (typeof clientAny?.fetchAllAccountsBalance === 'function') {
                clientAny.fetchAllAccountsBalance();
            }
            if (typeof clientAny?.updateBalance === 'function') {
                clientAny.updateBalance();
            }
            if (api_base?.api?.send) {
                api_base.api.send({ balance: 1, subscribe: 1 }).catch(() => {});
            }
        } catch {
            // Ignore transient socket errors
        }
    }, [client]);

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
        setIsOpen(prev => {
            const next = !prev;
            if (next) {
                requestBalanceSync();
            }
            return next;
        });
    }, [is_bot_running, isSingleAccount, requestBalanceSync]);

    const handleAccountSelect = useCallback(
        async (loginid: string) => {
            localStorage.setItem('active_loginid', loginid);
            if (typeof (client as any)?.switchAccount === 'function') {
                await (client as any).switchAccount(loginid);
            } else {
                await client?.checkAndRegenerateWebSocket?.();
            }
            requestBalanceSync();
            setIsOpen(false);
        },
        [client, requestBalanceSync]
    );

    const formattedAccounts = useMemo(() => {
        if (!accountList) return [];
        return accountList
            .map(account => {
                const liveBal = getLiveBalance(account.loginid, account.balance);
                return {
                    loginid: account.loginid,
                    currency: account.currency,
                    balance: addComma(liveBal.toFixed(getDecimalPlaces(account.currency))),
                    isVirtual: isDemoAccount(account.loginid),
                    isActive: account.loginid === activeLoginid,
                };
            })
            .sort((a, b) => (a.isActive ? -1 : b.isActive ? 1 : 0));
    }, [accountList, activeLoginid, getLiveBalance]);

    if (!activeAccount) return null;

    const { currency, isVirtual, balance } = activeAccount;
    const currentLoginid = activeLoginid || (activeAccount as any).loginid;
    const formattedActiveBalance = addComma(
        getLiveBalance(currentLoginid, balance).toFixed(getDecimalPlaces(currency))
    );
    const showChevron = !isSingleAccount && !is_bot_running;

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
