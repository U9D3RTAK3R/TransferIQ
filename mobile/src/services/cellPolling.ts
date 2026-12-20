import * as Location from 'expo-location';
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
  permissionDenied?: boolean;
  locationDisabled?: boolean;
  note: string;
}

async function safeGetLastKnownCoordinates(): Promise<{
  latitude: number;
  longitude: number;
} | null> {
  try {
    const perm = await Location.getForegroundPermissionsAsync();
    if (perm.status !== 'granted') return null;
    const pos = await Location.getLastKnownPositionAsync();
    if (!pos) return null;
    return {
      latitude: pos.coords.latitude,
      longitude: pos.coords.longitude,
    };
  } catch {
    return null;
  }
}

export async function performCellTowerPoll(opts: {
  previousStationCode: string | null;
  previousCellId?: number | null;
  routeStopCodes: string[];
}): Promise<CellPollUpdate> {
  const nowIso = new Date().toISOString();
  const id = `cell-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

  try {
    const caps = await getCellLocatorCapabilities();
    if (Platform.OS !== 'web' && caps.nativeAvailable) {
      if (caps.fineLocation !== 'granted') {
        return {
          id,
          capturedAtIso: nowIso,
          source: 'native_cell',
          radioType: 'PERMISSION_REQUIRED',
          mcc: null,
          mnc: null,
          tacOrLac: null,
          cellId: null,
          signalDbm: null,
          resolvedStationCode: null,
          resolvedStationName: null,
          coordinates: null,
          deltaFromLastLabel: 'Location permission required',
          routePositionUpdated: false,
          permissionDenied: true,
          note: 'Grant Location & Phone State permissions to scan live cellular towers.',
        };
      }

      if (!caps.locationServicesEnabled) {
        return {
          id,
          capturedAtIso: nowIso,
          source: 'native_cell',
          radioType: 'LOCATION_OFF',
          mcc: null,
          mnc: null,
          tacOrLac: null,
          cellId: null,
          signalDbm: null,
          resolvedStationCode: null,
          resolvedStationName: null,
          coordinates: null,
          deltaFromLastLabel: 'Device Location Services OFF',
          routePositionUpdated: false,
          locationDisabled: true,
          note: 'Turn on device Location Services so Android can report cell towers.',
        };
      }

      const [snapshot, towers, coords] = await Promise.all([
        scanCellTowersSnapshot(),
        loadCorridorTowers(),
        safeGetLastKnownCoordinates(),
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

      let deltaLabel = 'No tower handoff';
      if (resolvedCode && opts.previousStationCode && resolvedCode !== opts.previousStationCode) {
        deltaLabel = `${opts.previousStationCode} → ${resolvedCode}`;
      } else if (resolvedCode) {
        deltaLabel = `At ${resolvedCode}`;
      } else if (
        primary?.cellId != null &&
        opts.previousCellId != null &&
        primary.cellId !== opts.previousCellId
      ) {
        deltaLabel = `Tower handoff: CID ${opts.previousCellId} → ${primary.cellId}`;
      } else if (primary?.cellId != null) {
        deltaLabel = `Serving CID ${primary.cellId}`;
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
        coordinates: coords,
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
      deltaFromLastLabel: 'Scan error (safe fallback)',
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
        : 'Requires Android Dev/Preview APK for TelephonyManager',
    routePositionUpdated: false,
    note:
      Platform.OS === 'web'
        ? 'Running on web preview — cellular hardware polling uses fallback mode.'
        : 'Native cell-locator module unavailable in Expo Go; use standalone APK on Android.',
  };
}
