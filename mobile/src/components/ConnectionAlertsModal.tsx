import {
  Modal,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { DynamicAlertPolicy } from '../domain/dynamic-alert-engine';
import type { FallbackOption } from '../domain/models';
import { formatIstTime } from '../domain/time';
import type { PendingAction } from '../services/offline-queue';
import {
  borderWidths,
  fonts,
  radius,
  spacing,
  typography,
  type NeoBrutalPalette,
} from '../theme/tokens';
import { BrutalBadge, BrutalButton, BrutalCard } from './BrutalPrimitives';

interface ConnectionAlertsModalProps {
  visible: boolean;
  palette: NeoBrutalPalette;
  onClose: () => void;
  monitoringLine: string;
  alertStatusMessage: string | null;
  dynamicPolicy: DynamicAlertPolicy | null;
  interchangeCode: string;
  isInsideAlertWindow: boolean;
  isConnectionThreatened: boolean;
  nextFallback: FallbackOption | null;
  hasLiveForTrip: boolean;
  serverHealthy: boolean | null;
  serverPackTripId: string | null;
  serverTripActive: boolean;
  isNetworkOffline: boolean;
  pendingActions: PendingAction[];
  smsEnabled: boolean;
  smsBusy: boolean;
  smsMessage: string | null;
  phone: string;
  rememberPhone: boolean;
  onPhoneChange: (value: string) => void;
  onRememberPhoneChange: (value: boolean) => void;
  onToggleSms: (nextEnabled: boolean) => void;
  onSaveSms: () => void;
  onForgetPhone: () => void;
  onEndServerTrip: () => void;
  onSendTestAlert: () => void;
  onEvaluateNow: () => void;
}

export function ConnectionAlertsModal({
  visible,
  palette,
  onClose,
  monitoringLine,
  alertStatusMessage,
  dynamicPolicy,
  interchangeCode,
  isInsideAlertWindow,
  isConnectionThreatened,
  nextFallback,
  hasLiveForTrip,
  serverHealthy,
  serverPackTripId,
  serverTripActive,
  isNetworkOffline,
  pendingActions,
  smsEnabled,
  smsBusy,
  smsMessage,
  phone,
  rememberPhone,
  onPhoneChange,
  onRememberPhoneChange,
  onToggleSms,
  onSaveSms,
  onForgetPhone,
  onEndServerTrip,
  onSendTestAlert,
  onEvaluateNow,
}: ConnectionAlertsModalProps) {
  const insets = useSafeAreaInsets();
  const serverStatusLabel =
    serverHealthy === true ? ' · API online' : serverHealthy === false ? ' · API offline' : '';
  const queuedLabel = pendingActions.length > 0 ? ` (${pendingActions.length} queued)` : '';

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
          <Text style={[styles.title, { color: palette.ink }]}>Connection alerts</Text>
          <View style={styles.headerActions}>
            <BrutalBadge palette={palette} label="In-app alerts" tone="info" />
            <BrutalButton
              palette={palette}
              label="Close"
              variant="toolbar"
              size="sm"
              accessibilityLabel="Close connection alerts"
              onPress={onClose}
            />
          </View>
        </View>

        <ScrollView
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <View style={styles.controlsRow}>
            <BrutalButton
              palette={palette}
              label="Send test alert"
              variant="secondary"
              size="sm"
              accessibilityLabel="Send test in-app alert"
              onPress={onSendTestAlert}
            />
            <BrutalButton
              palette={palette}
              label="Check alert policy now"
              variant="primary"
              size="sm"
              disabled={!hasLiveForTrip}
              accessibilityLabel="Evaluate alert policy now"
              onPress={onEvaluateNow}
            />
            {serverPackTripId && serverTripActive && (
              <BrutalButton
                palette={palette}
                label={
                  isNetworkOffline
                    ? 'End trip (queue delete)'
                    : 'End trip (delete server records)'
                }
                variant="toolbar"
                size="sm"
                accessibilityLabel="End server trip and delete server records"
                onPress={onEndServerTrip}
              />
            )}
          </View>

          <BrutalCard palette={palette} shadowSize="sm" contentStyle={styles.sectionCard}>
            <Text
              style={[
                styles.groupLegend,
                { color: palette.muted, borderBottomColor: palette.border },
              ]}
            >
              Server SMS alerts{serverStatusLabel}
              {queuedLabel}
            </Text>

            {pendingActions.length > 0 && (
              <Text style={[styles.helperText, { color: palette.muted }]}>
                Queued for sync when back online:{' '}
                {pendingActions
                  .map((a) =>
                    a.type === 'sms_opt_in'
                      ? 'SMS opt-in'
                      : a.type === 'sms_opt_out'
                        ? 'SMS opt-out'
                        : 'End trip'
                  )
                  .join(' · ')}
              </Text>
            )}

            <View style={styles.switchRow}>
              <Text style={[styles.switchLabel, { color: palette.ink }]}>
                Enable offline SMS alerts for this trip (server-sent)
              </Text>
              <Switch
                value={smsEnabled}
                onValueChange={onToggleSms}
                disabled={smsBusy || !serverPackTripId}
                accessibilityLabel="Enable offline SMS alerts for this trip"
                trackColor={{ false: '#94a3b8', true: '#111111' }}
                thumbColor="#ffffff"
              />
            </View>

            {smsEnabled && (
              <View style={styles.smsForm}>
                <View style={styles.fieldWrap}>
                  <Text style={[styles.fieldLabel, { color: palette.ink }]}>
                    Mobile number (E.164)
                  </Text>
                  <TextInput
                    value={phone}
                    onChangeText={onPhoneChange}
                    placeholder="+919876543210"
                    placeholderTextColor={palette.muted}
                    keyboardType="phone-pad"
                    autoCorrect={false}
                    accessibilityLabel="Mobile number in E.164 format"
                    style={[
                      styles.input,
                      {
                        backgroundColor: palette.surface,
                        borderColor: palette.border,
                        color: palette.ink,
                      },
                    ]}
                  />
                </View>

                <View style={styles.switchRow}>
                  <Text style={[styles.switchLabel, { color: palette.ink }]}>
                    Remember on this device
                  </Text>
                  <Switch
                    value={rememberPhone}
                    onValueChange={onRememberPhoneChange}
                    accessibilityLabel="Remember phone number on this device"
                    trackColor={{ false: '#94a3b8', true: '#111111' }}
                    thumbColor="#ffffff"
                  />
                </View>

                <View style={styles.controlsRow}>
                  <BrutalButton
                    palette={palette}
                    label={
                      smsBusy
                        ? 'Saving…'
                        : isNetworkOffline
                          ? 'Queue SMS opt-in'
                          : 'Save SMS opt-in (server)'
                    }
                    variant="primary"
                    size="sm"
                    disabled={smsBusy || !serverPackTripId}
                    accessibilityLabel="Save server SMS opt-in"
                    onPress={onSaveSms}
                  />
                  <BrutalButton
                    palette={palette}
                    label="Forget saved number"
                    variant="toolbar"
                    size="sm"
                    accessibilityLabel="Forget saved phone number"
                    onPress={onForgetPhone}
                  />
                </View>
              </View>
            )}

            {smsMessage && (
              <Text accessibilityRole="alert" style={[styles.helperText, { color: palette.muted }]}>
                {smsMessage}
              </Text>
            )}
          </BrutalCard>

          <Text style={[styles.helperText, { color: palette.muted }]}>{monitoringLine}</Text>

          <Text style={[styles.helperText, { color: palette.muted }]}>
            Alert decisions are automatic. The safety margin widens when live updates are patchy,
            platforms change, or there is no nearby backup train, and repeated unchanged warnings
            are held back.
          </Text>

          {alertStatusMessage && (
            <Text accessibilityRole="alert" style={[styles.helperText, { color: palette.muted }]}>
              {alertStatusMessage}
            </Text>
          )}

          {dynamicPolicy && (
            <BrutalCard palette={palette} shadowSize="sm" contentStyle={styles.sectionCard}>
              <View style={styles.summaryRow}>
                <View
                  style={[
                    styles.ruleBox,
                    { backgroundColor: palette.surfaceTint, borderColor: palette.border },
                  ]}
                >
                  <Text style={[styles.ruleK, { color: palette.muted }]}>Transfer time</Text>
                  <Text style={[styles.ruleV, { color: palette.ink }]}>
                    {dynamicPolicy.transferMinutes} min
                  </Text>
                </View>
                <View
                  style={[
                    styles.ruleBox,
                    { backgroundColor: palette.surfaceTint, borderColor: palette.border },
                  ]}
                >
                  <Text style={[styles.ruleK, { color: palette.muted }]}>Alert under</Text>
                  <Text style={[styles.ruleV, { color: palette.ink }]}>
                    {dynamicPolicy.thresholdMinutes} min spare
                  </Text>
                </View>
                <View
                  style={[
                    styles.ruleBox,
                    { backgroundColor: palette.surfaceTint, borderColor: palette.border },
                  ]}
                >
                  <Text style={[styles.ruleK, { color: palette.muted }]}>Live checking</Text>
                  <Text style={[styles.ruleV, { color: palette.ink }]}>
                    {isInsideAlertWindow ? 'Active' : 'Waiting'}
                  </Text>
                </View>
              </View>

              <Text selectable style={[styles.helperText, { color: palette.muted }]}>
                Changing trains at {interchangeCode || 'the change station'} needs about{' '}
                {dynamicPolicy.transferMinutes} min:{' '}
                {dynamicPolicy.factors.baseTransferMinutes} min station estimate +{' '}
                {dynamicPolicy.factors.platformTransferPenalty} min platform change +{' '}
                {dynamicPolicy.factors.stationComplexityPenalty} min station size.{' '}
                {dynamicPolicy.factors.platformLabel}.
              </Text>
              <Text selectable style={[styles.helperText, { color: palette.muted }]}>
                Alert limit is {dynamicPolicy.thresholdMinutes} min spare:{' '}
                {dynamicPolicy.factors.baseHorizonMinutes} min base
                {dynamicPolicy.factors.thresholdReasons.length > 0
                  ? ` · ${dynamicPolicy.factors.thresholdReasons.join(' · ')}`
                  : ' · fresh live data, high confidence and a nearby backup train'}.
              </Text>
            </BrutalCard>
          )}

          {isConnectionThreatened && (
            <BrutalCard palette={palette} shadowSize="sm" contentStyle={styles.sectionCard}>
              <View style={styles.fallbackHead}>
                <Text style={[styles.fallbackTitle, { color: palette.ink }]}>
                  Next train you could take
                </Text>
                <BrutalBadge
                  palette={palette}
                  label={nextFallback ? 'Next option' : 'None found'}
                  tone={nextFallback ? 'warn' : 'neutral'}
                />
              </View>
              {nextFallback ? (
                <Text selectable style={[styles.helperText, { color: palette.muted }]}>
                  {nextFallback.trainNumber} {nextFallback.trainName} leaves{' '}
                  {nextFallback.departureStation} at{' '}
                  {formatIstTime(nextFallback.scheduledDepartureIso)} from Platform{' '}
                  {nextFallback.platform ?? 'TBD'} and reaches {nextFallback.arrivalStation} at{' '}
                  {formatIstTime(nextFallback.scheduledArrivalIso)}.
                </Text>
              ) : (
                <Text selectable style={[styles.helperText, { color: palette.muted }]}>
                  No later train was found from {interchangeCode || 'your change station'} on this
                  date.
                </Text>
              )}
            </BrutalCard>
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
  controlsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.sm,
  },
  sectionCard: {
    padding: spacing.md,
    gap: spacing.md,
  },
  groupLegend: {
    fontFamily: fonts.monoBold,
    fontSize: 11,
    letterSpacing: 0.7,
    paddingBottom: spacing.xs,
    borderBottomWidth: 1.5,
  },
  helperText: {
    ...typography.bodyMedium,
    fontSize: 13,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    minHeight: 44,
  },
  switchLabel: {
    flex: 1,
    ...typography.bodyMedium,
    fontSize: 13,
  },
  smsForm: {
    gap: spacing.sm,
  },
  fieldWrap: {
    gap: spacing.xs,
  },
  fieldLabel: {
    ...typography.label,
  },
  input: {
    minHeight: 44,
    borderWidth: borderWidths.control,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    fontFamily: fonts.sansMedium,
    fontSize: 14,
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
    fontSize: 13,
    fontVariant: ['tabular-nums'],
  },
  fallbackHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  fallbackTitle: {
    ...typography.headline,
    flexShrink: 1,
  },
});
