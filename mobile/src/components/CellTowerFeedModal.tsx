import { Linking, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { CellPollUpdate } from '../services/cellPolling';
import { formatIstTime } from '../domain/time';
import {
  borderWidths,
  fonts,
  radius,
  shadowOffsets,
  spacing,
  typography,
  type NeoBrutalPalette,
} from '../theme/tokens';
import { BrutalBadge, BrutalButton } from './BrutalPrimitives';

interface CellTowerFeedModalProps {
  visible: boolean;
  palette: NeoBrutalPalette;
  updates: CellPollUpdate[];
  secondsUntilNextScan: number;
  isScanning: boolean;
  permissionDenied?: boolean;
  onRequestPermissions?: () => void;
  onScanNow: () => void;
  onOpenNativeDevPanel: () => void;
  onClose: () => void;
}

function formatRelativeAge(capturedAtIso: string, nowMs: number): string {
  const ts = Date.parse(capturedAtIso);
  if (!Number.isFinite(ts)) return 'Just now';
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 45) return 'Just now';
  const mins = Math.min(5, Math.max(1, Math.round(diffSec / 60)));
  return `${mins}m ago`;
}

function getRouteImpactLabel(item: CellPollUpdate): string {
  if (item.resolvedStationCode) {
    return item.resolvedStationName
      ? `Matched: ${item.resolvedStationCode} (${item.resolvedStationName})`
      : `Matched: ${item.resolvedStationCode}`;
  }
  if (item.routePositionUpdated || item.deltaFromLastLabel.startsWith('Tower handoff')) {
    return 'Handoff detected — Route updated';
  }
  return 'No tower change — Route steady';
}

