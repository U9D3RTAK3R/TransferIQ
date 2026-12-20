import type { StationMetadata, TrainSchedule } from '../../../backend/domain/index.ts';
import {
  irctcCorridorTrainToSchedule,
  isUsableIrctcCorridorTrain,
  normalizeIrctcCorridorTrains,
  normalizeIrctcStations,
  normalizeIrctcTrainSchedule,
  type IrctcCorridorTrain,
} from '../../../backend/catalog/irctc-normalizer.ts';
import { getLiveFeedConfig } from '../api/client.ts';

export interface StaticCatalogSummary {
  stations: StationMetadata[];
  stationTrains: Record<string, string[]>;
  trains: Array<{
    trainNumber: string;
    trainName: string;
    fromStationCode: string | null;
    toStationCode: string | null;
    distanceKm?: number | null;
    durationMinutes?: number | null;
    type?: string | null;
  }>;
  stationsSource?: 'irctc' | 'static';
}

const viteEnv = (
  import.meta as ImportMeta & { env?: Record<string, string | boolean | undefined> }
).env ?? {};
const viteString = (key: string): string => {
  const value = viteEnv[key];
  return typeof value === 'string' ? value : '';
};
const IS_DEV = Boolean(viteEnv.DEV);
const BACKEND_API_BASE = viteString('VITE_API_BASE_URL').replace(/\/+$/, '');
const REMOTE_CATALOG_TIMEOUT_MS = 8_000;
const REMOTE_CATALOG_TTL_MS = 24 * 60 * 60_000;

function resolveBackendUrl(path: string): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  if (!BACKEND_API_BASE) return normalized;
  if (BACKEND_API_BASE.endsWith('/api') && normalized.startsWith('/api/')) {
    return `${BACKEND_API_BASE}${normalized.slice(4)}`;
  }
  const isRemoteGateway = /^https?:\/\/(?!localhost|127\.0\.0\.1)/i.test(BACKEND_API_BASE);
  if (isRemoteGateway && !BACKEND_API_BASE.endsWith('/api') && normalized.startsWith('/api/')) {
    return `${BACKEND_API_BASE}${normalized.slice(4)}`;
  }
  return `${BACKEND_API_BASE}${normalized}`;
}

let backendCatalogAvailable: boolean | null = null;

export function setBackendCatalogAvailability(available: boolean): void {
  backendCatalogAvailable = available;
}

let catalogPromise: Promise<StaticCatalogSummary> | null = null;
const shardCache = new Map<string, Promise<Record<string, TrainSchedule>>>();
const remoteCorridorCache = new Map<
  string,
  { trains: IrctcCorridorTrain[]; expiresAtMs: number }
>();
const remoteScheduleCache = new Map<
  string,
  { schedule: TrainSchedule | null; expiresAtMs: number }
>();

export function clearStaticCatalogCaches(): void {
  catalogPromise = null;
  shardCache.clear();
  remoteCorridorCache.clear();
  remoteScheduleCache.clear();
}

async function fetchJsonAsset<T>(url: string, optional = false): Promise<T | null> {
  const res = await fetch(url);
  if (!res.ok) {
    if (optional) return null;
    throw new Error(`Failed to load ${url} (HTTP ${res.status})`);
  }
  const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
  const text = await res.text();
  if (text.trimStart().startsWith('<') || contentType.includes('text/html')) {
    if (optional) return null;
    throw new Error(`Expected JSON from ${url}, received HTML`);
  }
  return JSON.parse(text) as T;
}

async function fetchRemoteJson<T>(url: string, init?: RequestInit): Promise<T | null> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), REMOTE_CATALOG_TIMEOUT_MS);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    if (!res.ok) return null;
    const text = await res.text();
    if (!text.trim() || text.trimStart().startsWith('<')) return null;
    return JSON.parse(text) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}

function getDirectIrctcConfig(): { baseUrl: string; headers: Record<string, string> } | null {
  const config = getLiveFeedConfig();
  if (!config.endpointUrl || !/irctc\.dev/i.test(config.endpointUrl)) return null;
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (config.apiKey) headers['x-api-key'] = config.apiKey;
  return {
    baseUrl: IS_DEV ? '/api/irctc' : 'https://api.irctc.dev',
    headers,
  };
}

