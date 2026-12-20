import AsyncStorage from '@react-native-async-storage/async-storage';
import type {
  ConnectionEvaluation,
  FallbackOption,
  StationMetadata,
  Trip,
} from '../domain/models';

const PACK_KEY_PREFIX = 'transferiq:pack:';
const PENDING_SYNC_KEY = 'transferiq:pending_sync';

export interface OfflineJourneyPack {
  packVersion: string;
  generatedAtIso: string;
  trip: Trip;
  interchangeStation: StationMetadata;
  latestEvaluation: ConnectionEvaluation;
  fallbackOptions: FallbackOption[];
  timetableVersion: string;
}

export interface PendingSyncMutation {
  id: string;
  tripId: string;
  minTransferMinutes: number;
  alertThresholdMinutes: number;
  deviceSyncVersion: number;
  queuedAtIso: string;
}

export async function saveJourneyPackOffline(pack: OfflineJourneyPack): Promise<void> {
  try {
    await AsyncStorage.setItem(
      `${PACK_KEY_PREFIX}${pack.trip.tripId}`,
      JSON.stringify(pack)
    );
  } catch {
    // Ignore storage errors
  }
}

export async function loadJourneyPackOffline(
  tripId: string
): Promise<OfflineJourneyPack | null> {
  try {
    const raw = await AsyncStorage.getItem(`${PACK_KEY_PREFIX}${tripId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as OfflineJourneyPack;
    if (!parsed?.trip?.tripId) return null;
    return parsed;
  } catch {
    return null;
  }
}

async function readPendingMutations(): Promise<PendingSyncMutation[]> {
  try {
    const raw = await AsyncStorage.getItem(PENDING_SYNC_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as PendingSyncMutation[]) : [];
  } catch {
    return [];
  }
}

export async function enqueueOfflineMutation(mutation: PendingSyncMutation): Promise<void> {
  const existing = await readPendingMutations();
  const next = existing.filter((m) => m.id !== mutation.id);
  next.push(mutation);
  try {
    await AsyncStorage.setItem(PENDING_SYNC_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage errors
  }
}

export async function listPendingMutations(): Promise<PendingSyncMutation[]> {
  return readPendingMutations();
}

export async function clearPendingMutation(id: string): Promise<void> {
  const existing = await readPendingMutations();
  try {
    await AsyncStorage.setItem(
      PENDING_SYNC_KEY,
      JSON.stringify(existing.filter((m) => m.id !== id))
    );
  } catch {
    // Ignore storage errors
  }
}
