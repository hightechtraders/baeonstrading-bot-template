// ==========================================
// FILE: src/components/LandingPage.tsx
// ==========================================
import React, { useState, useEffect } from 'react';
import { BrandLogo } from './layout/app-logo/BrandLogo';
import { LiveChartBackground } from './LiveChartBackground';
import './LandingPage.scss';

interface LandingPageProps {
    onLogin: () => void;
    onSignup: () => void;
}

export const LandingPage: React.FC<LandingPageProps> = ({ onLogin, onSignup }) => {
    const [mousePos, setMousePos] = useState({ x: 0, y: 0 });
    const [greeting, setGreeting] = useState('WELCOME, TRADER');

    const fullSubtitleText =
        'AN INSTITUTIONAL-GRADE AUTOMATED TRADING PLATFORM. DEPLOY CUSTOM BLOCKLY STRATEGIES, RUN REAL-TIME MULTI-ASSET AI SCANNERS, AND MANAGE LIVE TICKS WITH SUB-MILLISECOND EXECUTION.';
    const [typedSubtitle, setTypedSubtitle] = useState('');

    // Bulletproof Multi-Layer Network Time Sync (Fully independent of device clock)
    useEffect(() => {
        const calculateGreetingFromHour = (currentHour: number) => {
            const verifiedName = localStorage.getItem('trader_name');
            const displayName = verifiedName ? verifiedName.trim().toUpperCase() : 'TRADER';

            if (currentHour >= 5 && currentHour < 12) {
                setGreeting(`GOOD MORNING, ${displayName}`);
            } else if (currentHour >= 12 && currentHour < 17) {
                setGreeting(`GOOD AFTERNOON, ${displayName}`);
            } else if (currentHour >= 17 && currentHour < 21) {
                setGreeting(`GOOD EVENING, ${displayName}`);
            } else {
                setGreeting(`WELCOME, ${displayName}`);
            }
        };

        const fetchTrueEATTime = async () => {
            try {
                const response = await fetch('https://www.timeapi.io/api/Time/current/zone?timeZone=Africa/Nairobi');
                const data = await response.json();
                if (data && typeof data.hour === 'number') {
                    calculateGreetingFromHour(data.hour);
                    return;
                }
            } catch {
                // Secondary fallback
            }

            try {
                const response2 = await fetch('https://worldtimeapi.org/api/timezone/Africa/Nairobi');
                const data2 = await response2.json();
                if (data2 && data2.datetime) {
                    const timeString = data2.datetime.split('T')[1];
                    const hour = parseInt(timeString.substring(0, 2), 10);
                    calculateGreetingFromHour(hour);
                    return;
                }
            } catch {
                // Server header fallback
            }

            try {
                const headResponse = await fetch(window.location.href, { method: 'HEAD' });
                const serverDateHeader = headResponse.headers.get('Date');
                if (serverDateHeader) {
                    const serverDate = new Date(serverDateHeader);
                    const eatHour = (serverDate.getUTCHours() + 3) % 24;
                    calculateGreetingFromHour(eatHour);
                }
            } catch {
                // Keep default greeting
            }
        };

        fetchTrueEATTime();
        const timer = setInterval(fetchTrueEATTime, 600000);
        return () => clearInterval(timer);
    }, []);

    useEffect(() => {
        let currentIndex = 0;
        let isDeleting = false;
        const typingSpeed = 40;
        const pauseBeforeRestart = 5000;

        const interval = setInterval(() => {
            if (!isDeleting) {
                if (currentIndex <= fullSubtitleText.length) {
                    setTypedSubtitle(fullSubtitleText.slice(0, currentIndex));
                    currentIndex++;
                } else {
                    isDeleting = true;
                    setTimeout(() => {
                        isDeleting = false;
                        currentIndex = 0;
                    }, pauseBeforeRestart);
                }
            }
        }, typingSpeed);

        return () => clearInterval(interval);
    }, []);

    const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
        const rect = e.currentTarget.getBoundingClientRect();
        setMousePos({
            x: e.clientX - rect.left,
            y: e.clientY - rect.top,
        });
    };

    return (
        <div className="landing-container traderscore-theme" onMouseMove={handleMouseMove}>
            <LiveChartBackground />

            <div
                className="mouse-glow"
                style={{ left: `${mousePos.x}px`, top: `${mousePos.y}px` }}
            />

            {/* Top Market Ribbon */}
            <div className="market-ticker-bar">
                <div className="ticker-track">
                    {[0, 1].map(loopIdx => (
                        <React.Fragment key={loopIdx}>
                            <span className="ticker-item"><span className="symbol">R_100</span> <span className="up">+1.42%</span></span>
                            <span className="ticker-item"><span className="symbol">Volatility 75 (1s)</span> <span className="up">+0.89%</span></span>
                            <span className="ticker-item"><span className="symbol">Volatility 100 (1s)</span> <span className="up">+2.15%</span></span>
                            <span className="ticker-item"><span className="symbol">Volatility 25</span> <span className="down">-0.65%</span></span>
                            <span className="ticker-item"><span className="symbol">Boom 1000</span> <span className="down">-0.34%</span></span>
                            <span className="ticker-item"><span className="symbol">Crash 500</span> <span className="up">+1.12%</span></span>
                            <span className="ticker-item"><span className="symbol">Jump 75 Index</span> <span className="up">+1.84%</span></span>
                            <span className="ticker-item"><span className="symbol">Bull Market Index</span> <span className="up">+2.45%</span></span>
                            <span className="ticker-item"><span className="symbol">Bear Market Index</span> <span className="down">-1.20%</span></span>
                            <span className="ticker-item"><span className="symbol">Range Break 200</span> <span className="up">+0.45%</span></span>
                            <span className="ticker-item"><span className="symbol">Step Index</span> <span className="up">+0.55%</span></span>
                        </React.Fragment>
                    ))}
                </div>
            </div>

            {/* Header */}
            <header className="landing-header">
                <div className="logo-area">
                    <div className="logo-emblem">
                        <BrandLogo width={26} height={26} fill="#00a86b" />
                    </div>
                    <div className="brand-stack">
                        <span className="brand-name">TraderScore<span className="brand-tld">.pro</span></span>
                        <span className="brand-sub">ALGORITHMIC DERIV SUITE</span>
                    </div>
                </div>

                <div className="header-actions">
                    <span className="status-indicator">
                        <span className="pulse-dot" />
                        <span>API: 12ms · 99.99% Uptime</span>
                    </span>
                    <button className="btn-login-top" onClick={onLogin}>
                        Log in
                    </button>
                </div>
            </header>

            {/* Centered Editorial Hero */}
            <main className="landing-hero">
                <div className="hero-badge">
                    <span className="badge-dot" />
                    <span>{greeting} · DERIV API</span>
                </div>

                <h1 className="hero-title">
                    Stop trading manually.{' '}
                    <span className="highlight-text">Let TraderScore.pro do the heavy lifting.</span>
                </h1>

                <div className="subtitle-container">
                    <span className="subtitle-placeholder">{fullSubtitleText}</span>
                    <p className="hero-subtitle subtitle-animated">
                        {typedSubtitle}
                        <span className="typing-cursor">_</span>
                    </p>
                </div>

                <div className="hero-actions">
                    <button className="btn-primary" onClick={onLogin}>
                        <span>Launch Workspace</span>
                        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3">
                            <path d="M5 12h14M12 5l7 7-7 7" />
                        </svg>
                    </button>

                    <button onClick={onSignup} className="btn-secondary">
                        Create Deriv Account
                    </button>
                </div>

                <div className="tech-trust-strip">
                    <span>OAuth 2.0 Secure</span>
                    <span className="dot-sep">•</span>
                    <span>WebSocket v3</span>
                    <span className="dot-sep">•</span>
                    <span>Zero Hidden Fees</span>
                </div>
            </main>

            {/* Smooth 4-Card Capabilities Grid */}
            <section className="features-grid">
                <div className="feature-card">
                    <div className="card-top">
                        <span className="card-icon">⚡</span>
                        <span className="card-metric">&lt;12ms</span>
                    </div>
                    <h3>Sub-Millisecond Ticks</h3>
                    <p>Direct WebSocket stream execution with zero queue lag.</p>
                </div>

                <div className="feature-card">
                    <div className="card-top">
                        <span className="card-icon">🤖</span>
                        <span className="card-metric">AI SCAN</span>
                    </div>
                    <h3>Multi-Asset Scanners</h3>
                    <p>Live volatility skew, RSI, and digit probability tracking.</p>
                </div>

                <div className="feature-card">
                    <div className="card-top">
                        <span className="card-icon">🧩</span>
                        <span className="card-metric">BLOCKLY</span>
                    </div>
                    <h3>Visual Bot Engine</h3>
                    <p>Load custom XML strategies with instant parameter tuning.</p>
                </div>

                <div className="feature-card">
                    <div className="card-top">
                        <span className="card-icon">🛡️</span>
                        <span className="card-metric">TP / SL</span>
                    </div>
                    <h3>Hard Circuit Breakers</h3>
                    <p>Automated profit targets, stop-loss caps &amp; recovery guards.</p>
                </div>
            </section>

            {/* Footer */}
            <footer className="landing-footer">
                <p>&copy; {new Date().getFullYear()} <strong>TraderScore.pro</strong> · Built by Traderscore Team for Deriv API</p>
            </footer>
        </div>
    );
};