export function CellTowerFeedModal({
  visible,
  palette,
  updates,
  secondsUntilNextScan,
  isScanning,
  permissionDenied = false,
  onRequestPermissions,
  onScanNow,
  onOpenNativeDevPanel,
  onClose,
}: CellTowerFeedModalProps) {
  const insets = useSafeAreaInsets();

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <View style={styles.backdrop}>
        <Pressable
          accessibilityLabel="Close cell tower notifications"
          onPress={onClose}
          style={StyleSheet.absoluteFill}
        />

        <View
          style={[
            styles.sheet,
            {
              backgroundColor: palette.bg,
              borderColor: palette.border,
              paddingBottom: Math.max(insets.bottom, spacing.lg),
            },
          ]}
        >
          <View style={styles.header}>
            <View style={styles.headerLeft}>
              <Text style={[styles.title, { color: palette.ink }]}>CELL TOWER FEED</Text>
              <BrutalBadge
                palette={palette}
                label={`NEXT UPDATE IN ${secondsUntilNextScan}S...`}
                tone="info"
                mono
              />
            </View>
            <BrutalButton
              palette={palette}
              label="Close"
              variant="toolbar"
              size="sm"
              onPress={onClose}
            />
          </View>

          <View style={styles.actionRow}>
            <BrutalButton
              palette={palette}
              label={isScanning ? 'Scanning…' : 'Scan Now'}
              variant="primary"
              size="sm"
              disabled={isScanning}
              onPress={onScanNow}
              style={styles.flexBtn}
            />
            <BrutalButton
              palette={palette}
              label="Dev Cell Diagnostics"
              variant="toolbar"
              size="sm"
              onPress={() => {
                onClose();
                onOpenNativeDevPanel();
              }}
              style={styles.flexBtn}
            />
          </View>

          {permissionDenied && (
            <View
              style={[
                styles.permBanner,
                { backgroundColor: palette.amberSoft, borderColor: palette.border },
              ]}
            >
              <Text style={styles.permBannerText}>
                Location & Phone State permissions are required on Android for 1-minute cellular tower tracking.
              </Text>
              <View style={styles.actionRow}>
                {onRequestPermissions && (
                  <BrutalButton
                    palette={palette}
                    label="Grant Permissions"
                    variant="primary"
                    size="sm"
                    onPress={onRequestPermissions}
                    style={styles.flexBtn}
                  />
                )}
                <BrutalButton
                  palette={palette}
                  label="Open Settings"
                  variant="toolbar"
                  size="sm"
                  onPress={() => void Linking.openSettings()}
                  style={styles.flexBtn}
                />
              </View>
            </View>
          )}

          <ScrollView
            style={styles.feedScroll}
            contentContainerStyle={styles.feedContent}
          >
            {updates.length === 0 ? (
              <View
                style={[
                  styles.emptyBox,
                  { backgroundColor: palette.surface, borderColor: palette.border },
                ]}
              >
                <Text style={[styles.emptyTitle, { color: palette.ink }]}>
                  No cell scans recorded yet
                </Text>
                <Text style={[styles.emptyCopy, { color: palette.muted }]}>
                  TransferIQ automatically polls cellular tower state every 60 seconds or on manual Scan Now.
                </Text>
              </View>
            ) : (
              updates.map((item) => {
                const ageLabel = formatRelativeAge(item.capturedAtIso, Date.now());
                const impactLabel = getRouteImpactLabel(item);
                return (
                <View
                  key={item.id}
                  style={[
                    styles.itemCard,
                    {
                      backgroundColor: palette.surface,
                      borderColor: palette.border,
                      shadowColor: palette.shadow,
                    },
                  ]}
                >
                  <View style={styles.itemTop}>
                    <Text style={[styles.itemTime, { color: palette.ink }]}>
                      {`${formatIstTime(item.capturedAtIso)} IST · ${ageLabel}`}
                    </Text>
                    <BrutalBadge
                      palette={palette}
                      label={
                        item.routePositionUpdated
                          ? 'ROUTE UPDATED'
                          : item.source === 'native_cell'
                            ? item.radioType
                            : 'FALLBACK'
                      }
                      tone={item.routePositionUpdated ? 'safe' : 'neutral'}
                      mono
                    />
                  </View>

                  <Text style={[styles.itemHeadline, { color: palette.ink }]}>
                    {impactLabel}
                  </Text>

                  <View style={styles.metaRow}>
                    <Text style={[styles.metaText, { color: palette.muted }]}>
                      MCC/MNC: {item.mcc ?? '—'}/{item.mnc ?? '—'}
                    </Text>
                    <Text style={[styles.metaText, { color: palette.muted }]}>
                      TAC/LAC: {item.tacOrLac ?? '—'}
                    </Text>
                    <Text style={[styles.metaText, { color: palette.muted }]}>
                      CID: {item.cellId ?? '—'}
                    </Text>
                    <Text style={[styles.metaText, { color: palette.muted }]}>
                      Net: {item.radioType}
                    </Text>
                    <Text style={[styles.metaText, { color: palette.muted }]}>
                      Signal: {item.signalDbm !== null ? `${item.signalDbm} dBm` : 'N/A'}
                    </Text>
                  </View>

                  {Boolean(item.note) && (
                    <Text style={[styles.noteText, { color: palette.muted }]}>{item.note}</Text>
                  )}
                </View>
                );
              })
            )}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(17, 17, 17, 0.55)',
    justifyContent: 'flex-end',
  },
  sheet: {
    maxHeight: '82%',
    borderTopWidth: borderWidths.card,
    borderLeftWidth: borderWidths.card,
    borderRightWidth: borderWidths.card,
    borderTopLeftRadius: radius.md,
    borderTopRightRadius: radius.md,
    padding: spacing.lg,
    gap: spacing.md,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    flexWrap: 'wrap',
    flex: 1,
  },
  title: {
    ...typography.titleLG,
    letterSpacing: 0.6,
  },
  actionRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  flexBtn: {
    flex: 1,
  },
  feedScroll: {
    maxHeight: 420,
  },
  feedContent: {
    gap: spacing.sm,
    paddingBottom: spacing.sm,
  },
  emptyBox: {
    borderWidth: borderWidths.control,
    borderRadius: radius.sm,
    padding: spacing.lg,
    gap: spacing.xs,
  },
  emptyTitle: {
    ...typography.headline,
  },
  emptyCopy: {
    ...typography.bodyMedium,
  },
  itemCard: {
    borderWidth: borderWidths.control,
    borderRadius: radius.sm,
    padding: spacing.md,
    gap: spacing.xs,
    shadowOffset: { width: shadowOffsets.xs, height: shadowOffsets.xs },
    shadowOpacity: 1,
    shadowRadius: 0,
  },
  itemTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  itemTime: {
    ...typography.monoBold,
    fontSize: 12,
  },
  itemHeadline: {
    fontFamily: fonts.sansBold,
    fontSize: 14,
  },
  metaRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.md,
  },
  metaText: {
    ...typography.mono,
    fontSize: 11,
  },
  noteText: {
    ...typography.caption,
  },
  permBanner: {
    borderWidth: borderWidths.control,
    borderRadius: radius.sm,
    padding: spacing.md,
    gap: spacing.sm,
  },
  permBannerText: {
    ...typography.bodyMedium,
    fontSize: 12,
    color: '#111111',
  },
});
