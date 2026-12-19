import { forwardRef, useImperativeHandle, useMemo } from 'react';
import { AccessibilityInfo, StyleSheet, View, useWindowDimensions } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withSequence,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';

export interface CelebrationBurstHandle {
  fire: () => void;
}

type ConfettiShape = 'rect' | 'ribbon' | 'dot';

interface ParticleConfig {
  id: string;
  side: 'left' | 'right';
  shape: ConfettiShape;
  color: string;
  size: number;
  delayMs: number;
  riseMs: number;
  fallMs: number;
  startXOffset: number;
  targetX: number;
  apexY: number;
  fallY: number;
  rotZ: number;
  rotX: number;
  rotY: number;
  scale: number;
}

const PALETTE = ['#ffe500', '#52d6c4', '#f51ad8', '#4ade80', '#ff6b35', '#38bdf8'] as const;
const SHAPES: readonly ConfettiShape[] = ['rect', 'ribbon', 'dot', 'rect', 'ribbon'];
const PARTICLES_PER_SIDE = 27; // 54 total lightweight native layers

function pseudoRand(seed: number): number {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

function buildParticleConfigs(width: number, height: number): ParticleConfig[] {
  const list: ParticleConfig[] = [];
  (['left', 'right'] as const).forEach((side, sideIdx) => {
    for (let i = 0; i < PARTICLES_PER_SIDE; i += 1) {
      const seedBase = sideIdx * 1000 + i * 17 + 3;
      const r1 = pseudoRand(seedBase + 1);
      const r2 = pseudoRand(seedBase + 2);
      const r3 = pseudoRand(seedBase + 3);
      const r4 = pseudoRand(seedBase + 4);
      const r5 = pseudoRand(seedBase + 5);
      const r6 = pseudoRand(seedBase + 6);

      const riseMs = Math.round(520 + r1 * 340);
      const fallMs = Math.round(920 + r2 * 640);
      const xTravel = width * (0.14 + r3 * 0.56);
      const apexY = height * (0.44 + r4 * 0.42);
      const dropY = height * (0.34 + r5 * 0.34);

      list.push({
        id: `${side}-${i}`,
        side,
        shape: SHAPES[i % SHAPES.length],
        color: PALETTE[(i + sideIdx * 2) % PALETTE.length],
        size: 8 + Math.round(r6 * 6),
        delayMs: Math.round(r5 * 240),
        riseMs,
        fallMs,
        startXOffset: side === 'right' ? -Math.round(r1 * 16) : Math.round(r1 * 16),
        targetX: side === 'right' ? -xTravel : xTravel,
        apexY,
        fallY: -apexY + dropY,
        rotZ: (side === 'right' ? -1 : 1) * (240 + Math.round(r3 * 460)),
        rotX: -480 + Math.round(r4 * 960),
        rotY: -480 + Math.round(r2 * 960),
        scale: 0.78 + r6 * 0.44,
      });
    }
  });
  return list;
}

const EASE_OUT = Easing.bezier(0.23, 1, 0.32, 1);
const EASE_RISE = Easing.bezier(0.22, 1, 0.36, 1);
const EASE_FALL = Easing.bezier(0.45, 0, 0.85, 0.65);

function ConfettiPiece({
  cfg,
  burstEpoch,
}: {
  cfg: ParticleConfig;
  burstEpoch: SharedValue<number>;
}) {
  const x = useSharedValue(cfg.startXOffset);
  const y = useSharedValue(0);
  const rotZ = useSharedValue(0);
  const rotX = useSharedValue(0);
  const rotY = useSharedValue(0);
  const opacity = useSharedValue(0);

  // Trigger animation cleanly whenever burstEpoch updates via Reanimated style reaction
  const animStyle = useAnimatedStyle(() => {
    const epoch = burstEpoch.get();
    if (epoch === 0) {
      return { opacity: 0 };
    }
    return {
      opacity: opacity.get(),
      transform: [
        { perspective: 700 },
        { translateX: x.get() },
        { translateY: y.get() },
        { rotateZ: `${rotZ.get()}deg` },
        { rotateX: `${rotX.get()}deg` },
        { rotateY: `${rotY.get()}deg` },
        { scale: cfg.scale },
      ],
    };
  }, [cfg.scale]);

  // Attach imperative animation launcher on config via shared values in a clean memoized hook?
  // Wait: Reanimated animations should run from event/effect, not inside worklets reading JS closures.
  // So we pass a per-piece trigger through parent ref or watch a prop epoch!
  return (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.piece,
        cfg.side === 'left' ? styles.pieceLeft : styles.pieceRight,
        cfg.shape === 'dot'
          ? {
              width: cfg.size,
              height: cfg.size,
              borderRadius: cfg.size / 2,
              backgroundColor: cfg.color,
            }
          : cfg.shape === 'ribbon'
            ? {
                width: cfg.size * 0.62,
                height: cfg.size * 1.75,
                borderRadius: 2,
                backgroundColor: cfg.color,
              }
            : {
                width: cfg.size * 1.25,
                height: cfg.size * 0.85,
                borderRadius: 2,
                backgroundColor: cfg.color,
              },
        animStyle,
      ]}
    />
  );
}

