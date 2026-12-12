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

    // Typing effect state with uppercase text and a 5-second hold before looping
    const fullSubtitleText = "AN INSTITUTIONAL-GRADE AUTOMATED TRADING PLATFORM. DEPLOY CUSTOM BLOCKLY STRATEGIES, RUN REAL-TIME MULTI-ASSET AI SCANNERS, AND MANAGE LIVE TICKS WITH SUB-MILLISECOND EXECUTION.";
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
            // Layer 1: TimeAPI.io for Nairobi
            try {
                const response = await fetch('https://www.timeapi.io/api/Time/current/zone?timeZone=Africa/Nairobi');
                const data = await response.json();
                
                if (data && typeof data.hour === 'number') {
                    calculateGreetingFromHour(data.hour);
                    return;
                }
            } catch (error) {
                console.warn('Primary time API failed, trying secondary fallback...');
            }

            // Layer 2: World Time API (Alternative endpoint)
            try {
                const response2 = await fetch('https://worldtimeapi.org/api/timezone/Africa/Nairobi');
                const data2 = await response2.json();
                
                if (data2 && data2.datetime) {
                    const timeString = data2.datetime.split('T')[1];
                    const hour = parseInt(timeString.substring(0, 2), 10);
                    calculateGreetingFromHour(hour);
                    return;
                }
            } catch (error2) {
                console.warn('Secondary time API failed, using server header fallback...');
            }

            // Layer 3: Server HTTP Date Header Fallback (Bypasses device clock entirely)
            try {
                const headResponse = await fetch(window.location.href, { method: 'HEAD' });
                const serverDateHeader = headResponse.headers.get('Date');
                
                if (serverDateHeader) {
                    const serverDate = new Date(serverDateHeader);
                    const serverUtcHour = serverDate.getUTCHours();
                    const eatHour = (serverUtcHour + 3) % 24; // Convert UTC to East Africa Time (UTC+3)
                    calculateGreetingFromHour(eatHour);
                    return;
                }
            } catch (headerError) {
                console.warn('Server header time extraction failed.');
            }
        };

        fetchTrueEATTime();
        // Re-verify network time every 10 minutes
        const timer = setInterval(fetchTrueEATTime, 600000); 
        return () => clearInterval(timer);
    }, []);

    useEffect(() => {
        let currentIndex = 0;
        let isDeleting = false;
        const typingSpeed = 45; 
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
        <div className="landing-container" onMouseMove={handleMouseMove}>
            {/* 🌟 Live Simulated Background Chart */}
            <LiveChartBackground />

            {/* Ambient Mouse-Follow Glow Effect */}
            <div 
                className="mouse-glow" 
                style={{ left: `${mousePos.x}px`, top: `${mousePos.y}px` }}
            ></div>

            {/* Sticky Endless Market Ticker Bar with 15 Expanded Indices */}
            <div className="market-ticker-bar">
                <div className="ticker-track">
                    {/* Primary Ticker Set */}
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
                    
                    {/* Exact Duplicate Set for Seamless -50% Infinite Loop */}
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
                </div>
            </div>

            <header className="landing-header">
                <div className="logo-area">
                    <BrandLogo width={34} height={34} fill="#00a86b" />
                    <span className="brand-name">TraderScore.pro</span>
                </div>
                <div className="header-actions">
                    <span className="status-indicator">
                        <span className="pulse-dot"></span> 
                        <span>API: 12ms | Uptime: 99.99%</span>
                    </span>
                    <button className="btn-login-top" onClick={onLogin}>
                        Log in
                    </button>
                </div>
            </header>

            <main className="landing-hero">
                <div className="hero-badge">
                    <span>👋 {greeting} · DERIV API</span>
                </div>
                
                {/* Main Headline */}
                <h1 className="hero-title glowing-title">
                    Stop trading manually.<br />
                    <span className="highlight-text">Let TraderScore.pro do the heavy lifting.</span>
                </h1>

                {/* Stable Subtitle Wrapper with Typing Effect */}
                <div className="subtitle-container">
                    <span className="subtitle-placeholder">{fullSubtitleText}</span>
                    <p className="hero-subtitle hero-subtitle-larger subtitle-animated">
                        {typedSubtitle}
                        <span className="typing-cursor">_</span>
                    </p>
                </div>

                <div className="hero-actions">
                    <button className="btn-primary" onClick={onLogin}>
                        <span>Launch Workspace</span>
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M5 12h14M12 5l7 7-7 7"/></svg>
                    </button>
                    
                    <button onClick={onSignup} className="btn-secondary">
                        Create Deriv Account
                    </button>
                </div>

                {/* Glassmorphism Tech-Trust Strip */}
                <div className="tech-trust-strip">
                    <span>🔒 OAuth 2.0 Secure</span>
                    <span>⚡ WebSocket v2</span>
                    <span>🛡️ Zero Hidden Fees</span>
                </div>

                <div className="hero-footer-note">
                    <span>⚡ Secure OAuth 2.0 Authorization · Instant Setup</span>
                </div>
            </main>

            <section className="features-grid">
                <div className="feature-card">
                    <div className="card-icon">⚡</div>
                    <h3>Blazing-Fast Execution</h3>
                    <p>Optimized WebSocket tick listeners process market data instantly to reduce latency on automated entry triggers.</p>
                </div>
                <div className="feature-card">
                    <div className="card-icon">🤖</div>
                    <h3>AI Multi-Asset Scanners</h3>
                    <p>Continuous background market monitoring evaluates volatility indices, RSI, and custom indicators automatically.</p>
                </div>
                <div className="feature-card">
                    <div className="card-icon">🧩</div>
                    <h3>Blockly Strategy Bridge</h3>
                    <p>Seamlessly load and execute customized visual strategy files with direct parameter injection capabilities.</p>
                </div>
                <div className="feature-card">
                    <div className="card-icon">🛡️</div>
                    <h3>Advanced Risk Controls</h3>
                    <p>Protect your capital with automated take-profit, stop-loss, and multi-tier account switching safeguards.</p>
                </div>
            </section>

            <footer className="landing-footer">
                <p>&copy; {new Date().getFullYear()} TraderScore.pro · Built by Traderscore Team for professional traders on the Deriv API.</p>
            </footer>
        </div>
    );
};
