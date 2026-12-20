import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';
import { PermissionsAndroid, Platform } from 'react-native';
import type {
  CellPermissionStatus,
  CellSnapshot,
  CellTowerReading,
} from '../../modules/cell-locator/src/CellLocator.types';

export type {
  CellPermissionStatus,
  CellRadioType,
  CellSnapshot,
  CellSnapshotSource,
  CellTowerReading,
} from '../../modules/cell-locator/src/CellLocator.types';

export type StationLocatorSource =
  | 'cell_tower_phase2'
  | 'gps_foreground'
  | 'dead_reckoning_phase2';

export interface CellTowerInput {
  mcc: number | string;
  mnc: number | string;
  lacOrTac: number;
  cellId: number;
  signalDbm?: number;
}

export interface StationLocationEstimate {
  stationCode: string | null;
  stationName: string | null;
  latitude: number | null;
  longitude: number | null;
  accuracyMeters: number | null;
  confidenceLabel:
    | 'unimplemented_stub'
    | 'no_local_tower_match'
    | 'matched_corridor_tower'
    | 'foreground_gps_fix'
    | 'permission_denied';
  source: StationLocatorSource;
  estimatedAtIso: string;
}

export interface CorridorTowerRecord {
  mcc: string;
  mnc: string;
  tacOrLac: number;
  cellId: number;
  stationCode: string;
  stationName: string;
  distanceHint?: string;
}

export interface TowerStationMatch {
  matched: boolean;
  stationCode: string | null;
  stationName: string | null;
  confidence: 'corridor_exact' | null;
  distanceHint: string | null;
  label: string;
}

export interface CellLocatorCapabilities {
  nativeAvailable: boolean;
  supported: boolean;
  reason: string | null;
  fineLocation: 'granted' | 'denied';
  locationServicesEnabled: boolean;
}

export interface CellDevLogEntry {
  id: string;
  capturedAtIso: string;
  snapshot: CellSnapshot | null;
  gpsFix: {
    latitude: number;
    longitude: number;
    accuracyMeters: number | null;
  } | null;
  stationMatch: TowerStationMatch;
  note?: string;
}

const STORAGE_KEYS = {
  devModeEnabled: 'transferiq:dev_mode_cell_v1',
  corridorTowers: 'transferiq:corridor_towers_v1',
  cellDevLog: 'transferiq:cell_dev_log_v1',
} as const;

const MAX_DEV_LOG_ENTRIES = 40;

// Empty until real rail corridor readings are imported/captured (never invent fake towers)
const BUNDLED_CORRIDOR_TOWERS: readonly CorridorTowerRecord[] = [];

interface NativeCellLocatorBridge {
  isSupported(): Promise<boolean>;
  getPermissionStatus(): Promise<CellPermissionStatus>;
  getCellSnapshotAsync(): Promise<CellSnapshot>;
}

function getNativeCellLocator(): NativeCellLocatorBridge | null {
  try {
    // Load via wrapper that uses requireOptionalNativeModule so Expo Go never crashes
    const mod = require('../../modules/cell-locator/src/CellLocatorModule') as {
      default?: NativeCellLocatorBridge | null;
    };
    return mod?.default ?? null;
  } catch {
    return null;
  }
}

export async function loadDevModeEnabled(): Promise<boolean> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEYS.devModeEnabled);
    return raw === 'true';
  } catch {
    return false;
  }
}

export async function saveDevModeEnabled(enabled: boolean): Promise<void> {
  try {
    await AsyncStorage.setItem(STORAGE_KEYS.devModeEnabled, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage errors
  }
}

export async function loadCorridorTowers(): Promise<CorridorTowerRecord[]> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEYS.corridorTowers);
    if (!raw) return [...BUNDLED_CORRIDOR_TOWERS];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [...BUNDLED_CORRIDOR_TOWERS];
    return [...BUNDLED_CORRIDOR_TOWERS, ...(parsed as CorridorTowerRecord[])];
  } catch {
    return [...BUNDLED_CORRIDOR_TOWERS];
  }
}

export function lookupStationByTower(
  tower: Pick<CellTowerReading, 'mcc' | 'mnc' | 'tacOrLac' | 'cellId'> | null,
  corridorTowers: readonly CorridorTowerRecord[]
): TowerStationMatch {
  if (
    !tower ||
    !tower.mcc ||
    !tower.mnc ||
    tower.tacOrLac === null ||
    tower.cellId === null
  ) {
    return {
      matched: false,
      stationCode: null,
      stationName: null,
      confidence: null,
      distanceHint: null,
      label: 'No local tower match yet',
    };
  }

  const found = corridorTowers.find(
    (rec) =>
      rec.mcc.trim() === tower.mcc?.trim() &&
      rec.mnc.trim() === tower.mnc?.trim() &&
      rec.tacOrLac === tower.tacOrLac &&
      rec.cellId === tower.cellId
  );

  if (!found) {
    return {
      matched: false,
      stationCode: null,
      stationName: null,
      confidence: null,
      distanceHint: null,
      label: 'No local tower match yet',
    };
  }

  return {
    matched: true,
    stationCode: found.stationCode,
    stationName: found.stationName,
    confidence: 'corridor_exact',
    distanceHint: found.distanceHint ?? null,
    label: `${found.stationCode} — ${found.stationName}`,
  };
}

export async function loadCellDevLog(): Promise<CellDevLogEntry[]> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEYS.cellDevLog);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.slice(0, MAX_DEV_LOG_ENTRIES) as CellDevLogEntry[];
  } catch {
    return [];
  }
}

