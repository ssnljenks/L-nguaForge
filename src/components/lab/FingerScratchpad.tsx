import React, {useCallback, useEffect, useRef, useState} from 'react';
import {Eraser, Undo2} from 'lucide-react';
import {SHORTHAND_SYMBOLS} from '../../utils/interpChunking';

interface Point {
  x: number;
  y: number;
}

interface Stroke {
  points: Point[];
}

interface FingerScratchpadProps {
  /** Changing this key clears the canvas (e.g., new briefing or Reset). */
  resetKey: string;
}

const CANVAS_HEIGHT_PX = 168;
const INK_COLOR = '#F3C669';
const GUIDE_COLOR = 'rgba(148, 163, 184, 0.12)';
const STROKE_WIDTH = 2.6;

/**
 * Lightweight thumb/finger-friendly HTML5 canvas whiteboard for diagonal interpreter shorthand notes.
 * Uses Pointer Events with touch-action: none so drawing never scrolls the viewport on mobile.
 */
export const FingerScratchpad: React.FC<FingerScratchpadProps> = ({resetKey}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const strokesRef = useRef<Stroke[]>([]);
  const activeStrokeRef = useRef<Stroke | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const [strokeCount, setStrokeCount] = useState(0);

  const redraw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = typeof window !== 'undefined' ? Math.max(1, window.devicePixelRatio || 1) : 1;
    const width = canvas.width / dpr;
    const height = canvas.height / dpr;

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    // Subtle Rozan-style vertical margin + soft horizontal guide lines
    ctx.strokeStyle = GUIDE_COLOR;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(Math.round(width * 0.24) + 0.5, 10);
    ctx.lineTo(Math.round(width * 0.24) + 0.5, height - 10);
    for (let y = 44; y < height - 12; y += 42) {
      ctx.moveTo(10, y + 0.5);
      ctx.lineTo(width - 10, y + 0.5);
    }
    ctx.stroke();

    // Paint all completed strokes plus any in-progress stroke
    ctx.strokeStyle = INK_COLOR;
    ctx.fillStyle = INK_COLOR;
    ctx.lineWidth = STROKE_WIDTH;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const allStrokes = activeStrokeRef.current
      ? [...strokesRef.current, activeStrokeRef.current]
      : strokesRef.current;

    for (const stroke of allStrokes) {
      const pts = stroke.points;
      if (pts.length === 0) continue;
      if (pts.length === 1) {
        ctx.beginPath();
        ctx.arc(pts[0].x, pts[0].y, STROKE_WIDTH * 0.55, 0, Math.PI * 2);
        ctx.fill();
        continue;
      }
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length - 1; i++) {
        const midX = (pts[i].x + pts[i + 1].x) / 2;
        const midY = (pts[i].y + pts[i + 1].y) / 2;
        ctx.quadraticCurveTo(pts[i].x, pts[i].y, midX, midY);
      }
      const last = pts[pts.length - 1];
      ctx.lineTo(last.x, last.y);
      ctx.stroke();
    }

    ctx.restore();
  }, []);

  const syncCanvasSize = useCallback(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;
    const rect = container.getBoundingClientRect();
    const cssWidth = Math.max(200, Math.floor(rect.width));
    const dpr = typeof window !== 'undefined' ? Math.max(1, window.devicePixelRatio || 1) : 1;
    const targetW = Math.round(cssWidth * dpr);
    const targetH = Math.round(CANVAS_HEIGHT_PX * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
      canvas.style.width = `${cssWidth}px`;
      canvas.style.height = `${CANVAS_HEIGHT_PX}px`;
    }
    redraw();
  }, [redraw]);

  useEffect(() => {
    syncCanvasSize();
    const container = containerRef.current;
    if (!container || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => syncCanvasSize());
    observer.observe(container);
    return () => observer.disconnect();
  }, [syncCanvasSize]);

  useEffect(() => {
    strokesRef.current = [];
    activeStrokeRef.current = null;
    activePointerIdRef.current = null;
    setStrokeCount(0);
    redraw();
  }, [resetKey, redraw]);

  const getLocalPoint = (e: React.PointerEvent<HTMLCanvasElement>): Point => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore pointer capture errors on synthetic events
    }
    activePointerIdRef.current = e.pointerId;
    activeStrokeRef.current = {points: [getLocalPoint(e)]};
    redraw();
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (activePointerIdRef.current !== e.pointerId || !activeStrokeRef.current) return;
    e.preventDefault();
    const pt = getLocalPoint(e);
    const pts = activeStrokeRef.current.points;
    const prev = pts[pts.length - 1];
    // Skip microscopic sub-pixel jitter
    if (prev && Math.hypot(pt.x - prev.x, pt.y - prev.y) < 1.5) return;
    pts.push(pt);
    redraw();
  };

  const finishStroke = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (activePointerIdRef.current !== e.pointerId) return;
    activePointerIdRef.current = null;
    const finished = activeStrokeRef.current;
    activeStrokeRef.current = null;
    if (finished && finished.points.length > 0) {
      strokesRef.current = [...strokesRef.current, finished];
      setStrokeCount(strokesRef.current.length);
    }
    redraw();
  };

  const handleUndo = () => {
    if (strokesRef.current.length === 0) return;
    strokesRef.current = strokesRef.current.slice(0, -1);
    setStrokeCount(strokesRef.current.length);
    redraw();
  };

  const handleClear = () => {
    if (strokesRef.current.length === 0 && !activeStrokeRef.current) return;
    strokesRef.current = [];
    activeStrokeRef.current = null;
    setStrokeCount(0);
    redraw();
  };

  return (
    <div className="space-y-2" data-testid="interp-finger-scratchpad">
      <div
        ref={containerRef}
        className="relative w-full rounded-lg border border-[#23303E] bg-[#0B1117] overflow-hidden"
      >
        <canvas
          ref={canvasRef}
          aria-label="Finger-draw scratchpad for quick interpreter notes"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishStroke}
          onPointerCancel={finishStroke}
          className="block w-full touch-none select-none cursor-crosshair"
        />

        {strokeCount === 0 && (
          <p className="pointer-events-none absolute inset-0 flex items-center justify-center px-4 text-center text-xs text-[#94A3B8]">
            Scribble arrows, numbers, or keywords with your thumb or mouse
          </p>
        )}

        <div className="absolute top-2 right-2 flex items-center gap-1.5">
          <button
            type="button"
            onClick={handleUndo}
            disabled={strokeCount === 0}
            aria-label="Undo last stroke"
            className="inline-flex items-center gap-1 min-h-[44px] px-2.5 rounded-lg border border-[#23303E] bg-[#111922]/90 text-xs font-medium text-[#CBD5E1] hover:text-white hover:border-[#35495E] disabled:opacity-35 transition-colors whitespace-nowrap"
          >
            <Undo2 className="w-3.5 h-3.5 shrink-0" />
            <span>Undo</span>
          </button>
          <button
            type="button"
            onClick={handleClear}
            disabled={strokeCount === 0}
            aria-label="Clear drawing pad"
            className="inline-flex items-center gap-1 min-h-[44px] px-2.5 rounded-lg border border-[#23303E] bg-[#111922]/90 text-xs font-medium text-[#CBD5E1] hover:text-white hover:border-[#35495E] disabled:opacity-35 transition-colors whitespace-nowrap"
          >
            <Eraser className="w-3.5 h-3.5 shrink-0" />
            <span>Clear</span>
          </button>
        </div>
      </div>

      {/* Compact plain-English shorthand guide underneath the draw pad */}
      <p className="text-[11px] text-[#8B9BB0] leading-relaxed">
        <span className="text-[#CBD5E1] font-medium">Quick symbols:</span>{' '}
        {SHORTHAND_SYMBOLS.map((item, idx) => (
          <React.Fragment key={item.symbol}>
            {idx > 0 && (
              <span aria-hidden="true" className="text-[#7D8FA3] mx-1">
                ·
              </span>
            )}
            <span className="whitespace-nowrap">
              <span className="text-[#F3C669] font-mono">{item.symbol}</span> {item.shortLabel}
            </span>
          </React.Fragment>
        ))}
      </p>
    </div>
  );
};
