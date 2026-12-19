import AsyncStorage from '@react-native-async-storage/async-storage';
import { buildApiUrl, isServerConfigured } from './api-config';

export interface StationOption {
  code: string;
  name: string;
}

export interface CorridorTrain {
  trainNumber: string;
  trainName: string;
  departure: string | null;
  arrival: string | null;
  fromDayOffset: number;
  toDayOffset: number;
}

export interface SmsNotificationState {
  enabled: boolean;
  maskedPhone: string | null;
  consentAtIso?: string | null;
}

export interface ServerTripLeg {
  trainNumber: string;
  trainName: string;
  boardingStation: string;
  alightingStation: string;
  scheduledDepartureIso: string;
  scheduledArrivalIso: string;
  platform?: string;
}

export type ServerTripStatus = 'ACTIVE' | 'COMPLETED' | 'EXPIRED' | 'CANCELLED';

export interface ServerTripRecord {
  tripId: string;
  origin: string;
  interchange: string;
  destination: string;
  travelDate: string;
  leg1: ServerTripLeg;
  leg2: ServerTripLeg;
  minTransferMinutes: number;
  alertThresholdMinutes: number;
  status: ServerTripStatus;
  expiresAtIso: string;
  smsAlertsEnabled?: boolean;
}

export interface TripPackViewModel {
  packVersion?: string;
  generatedAtIso?: string;
  serverTimeIso?: string;
  trip: ServerTripRecord;
  notificationState: SmsNotificationState;
  dataFreshnessNote?: string;
}

const SERVER_REQUEST_TIMEOUT_MS = 12_000;
const STORAGE_KEYS = {
  rememberedPhone: 'transferiq:remembered_phone',
  lastPack: 'transferiq:last_pack_v2',
  lastCelebratedKey: 'transferiq:last_celebrated_key',
} as const;

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  if (!isServerConfigured()) {
    throw new Error('Server API is not configured.');
  }
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), SERVER_REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(buildApiUrl(path), {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...(init?.headers ?? {}),
      },
      signal: controller.signal,
    });
    const text = await res.text();
    let data: unknown = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }
    if (!res.ok) {
      const body = data && typeof data === 'object' ? (data as Record<string, unknown>) : null;
      const msg =
        (body && (body.error || body.message)) || `HTTP ${res.status}`;
      throw new Error(typeof msg === 'string' ? msg : `HTTP ${res.status}`);
    }
    return data as T;
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function checkServerHealth(): Promise<{ ok: boolean; serverTimeIso?: string }> {
  if (!isServerConfigured()) return { ok: false };
  try {
    return await request<{ ok: boolean; serverTimeIso?: string }>('/api/health');
  } catch {
    return { ok: false };
  }
}

export async function getStations(): Promise<StationOption[]> {
  const data = await request<{ stations: StationOption[] }>('/api/stations');
  return Array.isArray(data.stations) ? data.stations : [];
}

export async function getCorridorTrains(from: string, to: string): Promise<CorridorTrain[]> {
  const data = await request<{ trains: CorridorTrain[] }>(
    `/api/corridors?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`
  );
  return Array.isArray(data.trains) ? data.trains : [];
}

export async function createTrip(input: {
  origin: string;
  interchange: string;
  destination: string;
  travelDate: string;
  leg1TrainNumber: string;
  leg2TrainNumber: string;
  leg1DepartureIso?: string;
  leg1ArrivalIso?: string;
  leg2DepartureIso?: string;
  leg2ArrivalIso?: string;
  minTransferMinutes?: number;
  alertThresholdMinutes?: number;
}): Promise<{ tripId: string; pack: TripPackViewModel }> {
  return request('/api/trips', { method: 'POST', body: JSON.stringify(input) });
}

export async function getTripPack(
  tripId: string,
  opts?: { refresh?: boolean }
): Promise<TripPackViewModel> {
  const q = opts?.refresh ? '?refresh=1' : '';
  return request(`/api/trips/${encodeURIComponent(tripId)}/pack${q}`);
}

export async function optInSms(
  tripId: string,
  phoneE164: string
): Promise<{
  ok: boolean;
  notificationState: { enabled: boolean; maskedPhone: string | null };
  pack?: TripPackViewModel;
}> {
  return request(`/api/trips/${encodeURIComponent(tripId)}/notifications/sms`, {
    method: 'POST',
    body: JSON.stringify({ phoneE164, consent: true }),
  });
}

export async function optOutSms(tripId: string): Promise<{ ok: boolean }> {
  return request(`/api/trips/${encodeURIComponent(tripId)}/notifications/sms`, {
    method: 'DELETE',
  });
}

export async function completeTrip(tripId: string): Promise<{ ok: boolean }> {
  return request(`/api/trips/${encodeURIComponent(tripId)}/complete`, { method: 'POST' });
}

export async function getRememberedPhone(): Promise<string> {
  try {
    return (await AsyncStorage.getItem(STORAGE_KEYS.rememberedPhone)) ?? '';
  } catch {
    return '';
  }
}

export async function setRememberedPhone(phone: string): Promise<void> {
  try {
    if (phone) await AsyncStorage.setItem(STORAGE_KEYS.rememberedPhone, phone);
    else await AsyncStorage.removeItem(STORAGE_KEYS.rememberedPhone);
  } catch {
    // Ignore storage errors
  }
}

export async function updateTripPreferences(
  tripId: string,
  patch: { minTransferMinutes?: number; alertThresholdMinutes?: number }
): Promise<{ ok: boolean; pack: TripPackViewModel }> {
  return request(`/api/trips/${encodeURIComponent(tripId)}/preferences`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export async function saveLastTripPack(pack: TripPackViewModel): Promise<void> {
  try {
    await AsyncStorage.setItem(STORAGE_KEYS.lastPack, JSON.stringify(pack));
  } catch {
    // Ignore storage errors
  }
}

export async function loadLastTripPack(): Promise<TripPackViewModel | null> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEYS.lastPack);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as TripPackViewModel;
    if (!parsed?.trip?.tripId) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function clearLastTripPack(): Promise<void> {
  try {
    await AsyncStorage.removeItem(STORAGE_KEYS.lastPack);
    await AsyncStorage.removeItem(STORAGE_KEYS.lastCelebratedKey);
  } catch {
    // Ignore storage errors
  }
}
