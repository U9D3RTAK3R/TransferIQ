import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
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
  onScanNow: () => void;
  onOpenNativeDevPanel: () => void;
  onClose: () => void;
}

export function CellTowerFeedModal({
  visible,
  palette,
  updates,
  secondsUntilNextScan,
  isScanning,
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
                label={`NEXT SCAN ${secondsUntilNextScan}S`}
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
              updates.map((item) => (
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
                      {formatIstTime(item.capturedAtIso)} IST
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
                    {item.resolvedStationCode
                      ? `${item.resolvedStationCode}${item.resolvedStationName ? ` — ${item.resolvedStationName}` : ''}`
                      : item.cellId !== null
                        ? `Tower ${item.mcc ?? '—'}/${item.mnc ?? '—'} · TAC ${item.tacOrLac ?? '—'} · CID ${item.cellId}`
                        : item.deltaFromLastLabel}
                  </Text>

                  <View style={styles.metaRow}>
                    <Text style={[styles.metaText, { color: palette.muted }]}>
                      Signal: {item.signalDbm !== null ? `${item.signalDbm} dBm` : 'N/A'}
                    </Text>
                    <Text style={[styles.metaText, { color: palette.muted }]}>
                      Delta: {item.deltaFromLastLabel}
                    </Text>
                  </View>

                  {Boolean(item.note) && (
                    <Text style={[styles.noteText, { color: palette.muted }]}>{item.note}</Text>
                  )}
                </View>
              ))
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
});
