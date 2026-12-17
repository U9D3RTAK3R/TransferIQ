import type { OfflineJourneyPack } from '../../../backend/domain/index.ts';

const DB_NAME = 'transferiq-offline-db';
const DB_VERSION = 1;
const PACK_STORE = 'journey_packs';
const QUEUE_STORE = 'pending_sync';

export interface PendingSyncMutation {
  id: string;
  tripId: string;
  minTransferMinutes: number;
  alertThresholdMinutes: number;
  deviceSyncVersion: number;
  queuedAtIso: string;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(PACK_STORE)) {
        db.createObjectStore(PACK_STORE, { keyPath: 'trip.tripId' });
      }
      if (!db.objectStoreNames.contains(QUEUE_STORE)) {
        db.createObjectStore(QUEUE_STORE, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function saveJourneyPackOffline(pack: OfflineJourneyPack): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(PACK_STORE, 'readwrite');
      tx.objectStore(PACK_STORE).put(pack);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    localStorage.setItem(`pack:${pack.trip.tripId}`, JSON.stringify(pack));
  }
}

export async function loadJourneyPackOffline(tripId: string): Promise<OfflineJourneyPack | null> {
  try {
    const db = await openDb();
    return await new Promise<OfflineJourneyPack | null>((resolve, reject) => {
      const tx = db.transaction(PACK_STORE, 'readonly');
      const req = tx.objectStore(PACK_STORE).get(tripId);
      req.onsuccess = () => resolve((req.result as OfflineJourneyPack | undefined) ?? null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    const raw = localStorage.getItem(`pack:${tripId}`);
    return raw ? (JSON.parse(raw) as OfflineJourneyPack) : null;
  }
}

export async function enqueueOfflineMutation(mutation: PendingSyncMutation): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(QUEUE_STORE, 'readwrite');
      tx.objectStore(QUEUE_STORE).put(mutation);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    const existing = JSON.parse(localStorage.getItem('pending_sync') ?? '[]') as PendingSyncMutation[];
    existing.push(mutation);
    localStorage.setItem('pending_sync', JSON.stringify(existing));
  }
}

export async function listPendingMutations(): Promise<PendingSyncMutation[]> {
  try {
    const db = await openDb();
    return await new Promise<PendingSyncMutation[]>((resolve, reject) => {
      const tx = db.transaction(QUEUE_STORE, 'readonly');
      const req = tx.objectStore(QUEUE_STORE).getAll();
      req.onsuccess = () => resolve((req.result as PendingSyncMutation[]) ?? []);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return JSON.parse(localStorage.getItem('pending_sync') ?? '[]') as PendingSyncMutation[];
  }
}

export async function clearPendingMutation(id: string): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(QUEUE_STORE, 'readwrite');
      tx.objectStore(QUEUE_STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    const existing = JSON.parse(localStorage.getItem('pending_sync') ?? '[]') as PendingSyncMutation[];
    localStorage.setItem(
      'pending_sync',
      JSON.stringify(existing.filter((m) => m.id !== id))
    );
  }
}
