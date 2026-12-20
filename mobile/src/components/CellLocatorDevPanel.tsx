import { useEffect, useState } from 'react';
import {
  Alert,
  Linking,
  Share,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import { formatIstTime } from '../domain/time';
import {
  appendCellDevLog,
  clearCellDevLog,
  exportCellDevLogJson,
  getCellLocatorCapabilities,
  loadCellDevLog,
  loadCorridorTowers,
  lookupStationByTower,
  requestCellLocationPermission,
  scanCellTowersSnapshot,
  stationLocator,
  type CellDevLogEntry,
  type CellLocatorCapabilities,
  type CellSnapshot,
  type CellTowerReading,
  type TowerStationMatch,
} from '../services/stationLocator';
import {
  borderWidths,
  fonts,
  radius,
  spacing,
  typography,
  type NeoBrutalPalette,
} from '../theme/tokens';
import { BrutalBadge, BrutalButton, BrutalCard } from './BrutalPrimitives';

interface CellLocatorDevPanelProps {
  palette: NeoBrutalPalette;
  devModeEnabled: boolean;
  onToggleDevMode: (next: boolean) => void;
}

function formatRadioLabel(radioType: CellTowerReading['radioType']): string {
  if (radioType === 'NR') return '5G NR';
  if (radioType === 'LTE') return '4G LTE';
  if (radioType === 'WCDMA') return '3G WCDMA';
  if (radioType === 'GSM') return '2G GSM';
  return 'UNKNOWN';
}

export function CellLocatorDevPanel({
  palette,
  devModeEnabled,
  onToggleDevMode,
}: CellLocatorDevPanelProps) {
  const [capabilities, setCapabilities] = useState<CellLocatorCapabilities | null>(null);
  const [isScanning, setIsScanning] = useState(false);
  const [includeGpsFix, setIncludeGpsFix] = useState(false);
  const [permissionBlocked, setPermissionBlocked] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [latestSnapshot, setLatestSnapshot] = useState<CellSnapshot | null>(null);
  const [latestGpsFix, setLatestGpsFix] = useState<{
    latitude: number;
    longitude: number;
    accuracyMeters: number | null;
  } | null>(null);
  const [latestMatch, setLatestMatch] = useState<TowerStationMatch | null>(null);
  const [devLog, setDevLog] = useState<CellDevLogEntry[]>([]);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  const refreshStatusAndLog = async () => {
    const [caps, entries] = await Promise.all([
      getCellLocatorCapabilities(),
      loadCellDevLog(),
    ]);
    setCapabilities(caps);
    setDevLog(entries);
    if (entries.length > 0) {
      setLatestSnapshot((prev) => prev ?? entries[0].snapshot);
      setLatestGpsFix((prev) => prev ?? entries[0].gpsFix);
      setLatestMatch((prev) => prev ?? entries[0].stationMatch);
    }
  };

  useEffect(() => {
    if (!devModeEnabled) return;
    void refreshStatusAndLog();
  }, [devModeEnabled]);

  const handleScanCellTowers = async () => {
    if (isScanning) return;
    setIsScanning(true);
    setScanError(null);
    setActionNotice(null);

    try {
      const caps = await getCellLocatorCapabilities();
      setCapabilities(caps);

      let gpsFix: CellDevLogEntry['gpsFix'] = null;
      if (includeGpsFix) {
        const gps = await stationLocator.getForegroundFixOnUserAction();
        if (gps.latitude !== null && gps.longitude !== null) {
          gpsFix = {
            latitude: gps.latitude,
            longitude: gps.longitude,
            accuracyMeters: gps.accuracyMeters,
          };
        }
      }
      setLatestGpsFix(gpsFix);

      if (!caps.nativeAvailable) {
        setScanError(caps.reason ?? 'Cell scanning needs an Android development build (unavailable in Expo Go)');
        if (gpsFix) {
          const fallbackMatch = lookupStationByTower(null, []);
          const nextEntries = await appendCellDevLog({
            id: `${Date.now()}-gps`,
            capturedAtIso: new Date().toISOString(),
            snapshot: null,
            gpsFix,
            stationMatch: fallbackMatch,
            note: 'GPS-only capture (Expo Go stub)',
          });
          setDevLog(nextEntries);
          setLatestMatch(fallbackMatch);
          setActionNotice('Saved GPS fix to dev log (native cell scan needs Android dev build).');
        }
        return;
      }

      if (caps.fineLocation !== 'granted') {
        const perm = await requestCellLocationPermission();
        const refreshed = await getCellLocatorCapabilities();
        setCapabilities(refreshed);
        if (perm !== 'granted') {
          setPermissionBlocked(perm === 'blocked');
          setScanError(
            perm === 'blocked'
              ? 'Location permission permanently denied. Open Android Settings to allow precise location.'
              : 'Precise location permission is required by Android to read cell towers.'
          );
          return;
        }
        setPermissionBlocked(false);
      }

      const freshCaps = await getCellLocatorCapabilities();
      setCapabilities(freshCaps);
      if (!freshCaps.locationServicesEnabled) {
        setScanError('Device Location Services are turned off. Enable Location in quick settings.');
        return;
      }

      const snapshot = await scanCellTowersSnapshot();
      const towers = await loadCorridorTowers();
      const primaryCell =
        snapshot.cells.find((c) => c.isRegistered) ?? snapshot.cells[0] ?? null;
      const match = lookupStationByTower(primaryCell, towers);

      setLatestSnapshot(snapshot);
      setLatestMatch(match);

      const nextEntries = await appendCellDevLog({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        capturedAtIso: snapshot.timestamp,
        snapshot,
        gpsFix,
        stationMatch: match,
      });
      setDevLog(nextEntries);
      setActionNotice(
        snapshot.cells.length > 0
          ? `Captured ${snapshot.cells.length} tower reading${snapshot.cells.length === 1 ? '' : 's'} via ${snapshot.source}.`
          : 'Scan completed with 0 towers (check airplane mode, SIM state, or OEM throttling).'
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to scan cell towers.';
      console.error('[TransferIQ CellLocatorDev]', err);
      setScanError(msg);
    } finally {
      setIsScanning(false);
    }
  };

  const handleCheckGpsOnly = async () => {
    if (isScanning) return;
    setIsScanning(true);
    setScanError(null);
    setActionNotice(null);
    try {
      const gps = await stationLocator.getForegroundFixOnUserAction();
      if (gps.confidenceLabel === 'permission_denied' || gps.latitude === null || gps.longitude === null) {
        setScanError('Foreground GPS permission denied or unavailable.');
        return;
      }
      const fix = {
        latitude: gps.latitude,
        longitude: gps.longitude,
        accuracyMeters: gps.accuracyMeters,
      };
      setLatestGpsFix(fix);
      setActionNotice(
        `GPS fix: ${fix.latitude.toFixed(4)}, ${fix.longitude.toFixed(4)} (±${Math.round(fix.accuracyMeters ?? 0)}m)`
      );
    } finally {
      setIsScanning(false);
    }
  };

  const handleShareExport = async () => {
    if (devLog.length === 0) return;
    try {
      const payload = exportCellDevLogJson(devLog);
      await Share.share({
        title: 'TransferIQ Cell-Tower Dev Log',
        message: payload,
      });
    } catch (err) {
      console.error('[TransferIQ CellLocatorDev] Share failed:', err);
      setScanError('Unable to open system share sheet.');
    }
  };

  const handleClearLog = () => {
    if (devLog.length === 0) return;
    Alert.alert(
      'Clear saved readings?',
      `Remove all ${devLog.length} captured cellular readings from local storage?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Clear log',
          style: 'destructive',
          onPress: () => {
            void clearCellDevLog().then(() => {
              setDevLog([]);
              setLatestSnapshot(null);
              setLatestMatch(null);
              setActionNotice('Dev log cleared.');
            });
          },
        },
      ]
    );
  };

  const servingCell =
    latestSnapshot?.cells.find((c) => c.isRegistered) ?? latestSnapshot?.cells[0] ?? null;
  const neighborCells = latestSnapshot
    ? latestSnapshot.cells.filter((c) => c !== servingCell)
    : [];

  return (
    <BrutalCard palette={palette} shadowSize="sm">
      {/* Warning-tinted Dev Mode Header Strip */}
      <View
        style={[
          styles.devHeaderStrip,
          { backgroundColor: palette.amber, borderBottomColor: palette.border },
        ]}
      >
        <View style={styles.devTitleWrap}>
          <View style={[styles.devPill, { borderColor: palette.border }]}>
            <Text style={styles.devPillText}>DEV MODE · SIM / CELL CHECK</Text>
          </View>
          <Text style={styles.devSub}>
            Diagnostic cellular tower scanner — separate from live train verdicts
          </Text>
        </View>
        <View style={styles.switchWrap}>
          <Text style={styles.switchLabel}>{devModeEnabled ? 'On' : 'Off'}</Text>
          <Switch
            value={devModeEnabled}
            onValueChange={onToggleDevMode}
            accessibilityLabel="Toggle Development Mode SIM and Cell-Tower diagnostics"
            trackColor={{ false: '#94a3b8', true: '#111111' }}
            thumbColor="#ffffff"
          />
        </View>
      </View>

      {devModeEnabled && (
        <View style={styles.body}>
          {/* Capability & Permission Chips */}
          <View style={styles.chipsRow}>
            <BrutalBadge
              palette={palette}
              label={
                capabilities?.nativeAvailable
                  ? 'Native: Available'
                  : 'Expo Go stub'
              }
              tone={capabilities?.nativeAvailable ? 'safe' : 'warn'}
            />
            <BrutalBadge
              palette={palette}
              label={`Location Perm: ${capabilities?.fineLocation === 'granted' ? 'Granted' : 'Required'}`}
              tone={capabilities?.fineLocation === 'granted' ? 'safe' : 'warn'}
            />
            <BrutalBadge
              palette={palette}
              label={`Location Services: ${capabilities?.locationServicesEnabled ? 'On' : 'Off'}`}
              tone={capabilities?.locationServicesEnabled ? 'info' : 'danger'}
            />
            {latestSnapshot && (
              <BrutalBadge
                palette={palette}
                label={`SIM: ${latestSnapshot.simState}${latestSnapshot.networkOperatorName ? ` · ${latestSnapshot.networkOperatorName}` : ''}`}
                tone="neutral"
                mono
              />
            )}
          </View>

          {capabilities && !capabilities.nativeAvailable && (
            <View
              style={[
                styles.noticeBox,
                { backgroundColor: palette.amberSoft, borderColor: palette.border },
              ]}
            >
              <Text selectable style={styles.noticeText}>
                {capabilities.reason ?? 'Cell scanning needs an Android development build (unavailable in Expo Go)'}. Running in Expo Go
                stub mode; GPS check and log export remain available.
              </Text>
            </View>
          )}

          {/* Scan & GPS Controls */}
          <View style={styles.actionsRow}>
            <BrutalButton
              palette={palette}
              label={isScanning ? 'Scanning…' : 'Scan Cell Towers'}
              variant="primary"
              disabled={isScanning}
              accessibilityLabel="Scan Android cell towers now"
              onPress={() => void handleScanCellTowers()}
            />
            <BrutalButton
              palette={palette}
              label="Check GPS Fix"
              variant="secondary"
              disabled={isScanning}
              accessibilityLabel="Check foreground GPS coordinates on demand"
              onPress={() => void handleCheckGpsOnly()}
            />
          </View>

          <View
            style={[
              styles.gpsToggleRow,
              { backgroundColor: palette.surfaceTint, borderColor: palette.border },
            ]}
          >
            <Text style={[styles.gpsToggleText, { color: palette.ink }]}>
              Attach foreground GPS coordinates on scan (for corridor mapping)
            </Text>
            <Switch
              value={includeGpsFix}
              onValueChange={setIncludeGpsFix}
              accessibilityLabel="Attach foreground GPS coordinates on cell tower scan"
            />
          </View>

          {scanError && (
            <View
              accessibilityRole="alert"
              style={[
                styles.noticeBox,
                { backgroundColor: palette.crimsonSoft, borderColor: palette.border },
              ]}
            >
              <Text selectable style={styles.noticeText}>
                {scanError}
              </Text>
              {(permissionBlocked ||
                capabilities?.fineLocation !== 'granted' ||
                capabilities?.locationServicesEnabled === false) && (
                <View style={styles.recoveryActions}>
                  <BrutalButton
                    palette={palette}
                    label="Retry permission"
                    variant="toolbar"
                    size="sm"
                    onPress={() => void handleScanCellTowers()}
                  />
                  <BrutalButton
                    palette={palette}
                    label="Open Settings"
                    variant="toolbar"
                    size="sm"
                    onPress={() => void Linking.openSettings()}
                  />
                </View>
              )}
            </View>
          )}

          {actionNotice && (
            <Text selectable style={[styles.actionNote, { color: palette.muted }]}>
              {actionNotice}
            </Text>
          )}

          {latestGpsFix && (
            <View
              style={[
                styles.matchCard,
                { backgroundColor: palette.surfaceTint, borderColor: palette.border },
              ]}
            >
              <Text style={[styles.sectionKicker, { color: palette.muted }]}>
                FOREGROUND GPS FIX
              </Text>
              <Text selectable style={[styles.monoLine, { color: palette.ink }]}>
                {latestGpsFix.latitude.toFixed(5)}, {latestGpsFix.longitude.toFixed(5)} (±
                {Math.round(latestGpsFix.accuracyMeters ?? 0)}m)
              </Text>
            </View>
          )}

          {/* Station Match Result */}
          {latestMatch && (
            <View
              style={[
                styles.matchCard,
                {
                  backgroundColor: latestMatch.matched
                    ? palette.emeraldSoft
                    : palette.surfaceTint,
                  borderColor: palette.border,
                },
              ]}
            >
              <Text style={[styles.sectionKicker, { color: palette.muted }]}>STATION MATCH</Text>
              <Text selectable style={[styles.matchTitle, { color: palette.ink }]}>
                {latestMatch.matched
                  ? latestMatch.label
                  : 'Unmapped tower — raw reading captured (No local tower match yet)'}
              </Text>
            </View>
          )}

          {/* Live Tower Snapshot List */}
          {latestSnapshot && (
            <View style={styles.towersSection}>
              <Text style={[styles.sectionKicker, { color: palette.muted }]}>
                TOWER SNAPSHOT ({latestSnapshot.cells.length} · {latestSnapshot.source} ·{' '}
                {formatIstTime(latestSnapshot.timestamp, false)})
              </Text>

              {latestSnapshot.cells.length === 0 ? (
                <View
                  style={[
                    styles.emptyBox,
                    { backgroundColor: palette.surfaceTint, borderColor: palette.border },
                  ]}
                >
                  <Text style={[styles.emptyText, { color: palette.muted }]}>
                    Android returned an empty cell list (device may be in Airplane Mode, missing SIM,
                    or rate-limited).
                  </Text>
                </View>
              ) : (
                <>
                  {servingCell && (
                    <View
                      style={[
                        styles.towerCard,
                        { backgroundColor: palette.skySoft, borderColor: palette.border },
                      ]}
                    >
                      <View style={styles.towerHead}>
                        <BrutalBadge
                          palette={palette}
                          label={`SERVING · ${formatRadioLabel(servingCell.radioType)}`}
                          tone="info"
                          mono
                        />
                        <Text selectable style={styles.towerSignal}>
                          {servingCell.rsrp !== null
                            ? `RSRP ${servingCell.rsrp} dBm`
                            : servingCell.dbm !== null
                              ? `${servingCell.dbm} dBm`
                              : 'Signal N/A'}
                        </Text>
                      </View>
                      <Text selectable style={styles.towerIds}>
                        MCC {servingCell.mcc ?? '—'} · MNC {servingCell.mnc ?? '—'} · TAC/LAC{' '}
                        {servingCell.tacOrLac ?? '—'} · ID {servingCell.cellId ?? '—'}
                      </Text>
                    </View>
                  )}

                  {neighborCells.map((cell, idx) => (
                    <View
                      key={`${cell.radioType}-${cell.cellId ?? idx}-${idx}`}
                      style={[
                        styles.towerCard,
                        { backgroundColor: palette.surfaceTint, borderColor: palette.border },
                      ]}
                    >
                      <View style={styles.towerHead}>
                        <BrutalBadge
                          palette={palette}
                          label={`NEIGHBOR · ${formatRadioLabel(cell.radioType)}`}
                          tone="neutral"
                          mono
                        />
                        <Text selectable style={[styles.towerSignal, { color: palette.ink }]}>
                          {cell.rsrp !== null
                            ? `RSRP ${cell.rsrp} dBm`
                            : cell.dbm !== null
                              ? `${cell.dbm} dBm`
                              : 'Signal N/A'}
                        </Text>
                      </View>
                      <Text selectable style={[styles.towerIds, { color: palette.ink }]}>
                        MCC {cell.mcc ?? '—'} · MNC {cell.mnc ?? '—'} · TAC/LAC{' '}
                        {cell.tacOrLac ?? '—'} · ID {cell.cellId ?? '—'}
                      </Text>
                    </View>
                  ))}
                </>
              )}
            </View>
          )}

          {/* Offline Dev Log Ring Buffer */}
          <View
            style={[
              styles.logFooter,
              { backgroundColor: palette.surfaceTint, borderColor: palette.border },
            ]}
          >
            <Text style={[styles.logCount, { color: palette.ink }]}>
              Saved readings: {devLog.length} / 40
            </Text>
            <View style={styles.actionsRow}>
              <BrutalButton
                palette={palette}
                label="Share / Export JSON"
                variant="secondary"
                size="sm"
                disabled={devLog.length === 0}
                accessibilityLabel="Export captured cell-tower readings as JSON"
                onPress={() => void handleShareExport()}
              />
              <BrutalButton
                palette={palette}
                label="Clear log"
                variant="danger"
                size="sm"
                disabled={devLog.length === 0}
                accessibilityLabel="Clear saved cell-tower dev log"
                onPress={handleClearLog}
              />
            </View>
          </View>
        </View>
      )}
    </BrutalCard>
  );
}

const styles = StyleSheet.create({
  devHeaderStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    borderBottomWidth: borderWidths.thin,
  },
  devTitleWrap: {
    flex: 1,
    gap: 4,
  },
  devPill: {
    alignSelf: 'flex-start',
    backgroundColor: '#111111',
    borderWidth: 1.5,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.sm,
    paddingVertical: 3,
  },
  devPillText: {
    fontFamily: fonts.monoBold,
    fontSize: 11,
    color: '#ffe500',
    letterSpacing: 0.4,
  },
  devSub: {
    fontFamily: fonts.sansMedium,
    fontSize: 12,
    color: '#111111',
  },
  switchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    minHeight: 44,
  },
  switchLabel: {
    fontFamily: fonts.monoBold,
    fontSize: 12,
    color: '#111111',
  },
  body: {
    padding: spacing.md,
    gap: spacing.md,
  },
  chipsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
  },
  noticeBox: {
    borderWidth: borderWidths.thin,
    borderRadius: radius.md,
    padding: spacing.md,
    gap: spacing.sm,
  },
  noticeText: {
    ...typography.bodyMedium,
    fontSize: 13,
    color: '#111111',
  },
  recoveryActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  actionsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    alignItems: 'center',
  },
  gpsToggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    borderWidth: borderWidths.thin,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    minHeight: 44,
  },
  gpsToggleText: {
    flex: 1,
    ...typography.caption,
    fontSize: 12,
  },
  actionNote: {
    ...typography.mono,
    fontSize: 12,
  },
  matchCard: {
    borderWidth: borderWidths.thin,
    borderRadius: radius.sm,
    padding: spacing.md,
    gap: 4,
  },
  sectionKicker: {
    fontFamily: fonts.monoBold,
    fontSize: 10,
    letterSpacing: 0.5,
  },
  matchTitle: {
    ...typography.bodyMedium,
    fontFamily: fonts.sansBold,
    fontSize: 13,
  },
  monoLine: {
    ...typography.monoBold,
    fontSize: 12,
  },
  towersSection: {
    gap: spacing.sm,
  },
  emptyBox: {
    borderWidth: borderWidths.thin,
    borderStyle: 'dashed',
    borderRadius: radius.sm,
    padding: spacing.md,
  },
  emptyText: {
    ...typography.caption,
  },
  towerCard: {
    borderWidth: borderWidths.thin,
    borderRadius: radius.sm,
    padding: spacing.md,
    gap: spacing.xs,
  },
  towerHead: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: spacing.sm,
  },
  towerSignal: {
    ...typography.monoBold,
    fontSize: 12,
    color: '#111111',
  },
  towerIds: {
    ...typography.mono,
    fontSize: 12,
    color: '#111111',
  },
  logFooter: {
    borderWidth: borderWidths.thin,
    borderRadius: radius.sm,
    padding: spacing.md,
    gap: spacing.sm,
  },
  logCount: {
    ...typography.monoBold,
    fontSize: 12,
  },
});
