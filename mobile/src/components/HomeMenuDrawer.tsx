import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  borderWidths,
  fonts,
  radius,
  spacing,
  typography,
  type NeoBrutalPalette,
  type ThemeMode,
} from '../theme/tokens';
import { BrutalBadge, BrutalButton } from './BrutalPrimitives';

interface HomeMenuDrawerProps {
  visible: boolean;
  palette: NeoBrutalPalette;
  theme: ThemeMode;
  alertHistoryCount?: number;
  pendingActionsCount?: number;
  serverHealthy?: boolean | null;
  onToggleTheme: () => void;
  onOpenAlerts: () => void;
  onOpenHistory: () => void;
  onOpenCellLocator: () => void;
  onClose: () => void;
}

function MenuItem({
  label,
  hint,
  palette,
  badge,
  onPress,
}: {
  label: string;
  hint?: string;
  palette: NeoBrutalPalette;
  badge?: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [
        styles.menuItem,
        {
          backgroundColor: pressed ? palette.surfaceTint : palette.surface,
          borderColor: palette.border,
        },
      ]}
    >
      <View style={styles.menuItemTextWrap}>
        <Text style={[styles.menuItemLabel, { color: palette.ink }]}>{label}</Text>
        {hint ? (
          <Text style={[styles.menuItemHint, { color: palette.muted }]}>{hint}</Text>
        ) : null}
      </View>
      {badge ? (
        <BrutalBadge palette={palette} label={badge} tone="neutral" mono />
      ) : (
        <Text style={[styles.menuItemArrow, { color: palette.ink }]}>›</Text>
      )}
    </Pressable>
  );
}

export function HomeMenuDrawer({
  visible,
  palette,
  theme,
  alertHistoryCount = 0,
  pendingActionsCount = 0,
  serverHealthy,
  onToggleTheme,
  onOpenAlerts,
  onOpenHistory,
  onOpenCellLocator,
  onClose,
}: HomeMenuDrawerProps) {
  const insets = useSafeAreaInsets();

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.overlay}>
        <Pressable
          style={StyleSheet.absoluteFill}
          accessibilityLabel="Close menu"
          onPress={onClose}
        />
        <View
          style={[
            styles.drawer,
            {
              backgroundColor: palette.bg,
              borderLeftColor: palette.border,
              paddingTop: insets.top + spacing.md,
              paddingBottom: insets.bottom + spacing.md,
            },
          ]}
        >
          <View style={styles.drawerHeader}>
            <View style={styles.drawerHeaderText}>
              <Text style={[styles.brandTitle, { color: palette.ink }]}>TRANSFERIQ</Text>
              <Text style={[styles.drawerSub, { color: palette.muted }]}>Menu</Text>
            </View>
            <BrutalButton
              palette={palette}
              label="Close"
              variant="toolbar"
              size="sm"
              accessibilityLabel="Close menu"
              onPress={onClose}
            />
          </View>

          <ScrollView
            contentContainerStyle={styles.drawerBody}
            showsVerticalScrollIndicator={false}
          >
            <Text style={[styles.sectionLabel, { color: palette.muted }]}>APPEARANCE</Text>
            <MenuItem
              label={theme === 'dark' ? 'Light theme' : 'Dark theme'}
              hint={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              palette={palette}
              onPress={onToggleTheme}
            />

            <Text style={[styles.sectionLabel, { color: palette.muted }]}>ALERTS</Text>
            <MenuItem
              label="Connection alerts"
              hint={
                serverHealthy === true
                  ? 'API online · server SMS available'
                  : serverHealthy === false
                    ? 'API offline · in-app alerts still work'
                    : 'In-app alerts and server SMS'
              }
              palette={palette}
              badge={pendingActionsCount > 0 ? `${pendingActionsCount} queued` : undefined}
              onPress={onOpenAlerts}
            />
            <MenuItem
              label="Alert history"
              hint="Recent automatic and manual checks"
              palette={palette}
              badge={alertHistoryCount > 0 ? String(alertHistoryCount) : undefined}
              onPress={onOpenHistory}
            />

            <Text style={[styles.sectionLabel, { color: palette.muted }]}>MOBILE TOOLS</Text>
            <MenuItem
              label="Cell tower locator"
              hint="SIM / cell diagnostics and GPS fix"
              palette={palette}
              onPress={onOpenCellLocator}
            />
          </ScrollView>

          <Text style={[styles.footerNote, { color: palette.muted }]}>
            Alerts and trip sync keep working offline; queued actions sync when the API is reachable.
          </Text>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    flexDirection: 'row',
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(17, 17, 17, 0.45)',
  },
  drawer: {
    width: '86%',
    maxWidth: 340,
    borderLeftWidth: borderWidths.card,
    paddingHorizontal: spacing.md,
    gap: spacing.md,
  },
  drawerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  drawerHeaderText: {
    flex: 1,
    gap: 2,
  },
  brandTitle: {
    ...typography.titleXL,
    letterSpacing: -0.6,
  },
  drawerSub: {
    ...typography.caption,
  },
  drawerBody: {
    gap: spacing.sm,
    paddingBottom: spacing.lg,
  },
  sectionLabel: {
    fontFamily: fonts.monoBold,
    fontSize: 10,
    letterSpacing: 0.7,
    marginTop: spacing.sm,
  },
  menuItem: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    borderWidth: borderWidths.control,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    minHeight: 48,
  },
  menuItemTextWrap: {
    flex: 1,
    gap: 2,
  },
  menuItemLabel: {
    ...typography.headline,
    fontSize: 14,
  },
  menuItemHint: {
    ...typography.caption,
    fontSize: 11,
  },
  menuItemArrow: {
    fontFamily: fonts.monoBold,
    fontSize: 20,
    lineHeight: 22,
  },
  footerNote: {
    ...typography.caption,
    fontSize: 11,
  },
});
