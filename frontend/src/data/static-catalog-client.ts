import type { StationMetadata, TrainSchedule } from '../../../backend/domain/index.ts';
import {
  irctcCorridorTrainToSchedule,
  normalizeIrctcCorridorTrains,
  normalizeIrctcTrainSchedule,
  type IrctcCorridorTrain,
} from '../../../backend/catalog/irctc-normalizer.ts';
import { getLiveFeedConfig } from '../api/client';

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
}

const BACKEND_API_BASE = ((import.meta.env.VITE_API_BASE_URL as string | undefined) ?? '').replace(
  /\/+$/,
  ''
);
const REMOTE_CATALOG_TIMEOUT_MS = 8_000;
const REMOTE_CATALOG_TTL_MS = 24 * 60 * 60_000;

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
    baseUrl: import.meta.env.DEV ? '/api/irctc' : 'https://api.irctc.dev',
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

  if (backendCatalogAvailable !== false) {
    const backendResponse = await fetchRemoteJson<{ available?: boolean; trains?: unknown }>(
      `${BACKEND_API_BASE}/api/catalog/corridor?${query}`
    );
    if (backendResponse && backendResponse.available !== false) {
      loaded = true;
      trains = normalizeIrctcCorridorTrains(backendResponse, from, to);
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

  if (backendCatalogAvailable !== false) {
    const backendResponse = await fetchRemoteJson<{
      available?: boolean;
      schedule?: unknown;
    }>(`${BACKEND_API_BASE}/api/catalog/trains/${encodeURIComponent(cleanTrainNumber)}`);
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

export async function loadDataMeetCatalog(): Promise<StaticCatalogSummary> {
  if (!catalogPromise) {
    catalogPromise = Promise.all([
      fetchJsonAsset<StationMetadata[]>('/data/stations.json'),
      fetchJsonAsset<Record<string, string[]>>('/data/station-trains.json'),
      fetchJsonAsset<StaticCatalogSummary['trains']>('/data/trains.json'),
    ])
      .then(([stations, stationTrains, trains]) => ({
        stations: stations ?? [],
        stationTrains: stationTrains ?? {},
        trains: trains ?? [],
      }))
      .catch((err) => {
        catalogPromise = null;
        throw err;
      });
  }
  return catalogPromise;
}

export async function fetchScheduleShard(trainNumber: string): Promise<TrainSchedule | null> {
  const prefix = /^[0-9]{2}/.test(trainNumber) ? trainNumber.slice(0, 2) : 'other';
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
  const staticSchedule = shard[trainNumber] ?? null;
  if (staticSchedule) return staticSchedule;
  return fetchRemoteTrainSchedule(trainNumber);
}

function hasStopTime(stop: TrainSchedule['stops'][number]): boolean {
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
      (s.scheduledDeparture !== null || s.scheduledArrival !== null)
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
