import { forwardRef, useImperativeHandle, useMemo, useRef } from 'react';
import gsap from 'gsap';
import { useGSAP } from '@gsap/react';
import './CelebrationBurst.css';

gsap.registerPlugin(useGSAP);

export interface CelebrationBurstHandle {
  fire: () => void;
}

type ConfettiKind = 'rect' | 'ribbon' | 'dot' | 'icon';

interface ConfettiDescriptor {
  id: string;
  side: 'left' | 'right';
  kind: ConfettiKind;
  color: string;
  icon?: string;
}

const PALETTE = ['#ffe500', '#52d6c4', '#f51ad8', '#4ade80', '#ff6b35', '#38bdf8'] as const;
const ICONS = ['🎉', '✨', '🎊', '★', '⚡'] as const;
const KINDS: readonly ConfettiKind[] = ['rect', 'ribbon', 'dot', 'rect', 'icon', 'ribbon'];
const PARTICLES_PER_SIDE = 90;

function buildSideParticles(side: 'left' | 'right'): ConfettiDescriptor[] {
  return Array.from({ length: PARTICLES_PER_SIDE }, (_, idx) => {
    const cycle = Math.floor(idx / KINDS.length);
    const kind = KINDS[idx % KINDS.length];
    const color = PALETTE[(idx + cycle) % PALETTE.length];
    const icon = kind === 'icon' ? ICONS[(idx + cycle) % ICONS.length] : undefined;
    return {
      id: `${side}-${idx}`,
      side,
      kind,
      color,
      icon,
    };
  });
}

const CONFETTI_POOL: ConfettiDescriptor[] = [
  ...buildSideParticles('left'),
  ...buildSideParticles('right'),
];

export const CelebrationBurst = forwardRef<CelebrationBurstHandle>(function CelebrationBurst(_props, ref) {
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const activeTlRef = useRef<gsap.core.Timeline | null>(null);

  const { contextSafe } = useGSAP({ scope: overlayRef });

  const fire = useMemo(
    () =>
      contextSafe(() => {
        if (typeof window === 'undefined') return;
        if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

        const overlay = overlayRef.current;
        if (!overlay) return;

        activeTlRef.current?.kill();

        const pieces = Array.from(overlay.querySelectorAll<HTMLElement>('.confetti-piece'));
        if (pieces.length === 0) return;

        const vw = window.innerWidth || 1200;
        const vh = window.innerHeight || 800;

        for (const piece of pieces) {
          const isRight = piece.classList.contains('confetti-right');
          gsap.set(piece, {
            x: isRight ? -gsap.utils.random(0, 18) : gsap.utils.random(0, 18),
            y: 0,
            rotation: gsap.utils.random(-35, 35),
            rotationX: gsap.utils.random(0, 120),
            rotationY: gsap.utils.random(0, 120),
            scale: gsap.utils.random(0.75, 1.25),
            opacity: 1,
          });
        }

        const masterTl = gsap.timeline({
          onComplete: () => {
            gsap.set(pieces, { opacity: 0, clearProps: 'transform' });
            if (activeTlRef.current === masterTl) {
              activeTlRef.current = null;
            }
          },
        });

        for (const piece of pieces) {
          const isRight = piece.classList.contains('confetti-right');
          const delay = gsap.utils.random(0, 0.28);
          const riseDur = gsap.utils.random(0.55, 0.9);
          const fallDur = gsap.utils.random(1.0, 1.7);
          const totalDur = riseDur + fallDur;

          const xTravel = gsap.utils.random(vw * 0.14, vw * 0.6);
          const targetX = isRight ? -xTravel : xTravel;
          const apexY = gsap.utils.random(vh * 0.45, vh * 0.88);
          const dropY = gsap.utils.random(vh * 0.35, vh * 0.68);
          const fallY = -apexY + dropY;

          const rotZ = (isRight ? -1 : 1) * gsap.utils.random(240, 720);
          const rotX = gsap.utils.random(-540, 540);
          const rotY = gsap.utils.random(-540, 540);

          const pTl = gsap.timeline();
          pTl
            .to(
              piece,
              {
                x: targetX,
                duration: totalDur,
                ease: 'power2.out',
              },
              0
            )
            .to(
              piece,
              {
                y: -apexY,
                duration: riseDur,
                ease: 'power3.out',
              },
              0
            )
            .to(
              piece,
              {
                y: fallY,
                duration: fallDur,
                ease: 'sine.in',
              },
              riseDur
            )
            .to(
              piece,
              {
                rotation: `+=${rotZ}`,
                rotationX: `+=${rotX}`,
                rotationY: `+=${rotY}`,
                duration: totalDur,
                ease: 'none',
              },
              0
            )
            .to(
              piece,
              {
                opacity: 0,
                duration: fallDur * 0.5,
                ease: 'power1.in',
              },
              riseDur + fallDur * 0.5
            );

          masterTl.add(pTl, delay);
        }

        activeTlRef.current = masterTl;
      }),
    [contextSafe]
  );

  useImperativeHandle(ref, () => ({ fire }), [fire]);

  return (
    <div ref={overlayRef} className="celebration-overlay" aria-hidden="true">
      {CONFETTI_POOL.map((item) => (
        <span
          key={item.id}
          className={`confetti-piece confetti-${item.side} confetti-${item.kind}`}
          style={
            item.kind === 'icon'
              ? { color: item.color }
              : { backgroundColor: item.color }
          }
        >
          {item.kind === 'icon' ? item.icon : null}
        </span>
      ))}
    </div>
  );
});