interface PieceDriver {
  fire: () => void;
}

function DrivenConfettiPiece({
  cfg,
  register,
}: {
  cfg: ParticleConfig;
  register: (id: string, driver: PieceDriver | null) => void;
}) {
  const x = useSharedValue(cfg.startXOffset);
  const y = useSharedValue(0);
  const rotZ = useSharedValue(0);
  const rotX = useSharedValue(0);
  const rotY = useSharedValue(0);
  const opacity = useSharedValue(0);

  const driver = useMemo<PieceDriver>(
    () => ({
      fire: () => {
        const totalMs = cfg.riseMs + cfg.fallMs;
        x.set(cfg.startXOffset);
        y.set(0);
        rotZ.set(0);
        rotX.set(0);
        rotY.set(0);
        opacity.set(0);

        x.set(
          withDelay(
            cfg.delayMs,
            withTiming(cfg.targetX, { duration: totalMs, easing: EASE_OUT })
          )
        );
        y.set(
          withDelay(
            cfg.delayMs,
            withSequence(
              withTiming(-cfg.apexY, { duration: cfg.riseMs, easing: EASE_RISE }),
              withTiming(cfg.fallY, { duration: cfg.fallMs, easing: EASE_FALL })
            )
          )
        );
        rotZ.set(
          withDelay(
            cfg.delayMs,
            withTiming(cfg.rotZ, { duration: totalMs, easing: Easing.linear })
          )
        );
        rotX.set(
          withDelay(
            cfg.delayMs,
            withTiming(cfg.rotX, { duration: totalMs, easing: Easing.linear })
          )
        );
        rotY.set(
          withDelay(
            cfg.delayMs,
            withTiming(cfg.rotY, { duration: totalMs, easing: Easing.linear })
          )
        );
        opacity.set(
          withDelay(
            cfg.delayMs,
            withSequence(
              withTiming(1, { duration: 45 }),
              withDelay(
                cfg.riseMs + Math.round(cfg.fallMs * 0.45),
                withTiming(0, { duration: Math.round(cfg.fallMs * 0.55) })
              )
            )
          )
        );
      },
    }),
    [cfg, opacity, rotX, rotY, rotZ, x, y]
  );

  // Register on render-safe ref pattern via callback ref helper
  useMemo(() => {
    register(cfg.id, driver);
    return undefined;
  }, [cfg.id, driver, register]);

  const animStyle = useAnimatedStyle(() => ({
    opacity: opacity.get(),
    transform: [
      { perspective: 700 },
      { translateX: x.get() },
      { translateY: y.get() },
      { rotateZ: `${rotZ.get()}deg` },
      { rotateX: `${rotX.get()}deg` },
      { rotateY: `${rotY.get()}deg` },
      { scale: cfg.scale },
    ],
  }));

  return (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.piece,
        cfg.side === 'left' ? styles.pieceLeft : styles.pieceRight,
        cfg.shape === 'dot'
          ? {
              width: cfg.size,
              height: cfg.size,
              borderRadius: cfg.size / 2,
              backgroundColor: cfg.color,
            }
          : cfg.shape === 'ribbon'
            ? {
                width: cfg.size * 0.62,
                height: cfg.size * 1.75,
                borderRadius: 2,
                backgroundColor: cfg.color,
              }
            : {
                width: cfg.size * 1.25,
                height: cfg.size * 0.85,
                borderRadius: 2,
                backgroundColor: cfg.color,
              },
        animStyle,
      ]}
    />
  );
}

export const CelebrationBurst = forwardRef<CelebrationBurstHandle>(function CelebrationBurst(
  _props,
  ref
) {
  const { width, height } = useWindowDimensions();
  const reducedMotion = useReducedMotion();
  const drivers = useMemo(() => new Map<string, PieceDriver>(), []);

  const particles = useMemo(
    () => buildParticleConfigs(Math.max(320, width), Math.max(560, height)),
    [width, height]
  );

  const register = useMemo(
    () => (id: string, driver: PieceDriver | null) => {
      if (driver) drivers.set(id, driver);
      else drivers.delete(id);
    },
    [drivers]
  );

  useImperativeHandle(
    ref,
    () => ({
      fire: () => {
        if (reducedMotion) return;
        void AccessibilityInfo.isReduceMotionEnabled().then((isReduced) => {
          if (isReduced) return;
          for (const driver of drivers.values()) {
            driver.fire();
          }
        });
      },
    }),
    [drivers, reducedMotion]
  );

  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={styles.overlay}
    >
      {particles.map((cfg) => (
        <DrivenConfettiPiece key={cfg.id} cfg={cfg} register={register} />
      ))}
    </View>
  );
});

// Keep unused type silenced if tree-shaken
export type { ConfettiPiece };

const styles = StyleSheet.create({
  overlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 9999,
    overflow: 'hidden',
  },
  piece: {
    position: 'absolute',
    bottom: -24,
    borderWidth: 1.5,
    borderColor: '#111111',
  },
  pieceLeft: {
    left: 0,
  },
  pieceRight: {
    right: 0,
  },
});
