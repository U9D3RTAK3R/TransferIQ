import type { OfflineJourneyPack, Trip } from '../../../backend/domain/index.ts';
import type { PendingSyncMutation } from '../offline/journey-pack-store';

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? '';

export function isRemoteApiConfigured(): boolean {
  return API_BASE_URL.trim().length > 0;
}

export async function syncTripToBackend(trip: Trip): Promise<boolean> {
  if (!isRemoteApiConfigured()) return false;
  const res = await fetch(`${API_BASE_URL}/trips`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(trip),
  });
  return res.ok;
}

export async function fetchRemoteJourneyPack(tripId: string): Promise<OfflineJourneyPack | null> {
  if (!isRemoteApiConfigured()) return null;
  const res = await fetch(`${API_BASE_URL}/trips/${encodeURIComponent(tripId)}/pack`);
  if (!res.ok) return null;
  return (await res.json()) as OfflineJourneyPack;
}

export async function reconcilePendingMutation(mutation: PendingSyncMutation): Promise<boolean> {
  if (!isRemoteApiConfigured()) return true; // Local-only demo mode reconciles immediately
  const res = await fetch(`${API_BASE_URL}/trips/${encodeURIComponent(mutation.tripId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      minTransferMinutes: mutation.minTransferMinutes,
      alertThresholdMinutes: mutation.alertThresholdMinutes,
      deviceSyncVersion: mutation.deviceSyncVersion,
    }),
  });
  return res.ok;
}
