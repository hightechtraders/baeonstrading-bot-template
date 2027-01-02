// ==========================================
// FILE: src/components/trading-preloader/TradingPreloader.tsx
// ==========================================
import React, { useEffect, useRef } from 'react';
import { BrandLogo } from '../layout/app-logo/BrandLogo';
import './TradingPreloader.css';

interface TradingPreloaderProps {
    appName?: string;
    subtitle?: string;
    minLoadingTime?: number;
    onLoadingComplete?: () => void;
}

interface SignalNode {
    x: number;
    y: number;
    vx: number;
    vy: number;
    radius: number;
    isEmerald: boolean;
    digit: string;
}

const LOADING_STEPS = [
    'Establishing secure Deriv WebSocket v3 link...',
    'Calibrating synthetic volatility indices...',
    'Initializing TraderScore AI digit scanner...',
    'Mounting algorithmic workspace...'
];

export const TradingPreloader: React.FC<TradingPreloaderProps> = ({
    appName = 'TraderScore',
    subtitle = 'ALGORITHMIC DERIV SUITE',
    minLoadingTime = 1000,
    onLoadingComplete
}) => {
    const networkCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const overlayRef = useRef<HTMLDivElement | null>(null);
    const progressFillRef = useRef<HTMLDivElement | null>(null);
    const percentageTextRef = useRef<HTMLSpanElement | null>(null);
    const statusTextRef = useRef<HTMLSpanElement | null>(null);
    const stepBadgeRef = useRef<HTMLSpanElement | null>(null);

    // 1. Cohesive Emerald & Cyan Neural Signal Network (Matches Landing Page)
    useEffect(() => {
        const canvas = networkCanvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext('2d', { alpha: true });
        if (!ctx) return;

        let animationFrameId: number;
        let width = window.innerWidth;
        let height = window.innerHeight;

        const setCanvasSize = () => {
            if (!canvas) return;
            const dpr = Math.min(window.devicePixelRatio || 1, 2);
            width = window.innerWidth;
            height = window.innerHeight;
            canvas.width = width * dpr;
            canvas.height = height * dpr;
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        };
        setCanvasSize();
        window.addEventListener('resize', setCanvasSize);

        const isMobile = width < 768;
        const nodeCount = isMobile ? 28 : 48;
        const maxDistance = isMobile ? 115 : 155;

        const nodes: SignalNode[] = Array.from({ length: nodeCount }, (_, idx) => ({
            x: Math.random() * width,
            y: Math.random() * height,
            vx: (Math.random() - 0.5) * 0.45,
            vy: (Math.random() - 0.5) * 0.45,
            radius: Math.random() * 1.6 + 1.2,
            isEmerald: idx % 3 !== 0, // 2/3 Emerald (#10b981), 1/3 Cyan (#22d3ee)
            digit: Math.floor(Math.random() * 10).toString(),
        }));

        let tickCounter = 0;

        const render = () => {
            tickCounter++;
            ctx.clearRect(0, 0, width, height);

            for (let i = 0; i < nodes.length; i++) {
                const n = nodes[i];
                n.x += n.vx;
                n.y += n.vy;

                if (n.x < 0 || n.x > width) n.vx *= -1;
                if (n.y < 0 || n.y > height) n.vy *= -1;

                if (tickCounter % 80 === 0 && Math.random() > 0.6) {
                    n.digit = Math.floor(Math.random() * 10).toString();
                }

                for (let j = i + 1; j < nodes.length; j++) {
                    const m = nodes[j];
                    const dx = n.x - m.x;
                    const dy = n.y - m.y;
                    const dist = Math.sqrt(dx * dx + dy * dy);

                    if (dist < maxDistance) {
                        const alpha = (1 - dist / maxDistance) * 0.22;
                        ctx.beginPath();
                        ctx.moveTo(n.x, n.y);
                        ctx.lineTo(m.x, m.y);
                        ctx.strokeStyle = n.isEmerald
                            ? `rgba(16, 185, 129, ${alpha})`
                            : `rgba(34, 211, 238, ${alpha})`;
                        ctx.lineWidth = 0.9;
                        ctx.stroke();
                    }
                }

                ctx.beginPath();
                ctx.arc(n.x, n.y, n.radius, 0, Math.PI * 2);
                ctx.fillStyle = n.isEmerald
                    ? 'rgba(16, 185, 129, 0.45)'
                    : 'rgba(34, 211, 238, 0.45)';
                ctx.fill();

                if (i % 4 === 0) {
                    ctx.font = '9px "JetBrains Mono", monospace';
                    ctx.fillStyle = n.isEmerald
                        ? 'rgba(52, 211, 153, 0.24)'
                        : 'rgba(34, 211, 238, 0.24)';
                    ctx.fillText(n.digit, n.x + 6, n.y - 4);
                }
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
                    if (stepBadgeRef.current) {
                        stepBadgeRef.current.textContent = `STEP 0${stepIndex + 1}/04`;
                    }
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
                    }, 200);
                }, 100);
            }
        };

        animationFrameId = requestAnimationFrame(updateCounter);

        return () => cancelAnimationFrame(animationFrameId);
    }, [minLoadingTime, onLoadingComplete]);

    return (
        <div ref={overlayRef} className="trading-preloader-overlay">
            <div className="preloader-grid-bg" />
            <canvas ref={networkCanvasRef} className="market-rain-canvas" />
            <div className="preloader-glow-orb orb-1" />
            <div className="preloader-glow-orb orb-2" />

            <div className="preloader-card">
                <div className="preloader-status-pill">
                    <span className="pill-dot" />
                    <span>DERIV WS v3 · OAUTH 2.0</span>
                </div>

                <div className="brand-emblem">
                    <div className="pulse-ring" />
                    <div className="inner-core">
                        <BrandLogo width={28} height={28} fill="#00a86b" />
                    </div>
                </div>

                <div className="preloader-titles">
                    <h1>
                        {appName}
                        <span className="brand-tld">.pro</span>
                    </h1>
                    <p>{subtitle}</p>
                </div>

                <div className="progress-container">
                    <div className="progress-header-row">
                        <span ref={stepBadgeRef} className="step-badge">STEP 01/04</span>
                        <span ref={percentageTextRef} className="percentage-text">0%</span>
                    </div>

                    <div className="progress-track">
                        <div ref={progressFillRef} className="progress-fill" />
                    </div>

                    <div className="progress-meta">
                        <span className="status-prompt">&gt;</span>
                        <span ref={statusTextRef} className="status-text">{LOADING_STEPS[0]}</span>
                    </div>
                </div>
            </div>
        </div>
    );
};
