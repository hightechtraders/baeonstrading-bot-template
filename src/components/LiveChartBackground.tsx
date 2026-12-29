// ==========================================
// FILE: src/components/LiveChartBackground.tsx
// ==========================================
import { useEffect, useRef } from 'react';
import './LiveChartBackground.scss';

interface SignalNode {
    x: number;
    y: number;
    vx: number;
    vy: number;
    radius: number;
    isEmerald: boolean;
    digit: string;
}

export const LiveChartBackground = () => {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);

    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;

        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        let animationFrameId: number;

        const updateSize = () => {
            canvas.width = window.innerWidth;
            canvas.height = window.innerHeight;
        };
        updateSize();
        window.addEventListener('resize', updateSize);

        // Lean node count for smooth 60fps performance on mobile & desktop
        const isMobile = canvas.width < 768;
        const nodeCount = isMobile ? 28 : 52;
        const maxDistance = isMobile ? 115 : 160;

        const nodes: SignalNode[] = Array.from({ length: nodeCount }, (_, idx) => ({
            x: Math.random() * canvas.width,
            y: Math.random() * canvas.height,
            vx: (Math.random() - 0.5) * 0.42,
            vy: (Math.random() - 0.5) * 0.42,
            radius: Math.random() * 1.6 + 1.2,
            isEmerald: idx % 3 !== 0, // 2/3 Emerald (#10b981), 1/3 Cyan (#22d3ee)
            digit: Math.floor(Math.random() * 10).toString(),
        }));

        let tickCounter = 0;

        const render = () => {
            if (!canvas || !ctx) return;

            tickCounter++;
            ctx.clearRect(0, 0, canvas.width, canvas.height);

            // Subtle ambient emerald/cyan core glow
            const gradient = ctx.createRadialGradient(
                canvas.width * 0.5,
                canvas.height * 0.35,
                10,
                canvas.width * 0.5,
                canvas.height * 0.35,
                Math.max(canvas.width, canvas.height) * 0.65
            );
            gradient.addColorStop(0, 'rgba(16, 185, 129, 0.05)');
            gradient.addColorStop(0.5, 'rgba(6, 182, 212, 0.025)');
            gradient.addColorStop(1, 'rgba(3, 7, 18, 0)');
            ctx.fillStyle = gradient;
            ctx.fillRect(0, 0, canvas.width, canvas.height);

            for (let i = 0; i < nodes.length; i++) {
                const n = nodes[i];
                n.x += n.vx;
                n.y += n.vy;

                if (n.x < 0 || n.x > canvas.width) n.vx *= -1;
                if (n.y < 0 || n.y > canvas.height) n.vy *= -1;

                // Periodically update digit ticks like a live market scanner
                if (tickCounter % 85 === 0 && Math.random() > 0.6) {
                    n.digit = Math.floor(Math.random() * 10).toString();
                }

                // Draw synaptic mesh connections
                for (let j = i + 1; j < nodes.length; j++) {
                    const m = nodes[j];
                    const dx = n.x - m.x;
                    const dy = n.y - m.y;
                    const dist = Math.sqrt(dx * dx + dy * dy);

                    if (dist < maxDistance) {
                        const alpha = (1 - dist / maxDistance) * 0.2;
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

                // Draw node point
                ctx.beginPath();
                ctx.arc(n.x, n.y, n.radius, 0, Math.PI * 2);
                ctx.fillStyle = n.isEmerald
                    ? 'rgba(16, 185, 129, 0.42)'
                    : 'rgba(34, 211, 238, 0.42)';
                ctx.fill();

                // Draw faint digit telemetry on every 4th node
                if (i % 4 === 0) {
                    ctx.font = '9px monospace';
                    ctx.fillStyle = n.isEmerald
                        ? 'rgba(52, 211, 153, 0.22)'
                        : 'rgba(34, 211, 238, 0.22)';
                    ctx.fillText(n.digit, n.x + 6, n.y - 4);
                }
            }

            animationFrameId = requestAnimationFrame(render);
        };

        animationFrameId = requestAnimationFrame(render);

        return () => {
            window.removeEventListener('resize', updateSize);
            cancelAnimationFrame(animationFrameId);
        };
    }, []);

    return <canvas ref={canvasRef} className="live-chart-background" />;
};
