import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, {
  Easing,
  FadeInUp,
  FadeOutUp,
  useReducedMotion,
} from 'react-native-reanimated';
import {
  borderWidths,
  fonts,
  motionDurations,
  radius,
  shadowOffsets,
  spacing,
  type NeoBrutalPalette,
} from '../theme/tokens';

export interface ToastItem {
  id: string;
  message: string;
  tone: 'danger' | 'warn';
  onDismiss: () => void;
  accessibilityLabel: string;
}

export function ConnectionToastStack({
  palette,
  toasts,
  topOffset,
}: {
  palette: NeoBrutalPalette;
  toasts: ToastItem[];
  topOffset: number;
}) {
  const reducedMotion = useReducedMotion();

  if (toasts.length === 0) return null;

  const entering = reducedMotion
    ? undefined
    : FadeInUp.duration(motionDurations.toastMs).easing(Easing.bezier(0.23, 1, 0.32, 1));
  const exiting = reducedMotion
    ? undefined
    : FadeOutUp.duration(140).easing(Easing.bezier(0.23, 1, 0.32, 1));

  return (
    <View
      pointerEvents="box-none"
      style={[styles.stack, { top: topOffset + spacing.sm }]}
    >
      {toasts.map((toast) => {
        const isWarn = toast.tone === 'warn';
        const bg = isWarn ? palette.amber : palette.crimsonToast;
        const fg = isWarn ? palette.amberInk : palette.crimsonInk;

        return (
          <Animated.View
            key={toast.id}
            entering={entering}
            exiting={exiting}
            accessibilityLiveRegion="assertive"
            accessibilityRole="alert"
            style={styles.toastOuter}
          >
            <View
              pointerEvents="none"
              style={[
                styles.shadowBacking,
                {
                  backgroundColor: palette.shadow,
                  borderRadius: radius.toast,
                },
              ]}
            />
            <View
              style={[
                styles.toastCard,
                {
                  backgroundColor: bg,
                  borderColor: palette.border,
                },
              ]}
            >
              <Text selectable style={[styles.toastText, { color: fg }]}>
                {toast.message}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={toast.accessibilityLabel}
                hitSlop={8}
                onPress={toast.onDismiss}
                style={[
                  styles.dismissBtn,
                  {
                    borderColor: isWarn
                      ? 'rgba(17, 17, 17, 0.65)'
                      : 'rgba(255, 255, 255, 0.78)',
                  },
                ]}
              >
                <Text style={[styles.dismissText, { color: fg }]}>×</Text>
              </Pressable>
            </View>
          </Animated.View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: {
    position: 'absolute',
    left: spacing.md,
    right: spacing.md,
    zIndex: 200,
    gap: spacing.sm,
  },
  toastOuter: {
    position: 'relative',
    marginRight: shadowOffsets.md,
    marginBottom: shadowOffsets.md,
  },
  shadowBacking: {
    position: 'absolute',
    top: shadowOffsets.md,
    left: shadowOffsets.md,
    right: -shadowOffsets.md,
    bottom: -shadowOffsets.md,
  },
  toastCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderRadius: radius.toast,
    borderWidth: borderWidths.control,
  },
  toastText: {
    flex: 1,
    fontFamily: fonts.displayBold,
    fontSize: 13,
    lineHeight: 18,
  },
  dismissBtn: {
    minWidth: 44,
    minHeight: 44,
    borderRadius: radius.sm,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dismissText: {
    fontFamily: fonts.monoBold,
    fontSize: 18,
    lineHeight: 20,
  },
});
