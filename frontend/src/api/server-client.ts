import type { TripPackViewModel } from '../contracts';

const viteEnv = (
  import.meta as ImportMeta & { env?: Record<string, string | boolean | undefined> }
).env ?? {};
const BASE =
  (typeof viteEnv.VITE_API_BASE_URL === 'string' ? viteEnv.VITE_API_BASE_URL : '').replace(/\/+$/, '');

function resolveUrl(path: string): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  if (!BASE) return normalized;
  if (BASE.endsWith('/api') && normalized.startsWith('/api/')) {
    return `${BASE}${normalized.slice(4)}`;
  }
  const isRemoteGateway = /^https?:\/\/(?!localhost|127\.0\.0\.1)/i.test(BASE);
  if (isRemoteGateway && !BASE.endsWith('/api') && normalized.startsWith('/api/')) {
    return `${BASE}${normalized.slice(4)}`;
  }
  return `${BASE}${normalized}`;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(resolveUrl(path), {
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    ...init,
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const msg = (data && (data.error || data.message)) || `HTTP ${res.status}`;
    throw new Error(msg);
  }
  return data as T;
}

export interface StationOption { code: string; name: string; }
export interface CorridorTrain { trainNumber: string; trainName: string; departure: string | null; arrival: string | null; fromDayOffset: number; toDayOffset: number; }

export async function checkServerHealth(): Promise<{ ok: boolean; serverTimeIso?: string }> {
  return request<{ ok: boolean; serverTimeIso?: string }>('/api/health');
}

export async function getStations(): Promise<StationOption[]> {
  try {
    const data = await request<{ stations: StationOption[] }>('/api/stations');
    if (Array.isArray(data.stations) && data.stations.length > 0) return data.stations;
  } catch {
    // Fallback to static public stations catalog if API server is unreachable
  }
  const res = await fetch('/data/stations.json');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const list = (await res.json()) as Array<{ code: string; name: string }>;
  return list.map((s) => ({ code: s.code, name: s.name }));
}

export async function getCorridorTrains(from: string, to: string): Promise<CorridorTrain[]> {
  const data = await request<{ trains: CorridorTrain[] }>(`/api/corridors?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
  return data.trains;
}

export async function createTrip(input: {
  origin: string;
  interchange: string;
  destination: string;
  travelDate: string;
  leg1TrainNumber: string;
  leg2TrainNumber: string;
  leg1TrainName?: string;
  leg2TrainName?: string;
  leg1DepartureIso?: string;
  leg1ArrivalIso?: string;
  leg2DepartureIso?: string;
  leg2ArrivalIso?: string;
  minTransferMinutes?: number;
  alertThresholdMinutes?: number;
}): Promise<{ tripId: string; pack: TripPackViewModel }> {
  return request('/api/trips', { method: 'POST', body: JSON.stringify(input) });
}

export async function getTripPack(tripId: string, opts?: { refresh?: boolean }): Promise<TripPackViewModel> {
  const q = opts?.refresh ? '?refresh=1' : '';
  return request(`/api/trips/${encodeURIComponent(tripId)}/pack${q}`);
}

export async function optInSms(
  tripId: string,
  phoneE164: string
): Promise<{
  ok: boolean;
  notificationState: {
    enabled: boolean;
    maskedPhone: string | null;
    consentAtIso?: string | null;
  };
  pack?: TripPackViewModel;
}> {
  return request(`/api/trips/${encodeURIComponent(tripId)}/notifications/sms`, {
    method: 'POST',
    body: JSON.stringify({ phoneE164, consent: true }),
  });
}

export async function optOutSms(tripId: string): Promise<{ ok: boolean }> {
  return request(`/api/trips/${encodeURIComponent(tripId)}/notifications/sms`, { method: 'DELETE' });
}

export async function sendTestSms(tripId: string): Promise<{
  ok: boolean;
  smsSent: boolean;
  smsMessageId?: string | null;
  maskedPhone?: string | null;
}> {
  return request(`/api/trips/${encodeURIComponent(tripId)}/notifications/sms/test`, {
    method: 'POST',
    body: '{}',
  });
}

export async function completeTrip(tripId: string): Promise<{ ok: boolean }> {
  return request(`/api/trips/${encodeURIComponent(tripId)}/complete`, { method: 'POST' });
}

export function getRememberedPhone(): string {
  try { return localStorage.getItem('transferiq:remembered_phone') ?? ''; } catch { return ''; }
}
export function setRememberedPhone(phone: string): void {
  try {
    if (phone) localStorage.setItem('transferiq:remembered_phone', phone);
    else localStorage.removeItem('transferiq:remembered_phone');
  } catch { /* ignore */ }
}

export async function updateTripPreferences(tripId: string, patch: { minTransferMinutes?: number; alertThresholdMinutes?: number }): Promise<{ ok: boolean; pack: TripPackViewModel }> {
  return request(`/api/trips/${encodeURIComponent(tripId)}/preferences`, { method: 'PATCH', body: JSON.stringify(patch) });
}