function toStationMetadata(raw: Record<string, unknown>): StationMetadata | null {
  const code = typeof raw.code === 'string' ? raw.code.trim().toUpperCase() : '';
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!code || !name) return null;
  const platforms = typeof raw.platforms === 'number' && Number.isFinite(raw.platforms) ? raw.platforms : 2;
  const defaultMinTransferMinutes =
    typeof raw.defaultMinTransferMinutes === 'number' && Number.isFinite(raw.defaultMinTransferMinutes)
      ? raw.defaultMinTransferMinutes
      : 20;
  const accessibilityBufferMinutes =
    typeof raw.accessibilityBufferMinutes === 'number' && Number.isFinite(raw.accessibilityBufferMinutes)
      ? raw.accessibilityBufferMinutes
      : 8;
  const boardingCutoffMinutes =
    typeof raw.boardingCutoffMinutes === 'number' && Number.isFinite(raw.boardingCutoffMinutes)
      ? raw.boardingCutoffMinutes
      : 5;
  return {
    code,
    name,
    platforms,
    defaultMinTransferMinutes,
    transferTimeSource:
      raw.transferTimeSource === 'verified_station_data'
        ? 'verified_station_data'
        : 'user_configurable_estimate',
    accessibilityBufferMinutes,
    boardingCutoffMinutes,
  };
}

async function fetchRemoteStations(): Promise<{ available: boolean; stations: StationMetadata[] }> {
  const toMetadata = (rawStations: Array<{ code: string; name: string }>): StationMetadata[] =>
    rawStations
      .map((station) => toStationMetadata(station as unknown as Record<string, unknown>))
      .filter((station): station is StationMetadata => station !== null);

  if (backendCatalogAvailable !== false) {
    const backendResponse = await fetchRemoteJson<{
      available?: boolean;
      stations?: Array<{ code: string; name: string }>;
    }>(resolveBackendUrl('/api/catalog/stations'));
    if (
      backendResponse &&
      backendResponse.available !== false &&
      Array.isArray(backendResponse.stations) &&
      backendResponse.stations.length > 0
    ) {
      const normalized = normalizeIrctcStations(backendResponse);
      const stations = toMetadata(normalized.length > 0 ? normalized : backendResponse.stations);
      if (stations.length > 0) return { available: true, stations };
    }
  }

  const direct = getDirectIrctcConfig();
  if (direct) {
    const payload = await fetchRemoteJson<unknown>(
      `${direct.baseUrl}/api/v1/trains/stations`,
      { headers: direct.headers }
    );
    if (payload) {
      const normalized = normalizeIrctcStations(payload);
      if (normalized.length > 0) {
        return { available: true, stations: toMetadata(normalized) };
      }
    }
  }

  return { available: false, stations: [] };
}

