import {
  buildIstIsoTimestamp,
  type OfflineJourneyPack,
  type TrainObservation,
  type Trip,
} from '../../../backend/domain/index.ts';
import {
  normalizeThirdPartyResponse,
} from '../../../backend/ingestion/adapters/payload-normalizer.ts';
import type { PendingSyncMutation } from '../offline/journey-pack-store.ts';

const viteEnv = (
  import.meta as ImportMeta & { env?: Record<string, string | boolean | undefined> }
).env ?? {};
const viteString = (key: string): string => {
  const value = viteEnv[key];
  return typeof value === 'string' ? value : '';
};
const IS_DEV = Boolean(viteEnv.DEV);
const API_BASE_URL = viteString('VITE_API_BASE_URL').replace(/\/+$/, '');

function buildBackendUrl(path: string): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  if (!API_BASE_URL) return normalized;
  if (API_BASE_URL.endsWith('/api') && normalized.startsWith('/api/')) {
    return `${API_BASE_URL}${normalized.slice(4)}`;
  }
  const isRemoteGateway = /^https?:\/\/(?!localhost|127\.0\.0\.1)/i.test(API_BASE_URL);
  if (isRemoteGateway && !API_BASE_URL.endsWith('/api') && normalized.startsWith('/api/')) {
    return `${API_BASE_URL}${normalized.slice(4)}`;
  }
  return `${API_BASE_URL}${normalized}`;
}
const LAST_CONNECTED_STORAGE_KEY = 'transferiq:last_connected_at';
const LIVE_OBSERVATIONS_STORAGE_KEY = 'transferiq:live_observations_v1';
const LIVE_ROUTE_SNAPSHOTS_STORAGE_KEY = 'transferiq:live_route_snapshots_v1';
const LIVE_CACHE_TTL_MS = 120_000;
const REQUEST_TIMEOUT_MS = 10_000;

export interface LiveStopSnapshot {
  stationCode?: string;
  stationName?: string;
  actualOrPredictedArrivalIso?: string;
  actualOrPredictedDepartureIso?: string;
  delayMinutes: number | null;
  status?: 'passed' | 'current' | 'upcoming';
  platform?: string;
  distanceKm?: number;
}

export interface LiveTrainRouteSnapshot {
  trainNumber: string;
  travelDate: string;
  currentLocation?: string;
  locationStatus?: string;
  totalDistanceKm?: number;
  stops: LiveStopSnapshot[];
}

