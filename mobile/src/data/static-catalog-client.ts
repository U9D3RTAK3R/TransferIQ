import type { StationMetadata, TrainSchedule, TrainStop } from '../domain/models';
import {
  irctcCorridorTrainToSchedule,
  normalizeIrctcCorridorTrains,
  normalizeIrctcTrainSchedule,
  type IrctcCorridorTrain,
} from '../domain/irctc-normalizer';
import { getLiveFeedConfig } from '../services/live-api-client';
import { API_BASE_URL } from '../services/api-config';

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

async function fetchRemoteCorridorTrains(
  fromStation: string,
  toStation: string
): Promise<IrctcCorridorTrain[]> {
  const from = fromStation.trim().toUpperCase();
  const to = toStation.trim().toUpperCase();
  if (!from || !to || from === to) return [];

  const cacheKey = `${from}->${to}`;
  const cached = remoteCorridorCache.get(cacheKey);
  if (cached && cached.expiresAtMs > Date.now()) return cached.trains;

  const query = `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
  let trains: IrctcCorridorTrain[] = [];
  let loaded = false;

  if (backendCatalogAvailable !== false && API_BASE_URL) {
    const [catalogResp, localCorridorResp] = await Promise.all([
      fetchRemoteJson<{ available?: boolean; trains?: unknown }>(
        `${API_BASE_URL}/api/catalog/corridor?${query}`
      ),
      fetchRemoteJson<{ trains?: unknown }>(
        `${API_BASE_URL}/api/corridors?${query}`
      ),
    ]);

    const byNumber = new Map<string, IrctcCorridorTrain>();
    if (catalogResp && catalogResp.available !== false) {
      loaded = true;
      for (const t of normalizeIrctcCorridorTrains(catalogResp, from, to)) {
        byNumber.set(t.trainNumber, t);
      }
    }
    if (localCorridorResp && Array.isArray(localCorridorResp.trains)) {
      loaded = true;
      for (const t of normalizeIrctcCorridorTrains(localCorridorResp, from, to)) {
        if (!byNumber.has(t.trainNumber)) {
          byNumber.set(t.trainNumber, t);
        }
      }
    }
    trains = Array.from(byNumber.values());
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
        trains = normalizeIrctcCorridorTrains(payload, from, to);
      }
    }
  }

  if (loaded) {
    remoteCorridorCache.set(cacheKey, {
      trains,
      expiresAtMs: Date.now() + REMOTE_CATALOG_TTL_MS,
    });
  }
  return trains;
}

async function fetchRemoteTrainSchedule(trainNumber: string): Promise<TrainSchedule | null> {
  const cleanTrainNumber = trainNumber.trim();
  if (!cleanTrainNumber) return null;

  const cached = remoteScheduleCache.get(cleanTrainNumber);
  if (cached && cached.expiresAtMs > Date.now()) return cached.schedule;

  let schedule: TrainSchedule | null = null;
  let loaded = false;

  if (backendCatalogAvailable !== false && API_BASE_URL) {
    const backendResponse = await fetchRemoteJson<{
      available?: boolean;
      schedule?: unknown;
    }>(`${API_BASE_URL}/api/catalog/trains/${encodeURIComponent(cleanTrainNumber)}`);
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
  }
  return schedule;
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
    const stations = require('./catalog/stations.json') as StationMetadata[];
    const stationTrains = require('./catalog/station-trains.json') as Record<string, string[]>;
    const trains = require('./catalog/trains.json') as StaticTrainSummary[];
    cachedCatalog = { stations, stationTrains, trains };
  }
  return cachedCatalog;
}

export async function fetchScheduleShard(trainNumber: string): Promise<TrainSchedule | null> {
  const clean = trainNumber.trim();
  if (!clean) return null;
  const cached = decodedScheduleCache.get(clean);
  if (cached) return cached;

  const bucketDigit = /^[0-9]/.test(clean) ? Number(clean[0]) : 0;
  const bucket = loadPackedBucket(bucketDigit);
  const packed = bucket[clean];
  if (!packed) return fetchRemoteTrainSchedule(clean);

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
  const fromIdx = schedule.stops.findIndex(
    (s, idx) =>
      idx < schedule.stops.length - 1 &&
      s.stationCode === fromStation &&
      hasStopTime(s)
  );
  if (fromIdx === -1) return -1;
  const toIdx = schedule.stops.findIndex(
    (s, idx) => idx > fromIdx && s.stationCode === toStation && hasStopTime(s)
  );
  return toIdx !== -1 ? fromIdx : -1;
}

function departureAtStation(schedule: TrainSchedule, stationCode: string): string {
  const stop = schedule.stops.find((s) => s.stationCode.toUpperCase() === stationCode);
  return stop?.scheduledDeparture ?? stop?.scheduledArrival ?? '99:99';
}

export async function fetchCorridorSchedules(
  catalog: StaticCatalogSummary,
  fromStation: string,
  toStation: string
): Promise<TrainSchedule[]> {
  if (!fromStation || !toStation || fromStation === toStation) return [];
  const fromCode = fromStation.trim().toUpperCase();
  const toCode = toStation.trim().toUpperCase();
  const fromTrains = new Set(catalog.stationTrains[fromCode] ?? []);
  const common = (catalog.stationTrains[toCode] ?? []).filter((t) => fromTrains.has(t));

  const settled = await Promise.allSettled(common.map((num) => fetchScheduleShard(num)));

  const merged = new Map<string, TrainSchedule>();
  for (const result of settled) {
    if (result.status !== 'fulfilled' || !result.value) continue;
    const schedule = result.value;
    const fromIdx = findForwardFromIndex(schedule, fromCode, toCode);
    if (fromIdx === -1) continue;
    merged.set(schedule.trainNumber, schedule);
  }

  const remoteTrains = await fetchRemoteCorridorTrains(fromCode, toCode);
  for (const train of remoteTrains) {
    if (merged.has(train.trainNumber)) continue;
    if (!train.departure && !train.arrival) continue;
    merged.set(train.trainNumber, irctcCorridorTrainToSchedule(train));
  }

  return Array.from(merged.values()).sort((a, b) => {
    const depA = departureAtStation(a, fromCode);
    const depB = departureAtStation(b, fromCode);
    return depA !== depB ? depA.localeCompare(depB) : a.trainNumber.localeCompare(b.trainNumber);
  });
}
