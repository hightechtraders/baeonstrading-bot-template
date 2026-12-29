// ==========================================
// FILE: src/app/app-root.tsx
// ==========================================
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { observer } from 'mobx-react-lite';
import ErrorBoundary from '@/components/error-component/error-boundary';
import ErrorComponent from '@/components/error-component/error-component';
import { api_base } from '@/external/bot-skeleton';
import { useStore } from '@/hooks/useStore';
import { TradingPreloader } from '@/components/trading-preloader/TradingPreloader';
import { LandingPage } from '@/components/LandingPage';
import './app-root.scss';

const PRELOADER_MIN_TIME_MS = 7000;
const PRELOADER_FADE_BUFFER_MS = 800;

const AppContent = lazy(() => import('./app-content'));

const AppRootLoader = ({ onLoadingComplete }: { onLoadingComplete?: () => void }) => {
    return (
        <TradingPreloader
            appName="TraderScore"
            subtitle="TraderScore Trading Workspace"
            minLoadingTime={PRELOADER_MIN_TIME_MS}
            onLoadingComplete={onLoadingComplete}
        />
    );
};

const ErrorComponentWrapper = observer(() => {
    const { common } = useStore();

    if (!common.error) return null;

    return (
        <ErrorComponent
            header={common.error?.header}
            message={common.error?.message}
            redirect_label={common.error?.redirect_label}
            redirectOnClick={common.error?.redirectOnClick}
            should_clear_error_on_click={common.error?.should_clear_error_on_click}
            setError={common.setError}
            redirect_to={common.error?.redirect_to}
            should_redirect={common.error?.should_redirect}
        />
    );
});