export async function appendCellDevLog(entry: CellDevLogEntry): Promise<CellDevLogEntry[]> {
  const existing = await loadCellDevLog();
  const next = [entry, ...existing].slice(0, MAX_DEV_LOG_ENTRIES);
  try {
    await AsyncStorage.setItem(STORAGE_KEYS.cellDevLog, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
  return next;
}

export async function clearCellDevLog(): Promise<void> {
  try {
    await AsyncStorage.removeItem(STORAGE_KEYS.cellDevLog);
  } catch {
    // Ignore storage errors
  }
}

export function exportCellDevLogJson(entries: CellDevLogEntry[]): string {
  return JSON.stringify(
    {
      exportedAtIso: new Date().toISOString(),
      app: 'TransferIQ-Mobile-DevMode',
      count: entries.length,
      entries,
    },
    null,
    2
  );
}

export async function getCellLocatorCapabilities(): Promise<CellLocatorCapabilities> {
  const native = getNativeCellLocator();
  if (!native) {
    let fineGranted = false;
    let servicesEnabled = false;
    try {
      const perm = await Location.getForegroundPermissionsAsync();
      fineGranted = perm.status === 'granted';
      servicesEnabled = await Location.hasServicesEnabledAsync();
    } catch {
      // Ignore fallback permission probe error
    }
    return {
      nativeAvailable: false,
      supported: false,
      reason: 'Cell scanning needs an Android development build (unavailable in Expo Go)',
      fineLocation: fineGranted ? 'granted' : 'denied',
      locationServicesEnabled: servicesEnabled,
    };
  }

  try {
    const [supported, perm] = await Promise.all([
      native.isSupported(),
      native.getPermissionStatus(),
    ]);
    return {
      nativeAvailable: true,
      supported,
      reason: supported ? null : 'Cellular telephony hardware unavailable on this device.',
      fineLocation: perm.fineLocation,
      locationServicesEnabled: perm.locationServicesEnabled,
    };
  } catch (error) {
    console.error('[TransferIQ CellLocator] Capability check failed:', error);
    return {
      nativeAvailable: false,
      supported: false,
      reason: 'Cell scanning needs an Android development build (unavailable in Expo Go)',
      fineLocation: 'denied',
      locationServicesEnabled: false,
    };
  }
}

export async function requestCellLocationPermission(): Promise<'granted' | 'denied' | 'blocked'> {
  if (Platform.OS === 'android') {
    try {
      const results = await PermissionsAndroid.requestMultiple([
        PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
        PermissionsAndroid.PERMISSIONS.ACCESS_COARSE_LOCATION,
        PermissionsAndroid.PERMISSIONS.READ_PHONE_STATE,
      ]);
      const fine = results[PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION];
      if (fine === PermissionsAndroid.RESULTS.GRANTED) return 'granted';
      if (fine === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN) return 'blocked';
      return 'denied';
    } catch (error) {
      console.error('[TransferIQ CellLocator] Android permission error:', error);
      return 'denied';
    }
  }

  const res = await Location.requestForegroundPermissionsAsync();
  if (res.status === 'granted') return 'granted';
  return res.canAskAgain === false ? 'blocked' : 'denied';
}

export async function scanCellTowersSnapshot(): Promise<CellSnapshot> {
  const native = getNativeCellLocator();
  if (!native) {
    throw new Error('Cell scanning needs an Android development build (unavailable in Expo Go)');
  }
  return native.getCellSnapshotAsync();
}

export interface StationLocatorService {
  estimateFromCellTower(cell: CellTowerInput): Promise<StationLocationEstimate>;
  getForegroundFixOnUserAction(): Promise<StationLocationEstimate>;
}

export const stationLocator: StationLocatorService = {
  async estimateFromCellTower(cell: CellTowerInput): Promise<StationLocationEstimate> {
    const towers = await loadCorridorTowers();
    const match = lookupStationByTower(
      {
        mcc: String(cell.mcc),
        mnc: String(cell.mnc),
        tacOrLac: cell.lacOrTac,
        cellId: cell.cellId,
      },
      towers
    );

    if (match.matched && match.stationCode) {
      return {
        stationCode: match.stationCode,
        stationName: match.stationName,
        latitude: null,
        longitude: null,
        accuracyMeters: null,
        confidenceLabel: 'matched_corridor_tower',
        source: 'cell_tower_phase2',
        estimatedAtIso: new Date().toISOString(),
      };
    }

    return {
      stationCode: null,
      stationName: null,
      latitude: null,
      longitude: null,
      accuracyMeters: null,
      confidenceLabel: 'no_local_tower_match',
      source: 'cell_tower_phase2',
      estimatedAtIso: new Date().toISOString(),
    };
  },

  async getForegroundFixOnUserAction(): Promise<StationLocationEstimate> {
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== 'granted') {
        return {
          stationCode: null,
          stationName: null,
          latitude: null,
          longitude: null,
          accuracyMeters: null,
          confidenceLabel: 'permission_denied',
          source: 'gps_foreground',
          estimatedAtIso: new Date().toISOString(),
        };
      }

      const position = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.Balanced,
      });
      return {
        stationCode: null,
        stationName: null,
        latitude: position.coords.latitude,
        longitude: position.coords.longitude,
        accuracyMeters: position.coords.accuracy ?? null,
        confidenceLabel: 'foreground_gps_fix',
        source: 'gps_foreground',
        estimatedAtIso: new Date().toISOString(),
      };
    } catch (error) {
      console.error('[TransferIQ Locator] Foreground GPS lookup failed:', error);
      return {
        stationCode: null,
        stationName: null,
        latitude: null,
        longitude: null,
        accuracyMeters: null,
        confidenceLabel: 'permission_denied',
        source: 'gps_foreground',
        estimatedAtIso: new Date().toISOString(),
      };
    }
  },
};
