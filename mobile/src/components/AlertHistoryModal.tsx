import { Modal, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  formatAlertTypeLabel,
  type AlertHistoryEntry,
} from '../domain/dynamic-alert-engine';
import { formatIstTime } from '../domain/time';
import {
  borderWidths,
  fonts,
  radius,
  spacing,
  typography,
  type NeoBrutalPalette,
} from '../theme/tokens';
import { BrutalBadge, BrutalButton, BrutalCard } from './BrutalPrimitives';

interface AlertHistoryModalProps {
  visible: boolean;
  palette: NeoBrutalPalette;
  alertHistory: AlertHistoryEntry[];
  onClearHistory: () => void;
  onClose: () => void;
}

export function AlertHistoryModal({
  visible,
  palette,
  alertHistory,
  onClearHistory,
  onClose,
}: AlertHistoryModalProps) {
  const insets = useSafeAreaInsets();

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View
        style={[
          styles.root,
          {
            backgroundColor: palette.bg,
            paddingTop: insets.top + spacing.md,
            paddingBottom: insets.bottom + spacing.md,
          },
        ]}
      >
        <View
          style={[
            styles.headerBar,
            { backgroundColor: palette.surface, borderColor: palette.border },
          ]}
        >
          <Text style={[styles.title, { color: palette.ink }]}>Alert history</Text>
          <View style={styles.headerActions}>
            {alertHistory.length > 0 && (
              <BrutalButton
                palette={palette}
                label="Clear history"
                variant="toolbar"
                size="sm"
                accessibilityLabel="Clear alert history"
                onPress={onClearHistory}
              />
            )}
            <BrutalButton
              palette={palette}
              label="Close"
              variant="toolbar"
              size="sm"
              accessibilityLabel="Close alert history"
              onPress={onClose}
            />
          </View>
        </View>

        <ScrollView
          contentContainerStyle={styles.scrollContent}
          showsVerticalScrollIndicator={false}
        >
          {alertHistory.length === 0 ? (
            <View
              style={[
                styles.emptyCard,
                { backgroundColor: palette.surface, borderColor: palette.border },
              ]}
            >
              <Text style={[styles.emptyText, { color: palette.muted }]}>
                No alerts yet. When live updates show your connection is at risk, the alert and
                the reason appear here, even after you reload the page.
              </Text>
            </View>
          ) : (
            alertHistory.slice(0, 8).map((a) => (
              <BrutalCard
                key={a.id}
                palette={palette}
                shadowSize="sm"
                contentStyle={styles.itemCard}
              >
                <View style={styles.itemHead}>
                  <BrutalBadge
                    palette={palette}
                    label={a.shouldNotify ? formatAlertTypeLabel(a.alertType) : 'Not sent'}
                    tone={a.shouldNotify ? 'warn' : 'neutral'}
                  />
                  <Text style={[styles.itemMeta, { color: palette.muted }]}>
                    {formatIstTime(a.timestampIso, false)} ·{' '}
                    {a.source === 'auto' ? 'Automatic' : 'Manual'} · {a.channelLabel}
                  </Text>
                </View>
                <Text selectable style={[styles.itemBody, { color: palette.muted }]}>
                  {a.shouldNotify
                    ? a.body
                    : (a.suppressedReason ?? a.triggerReason ?? 'Not sent.')}
                </Text>
              </BrutalCard>
            ))
          )}
        </ScrollView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    paddingHorizontal: spacing.md,
    gap: spacing.md,
  },
  headerBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: spacing.sm,
    padding: spacing.md,
    borderWidth: borderWidths.card,
    borderRadius: radius.md,
  },
  headerActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.sm,
  },
  title: {
    ...typography.titleLG,
    flexShrink: 1,
  },
  scrollContent: {
    gap: spacing.md,
    paddingBottom: spacing.xxl,
  },
  emptyCard: {
    borderWidth: borderWidths.thin,
    borderStyle: 'dashed',
    borderRadius: radius.md,
    padding: spacing.lg,
  },
  emptyText: {
    ...typography.bodyMedium,
    fontSize: 13,
  },
  itemCard: {
    padding: spacing.md,
    gap: spacing.sm,
  },
  itemHead: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  itemMeta: {
    fontFamily: fonts.monoRegular,
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  itemBody: {
    ...typography.bodyMedium,
    fontSize: 13,
  },
});
