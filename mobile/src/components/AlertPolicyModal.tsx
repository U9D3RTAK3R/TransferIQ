import { Modal, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  formatAlertTypeLabel,
  type AlertHistoryEntry,
  type DynamicAlertPolicy,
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
import { CellLocatorDevPanel } from './CellLocatorDevPanel';

interface AlertPolicyModalProps {
  visible: boolean;
  palette: NeoBrutalPalette;
  interchangeCode: string;
  dynamicPolicy: DynamicAlertPolicy | null;
  isInsideAlertWindow: boolean;
  monitoringLine: string;
  alertHistory: AlertHistoryEntry[];
  hasLiveForTrip: boolean;
  devModeEnabled: boolean;
  onToggleDevMode: (next: boolean) => void;
  onEvaluateNow: () => void;
  onClearHistory: () => void;
  onClose: () => void;
}

export function AlertPolicyModal({
  visible,
  palette,
  interchangeCode,
  dynamicPolicy,
  isInsideAlertWindow,
  monitoringLine,
  alertHistory,
  hasLiveForTrip,
  devModeEnabled,
  onToggleDevMode,
  onEvaluateNow,
  onClearHistory,
  onClose,
}: AlertPolicyModalProps) {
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
            {
              backgroundColor: palette.surface,
              borderColor: palette.border,
            },
          ]}
        >
          <View style={styles.headerText}>
            <Text style={[styles.title, { color: palette.ink }]}>Connection Alerts &amp; Policy</Text>
            <Text style={[styles.sub, { color: palette.muted }]}>{monitoringLine}</Text>
          </View>
          <BrutalButton
            palette={palette}
            label="Close"
            variant="toolbar"
            size="sm"
            accessibilityLabel="Close alert policy"
            onPress={onClose}
          />
        </View>

        <ScrollView
          contentContainerStyle={styles.scrollContent}
          showsVerticalScrollIndicator={false}
        >
          {dynamicPolicy ? (
            <BrutalCard palette={palette} contentStyle={styles.cardBody}>
              <View style={styles.summaryRow}>
                <View
                  style={[
                    styles.ruleBox,
                    { backgroundColor: palette.surfaceTint, borderColor: palette.border },
                  ]}
                >
                  <Text style={[styles.ruleK, { color: palette.muted }]}>Transfer</Text>
                  <Text style={[styles.ruleV, { color: palette.ink }]}>
                    {dynamicPolicy.transferMinutes}m
                  </Text>
                </View>
                <View
                  style={[
                    styles.ruleBox,
                    { backgroundColor: palette.surfaceTint, borderColor: palette.border },
                  ]}
                >
                  <Text style={[styles.ruleK, { color: palette.muted }]}>Alert Under</Text>
                  <Text style={[styles.ruleV, { color: palette.ink }]}>
                    {dynamicPolicy.thresholdMinutes}m
                  </Text>
                </View>
                <View
                  style={[
                    styles.ruleBox,
                    { backgroundColor: palette.surfaceTint, borderColor: palette.border },
                  ]}
                >
                  <Text style={[styles.ruleK, { color: palette.muted }]}>Window</Text>
                  <Text style={[styles.ruleV, { color: palette.ink }]}>
                    {isInsideAlertWindow ? 'Active' : 'Waiting'}
                  </Text>
                </View>
              </View>

              <Text selectable style={[styles.reasonText, { color: palette.muted }]}>
                Changing trains at {interchangeCode || 'the change station'} needs about{' '}
                {dynamicPolicy.transferMinutes} min ({dynamicPolicy.factors.baseTransferMinutes}m base
                + {dynamicPolicy.factors.platformTransferPenalty}m platform +{' '}
                {dynamicPolicy.factors.stationComplexityPenalty}m station size ·{' '}
                {dynamicPolicy.factors.platformLabel}).
              </Text>
              <Text selectable style={[styles.reasonText, { color: palette.muted }]}>
                Alert limit is {dynamicPolicy.thresholdMinutes} min spare:{' '}
                {dynamicPolicy.factors.baseHorizonMinutes}m base
                {dynamicPolicy.factors.thresholdReasons.length > 0
                  ? ` · ${dynamicPolicy.factors.thresholdReasons.join(' · ')}`
                  : ' · fresh live data & backup train available'}
                .
              </Text>

              <BrutalButton
                palette={palette}
                label="Check alert policy now"
                variant="primary"
                disabled={!hasLiveForTrip}
                accessibilityLabel="Evaluate alert policy now"
                onPress={onEvaluateNow}
              />
            </BrutalCard>
          ) : (
            <BrutalCard palette={palette} contentStyle={styles.cardBody}>
              <Text style={[styles.reasonText, { color: palette.muted }]}>
                Select stations and both trains in Plan your trip to inspect live alert thresholds.
              </Text>
            </BrutalCard>
          )}

          <View style={styles.historyHeader}>
            <Text style={[styles.sectionTitle, { color: palette.ink }]}>Alert History</Text>
            {alertHistory.length > 0 && (
              <BrutalButton
                palette={palette}
                label="Clear"
                variant="toolbar"
                size="sm"
                accessibilityLabel="Clear alert history"
                onPress={onClearHistory}
              />
            )}
          </View>

          {alertHistory.length === 0 ? (
            <View
              style={[
                styles.emptyCard,
                { backgroundColor: palette.surface, borderColor: palette.border },
              ]}
            >
              <Text style={[styles.reasonText, { color: palette.muted }]}>
                No policy evaluations yet. Alerts appear here whenever live telemetry triggers or suppresses a connection risk notification.
              </Text>
            </View>
          ) : (
            alertHistory.map((item) => (
              <BrutalCard key={item.id} palette={palette} shadowSize="sm" contentStyle={styles.historyItem}>
                <View style={styles.historyItemHead}>
                  <BrutalBadge
                    palette={palette}
                    label={item.shouldNotify ? formatAlertTypeLabel(item.alertType) : 'Suppressed'}
                    tone={item.shouldNotify ? 'warn' : 'neutral'}
                  />
                  <Text style={[styles.historyTime, { color: palette.muted }]}>
                    {formatIstTime(item.timestampIso, false)} ·{' '}
                    {item.source === 'auto' ? 'Auto' : 'Manual'}
                  </Text>
                </View>
                <Text selectable style={[styles.historyBody, { color: palette.ink }]}>
                  {item.shouldNotify
                    ? item.body
                    : (item.suppressedReason ?? item.triggerReason ?? 'Suppressed by policy.')}
                </Text>
              </BrutalCard>
            ))
          )}

          {/* Phase 2 Native SIM / Cell-Tower Development Mode Panel */}
          <CellLocatorDevPanel
            palette={palette}
            devModeEnabled={devModeEnabled}
            onToggleDevMode={onToggleDevMode}
          />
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
    gap: spacing.sm,
    padding: spacing.md,
    borderWidth: borderWidths.card,
    borderRadius: radius.md,
  },
  headerText: {
    flex: 1,
    gap: 2,
  },
  title: {
    ...typography.titleLG,
  },
  sub: {
    ...typography.caption,
  },
  scrollContent: {
    gap: spacing.md,
    paddingBottom: spacing.xxl,
  },
  cardBody: {
    padding: spacing.lg,
    gap: spacing.md,
  },
  summaryRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  ruleBox: {
    flex: 1,
    padding: spacing.sm,
    borderWidth: borderWidths.thin,
    borderRadius: radius.sm,
    gap: 2,
  },
  ruleK: {
    ...typography.label,
    fontSize: 10,
    textTransform: 'uppercase',
  },
  ruleV: {
    fontFamily: fonts.monoBold,
    fontSize: 15,
    fontVariant: ['tabular-nums'],
  },
  reasonText: {
    ...typography.bodyMedium,
    fontSize: 13,
  },
  historyHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  sectionTitle: {
    ...typography.headline,
    textTransform: 'uppercase',
  },
  emptyCard: {
    borderWidth: borderWidths.thin,
    borderStyle: 'dashed',
    borderRadius: radius.md,
    padding: spacing.lg,
  },
  historyItem: {
    padding: spacing.md,
    gap: spacing.sm,
  },
  historyItemHead: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: spacing.sm,
  },
  historyTime: {
    ...typography.mono,
    fontSize: 11,
  },
  historyBody: {
    ...typography.bodyMedium,
    fontSize: 13,
  },
});
