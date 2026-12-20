import {
  isUsableIrctcCorridorTrain,
  normalizeIrctcCorridorTrains,
  normalizeIrctcStations,
  normalizeIrctcTrainSchedule,
  type IrctcCorridorTrain,
  type IrctcStationSummary,
} from '../catalog/irctc-normalizer.ts';
import type { TrainSchedule } from '../domain/index.ts';

function env(name: string): string | undefined {
  const value = process.env[name];
  return value && value.trim() ? value.trim() : undefined;
}

const DEFAULT_CATALOG_CACHE_TTL_MS = 24 * 60 * 60_000;
const REQUEST_TIMEOUT_MS = 8_000;

export interface IrctcCatalogOptions {
  baseUrl?: string;
  apiKey?: string;
  fetchImpl?: typeof fetch;
  nowMs?: number;
  bypassCache?: boolean;
  date?: string;
}

interface IrctcCatalogConfig {
  baseUrl: string;
  apiKey: string;
}

const corridorCache = new Map<string, { trains: IrctcCorridorTrain[]; expiresAtMs: number }>();
const corridorInFlight = new Map<string, Promise<IrctcCorridorTrain[]>>();
const scheduleCache = new Map<string, { schedule: TrainSchedule | null; expiresAtMs: number }>();
const scheduleInFlight = new Map<string, Promise<TrainSchedule | null>>();
const stationCache = new Map<string, { stations: IrctcStationSummary[]; expiresAtMs: number }>();
const stationInFlight = new Map<string, Promise<IrctcStationSummary[]>>();

function getCacheTtlMs(): number {
  const raw = env('IRCTC_CATALOG_CACHE_TTL_MS');
  const parsed = raw ? Number(raw) : NaN;
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_CATALOG_CACHE_TTL_MS;
}

function resolveIrctcBaseUrl(raw: string | undefined, explicit: boolean): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (!explicit && !/irctc\.dev$/i.test(parsed.hostname)) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function getIrctcCatalogConfig(overrides?: IrctcCatalogOptions): IrctcCatalogConfig | null {
  if (overrides?.baseUrl && overrides?.apiKey) {
    const base = resolveIrctcBaseUrl(overrides.baseUrl, true);
    return base ? { baseUrl: base, apiKey: overrides.apiKey } : null;
  }
  const explicitBase = env('IRCTC_CATALOG_BASE_URL');
  const rawBase =
    explicitBase ??
    env('LIVE_TRAIN_API_URL') ??
    env('AUTHORIZED_FEED_BASE_URL');
  const baseUrl = resolveIrctcBaseUrl(rawBase, Boolean(explicitBase));
  const apiKey =
    overrides?.apiKey ??
    env('IRCTC_CATALOG_API_KEY') ??
    env('LIVE_TRAIN_API_KEY') ??
    env('AUTHORIZED_FEED_API_KEY');
  if (!baseUrl || !apiKey) return null;
  return { baseUrl, apiKey };
}

export function isIrctcCatalogConfigured(overrides?: IrctcCatalogOptions): boolean {
  return getIrctcCatalogConfig(overrides) !== null;
}

export function clearIrctcCatalogCache(): void {
  corridorCache.clear();
  corridorInFlight.clear();
  scheduleCache.clear();
  scheduleInFlight.clear();
  stationCache.clear();
  stationInFlight.clear();
}

