import type { StationMetadata, TrainSchedule, TrainStop } from '../domain/models';
import {
  irctcCorridorTrainToSchedule,
  isUsableIrctcCorridorTrain,
  normalizeIrctcCorridorTrains,
  normalizeIrctcStations,
  normalizeIrctcTrainSchedule,
  type IrctcCorridorTrain,
} from '../domain/irctc-normalizer';
import { getLiveFeedConfig } from '../services/live-api-client';
import { API_BASE_URL, buildApiUrl } from '../services/api-config';

export interface StaticTrainSummary {
  trainNumber: string;
  trainName: string;
  fromStationCode: string | null;
  toStationCode: string | null;
  distanceKm?: number | null;
  durationMinutes?: number | null;
  type?: string | null;
}

export interface StaticCatalogSummary {
  stations: StationMetadata[];
  stationTrains: Record<string, string[]>;
  trains: StaticTrainSummary[];
  stationsSource?: 'irctc' | 'static';
}

type PackedBucket = Record<string, [string, string]>;

const REMOTE_CATALOG_TIMEOUT_MS = 8_000;
const REMOTE_CATALOG_TTL_MS = 24 * 60 * 60_000;

let backendCatalogAvailable: boolean | null = null;
let cachedCatalog: StaticCatalogSummary | null = null;
const decodedScheduleCache = new Map<string, TrainSchedule>();
const bucketCache = new Map<number, PackedBucket>();
const remoteCorridorCache = new Map<
  string,
  { trains: IrctcCorridorTrain[]; expiresAtMs: number }
>();
const remoteScheduleCache = new Map<
  string,
  { schedule: TrainSchedule | null; expiresAtMs: number }
>();

export function setBackendCatalogAvailability(available: boolean): void {
  backendCatalogAvailable = available;
}

export function clearStaticCatalogCaches(): void {
  cachedCatalog = null;
  decodedScheduleCache.clear();
  bucketCache.clear();
  remoteCorridorCache.clear();
  remoteScheduleCache.clear();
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
    baseUrl: 'https://api.irctc.dev',
    headers,
  };
}

function toStationMetadata(raw: Record<string, unknown>): StationMetadata | null {
  const code = typeof raw.code === 'string' ? raw.code.trim().toUpperCase() : '';
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!code || !name) return null;
  return {
    code,
    name,
    state: typeof raw.state === 'string' ? raw.state : null,
    zone: typeof raw.zone === 'string' ? raw.zone : null,
    platforms: typeof raw.platforms === 'number' && Number.isFinite(raw.platforms) ? raw.platforms : 2,
    defaultMinTransferMinutes:
      typeof raw.defaultMinTransferMinutes === 'number' && Number.isFinite(raw.defaultMinTransferMinutes)
        ? raw.defaultMinTransferMinutes
        : 20,
    transferTimeSource:
      raw.transferTimeSource === 'verified_station_data'
        ? 'verified_station_data'
        : 'user_configurable_estimate',
    accessibilityBufferMinutes:
      typeof raw.accessibilityBufferMinutes === 'number' && Number.isFinite(raw.accessibilityBufferMinutes)
        ? raw.accessibilityBufferMinutes
        : 8,
    boardingCutoffMinutes:
      typeof raw.boardingCutoffMinutes === 'number' && Number.isFinite(raw.boardingCutoffMinutes)
        ? raw.boardingCutoffMinutes
        : 5,
  };
}