async function fetchRemoteCorridorTrains(
  fromStation: string,
  toStation: string
): Promise<{ available: boolean; trains: IrctcCorridorTrain[] }> {
  const from = fromStation.trim().toUpperCase();
  const to = toStation.trim().toUpperCase();
  if (!from || !to || from === to) return { available: false, trains: [] };

  const cacheKey = `${from}->${to}`;
  const cached = remoteCorridorCache.get(cacheKey);
  if (cached && cached.expiresAtMs > Date.now()) return { available: true, trains: cached.trains };

  const query = `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
  let trains: IrctcCorridorTrain[] = [];
  let loaded = false;

  if (backendCatalogAvailable !== false) {
    const backendResponse = await fetchRemoteJson<{ available?: boolean; trains?: unknown }>(
      resolveBackendUrl(`/api/catalog/corridor?${query}`)
    );
    if (backendResponse && backendResponse.available !== false) {
      loaded = true;
      const byNumber = new Map<string, IrctcCorridorTrain>();
      for (const train of normalizeIrctcCorridorTrains(backendResponse, from, to)) {
        if (isUsableIrctcCorridorTrain(train)) byNumber.set(train.trainNumber, train);
      }
      trains = Array.from(byNumber.values());
    }
  }

  if (!loaded) {
    const direct = getDirectIrctcConfig();
    if (direct) {
      const payload = await fetchRemoteJson<unknown>(
        `${direct.baseUrl}/api/v1/trains/search?${query}`,
        { headers: direct.headers }
      );
      if (payload) {
        loaded = true;
        const byNumber = new Map<string, IrctcCorridorTrain>();
        for (const train of normalizeIrctcCorridorTrains(payload, from, to)) {
          if (isUsableIrctcCorridorTrain(train)) byNumber.set(train.trainNumber, train);
        }
        trains = Array.from(byNumber.values());
      }
    }
  }

  if (loaded) {
    remoteCorridorCache.set(cacheKey, {
      trains,
      expiresAtMs: Date.now() + REMOTE_CATALOG_TTL_MS,
    });
    return { available: true, trains };
  }
  return { available: false, trains: [] };
}

async function fetchRemoteTrainSchedule(
  trainNumber: string
): Promise<{ available: boolean; schedule: TrainSchedule | null }> {
  const cleanTrainNumber = trainNumber.trim();
  if (!cleanTrainNumber) return { available: false, schedule: null };

  const cached = remoteScheduleCache.get(cleanTrainNumber);
  if (cached && cached.expiresAtMs > Date.now()) {
    return { available: true, schedule: cached.schedule };
  }

  let schedule: TrainSchedule | null = null;
  let loaded = false;

  if (backendCatalogAvailable !== false) {
    const backendResponse = await fetchRemoteJson<{
      available?: boolean;
      schedule?: unknown;
    }>(resolveBackendUrl(`/api/catalog/trains/${encodeURIComponent(cleanTrainNumber)}`));
    if (backendResponse && backendResponse.available !== false) {
      loaded = true;
      schedule = backendResponse.schedule
        ? normalizeIrctcTrainSchedule(backendResponse.schedule, cleanTrainNumber)
        : null;
    }
  }

  if (!loaded) {
    const direct = getDirectIrctcConfig();
    if (direct) {
      const payload = await fetchRemoteJson<unknown>(
        `${direct.baseUrl}/api/v1/trains/${encodeURIComponent(cleanTrainNumber)}`,
        { headers: direct.headers }
      );
      if (payload) {
        loaded = true;
        schedule = normalizeIrctcTrainSchedule(payload, cleanTrainNumber);
      }
    }
  }

  if (loaded) {
    remoteScheduleCache.set(cleanTrainNumber, {
      schedule,
      expiresAtMs: Date.now() + (schedule ? REMOTE_CATALOG_TTL_MS : 60_000),
    });
    return { available: true, schedule };
  }
  return { available: false, schedule: null };
}

export async function loadDataMeetCatalog(): Promise<StaticCatalogSummary> {
  if (!catalogPromise) {
    catalogPromise = (async () => {
      // Prefer irctc.dev stations when they are available. irctc.dev only
      // exposes station search, so fall back to the bundled station database
      // when no station list is provided; trains always come from irctc.dev.
      const remoteStations = await fetchRemoteStations();
      if (remoteStations.available && remoteStations.stations.length > 0) {
        return {
          stations: remoteStations.stations,
          stationTrains: {},
          trains: [],
          stationsSource: 'irctc' as const,
        };
      }

      const [stations, stationTrains, trains] = await Promise.all([
        fetchJsonAsset<StationMetadata[]>('/data/stations.json'),
        fetchJsonAsset<Record<string, string[]>>('/data/station-trains.json'),
        fetchJsonAsset<StaticCatalogSummary['trains']>('/data/trains.json'),
      ]);
      return {
        stations: stations ?? [],
        stationTrains: stationTrains ?? {},
        trains: trains ?? [],
        stationsSource: 'static' as const,
      };
    })().catch((err) => {
      catalogPromise = null;
      throw err;
    });
  }
  return catalogPromise;
}

export async function fetchScheduleShard(trainNumber: string): Promise<TrainSchedule | null> {
  const cleanTrainNumber = trainNumber.trim();
  if (!cleanTrainNumber) return null;

  // irctc.dev is authoritative for train schedules; fall back to the static
  // shard only when the remote catalog is unavailable/unconfigured.
  const remote = await fetchRemoteTrainSchedule(cleanTrainNumber);
  if (remote.available) return remote.schedule;

  const prefix = /^[0-9]{2}/.test(cleanTrainNumber)
    ? cleanTrainNumber.slice(0, 2)
    : 'other';
  if (!shardCache.has(prefix)) {
    const promise = fetchJsonAsset<Record<string, TrainSchedule>>(
      `/data/schedules/schedules-${prefix}.json`,
      true
    )
      .then((data) => data ?? {})
      .catch((err) => {
        shardCache.delete(prefix);
        throw err;
      });
    shardCache.set(prefix, promise);
  }
  const shard = await shardCache.get(prefix)!;
  return shard[cleanTrainNumber] ?? null;
}

function hasStopTime(stop: TrainSchedule['stops'][number]): boolean {
  return stop.scheduledDeparture !== null || stop.scheduledArrival !== null;
}

function findForwardFromIndex(
  schedule: TrainSchedule,
  fromStation: string,
  toStation: string
): number {
  const fromCode = fromStation.trim().toUpperCase();
  const toCode = toStation.trim().toUpperCase();
  const fromIdx = schedule.stops.findIndex(
    (s, idx) =>
      idx < schedule.stops.length - 1 &&
      s.stationCode.toUpperCase() === fromCode &&
      hasStopTime(s)
  );
  if (fromIdx === -1) return -1;
  const toIdx = schedule.stops.findIndex(
    (s, idx) => idx > fromIdx && s.stationCode.toUpperCase() === toCode && hasStopTime(s)
  );
  return toIdx !== -1 ? fromIdx : -1;
}

function hasValidCorridorSchedule(
  schedule: TrainSchedule,
  fromStation: string,
  toStation: string
): boolean {
  if (!schedule.trainNumber || schedule.stops.length < 2) return false;
  const fromIdx = findForwardFromIndex(schedule, fromStation, toStation);
  if (fromIdx === -1) return false;
  const fromStop = schedule.stops[fromIdx];
  if (!fromStop || !hasStopTime(fromStop)) return false;
  const toIdx = schedule.stops.findIndex(
    (s, idx) =>
      idx > fromIdx &&
      s.stationCode.toUpperCase() === toStation.trim().toUpperCase() &&
      hasStopTime(s)
  );
  return toIdx !== -1;
}

function departureAtStation(schedule: TrainSchedule, stationCode: string): string {
  const stop = schedule.stops.find((s) => s.stationCode.toUpperCase() === stationCode);
  return stop?.scheduledDeparture ?? stop?.scheduledArrival ?? '99:99';
}

function sortCorridorSchedules(schedules: TrainSchedule[], fromCode: string): TrainSchedule[] {
  return schedules.sort((a, b) => {
    const depA = departureAtStation(a, fromCode);
    const depB = departureAtStation(b, fromCode);
    return depA !== depB ? depA.localeCompare(depB) : a.trainNumber.localeCompare(b.trainNumber);
  });
}

export async function fetchCorridorSchedules(
  catalog: StaticCatalogSummary,
  fromStation: string,
  toStation: string
): Promise<TrainSchedule[]> {
  if (!fromStation || !toStation || fromStation === toStation) return [];
  const fromCode = fromStation.trim().toUpperCase();
  const toCode = toStation.trim().toUpperCase();

  const remote = await fetchRemoteCorridorTrains(fromCode, toCode);
  if (remote.available) {
    const merged = new Map<string, TrainSchedule>();
    for (const train of remote.trains) {
      if (!isUsableIrctcCorridorTrain(train)) continue;
      if (train.fromStation !== fromCode || train.toStation !== toCode) continue;
      const schedule = irctcCorridorTrainToSchedule(train);
      if (!hasValidCorridorSchedule(schedule, fromCode, toCode)) continue;
      merged.set(train.trainNumber, schedule);
    }
    return sortCorridorSchedules(Array.from(merged.values()), fromCode);
  }

  // Remote catalog unavailable (offline / not configured): preserve offline
  // mode with the static timetable, but still drop unusable trains.
  const fromTrains = new Set(catalog.stationTrains[fromCode] ?? []);
  const common = (catalog.stationTrains[toCode] ?? []).filter((t) => fromTrains.has(t));

  const settled = await Promise.allSettled(common.map((num) => fetchScheduleShard(num)));

  const merged = new Map<string, TrainSchedule>();
  for (const result of settled) {
    if (result.status !== 'fulfilled' || !result.value) continue;
    const schedule = result.value;
    if (!hasValidCorridorSchedule(schedule, fromCode, toCode)) continue;
    merged.set(schedule.trainNumber, schedule);
  }

  return sortCorridorSchedules(Array.from(merged.values()), fromCode);
}
