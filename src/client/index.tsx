/**
 * dsh-plugin-desktop-pet — browser half.
 *
 * Registers the desktop pet into `shell.overlay` (the AppFrame root-scope
 * list slot, z-index 20, click-through until an entry opts in).
 *
 * State machine driven by the CURRENT session's `running` flag
 * (`SessionListState.byId[current].running`, the live mirror of whether the
 * model is generating/outputting):
 *
 *   running=false ──► idle   (frame-idle, gentle breathing)
 *   running=true  ──► transform (frame-transform, 2000 ms with glow pulse)
 *                     └──► run (frame-run, keeps running while running stays true)
 *   running=false ──► idle again (immediately; a mid-transform stop aborts)
 *
 * The pet floats bottom-right at ~5% of the viewport height (5vh), is
 * draggable (pointer events + localStorage position), and can be collapsed
 * to a small round button / expanded back (localStorage persisted).
 */
import { useEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { FRAME_IDLE, FRAME_RUN, FRAME_TRANSFORM } from './frames.generated';

const TRANSFORM_MS = 2000;
const STORE_KEY = 'dsh-desktop-pet-pos';
const COLLAPSED_KEY = 'dsh-desktop-pet-collapsed';
const PET_H = 120; // rendered sprite height estimate in px (drag-hitbox / default position)

type Phase = 'idle' | 'transform' | 'run';

interface Pos {
  left?: number;
  top?: number;
  right?: number;
  bottom?: number;
}

function defaultPos(): Pos {
  return { right: 24, bottom: 24 };
}

function loadPos(): Pos {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) {
      const p = JSON.parse(raw);
      if (typeof p === 'object' && p !== null) return p;
    }
  } catch {
    /* storage unavailable — use default */
  }
  return defaultPos();
}

function savePos(pos: Pos) {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(pos));
  } catch {
    /* ignore */
  }
}

function loadCollapsed(): boolean {
  try {
    return localStorage.getItem(COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}

function saveCollapsed(v: boolean) {
  try {
    localStorage.setItem(COLLAPSED_KEY, v ? '1' : '0');
  } catch {
    /* ignore */
  }
}

/**
 * idle → transform(TRANSFORM_MS) → run while `running`; anything → idle when
 * `running` drops. A stop during the 2 s transform window aborts back to idle.
 */
function usePetPhase(running: boolean): Phase {
  const [phase, setPhase] = useState<Phase>('idle');
  const phaseRef = useRef<Phase>('idle');
  const timerRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  useEffect(() => {
    if (running) {
      if (phaseRef.current === 'idle' || phaseRef.current === 'run') {
        setPhase('transform');
        window.clearTimeout(timerRef.current);
        timerRef.current = window.setTimeout(() => setPhase('run'), TRANSFORM_MS);
      }
      // already transforming → let the in-flight timer finish
    } else {
      window.clearTimeout(timerRef.current);
      setPhase('idle');
    }
    return () => window.clearTimeout(timerRef.current);
  }, [running]);

  return phase;
}

interface PetOverlayProps {
  /** Global standard kit: root-scope list entries receive the sessions selector hook. */
  useSessions: (sel: (s: { current?: string; byId?: Record<string, { running?: boolean }> }) => boolean) => boolean;
}

export function PetOverlay(props: PetOverlayProps) {
  const { useSessions } = props;

  const running = useSessions((s) => {
    const cur = s?.current;
    return cur ? Boolean(s.byId?.[cur]?.running) : false;
  });
  const phase = usePetPhase(running);

  // ── collapsed / expanded ─────────────────────────────────────────────────────
  const [collapsed, setCollapsed] = useState(loadCollapsed);
  const toggleCollapsed = () =>
    setCollapsed((c) => {
      const next = !c;
      saveCollapsed(next);
      return next;
    });

  // ── position + drag ─────────────────────────────────────────────────────────
  const [pos, setPos] = useState<Pos>(loadPos);
  const [dragging, setDragging] = useState(false);
  const [poking, setPoking] = useState(false);
  const dragRef = useRef<{
    startX: number;
    startY: number;
    left: number;
    top: number;
    moved: boolean;
    pointerId: number;
  } | null>(null);

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const currentLeft =
      typeof pos.left === 'number' ? pos.left : window.innerWidth - (pos.right ?? 24) - PET_H;
    const currentTop =
      typeof pos.top === 'number' ? pos.top : window.innerHeight - (pos.bottom ?? 24) - PET_H;
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      left: currentLeft,
      top: currentTop,
      moved: false,
      pointerId: e.pointerId,
    };
    setDragging(true);
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (!d.moved && Math.hypot(dx, dy) < 4) return;
    d.moved = true;
    setPos({ left: d.left + dx, top: d.top + dy });
  };

  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    dragRef.current = null;
    setDragging(false);
    if (!d) return;
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(d.pointerId);
    } catch {
      /* ignore */
    }
    if (!d.moved) {
      // click = poke
      setPoking(true);
      window.setTimeout(() => setPoking(false), 350);
    } else {
      savePos(pos);
    }
  };

  const style: React.CSSProperties =
    typeof pos.left === 'number'
      ? { left: pos.left, top: pos.top }
      : { right: pos.right ?? 24, bottom: pos.bottom ?? 24 };

  const frame =
    phase === 'idle' ? FRAME_IDLE : phase === 'transform' ? FRAME_TRANSFORM : FRAME_RUN;

  return (
    <div
      className="dsh-pet-root"
      data-phase={phase}
      data-collapsed={collapsed || undefined}
      data-dragging={dragging || undefined}
      data-poking={poking || undefined}
      style={style}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      title={collapsed ? '展开桌宠' : '拖动可移动'}
    >
      {collapsed ? (
        <button
          className="dsh-pet-expand"
          type="button"
          onClick={toggleCollapsed}
          onPointerDown={(e) => e.stopPropagation()}
          title="展开桌宠"
          aria-label="展开桌宠"
        >
          🐾
        </button>
      ) : (
        <>
          <img className="dsh-pet-sprite" src={frame} alt={`桌宠-${phase}`} draggable={false} />
          <button
            className="dsh-pet-collapse"
            type="button"
            onClick={toggleCollapsed}
            onPointerDown={(e) => e.stopPropagation()}
            title="收起桌宠"
            aria-label="收起桌宠"
          >
            ×
          </button>
        </>
      )}
    </div>
  );
}

