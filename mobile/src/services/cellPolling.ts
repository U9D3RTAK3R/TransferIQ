import { Platform } from 'react-native';
import {
  getCellLocatorCapabilities,
  loadCorridorTowers,
  lookupStationByTower,
  scanCellTowersSnapshot,
} from './stationLocator';

export interface CellPollUpdate {
  id: string;
  capturedAtIso: string;
  source: 'native_cell' | 'web_fallback';
  radioType: string;
  mcc: string | null;
  mnc: string | null;
  tacOrLac: number | null;
  cellId: number | null;
  signalDbm: number | null;
  resolvedStationCode: string | null;
  resolvedStationName: string | null;
  coordinates: { latitude: number; longitude: number } | null;
  deltaFromLastLabel: string;
  routePositionUpdated: boolean;
  note: string;
}

export async function performCellTowerPoll(opts: {
  previousStationCode: string | null;
  routeStopCodes: string[];
}): Promise<CellPollUpdate> {
  const nowIso = new Date().toISOString();
  const id = `cell-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

  try {
    const caps = await getCellLocatorCapabilities();
    if (Platform.OS !== 'web' && caps.nativeAvailable) {
      const [snapshot, towers] = await Promise.all([
        scanCellTowersSnapshot(),
        loadCorridorTowers(),
      ]);
      const primary =
        snapshot.cells.find((c) => c.isRegistered) ??
        snapshot.cells[0] ??
        null;
      const stationMatch = lookupStationByTower(primary, towers);

      const resolvedCode = stationMatch.matched ? stationMatch.stationCode : null;
      const resolvedName = stationMatch.matched ? stationMatch.stationName : null;

      const onRoute =
        resolvedCode !== null &&
        opts.routeStopCodes.some((c) => c.toUpperCase() === resolvedCode.toUpperCase());

      let deltaLabel = 'No station change';
      if (resolvedCode && opts.previousStationCode && resolvedCode !== opts.previousStationCode) {
        deltaLabel = `${opts.previousStationCode} → ${resolvedCode}`;
      } else if (resolvedCode) {
        deltaLabel = `At ${resolvedCode}`;
      }

      return {
        id,
        capturedAtIso: snapshot.timestamp ?? nowIso,
        source: 'native_cell',
        radioType: primary?.radioType ?? 'UNKNOWN',
        mcc: primary?.mcc ?? null,
        mnc: primary?.mnc ?? null,
        tacOrLac: primary?.tacOrLac ?? null,
        cellId: primary?.cellId ?? null,
        signalDbm: primary?.dbm ?? primary?.rsrp ?? null,
        resolvedStationCode: resolvedCode,
        resolvedStationName: resolvedName,
        coordinates: null,
        deltaFromLastLabel: deltaLabel,
        routePositionUpdated: onRoute,
        note: stationMatch.label,
      };
    }
  } catch (err) {
    return {
      id,
      capturedAtIso: nowIso,
      source: 'web_fallback',
      radioType: 'UNAVAILABLE',
      mcc: null,
      mnc: null,
      tacOrLac: null,
      cellId: null,
      signalDbm: null,
      resolvedStationCode: null,
      resolvedStationName: null,
      coordinates: null,
      deltaFromLastLabel: 'Scan error',
      routePositionUpdated: false,
      note: err instanceof Error ? err.message : 'Cell scan failed',
    };
  }

  return {
    id,
    capturedAtIso: nowIso,
    source: 'web_fallback',
    radioType: Platform.OS === 'web' ? 'WEB_FALLBACK' : 'EXPO_GO_STUB',
    mcc: '404',
    mnc: '10',
    tacOrLac: null,
    cellId: null,
    signalDbm: null,
    resolvedStationCode: null,
    resolvedStationName: null,
    coordinates: null,
    deltaFromLastLabel:
      Platform.OS === 'web'
        ? 'Web browser fallback (no TelephonyManager)'
        : 'Requires Android Dev Build for TelephonyManager',
    routePositionUpdated: false,
    note:
      Platform.OS === 'web'
        ? 'Running on web preview — cellular hardware polling uses fallback mode.'
        : 'Native cell-locator module unavailable in Expo Go; use Dev Client APK on Android.',
  };
}
