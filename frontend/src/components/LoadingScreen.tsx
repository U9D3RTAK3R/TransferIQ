import { useEffect, useRef, useState } from 'react';
import gsap from 'gsap';
import './LoadingScreen.css';

interface LoadingScreenProps {
  isLoading: boolean;
  minDisplayMs?: number;
  onFinish?: () => void;
}

export function LoadingScreen({ isLoading, minDisplayMs = 5000, onFinish }: LoadingScreenProps) {
  const [shouldRender, setShouldRender] = useState(true);
  const [minElapsed, setMinElapsed] = useState(false);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const titleRef = useRef<HTMLHeadingElement | null>(null);
  const loopTlRef = useRef<gsap.core.Timeline | null>(null);
  const exitStartedRef = useRef(false);

  useEffect(() => {
    const timer = window.setTimeout(() => setMinElapsed(true), minDisplayMs);
    return () => window.clearTimeout(timer);
  }, [minDisplayMs]);

  useEffect(() => {
    if (!shouldRender) return;
    const root = rootRef.current;
    if (!root) return;

    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const ctx = gsap.context(() => {
      const dots = gsap.utils.toArray<HTMLElement>('.loading-dot');

      if (prefersReduced) {
        gsap.set(titleRef.current, { opacity: 1, y: 0, scale: 1 });
        gsap.set(dots, { opacity: 1, y: 0, scale: 1 });
        return;
      }

      // Entrance animation for TRANSFERIQ title
      gsap.fromTo(
        titleRef.current,
        { opacity: 0, y: 18, scale: 0.94 },
        {
          opacity: 1,
          y: 0,
          scale: 1,
          duration: 0.36,
          ease: 'back.out(1.6)',
        }
      );

      // Continuous sequential dot loop: dot 1 -> dot 2 -> dot 3 -> hold -> reset
      gsap.set(dots, { opacity: 0, scale: 0.45, y: 10 });
      const loopTl = gsap.timeline({ repeat: -1 });
      loopTl
        .to(dots, {
          opacity: 1,
          scale: 1,
          y: -6,
          duration: 0.22,
          stagger: 0.16,
          ease: 'power2.out',
        })
        .to(
          dots,
          {
            y: 0,
            duration: 0.16,
            stagger: 0.16,
            ease: 'power2.in',
          },
          '<' + 0.16
        )
        .to({}, { duration: 0.38 })
        .to(dots, {
          opacity: 0,
          scale: 0.45,
          y: 8,
          duration: 0.2,
          stagger: 0.08,
          ease: 'power2.in',
        })
        .to({}, { duration: 0.14 });

      loopTlRef.current = loopTl;
    }, root);

    return () => {
      loopTlRef.current = null;
      ctx.revert();
    };
  }, [shouldRender]);

  useEffect(() => {
    if (!shouldRender || isLoading || !minElapsed || exitStartedRef.current) return;
    exitStartedRef.current = true;

    const root = rootRef.current;
    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (!root || prefersReduced) {
      setShouldRender(false);
      onFinish?.();
      return;
    }

    loopTlRef.current?.kill();

    const exitCtx = gsap.context(() => {
      gsap.to(root, {
        y: '-100%',
        opacity: 0,
        duration: 0.36,
        ease: 'power3.inOut',
        onComplete: () => {
          setShouldRender(false);
          onFinish?.();
        },
      });
    }, root);

    return () => {
      exitCtx.revert();
    };
  }, [isLoading, minElapsed, shouldRender]);

  if (!shouldRender) return null;

  return (
    <div
      ref={rootRef}
      className="loading-screen"
      role="status"
      aria-live="polite"
      aria-label="Loading TransferIQ"
    >
      <div className="loading-screen-content">
        <h1 ref={titleRef} className="loading-brand-title">
          TRANSFERIQ
        </h1>
        <div className="loading-dots" aria-hidden="true">
          <span className="loading-dot is-dot-1" />
          <span className="loading-dot is-dot-2" />
          <span className="loading-dot is-dot-3" />
        </div>
      </div>
    </div>
  );
}