// ── stylesheet (injected once in apply) ───────────────────────────────────────
const CSS = `
.dsh-pet-root {
  position: fixed;
  z-index: 50;
  display: flex;
  flex-direction: column;
  align-items: center;
  cursor: grab;
  user-select: none;
  -webkit-user-select: none;
  touch-action: none;
  filter: drop-shadow(0 8px 14px rgba(0, 0, 0, 0.35));
}
.dsh-pet-root[data-dragging] {
  cursor: grabbing;
}
/* the pet is ~15% of the viewport height */
.dsh-pet-sprite {
  height: 15vh;
  width: auto;
  pointer-events: none;
  will-change: transform;
}
.dsh-pet-collapse,
.dsh-pet-expand {
  width: 24px;
  height: 24px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.35);
  background: rgba(18, 22, 38, 0.72);
  color: rgba(255, 255, 255, 0.95);
  font-size: 14px;
  line-height: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  padding: 0;
  backdrop-filter: blur(4px);
  transition: transform 0.15s ease, background 0.15s ease;
}
.dsh-pet-collapse {
  position: absolute;
  top: -10px;
  right: -10px;
  font-size: 16px;
}
.dsh-pet-collapse:hover,
.dsh-pet-expand:hover {
  transform: scale(1.12);
  background: rgba(30, 36, 60, 0.85);
}
.dsh-pet-expand {
  width: 30px;
  height: 30px;
  font-size: 16px;
}
/* idle: gentle breathing bob */
.dsh-pet-root[data-phase='idle'] .dsh-pet-sprite {
  animation: dsh-pet-idle 2.6s ease-in-out infinite;
}
@keyframes dsh-pet-idle {
  0%, 100% { transform: translateY(0) scale(1); }
  50% { transform: translateY(-6px) scale(1.02); }
}
/* transform: the 2 s window — gently scale up and back, with a warm glow */
.dsh-pet-root[data-phase='transform'] .dsh-pet-sprite {
  animation: dsh-pet-transform 0.6s ease-in-out infinite;
  filter: drop-shadow(0 0 10px rgba(255, 224, 96, 0.95)) drop-shadow(0 0 26px rgba(255, 176, 32, 0.55));
}
@keyframes dsh-pet-transform {
  0%, 100% { transform: scale(1); }
  50% { transform: scale(1.08); }
}
/* run: fast bob + slight forward lean, keeps looping while running */
.dsh-pet-root[data-phase='run'] .dsh-pet-sprite {
  animation: dsh-pet-run 0.3s ease-in-out infinite;
}
@keyframes dsh-pet-run {
  0%, 100% { transform: translateY(0) rotate(0deg); }
  50% { transform: translateY(-4px) rotate(-1.5deg); }
}
/* poke: quick squish on click */
.dsh-pet-root[data-poking] .dsh-pet-sprite {
  animation: dsh-pet-poke 0.35s ease-out;
}
@keyframes dsh-pet-poke {
  0% { transform: scale(1); }
  40% { transform: scale(0.9) rotate(-4deg); }
  100% { transform: scale(1); }
}
@media (prefers-reduced-motion: reduce) {
  .dsh-pet-root .dsh-pet-sprite {
    animation: none;
  }
}
`;

/** Required services (cordis fiber inject). */
export const inject = ['slots'];

/**
 * Client plugin body: inject the stylesheet and register the pet into the
 * shell overlay. Disposal rides the fiber effect.
 * @param ctx - client root context.
 */
export function apply(ctx: { effect: (fn: () => () => void, label?: string) => void; slots: unknown }) {
  ctx.effect(() => {
    const style = document.createElement('style');
    style.id = 'dsh-desktop-pet-style';
    style.textContent = CSS;
    document.head.appendChild(style);
    const disposeRegistration = (ctx.slots as {
      register(options: { name: string; id: string; order: number }, component: unknown): () => void;
    }).register(
      { name: 'shell.overlay', id: 'desktop-pet', order: 50 },
      PetOverlay,
    );
    return () => {
      disposeRegistration();
      style.remove();
    };
  }, 'desktop-pet: stylesheet + shell.overlay registration');
}
