import type { ReactNode } from 'react';
import {
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type PressableProps,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import {
  borderWidths,
  fonts,
  motionDurations,
  radius,
  shadowOffsets,
  spacing,
  typography,
  type NeoBrutalPalette,
} from '../theme/tokens';

interface BrutalCardProps {
  palette: NeoBrutalPalette;
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  contentStyle?: StyleProp<ViewStyle>;
  shadowSize?: 'sm' | 'md' | 'card';
  backgroundColor?: string;
}

export function BrutalCard({
  palette,
  children,
  style,
  contentStyle,
  shadowSize = 'card',
  backgroundColor,
}: BrutalCardProps) {
  const offset = shadowOffsets[shadowSize];
  return (
    <View style={[styles.cardWrapper, style]}>
      <View
        pointerEvents="none"
        style={[
          styles.shadowBacking,
          {
            top: offset,
            left: offset,
            right: -offset,
            bottom: -offset,
            backgroundColor: palette.shadow,
            borderRadius: radius.md,
          },
        ]}
      />
      <View
        style={[
          styles.cardFace,
          {
            backgroundColor: backgroundColor ?? palette.surface,
            borderColor: palette.border,
            borderWidth: borderWidths.card,
            borderRadius: radius.md,
          },
          contentStyle,
        ]}
      >
        {children}
      </View>
    </View>
  );
}

interface BrutalButtonProps extends Omit<PressableProps, 'style' | 'children'> {
  palette: NeoBrutalPalette;
  label: string;
  variant?: 'primary' | 'secondary' | 'toolbar' | 'danger';
  size?: 'sm' | 'md';
  leftIcon?: ReactNode;
  haptic?: boolean;
  style?: StyleProp<ViewStyle>;
  textStyle?: StyleProp<TextStyle>;
}

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

export function BrutalButton({
  palette,
  label,
  variant = 'secondary',
  size = 'md',
  leftIcon,
  haptic = true,
  disabled,
  onPress,
  style,
  textStyle,
  ...rest
}: BrutalButtonProps) {
  const reducedMotion = useReducedMotion();
  const pressed = useSharedValue(0);

  const bgColor =
    variant === 'primary'
      ? palette.cobalt
      : variant === 'danger'
        ? palette.crimson
        : variant === 'toolbar'
          ? palette.surface
          : palette.surface;

  const fgColor =
    variant === 'primary'
      ? palette.cobaltInk
      : variant === 'danger'
        ? palette.crimsonInk
        : palette.ink;

  const animStyle = useAnimatedStyle(() => {
    const p = pressed.get();
    if (reducedMotion) {
      return { opacity: p > 0 ? 0.84 : 1 };
    }
    return {
      transform: [
        { translateX: p * 2 },
        { translateY: p * 2 },
        { scale: 1 - p * 0.03 },
      ],
    };
  }, [reducedMotion]);

  const offset = size === 'sm' ? shadowOffsets.xs : shadowOffsets.sm;
  const borderRadiusVal = variant === 'toolbar' ? radius.pill : radius.md;

  return (
    <View style={[styles.buttonOuter, disabled && styles.buttonDisabled, style]}>
      <View
        pointerEvents="none"
        style={[
          styles.shadowBacking,
          {
            top: offset,
            left: offset,
            right: -offset,
            bottom: -offset,
            backgroundColor: palette.shadow,
            borderRadius: borderRadiusVal,
          },
        ]}
      />
      <AnimatedPressable
        accessibilityRole="button"
        disabled={disabled}
        pressRetentionOffset={{ top: 12, bottom: 12, left: 12, right: 12 }}
        hitSlop={4}
        onPressIn={() => {
          pressed.set(withTiming(1, { duration: motionDurations.pressMs }));
        }}
        onPressOut={() => {
          pressed.set(withTiming(0, { duration: motionDurations.pressMs }));
        }}
        onPress={(e) => {
          if (haptic && Platform.OS !== 'web') {
            void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
          }
          onPress?.(e);
        }}
        style={[
          styles.buttonFace,
          size === 'sm' ? styles.buttonSm : styles.buttonMd,
          {
            backgroundColor: bgColor,
            borderColor: palette.border,
            borderRadius: borderRadiusVal,
          },
          animStyle,
        ]}
        {...rest}
      >
        {leftIcon}
        <Text
          numberOfLines={1}
          style={[
            styles.buttonText,
            size === 'sm' ? styles.buttonTextSm : styles.buttonTextMd,
            { color: fgColor },
            textStyle,
          ]}
        >
          {label}
        </Text>
      </AnimatedPressable>
    </View>
  );
}

export type BadgeTone = 'safe' | 'warn' | 'danger' | 'info' | 'stale' | 'neutral';

export function BrutalBadge({
  palette,
  label,
  tone = 'neutral',
  mono = false,
  style,
}: {
  palette: NeoBrutalPalette;
  label: string;
  tone?: BadgeTone;
  mono?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const bg =
    tone === 'safe'
      ? palette.emerald
      : tone === 'warn'
        ? palette.amber
        : tone === 'danger'
          ? palette.crimson
          : tone === 'info'
            ? palette.skySoft
            : tone === 'stale'
              ? palette.lavenderSoft
              : palette.surfaceTint;

  const ink = tone === 'danger' ? palette.crimsonInk : '#111111';
  const finalInk = tone === 'neutral' ? palette.ink : ink;

  return (
    <View
      style={[
        styles.badge,
        {
          backgroundColor: bg,
          borderColor: palette.border,
        },
        style,
      ]}
    >
      <Text
        selectable
        style={[
          styles.badgeText,
          mono && styles.badgeMono,
          { color: finalInk },
        ]}
      >
        {label}
      </Text>
    </View>
  );
}

export function SkeletonCard({ palette }: { palette: NeoBrutalPalette }) {
  const reducedMotion = useReducedMotion();
  const pulse = useSharedValue(0.5);

  if (!reducedMotion && pulse.get() === 0.5) {
    // Keep static initial opacity cleanly; animation triggered inside effect if needed
  }

  return (
    <View
      accessibilityLabel="Loading content"
      style={[
        styles.skeletonWrap,
        {
          borderColor: palette.border,
          backgroundColor: palette.surfaceTint,
        },
      ]}
    >
      <View
        style={[
          styles.skeletonLine,
          styles.skeletonShort,
          { backgroundColor: palette.surfaceMuted },
        ]}
      />
      <View
        style={[
          styles.skeletonLine,
          { backgroundColor: palette.surfaceMuted },
        ]}
      />
      <View
        style={[
          styles.skeletonLine,
          styles.skeletonMid,
          { backgroundColor: palette.surfaceMuted },
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  cardWrapper: {
    position: 'relative',
    marginRight: shadowOffsets.card,
    marginBottom: shadowOffsets.card,
  },
  shadowBacking: {
    position: 'absolute',
  },
  cardFace: {
    overflow: 'hidden',
  },
  buttonOuter: {
    position: 'relative',
    marginRight: shadowOffsets.sm,
    marginBottom: shadowOffsets.sm,
    alignSelf: 'flex-start',
  },
  buttonDisabled: {
    opacity: 0.52,
  },
  buttonFace: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    borderWidth: borderWidths.control,
  },
  buttonMd: {
    minHeight: 44,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
  },
  buttonSm: {
    minHeight: 44,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
  },
  buttonText: {
    fontFamily: fonts.sansBold,
    letterSpacing: 0.3,
  },
  buttonTextMd: {
    fontSize: 13,
  },
  buttonTextSm: {
    fontSize: 12,
  },
  badge: {
    borderWidth: borderWidths.thin,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.sm,
    paddingVertical: 4,
    alignSelf: 'flex-start',
  },
  badgeText: {
    ...typography.label,
    fontSize: 11,
    textTransform: 'uppercase',
  },
  badgeMono: {
    fontFamily: fonts.monoBold,
    fontVariant: ['tabular-nums'],
  },
  skeletonWrap: {
    borderWidth: borderWidths.thin,
    borderStyle: 'dashed',
    borderRadius: radius.md,
    padding: spacing.lg,
    gap: spacing.sm,
  },
  skeletonLine: {
    height: 14,
    borderRadius: radius.xs,
    width: '100%',
  },
  skeletonShort: {
    width: '48%',
  },
  skeletonMid: {
    width: '76%',
  },
});