async function fetchRemoteStations(): Promise<{ available: boolean; stations: StationMetadata[] }> {
  const toMetadata = (rawStations: Array<{ code: string; name: string }>): StationMetadata[] =>
    rawStations
      .map((station) => toStationMetadata(station as unknown as Record<string, unknown>))
      .filter((station): station is StationMetadata => station !== null);

  if (backendCatalogAvailable !== false && API_BASE_URL) {
    const backendResponse = await fetchRemoteJson<{
      available?: boolean;
      stations?: Array<{ code: string; name: string }>;
    }>(buildApiUrl('/api/catalog/stations'));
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

  if (backendCatalogAvailable !== false && API_BASE_URL) {
    const catalogResp = await fetchRemoteJson<{ available?: boolean; trains?: unknown }>(
      buildApiUrl(`/api/catalog/corridor?${query}`)
    );
    if (catalogResp && catalogResp.available !== false) {
      loaded = true;
      const byNumber = new Map<string, IrctcCorridorTrain>();
      for (const train of normalizeIrctcCorridorTrains(catalogResp, from, to)) {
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

  if (!loaded && backendCatalogAvailable !== false && API_BASE_URL) {
    // Legacy dev server corridor route (used only when the irctc catalog route
    // is not deployed yet).
    const legacyResp = await fetchRemoteJson<{ trains?: unknown }>(
      buildApiUrl(`/api/corridors?${query}`)
    );
    if (legacyResp && Array.isArray(legacyResp.trains)) {
      loaded = true;
      const byNumber = new Map<string, IrctcCorridorTrain>();
      for (const train of normalizeIrctcCorridorTrains(legacyResp, from, to)) {
        if (isUsableIrctcCorridorTrain(train)) byNumber.set(train.trainNumber, train);
      }
      trains = Array.from(byNumber.values());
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

  if (backendCatalogAvailable !== false && API_BASE_URL) {
    const backendResponse = await fetchRemoteJson<{
      available?: boolean;
      schedule?: unknown;
    }>(buildApiUrl(`/api/catalog/trains/${encodeURIComponent(cleanTrainNumber)}`));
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

function loadPackedBucket(bucketDigit: number): PackedBucket {
  const existing = bucketCache.get(bucketDigit);
  if (existing) return existing;

  let loaded: PackedBucket;
  switch (bucketDigit) {
    case 0:
      loaded = require('./catalog/schedules-b0.json') as PackedBucket;
      break;
    case 1:
      loaded = require('./catalog/schedules-b1.json') as PackedBucket;
      break;
    case 2:
      loaded = require('./catalog/schedules-b2.json') as PackedBucket;
      break;
    case 3:
      loaded = require('./catalog/schedules-b3.json') as PackedBucket;
      break;
    case 4:
      loaded = require('./catalog/schedules-b4.json') as PackedBucket;
      break;
    case 5:
      loaded = require('./catalog/schedules-b5.json') as PackedBucket;
      break;
    case 6:
      loaded = require('./catalog/schedules-b6.json') as PackedBucket;
      break;
    case 7:
      loaded = require('./catalog/schedules-b7.json') as PackedBucket;
      break;
    case 8:
      loaded = require('./catalog/schedules-b8.json') as PackedBucket;
      break;
    default:
      loaded = require('./catalog/schedules-b9.json') as PackedBucket;
      break;
  }

  bucketCache.set(bucketDigit, loaded);
  return loaded;
}

function decodePackedSchedule(trainNumber: string, packed: [string, string]): TrainSchedule {
  const [trainName, rawStops] = packed;
  const stops: TrainStop[] = rawStops
    ? rawStops.split(';').map((row) => {
        const [stationCode, arr, dep, dayStr] = row.split(',');
        return {
          stationCode,
          scheduledArrival: arr || null,
          scheduledDeparture: dep || null,
          dayOffset: dayStr ? Number.parseInt(dayStr, 10) || 0 : 0,
        };
      })
    : [];
  return {
    trainNumber,
    trainName,
    stops,
  };
}

export async function loadDataMeetCatalog(): Promise<StaticCatalogSummary> {
  if (!cachedCatalog) {
    const remoteStations = await fetchRemoteStations();
    if (remoteStations.available && remoteStations.stations.length > 0) {
      cachedCatalog = {
        stations: remoteStations.stations,
        stationTrains: {},
        trains: [],
        stationsSource: 'irctc',
      };
    } else {
      const stations = require('./catalog/stations.json') as StationMetadata[];
      const stationTrains = require('./catalog/station-trains.json') as Record<string, string[]>;
      const trains = require('./catalog/trains.json') as StaticTrainSummary[];
      cachedCatalog = { stations, stationTrains, trains, stationsSource: 'static' };
    }
  }
  return cachedCatalog;
}

export async function fetchScheduleShard(trainNumber: string): Promise<TrainSchedule | null> {
  const clean = trainNumber.trim();
  if (!clean) return null;

  const remote = await fetchRemoteTrainSchedule(clean);
  if (remote.available) return remote.schedule;

  const cached = decodedScheduleCache.get(clean);
  if (cached) return cached;

  const bucketDigit = /^[0-9]/.test(clean) ? Number(clean[0]) : 0;
  const bucket = loadPackedBucket(bucketDigit);
  const packed = bucket[clean];
  if (!packed) return null;

  const decoded = decodePackedSchedule(clean, packed);
  decodedScheduleCache.set(clean, decoded);
  return decoded;
}

function hasStopTime(stop: TrainStop): boolean {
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