function asRecord(val: unknown): Record<string, unknown> | null {
  return val !== null && typeof val === 'object' && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

function parseOptionalInt(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return Math.round(val);
  if (typeof val === 'string') {
    const m = val.trim().match(/(-?\d+)/);
    if (m) {
      const n = Number.parseInt(m[1], 10);
      if (Number.isFinite(n)) return n;
    }
  }
  return null;
}

function parseStopTimestamp(raw: unknown, travelDate: string, dayValue: unknown): string | undefined {
  if (typeof raw !== 'string' || raw.trim() === '') return undefined;
  const trimmed = raw.trim();
  const hhmm = trimmed.match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
  if (hhmm) {
    const dayNum = parseOptionalInt(dayValue);
    const dayOffset = dayNum !== null && dayNum >= 1 ? dayNum - 1 : 0;
    return buildIstIsoTimestamp(
      travelDate,
      `${hhmm[1].padStart(2, '0')}:${hhmm[2]}`,
      dayOffset
    );
  }
  const hasTz = /(?:Z|[+-]\d{2}:?\d{2}|GMT|UTC)$/i.test(trimmed);
  const ms = Date.parse(hasTz ? trimmed : `${trimmed} +05:30`);
  if (Number.isFinite(ms)) return new Date(ms).toISOString();
  return undefined;
}

function parseStopStatus(raw: unknown): LiveStopSnapshot['status'] {
  if (typeof raw !== 'string') return undefined;
  const v = raw.trim().toLowerCase();
  if (v === 'passed' || v === 'departed' || v === 'crossed') return 'passed';
  if (v === 'current' || v === 'arrived' || v === 'at') return 'current';
  if (v === 'upcoming' || v === 'next' || v === 'expected') return 'upcoming';
  return undefined;
}

export function extractLiveRouteSnapshot(
  rawPayload: unknown,
  trainNumber: string,
  travelDate: string
): LiveTrainRouteSnapshot | null {
  const root = asRecord(rawPayload);
  if (!root) return null;
  const nested = asRecord(root.data) ?? asRecord(root.body) ?? asRecord(root.result) ?? root;

  const rawStops = Array.isArray(nested.stops)
    ? nested.stops
    : Array.isArray(nested.route)
      ? nested.route
      : Array.isArray(nested.stations)
        ? nested.stations
        : [];

  const currentLocation =
    typeof nested.currentLocation === 'string'
      ? nested.currentLocation.trim()
      : typeof nested.currentStationCode === 'string'
        ? nested.currentStationCode.trim()
        : typeof nested.current_station_code === 'string'
          ? nested.current_station_code.trim()
          : undefined;
  const locationStatus =
    typeof nested.locationStatus === 'string'
      ? nested.locationStatus.trim()
      : typeof nested.location_status === 'string'
        ? nested.location_status.trim()
        : undefined;
  const rawTotalDist =
    nested.totalDistanceKm ?? nested.total_distance_km ?? nested.distanceKm ?? nested.distance;
  const totalDistanceKm =
    typeof rawTotalDist === 'number' && Number.isFinite(rawTotalDist) && rawTotalDist > 0
      ? rawTotalDist
      : undefined;

  const stops: LiveStopSnapshot[] = [];
  for (const item of rawStops) {
    const rec = asRecord(item);
    if (!rec) continue;
    const rawCode = rec.stationCode ?? rec.station_code ?? rec.code;
    const rawName = rec.stationName ?? rec.station_name ?? rec.name;
    const stationCode =
      typeof rawCode === 'string' && rawCode.trim() ? rawCode.trim().toUpperCase() : undefined;
    const stationName =
      typeof rawName === 'string' && rawName.trim() ? rawName.trim() : undefined;
    if (!stationCode && !stationName) continue;

    const dayVal = rec.day ?? rec.dayOffset;
    const actualOrPredictedArrivalIso =
      parseStopTimestamp(
        rec.actualArrival ?? rec.actual_arrival ?? rec.predictedArrival ?? rec.expectedArrival ?? rec.arrives,
        travelDate,
        dayVal
      );
    const actualOrPredictedDepartureIso =
      parseStopTimestamp(
        rec.actualDeparture ?? rec.actual_departure ?? rec.predictedDeparture ?? rec.expectedDeparture ?? rec.departs,
        travelDate,
        dayVal
      );

    const delayMinutes = parseOptionalInt(
      rec.delayMin ?? rec.delayMinutes ?? rec.delay_minutes ?? rec.delay ?? rec.arrDelay ?? rec.delayStr
    );
    const rawPf = rec.platform ?? rec.pf ?? rec.platformNumber;
    const platform =
      typeof rawPf === 'string' || typeof rawPf === 'number' ? String(rawPf).trim() : undefined;
    const rawDist = rec.distanceKm ?? rec.distance_km ?? rec.distance;
    const distanceKm =
      typeof rawDist === 'number' && Number.isFinite(rawDist) && rawDist >= 0 ? rawDist : undefined;

    stops.push({
      stationCode,
      stationName,
      actualOrPredictedArrivalIso,
      actualOrPredictedDepartureIso,
      delayMinutes,
      status: parseStopStatus(rec.status),
      platform: platform || undefined,
      distanceKm,
    });
  }

  if (!currentLocation && stops.length === 0) return null;
  return {
    trainNumber,
    travelDate,
    currentLocation,
    locationStatus,
    totalDistanceKm,
    stops,
  };
}

export function loadCachedLiveRouteSnapshots(): Record<string, LiveTrainRouteSnapshot> {
  try {
    const raw = localStorage.getItem(LIVE_ROUTE_SNAPSHOTS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, LiveTrainRouteSnapshot>;
    }
  } catch {
    // Ignore malformed cache
  }
  return {};
}

function saveLiveRouteSnapshot(snapshot: LiveTrainRouteSnapshot): void {
  try {
    const existing = loadCachedLiveRouteSnapshots();
    existing[`${snapshot.trainNumber}#${snapshot.travelDate}`] = snapshot;
    const entries = Object.entries(existing).slice(-24);
    localStorage.setItem(LIVE_ROUTE_SNAPSHOTS_STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // Ignore storage errors
  }
}

export interface LiveFeedConfig {
  pollIntervalSeconds: number;
}

export function getLiveFeedConfig(): LiveFeedConfig {
  // The frontend communicates ONLY with the TransferIQ backend.
  // Third-party provider endpoints and API keys live exclusively in backend/.env.
  return {
    pollIntervalSeconds: 180,
  };
}

export function isRemoteApiConfigured(): boolean {
  return API_BASE_URL.length > 0;
}

export function hasLiveFeedSource(_config: LiveFeedConfig): boolean {
  return isRemoteApiConfigured() || IS_DEV;
}

export function loadLastConnectedAt(): string | null {
  try {
    const raw = localStorage.getItem(LAST_CONNECTED_STORAGE_KEY);
    if (raw && Number.isFinite(Date.parse(raw))) {
      return raw;
    }
  } catch {
    // Ignore storage read errors
  }
  return null;
}

export function saveLastConnectedAt(iso: string): void {
  try {
    localStorage.setItem(LAST_CONNECTED_STORAGE_KEY, iso);
  } catch {
    // Ignore storage quota errors
  }
}

export function loadCachedLiveObservations(): Record<string, TrainObservation> {
  try {
    const raw = localStorage.getItem(LIVE_OBSERVATIONS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, TrainObservation>;
    }
  } catch {
    // Ignore malformed cache
  }
  return {};
}

export function saveCachedLiveObservations(observations: Record<string, TrainObservation>): void {
  try {
    const entries = Object.entries(observations).slice(-24);
    localStorage.setItem(LIVE_OBSERVATIONS_STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // Ignore storage quota errors
  }
}

const recentLiveCache = new Map<string, { observation: TrainObservation; cachedAtMs: number }>();
const inFlightLiveRequests = new Map<string, Promise<TrainObservation>>();
let rateLimitUntilMs = 0;

export class RateLimitError extends Error {
  readonly retryAfterSeconds: number;
  constructor(message: string, retryAfterSeconds: number) {
    super(message);
    this.name = 'RateLimitError';
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export class LiveFeedUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LiveFeedUnavailableError';
  }
}

export function clearLiveApiCache(): void {
  recentLiveCache.clear();
  rateLimitUntilMs = 0;
}

function parseRetryAfterSeconds(res: Response): number {
  const header = res.headers.get('retry-after');
  if (!header) return 60;
  const parsed = Number.parseInt(header, 10);
  if (Number.isFinite(parsed) && parsed > 0) return Math.min(600, parsed);
  return 60;
}

async function parseJsonResponse<T>(res: Response, contextLabel: string): Promise<T> {
  const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
  const rawText = await res.text();
  if (rawText.trimStart().startsWith('<') || contentType.includes('text/html')) {
    throw new Error(`${contextLabel} returned HTML instead of JSON (check API URL or dev proxy).`);
  }
  return JSON.parse(rawText) as T;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  externalSignal?: AbortSignal
): Promise<Response> {
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      window.clearTimeout(timeoutId);
      throw new DOMException('Aborted', 'AbortError');
    }
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    window.clearTimeout(timeoutId);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

export async function checkInternetConnectivity(externalSignal?: AbortSignal): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return false;
  }

  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), 3500);
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      window.clearTimeout(timeoutId);
      return true;
    }
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const endpoints = [
    'https://www.gstatic.com/generate_204',
    'https://1.1.1.1/cdn-cgi/trace',
  ];

  try {
    for (const url of endpoints) {
      try {
        await fetch(url, {
          method: 'HEAD',
          mode: 'no-cors',
          cache: 'no-store',
          signal: controller.signal,
        });
        return true;
      } catch {
        if (controller.signal.aborted) return false;
      }
    }
    return false;
  } finally {
    window.clearTimeout(timeoutId);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

export async function fetchLiveTrainObservation(
  query: { trainNumber: string; travelDate: string },
  config: LiveFeedConfig,
  options: { signal?: AbortSignal; forceRefresh?: boolean } = {}
): Promise<TrainObservation> {
  if (!hasLiveFeedSource(config)) {
    throw new Error(`Live train data endpoint is not configured for ${query.trainNumber}.`);
  }

  const cacheKey = `${API_BASE_URL}#${query.trainNumber}#${query.travelDate}`;
  const nowMs = Date.now();

  if (!options.forceRefresh) {
    const cached = recentLiveCache.get(cacheKey);
    if (cached && nowMs - cached.cachedAtMs < LIVE_CACHE_TTL_MS) {
      return cached.observation;
    }
  }

  if (nowMs < rateLimitUntilMs) {
    const remainingSec = Math.max(1, Math.ceil((rateLimitUntilMs - nowMs) / 1000));
    throw new RateLimitError(
      `Live feed rate-limit cooldown active (${remainingSec}s remaining)`,
      remainingSec
    );
  }

  const existingInFlight = inFlightLiveRequests.get(cacheKey);
  if (existingInFlight) {
    return existingInFlight;
  }

  const executeFetch = async (): Promise<TrainObservation> => {
    const retrievalTime = new Date().toISOString();
    const url = new URL(buildBackendUrl('/api/trains/status'), window.location.origin);
    url.searchParams.set('trainNumber', query.trainNumber);
    url.searchParams.set('travelDate', query.travelDate);
    const res = await fetchWithTimeout(url.toString(), {}, options.signal);

    if (res.status === 429) {
      const retrySec = parseRetryAfterSeconds(res);
      rateLimitUntilMs = Date.now() + retrySec * 1000;
      throw new RateLimitError(
        `Backend rate limit (HTTP 429) for train ${query.trainNumber}; pausing ${retrySec}s`,
        retrySec
      );
    }

    if (!res.ok) {
      throw new Error(`Backend HTTP ${res.status} for train ${query.trainNumber}`);
    }

    const payload = await parseJsonResponse<TrainObservation>(res, `Backend API for train ${query.trainNumber}`);
    const obs =
      payload && payload.provenance && typeof payload.delayMinutes === 'number'
        ? payload
        : normalizeThirdPartyResponse(payload, {
            trainNumber: query.trainNumber,
            travelDate: query.travelDate,
            providerName: 'live_rail_api',
            retrievalTime,
            providerClass: 'official_feed',
          });

    if (obs.provenance.dataState === 'unavailable') {
      throw new LiveFeedUnavailableError(
        obs.provenance.note ?? `Live data unavailable for ${query.trainNumber}`
      );
    }

    const routeSnapshot = extractLiveRouteSnapshot(payload, query.trainNumber, query.travelDate);
    if (routeSnapshot) {
      saveLiveRouteSnapshot(routeSnapshot);
    }

    recentLiveCache.set(cacheKey, { observation: obs, cachedAtMs: Date.now() });
    return obs;
  };

  const promise = executeFetch().finally(() => {
    inFlightLiveRequests.delete(cacheKey);
  });
  inFlightLiveRequests.set(cacheKey, promise);
  return promise;
}

export interface PnrLookupResult {
  pnr: string;
  trainNumber?: string;
  trainName?: string;
  boardingStation?: string;
  destinationStation?: string;
  travelDate?: string;
  departureTime?: string;
}

const recentPnrCache = new Map<string, { result: PnrLookupResult; cachedAtMs: number }>();
const inFlightPnrRequests = new Map<string, Promise<PnrLookupResult | null>>();

export function isoToIstHhMm(iso?: string | null): string | undefined {
  if (!iso) return undefined;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return undefined;
  const ist = new Date(ms + 330 * 60_000);
  const hh = String(ist.getUTCHours()).padStart(2, '0');
  const mm = String(ist.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function normalizeHhMmField(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  const trimmed = raw.trim();
  const hm = trimmed.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
  if (hm) return `${hm[1].padStart(2, '0')}:${hm[2]}`;
  return isoToIstHhMm(trimmed);
}

function normalizeStationField(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  const trimmed = raw.trim().toUpperCase();
  const beforeDash = trimmed.split(/\s*[-–]\s*/)[0]?.trim() ?? trimmed;
  if (/^[A-Z0-9]{1,6}$/.test(beforeDash)) return beforeDash;
  return trimmed;
}

function normalizeTrainField(raw: unknown): string | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return String(raw).padStart(5, '0');
  }
  if (typeof raw === 'string' && raw.trim()) {
    const match = raw.trim().match(/(\d{4,6})/);
    return match ? match[1] : raw.trim();
  }
  return undefined;
}

function buildPnrRequestHeaders(): Record<string, string> {
  return { Accept: 'application/json' };
}

function resolvePnrEndpointUrl(pnr: string, travelDate: string): string {
  const cleanPnr = encodeURIComponent(pnr.trim());
  const cleanDate = encodeURIComponent(travelDate.trim());
  return buildBackendUrl(`/api/pnr/${cleanPnr}?travelDate=${cleanDate}`);
}

export async function fetchPnrLookup(
  query: { pnr: string; travelDate: string },
  _config: LiveFeedConfig,
  options: { signal?: AbortSignal } = {}
): Promise<PnrLookupResult | null> {
  const cleanPnr = query.pnr.replace(/\D/g, '').slice(0, 10);
  if (cleanPnr.length !== 10) return null;

  const targetUrl = resolvePnrEndpointUrl(cleanPnr, query.travelDate);
  if (!targetUrl) return null;

  const cacheKey = `${cleanPnr}#${query.travelDate}`;
  const cached = recentPnrCache.get(cacheKey);
  if (cached && Date.now() - cached.cachedAtMs < LIVE_CACHE_TTL_MS) {
    return cached.result;
  }

  const existing = inFlightPnrRequests.get(cacheKey);
  if (existing) return existing;

  const run = async (): Promise<PnrLookupResult | null> => {
    const res = await fetchWithTimeout(
      targetUrl,
      { headers: buildPnrRequestHeaders() },
      options.signal
    );

    if (res.status === 429) {
      const retrySec = parseRetryAfterSeconds(res);
      throw new RateLimitError(`PNR rate limit (HTTP 429); pausing ${retrySec}s`, retrySec);
    }

    if (!res.ok) {
      throw new Error(`PNR lookup HTTP ${res.status}`);
    }

    const payload = await parseJsonResponse<unknown>(res, `PNR API for ${cleanPnr}`);
    const root = asRecord(payload);
    if (!root || root.success === false) return null;
    const nested = asRecord(root.data) ?? asRecord(root.body) ?? asRecord(root.result) ?? root;

    const result: PnrLookupResult = {
      pnr: cleanPnr,
      trainNumber: normalizeTrainField(
        nested.trainNumber ?? nested.train_number ?? nested.trainNo ?? nested.train_no
      ),
      trainName:
        typeof (nested.trainName ?? nested.train_name) === 'string'
          ? String(nested.trainName ?? nested.train_name).trim()
          : undefined,
      boardingStation: normalizeStationField(
        nested.boardingStation ??
          nested.boarding_station ??
          nested.boardingPoint ??
          nested.from ??
          nested.src ??
          nested.source
      ),
      destinationStation: normalizeStationField(
        nested.destinationStation ??
          nested.destination_station ??
          nested.reservationUpto ??
          nested.to ??
          nested.dest
      ),
      travelDate:
        typeof (nested.doj ?? nested.dateOfJourney ?? nested.date ?? nested.travelDate) === 'string'
          ? String(nested.doj ?? nested.dateOfJourney ?? nested.date ?? nested.travelDate).trim()
          : undefined,
      departureTime: normalizeHhMmField(
        nested.departureTime ??
          nested.departure_time ??
          nested.depTime ??
          nested.boardingTime ??
          nested.scheduledDeparture ??
          nested.schDep
      ),
    };

    recentPnrCache.set(cacheKey, { result, cachedAtMs: Date.now() });
    return result;
  };

  const promise = run().finally(() => {
    inFlightPnrRequests.delete(cacheKey);
  });
  inFlightPnrRequests.set(cacheKey, promise);
  return promise;
}

export async function syncTripToBackend(trip: Trip): Promise<boolean> {
  if (!isRemoteApiConfigured()) return false;
  const res = await fetch(buildBackendUrl('/api/trips'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(trip),
  });
  return res.ok;
}

export async function fetchRemoteJourneyPack(tripId: string): Promise<OfflineJourneyPack | null> {
  if (!isRemoteApiConfigured()) return null;
  const res = await fetch(buildBackendUrl(`/api/trips/${encodeURIComponent(tripId)}/pack`));
  if (!res.ok) return null;
  return parseJsonResponse<OfflineJourneyPack>(res, `Journey pack API for ${tripId}`);
}

export async function reconcilePendingMutation(mutation: PendingSyncMutation): Promise<boolean> {
  if (!isRemoteApiConfigured()) return true;
  const res = await fetch(buildBackendUrl(`/api/trips/${encodeURIComponent(mutation.tripId)}`), {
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