async function fetchIrctcJson(url: string, apiKey: string, fetchImpl: typeof fetch): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, {
      headers: {
        Accept: 'application/json',
        'x-api-key': apiKey,
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`irctc.dev catalog request failed (HTTP ${res.status})`);
    }
    const text = await res.text();
    if (!text.trim() || text.trimStart().startsWith('<')) {
      throw new Error('irctc.dev catalog returned a non-JSON response');
    }
    return JSON.parse(text) as unknown;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchIrctcCorridorTrains(
  from: string,
  to: string,
  opts: IrctcCatalogOptions = {}
): Promise<IrctcCorridorTrain[]> {
  const fromCode = from.trim().toUpperCase();
  const toCode = to.trim().toUpperCase();
  if (!fromCode || !toCode || fromCode === toCode) return [];

  const config = getIrctcCatalogConfig(opts);
  if (!config) return [];

  const date = opts.date?.trim() ?? '';
  const cacheKey = `${config.baseUrl}#${fromCode}#${toCode}#${date}`;
  const nowMs = opts.nowMs ?? Date.now();
  const ttlMs = getCacheTtlMs();

  if (!opts.bypassCache && ttlMs > 0) {
    const cached = corridorCache.get(cacheKey);
    if (cached && cached.expiresAtMs > nowMs) {
      return cached.trains;
    }
  }

  const existing = corridorInFlight.get(cacheKey);
  if (existing) return existing;

  const url = new URL('/api/v1/trains/search', `${config.baseUrl}/`);
  url.searchParams.set('from', fromCode);
  url.searchParams.set('to', toCode);
  if (date) url.searchParams.set('date', date);

  const promise = (async () => {
    const payload = await fetchIrctcJson(
      url.toString(),
      config.apiKey,
      opts.fetchImpl ?? fetch
    );
    const trains = normalizeIrctcCorridorTrains(payload, fromCode, toCode).filter(
      isUsableIrctcCorridorTrain
    );
    if (ttlMs > 0) {
      corridorCache.set(cacheKey, {
        trains,
        expiresAtMs: (opts.nowMs ?? Date.now()) + ttlMs,
      });
    }
    return trains;
  })().finally(() => {
    corridorInFlight.delete(cacheKey);
  });

  corridorInFlight.set(cacheKey, promise);
  return promise;
}

export async function fetchIrctcTrainSchedule(
  trainNumber: string,
  opts: IrctcCatalogOptions = {}
): Promise<TrainSchedule | null> {
  const cleanTrainNumber = trainNumber.trim();
  if (!cleanTrainNumber) return null;

  const config = getIrctcCatalogConfig(opts);
  if (!config) return null;

  const cacheKey = `${config.baseUrl}#${cleanTrainNumber}`;
  const nowMs = opts.nowMs ?? Date.now();
  const ttlMs = getCacheTtlMs();

  if (!opts.bypassCache && ttlMs > 0) {
    const cached = scheduleCache.get(cacheKey);
    if (cached && cached.expiresAtMs > nowMs) {
      return cached.schedule;
    }
  }

  const existing = scheduleInFlight.get(cacheKey);
  if (existing) return existing;

  const url = new URL(
    `/api/v1/trains/${encodeURIComponent(cleanTrainNumber)}`,
    `${config.baseUrl}/`
  );

  const promise = (async () => {
    const payload = await fetchIrctcJson(
      url.toString(),
      config.apiKey,
      opts.fetchImpl ?? fetch
    );
    const schedule = normalizeIrctcTrainSchedule(payload, cleanTrainNumber);
    if (ttlMs > 0) {
      scheduleCache.set(cacheKey, {
        schedule,
        expiresAtMs: (opts.nowMs ?? Date.now()) + ttlMs,
      });
    }
    return schedule;
  })().finally(() => {
    scheduleInFlight.delete(cacheKey);
  });

  scheduleInFlight.set(cacheKey, promise);
  return promise;
}

export async function fetchIrctcStations(
  query: string,
  opts: IrctcCatalogOptions = {}
): Promise<IrctcStationSummary[]> {
  const cleanQuery = query.trim();
  if (!cleanQuery) return [];

  const config = getIrctcCatalogConfig(opts);
  if (!config) return [];

  const cacheKey = `${config.baseUrl}#${cleanQuery.toLowerCase()}`;
  const nowMs = opts.nowMs ?? Date.now();
  const ttlMs = getCacheTtlMs();
  if (!opts.bypassCache && ttlMs > 0) {
    const cached = stationCache.get(cacheKey);
    if (cached && cached.expiresAtMs > nowMs) return cached.stations;
  }

  const existing = stationInFlight.get(cacheKey);
  if (existing) return existing;

  const url = new URL('/api/v1/trains/stations', `${config.baseUrl}/`);
  url.searchParams.set('q', cleanQuery);

  const promise = (async () => {
    const payload = await fetchIrctcJson(
      url.toString(),
      config.apiKey,
      opts.fetchImpl ?? fetch
    );
    const stations = normalizeIrctcStations(payload);
    if (ttlMs > 0) {
      stationCache.set(cacheKey, {
        stations,
        expiresAtMs: (opts.nowMs ?? Date.now()) + ttlMs,
      });
    }
    return stations;
  })().finally(() => {
    stationInFlight.delete(cacheKey);
  });

  stationInFlight.set(cacheKey, promise);
  return promise;
}
