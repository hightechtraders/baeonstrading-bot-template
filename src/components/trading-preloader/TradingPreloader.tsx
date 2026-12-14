import React, { useEffect, useRef } from 'react';
import './TradingPreloader.css';

interface TradingPreloaderProps {
    appName?: string;
    subtitle?: string;
    minLoadingTime?: number;
    onLoadingComplete?: () => void;
}

const LOADING_STEPS = [
    "Establishing secure WebSocket connection...",
    "Calibrating synthetic volatility feed indices...",
    "Initializing TraderScore neural engine...",
    "Mounting workspace components..."
];

export const TradingPreloader: React.FC<TradingPreloaderProps> = ({
    appName = "TraderScore",
    subtitle = "TraderScore Neural Trading Workspace",
    minLoadingTime = 7000,
    onLoadingComplete
}) => {
    const rainCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const overlayRef = useRef<HTMLDivElement | null>(null);
    const progressFillRef = useRef<HTMLDivElement | null>(null);
    const percentageTextRef = useRef<HTMLSpanElement | null>(null);
    const statusTextRef = useRef<HTMLSpanElement | null>(null);

    // 1. Delta-time stabilized background ticker canvas
    useEffect(() => {
        const canvas = rainCanvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext('2d', { alpha: true });
        if (!ctx) return;

        let animationFrameId: number;
        let lastTime = performance.now();

        const setCanvasSize = () => {
            if (!canvas) return;
            const dpr = Math.min(window.devicePixelRatio || 1, 2);
            canvas.width = window.innerWidth * dpr;
            canvas.height = window.innerHeight * dpr;
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        };
        setCanvasSize();
        window.addEventListener('resize', setCanvasSize);

        const symbols = ['$', 'EUR', 'USD', 'BTC', 'GBP', 'JPY', '+1.25%', '-0.40%', 'R_100', '1HZ75V', 'Volatility'];
        const drops: Array<{ x: number; y: number; speed: number; char: string; opacity: number; isGreen: boolean }> = [];
        const dropCount = 90;

        for (let i = 0; i < dropCount; i++) {
            const char = symbols[Math.floor(Math.random() * symbols.length)];
            drops.push({
                x: Math.random() * window.innerWidth,
                y: Math.random() * window.innerHeight,
                speed: Math.random() * 55 + 75, // pixels per second
                char,
                opacity: Math.random() * 0.45 + 0.2,
                isGreen: char.includes('$') || char.includes('+')
            });
        }

        const render = (now: number) => {
            const dt = Math.min((now - lastTime) / 1000, 0.05); // clamp dt to prevent jumps
            lastTime = now;

            ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
            ctx.font = '12px "JetBrains Mono", monospace';

            for (let i = 0; i < drops.length; i++) {
                const drop = drops[i];
                drop.y += drop.speed * dt;

                if (drop.y > window.innerHeight + 20) {
                    drop.y = -20;
                    drop.x = Math.random() * window.innerWidth;
                    const nextChar = symbols[Math.floor(Math.random() * symbols.length)];
                    drop.char = nextChar;
                    drop.isGreen = nextChar.includes('$') || nextChar.includes('+');
                }

                ctx.fillStyle = drop.isGreen
                    ? `rgba(0, 255, 153, ${drop.opacity})`
                    : `rgba(0, 242, 254, ${drop.opacity})`;

                ctx.fillText(drop.char, Math.round(drop.x), Math.round(drop.y));
            }

            animationFrameId = requestAnimationFrame(render);
        };

        animationFrameId = requestAnimationFrame(render);

        return () => {
            window.removeEventListener('resize', setCanvasSize);
            cancelAnimationFrame(animationFrameId);
        };
    }, []);

    // 2. GPU-composited progress bar & monotonic counter
    useEffect(() => {
        const startTime = performance.now();
        let animationFrameId: number;
        let lastStepIndex = -1;
        let lastDisplayedPct = -1;

        const updateCounter = (now: number) => {
            const elapsed = now - startTime;
            const rawRatio = Math.min(elapsed / minLoadingTime, 1);
            const progress = Math.floor(rawRatio * 100);

            // Smooth 60fps GPU scaleX instead of integer width jumps
            if (progressFillRef.current) {
                progressFillRef.current.style.transform = `scaleX(${rawRatio})`;
            }
            if (percentageTextRef.current && progress !== lastDisplayedPct) {
                lastDisplayedPct = progress;
                percentageTextRef.current.textContent = `${progress}%`;
            }
            if (statusTextRef.current) {
                const stepIndex = progress < 30 ? 0 : progress < 60 ? 1 : progress < 85 ? 2 : 3;
                if (stepIndex !== lastStepIndex) {
                    lastStepIndex = stepIndex;
                    statusTextRef.current.textContent = LOADING_STEPS[stepIndex];
                }
            }

            if (rawRatio < 1) {
                animationFrameId = requestAnimationFrame(updateCounter);
            } else {
                setTimeout(() => {
                    if (overlayRef.current) {
                        overlayRef.current.classList.add('fade-out');
                    }
                    setTimeout(() => {
                        if (onLoadingComplete) {
                            onLoadingComplete();
                        }
                    }, 600);
                }, 200);
            }
        };

        animationFrameId = requestAnimationFrame(updateCounter);

        return () => cancelAnimationFrame(animationFrameId);
    }, [minLoadingTime, onLoadingComplete]);

    return (
        <div ref={overlayRef} className="trading-preloader-overlay">
            <div className="preloader-grid-bg" />
            <canvas ref={rainCanvasRef} className="market-rain-canvas" />
            <div className="preloader-glow-orb orb-1" />
            <div className="preloader-glow-orb orb-2" />

            <div className="preloader-card">
                <div className="brand-emblem">
                    <div className="pulse-ring" />
                    <div className="inner-core">
                        <svg className="terminal-icon" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                            <path d="M12 2L2 7L12 12L22 7L12 2Z" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
                            <path d="M2 17L12 22L22 17" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
                            <path d="M2 12L12 17L22 12" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
                        </svg>
                    </div>
                </div>

                <div className="preloader-titles">
                    <h1>{appName}</h1>
                    <p>{subtitle}</p>
                </div>

                <div className="progress-container">
                    <div className="progress-track">
                        <div ref={progressFillRef} className="progress-fill" />
                    </div>
                    <div className="progress-meta">
                        <span ref={statusTextRef} className="status-text">{LOADING_STEPS[0]}</span>
                        <span ref={percentageTextRef} className="percentage-text">0%</span>
                    </div>
                </div>
            </div>
        </div>
    );
};