const AppRoot = () => {
    let store;
    try {
        store = useStore();
    } catch (e) {
        store = null;
    }

    const api_base_initialized = useRef(false);
    const preloader_started_at = useRef<number>(performance.now());
    const [is_api_initialized, setIsApiInitialized] = useState(false);

    // Track whether the initial 7-second preloader phase has finished for unauthenticated users
    const [isPreloaded, setIsPreloaded] = useState(false);

    // Track whether the post-redirect 7-second preloader phase has finished for authenticated users
    const [isWorkspacePreloaded, setIsWorkspacePreloaded] = useState(false);

    // 1. Strict Gate: Only consider authenticated if the user actively clicked login or returned via OAuth redirect callback in the current session
    const [isAuthenticated] = useState<boolean>(() => {
        if (typeof window === 'undefined') return false;

        const searchString = window.location.search;
        const hashString = window.location.hash.replace('#', '?');
        const combinedParams = new URLSearchParams(`${searchString}&${hashString}`);

        const hasAccountParam = combinedParams.has('account') || combinedParams.has('acct') || combinedParams.has('acct1');
        let foundToken = false;

        for (const [key, value] of combinedParams.entries()) {
            if ((key.includes('token') || key.startsWith('acct')) && value && value.length > 5) {
                localStorage.setItem(key, value);
                foundToken = true;
                if (key.includes('token1') || key === 'token' || key.includes('token')) {
                    localStorage.setItem('authToken', value);
                }
                if (key.startsWith('acct1') || key === 'acct') {
                    localStorage.setItem('active_loginid', value);
                }
            }
        }

        const hasUrlTokens =
            foundToken ||
            searchString.includes('token') ||
            hashString.includes('token') ||
            searchString.includes('acct');

        // Only authenticate if tokens are explicitly present in the URL right now (meaning an OAuth callback just happened)
        // OR if an active login session flag was set during this exact browsing session.
        const activeSessionFlag = sessionStorage.getItem('active_workspace_session') === 'true';

        if (hasAccountParam || hasUrlTokens) {
            sessionStorage.setItem('active_workspace_session', 'true');
            return true;
        }

        return activeSessionFlag && !!localStorage.getItem('authToken');
    });

    const completePreloaderAfterMinTime = (markDone: () => void) => {
        const elapsed = performance.now() - preloader_started_at.current;
        const remaining = Math.max(0, PRELOADER_MIN_TIME_MS + PRELOADER_FADE_BUFFER_MS - elapsed);

        if (remaining === 0) {
            markDone();
        } else {
            window.setTimeout(markDone, remaining);
        }
    };

    // Anchored safety fallback timers (7000ms bar + 800ms pause/fade = 7800ms from mount)
    useEffect(() => {
        const totalDuration = PRELOADER_MIN_TIME_MS + PRELOADER_FADE_BUFFER_MS;
        const remaining = Math.max(0, totalDuration - (performance.now() - preloader_started_at.current));

        if (!isAuthenticated) {
            const timer = setTimeout(() => {
                setIsPreloaded(true);
            }, remaining);
            return () => clearTimeout(timer);
        } else {
            const timer = setTimeout(() => {
                setIsWorkspacePreloaded(true);
            }, remaining);
            return () => clearTimeout(timer);
        }
    }, [isAuthenticated]);

    // 2. Initialize API and clean URL parameters once on mount
    useEffect(() => {
        const searchString = window.location.search;
        const hashString = window.location.hash.replace('#', '?');
        const combinedParams = new URLSearchParams(`${searchString}&${hashString}`);

        let tokenFound = false;
        for (const [key, value] of combinedParams.entries()) {
            if ((key.includes('token') || key.startsWith('acct')) && value && value.length > 5) {
                localStorage.setItem(key, value);
                tokenFound = true;
            }
        }

        if (tokenFound || searchString.includes('token') || hashString.includes('token') || searchString.includes('acct')) {
            window.history.replaceState({}, document.title, window.location.pathname);
        }

        const timeoutId = setTimeout(() => {
            if (!api_base_initialized.current) {
                setIsApiInitialized(true);
            }
        }, 3000);

        const initializeApi = async () => {
            if (!api_base_initialized.current) {
                try {
                    await api_base.init();
                    api_base_initialized.current = true;
                } catch (error) {
                    console.error('API initialization failed:', error);
                } finally {
                    setIsApiInitialized(true);
                    clearTimeout(timeoutId);
                }
            }
        };

        if (isAuthenticated) {
            initializeApi();
        } else {
            setIsApiInitialized(true);
        }

        return () => clearTimeout(timeoutId);
    }, [isAuthenticated]);

    // Twin-button handler for Login: Sets active session flag before redirecting to Deriv OAuth
    const handleLogin = () => {
        sessionStorage.setItem('active_workspace_session', 'true');

        const originalLoginBtn = document.querySelector('.auth-actions button, .btn-login, [class*="login"]') as HTMLButtonElement;

        if (originalLoginBtn) {
            originalLoginBtn.click();
        } else {
            const appId = '1089';
            const redirectUrl = encodeURIComponent(window.location.origin + window.location.pathname);
            window.location.href = `https://oauth.deriv.com/oauth2/authorize?app_id=${appId}&brand=deriv&l=EN&redirect_uri=${redirectUrl}`;
        }
    };

    // Twin-button handler for Signup
    const handleSignup = () => {
        const originalSignupBtn = document.querySelector('.signup-btn, [class*="signup"], [class*="register"]') as HTMLButtonElement;

        if (originalSignupBtn) {
            originalSignupBtn.click();
        } else {
            window.open('https://home.deriv.com/dashboard', '_blank');
        }
    };

    // RENDER GUARDS
    const searchString = typeof window !== 'undefined' ? window.location.search : '';
    const hashString = typeof window !== 'undefined' ? window.location.hash : '';
    const hasTokensInUrl =
        searchString.includes('token') ||
        searchString.includes('acct') ||
        hashString.includes('token') ||
        hashString.includes('acct');

    // Intercept incoming OAuth return flows to prevent landing page flash
    if (hasTokensInUrl) {
        if (!store || !is_api_initialized || !isWorkspacePreloaded) {
            return (
                <AppRootLoader
                    onLoadingComplete={() => completePreloaderAfterMinTime(() => setIsWorkspacePreloaded(true))}
                />
            );
        }
    }

    // If genuinely not authenticated: keep LandingPage mounted underneath while TradingPreloader plays above it
    if (!isAuthenticated) {
        return (
            <>
                <div
                    style={{
                        position: 'fixed',
                        top: 0,
                        left: 0,
                        width: '100vw',
                        height: '100vh',
                        zIndex: 99998,
                        backgroundColor: '#0b0e14',
                        overflowY: 'auto',
                    }}
                >
                    <LandingPage onLogin={handleLogin} onSignup={handleSignup} />
                </div>

                {!isPreloaded && (
                    <TradingPreloader
                        appName="TraderScore"
                        subtitle="TraderScore Trading Workspace"
                        minLoadingTime={PRELOADER_MIN_TIME_MS}
                        onLoadingComplete={() => completePreloaderAfterMinTime(() => setIsPreloaded(true))}
                    />
                )}
            </>
        );
    }

    // If authenticated: hold preloader until 7s animation AND workspace store/API are ready
    if (!store || !is_api_initialized || !isWorkspacePreloaded) {
        return (
            <AppRootLoader
                onLoadingComplete={() => completePreloaderAfterMinTime(() => setIsWorkspacePreloaded(true))}
            />
        );
    }

    return (
        <Suspense fallback={<AppRootLoader />}>
            <ErrorBoundary root_store={store}>
                <ErrorComponentWrapper />
                <AppContent />
            </ErrorBoundary>
        </Suspense>
    );
};

export default AppRoot;
