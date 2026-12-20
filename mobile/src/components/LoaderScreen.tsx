import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import {
  borderWidths,
  fonts,
  radius,
  shadowOffsets,
  spacing,
  typography,
  type NeoBrutalPalette,
} from '../theme/tokens';
import { DottedBackdrop } from './DottedBackdrop';

interface LoaderScreenProps {
  visible: boolean;
  statusText?: string;
  palette: NeoBrutalPalette;
}

const TRACK_WIDTH = 240;
const TRAIN_BLOCK_SIZE = 18;

export function LoaderScreen({
  visible,
  statusText = 'INITIALIZING LIVE RAIL FEED & CATALOG...',
  palette,
}: LoaderScreenProps) {
  const reducedMotion = useReducedMotion();
  const [mounted, setMounted] = useState(visible);

  const trainProgress = useSharedValue(0);
  const overlayOpacity = useSharedValue(visible ? 1 : 0);
  const overlayTranslateY = useSharedValue(0);

  useEffect(() => {
    if (visible) {
      setMounted(true);
      overlayOpacity.set(1);
      overlayTranslateY.set(0);
      if (!reducedMotion) {
        trainProgress.set(0);
        trainProgress.set(
          withRepeat(
            withTiming(1, {
              duration: 1350,
              easing: Easing.bezier(0.45, 0, 0.55, 1),
            }),
            -1,
            true
          )
        );
      } else {
        trainProgress.set(0.5);
      }
    } else if (mounted) {
      const exitDuration = reducedMotion ? 0 : 280;
      overlayOpacity.set(
        withTiming(0, { duration: exitDuration, easing: Easing.out(Easing.cubic) })
      );
      overlayTranslateY.set(
        withTiming(-16, { duration: exitDuration, easing: Easing.out(Easing.cubic) })
      );
      const timer = setTimeout(() => {
        setMounted(false);
      }, exitDuration + 20);
      return () => clearTimeout(timer);
    }
  }, [visible, mounted, reducedMotion, trainProgress, overlayOpacity, overlayTranslateY]);

  const containerAnimStyle = useAnimatedStyle(() => ({
    opacity: overlayOpacity.get(),
    transform: [{ translateY: overlayTranslateY.get() }],
  }));

  const trainAnimStyle = useAnimatedStyle(() => ({
    transform: [
      {
        translateX: trainProgress.get() * (TRACK_WIDTH - TRAIN_BLOCK_SIZE - 8),
      },
    ],
  }));

  if (!mounted) return null;

  return (
    <Animated.View
      accessibilityRole="progressbar"
      accessibilityLabel="Loading TransferIQ"
      style={[
        styles.overlay,
        { backgroundColor: palette.bg },
        containerAnimStyle,
      ]}
    >
      <DottedBackdrop palette={palette} />

      <View style={styles.centerBox}>
        <View style={styles.logoShadowWrap}>
          <View
            style={[
              styles.shadowLayer,
              {
                backgroundColor: palette.shadow,
                top: shadowOffsets.card,
                left: shadowOffsets.card,
              },
            ]}
          />
          <View
            style={[
              styles.logoBadge,
              {
                backgroundColor: palette.amber,
                borderColor: palette.border,
              },
            ]}
          >
            <Text style={styles.logoText}>TRANSFERIQ</Text>
          </View>
        </View>

        <View style={styles.trackSection}>
          <View
            style={[
              styles.trackRail,
              {
                width: TRACK_WIDTH,
                backgroundColor: palette.surface,
                borderColor: palette.border,
              },
            ]}
          >
            <View style={styles.trackSegments}>
              <View style={[styles.seg, { backgroundColor: palette.emerald }]} />
              <View style={[styles.seg, { backgroundColor: palette.amber }]} />
              <View style={[styles.seg, { backgroundColor: palette.emerald }]} />
            </View>
            <Animated.View
              style={[
                styles.trainMarker,
                {
                  borderColor: palette.border,
                  backgroundColor: '#ffffff',
                },
                trainAnimStyle,
              ]}
            />
          </View>
        </View>

        <Text style={[styles.statusText, { color: palette.ink }]}>{statusText}</Text>
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 9999,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.xl,
  },
  centerBox: {
    alignItems: 'center',
    gap: spacing.xl,
  },
  logoShadowWrap: {
    position: 'relative',
  },
  shadowLayer: {
    position: 'absolute',
    right: -shadowOffsets.card,
    bottom: -shadowOffsets.card,
    borderRadius: radius.sm,
  },
  logoBadge: {
    borderWidth: borderWidths.card,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.md,
  },
  logoText: {
    fontFamily: fonts.displayExtraBold,
    fontSize: 28,
    letterSpacing: 1.5,
    color: '#111111',
  },
  trackSection: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: spacing.sm,
  },
  trackRail: {
    height: 16,
    borderWidth: borderWidths.control,
    borderRadius: radius.xs,
    position: 'relative',
    justifyContent: 'center',
    overflow: 'visible',
  },
  trackSegments: {
    flex: 1,
    flexDirection: 'row',
    overflow: 'hidden',
  },
  seg: {
    flex: 1,
    height: '100%',
  },
  trainMarker: {
    position: 'absolute',
    left: 4,
    width: TRAIN_BLOCK_SIZE,
    height: TRAIN_BLOCK_SIZE,
    borderWidth: borderWidths.control,
    borderRadius: 2,
  },
  statusText: {
    ...typography.monoBold,
    fontSize: 12,
    letterSpacing: 0.8,
    textAlign: 'center',
  },
});
