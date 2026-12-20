import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';
import type { AlertHistoryEntry, TripAlertState } from '../domain/dynamic-alert-engine';
import type {
  LiveStopSnapshot,
  LiveTrainRouteSnapshot,
  TrainObservation,
  Trip,
} from '../domain/models';
import {
  buildThirdPartyRequest,
  normalizeThirdPartyResponse,
  type ThirdPartyAuthMode,
} from '../domain/payload-normalizer';
import { buildIstIsoTimestamp } from '../domain/time';
import type { ThemeMode } from '../theme/tokens';
import { API_BASE_URL, buildApiUrl, isServerConfigured } from './api-config';

const ENV_LIVE_API_URL = (process.env.EXPO_PUBLIC_LIVE_TRAIN_API_URL ?? '').trim();
const ENV_LIVE_API_KEY = (process.env.EXPO_PUBLIC_LIVE_TRAIN_API_KEY ?? '').trim();
const ENV_LIVE_AUTH_MODE =
  ((process.env.EXPO_PUBLIC_LIVE_TRAIN_AUTH_MODE as ThirdPartyAuthMode | undefined) ??
    'x-api-key');
const ENV_LIVE_PROVIDER_NAME = (process.env.EXPO_PUBLIC_LIVE_TRAIN_PROVIDER_NAME ?? 'Live Rail Feed').trim();
const ENV_LIVE_RAPIDAPI_HOST = (process.env.EXPO_PUBLIC_LIVE_TRAIN_RAPIDAPI_HOST ?? '').trim();
const ENV_LIVE_TRAIN_PARAM = (process.env.EXPO_PUBLIC_LIVE_TRAIN_PARAM ?? 'trainNumber').trim();
const ENV_LIVE_DATE_PARAM = (process.env.EXPO_PUBLIC_LIVE_DATE_PARAM ?? 'travelDate').trim();

const STORAGE_KEYS = {
  theme: 'transferiq:theme',
  lastConnectedAt: 'transferiq:last_connected_at',
  liveObservations: 'transferiq:live_observations_v1',
  liveSnapshots: 'transferiq:live_route_snapshots_v1',
  alertHistory: 'transferiq:alert_history_v2',
  alertStates: 'transferiq:alert_dynamic_state_v1',
} as const;

const LIVE_CACHE_TTL_MS = 120_000;
const REQUEST_TIMEOUT_MS = 10_000;

export interface LiveFeedConfig {
  enabled: boolean;
  endpointUrl: string;
  apiKey: string;
  authMode: ThirdPartyAuthMode;
  providerName: string;
  rapidApiHost: string;
  trainParam: string;
  dateParam: string;
  pollIntervalSeconds: number;
}

export function getLiveFeedConfig(): LiveFeedConfig {
  const safeProviderName =
    ENV_LIVE_PROVIDER_NAME && ENV_LIVE_PROVIDER_NAME.toLowerCase() !== 'irctc_dev'
      ? ENV_LIVE_PROVIDER_NAME
      : 'Live Rail Feed';
  return {
    enabled: ENV_LIVE_API_URL.length > 0,
    endpointUrl: ENV_LIVE_API_URL,
    apiKey: ENV_LIVE_API_KEY,
    authMode: ENV_LIVE_AUTH_MODE,
    providerName: safeProviderName,
    rapidApiHost: ENV_LIVE_RAPIDAPI_HOST,
    trainParam: ENV_LIVE_TRAIN_PARAM || 'trainNumber',
    dateParam: ENV_LIVE_DATE_PARAM || 'travelDate',
    pollIntervalSeconds: 180,
  };
}

export function isRemoteApiConfigured(): boolean {
  return isServerConfigured();
}

export function hasLiveFeedSource(config: LiveFeedConfig): boolean {
  return (config.enabled && config.endpointUrl.length > 0) || isRemoteApiConfigured();
}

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

const recentLiveCache = new Map<string, { observation: TrainObservation; cachedAtMs: number }>();
const inFlightLiveRequests = new Map<string, Promise<TrainObservation>>();
let rateLimitUntilMs = 0;

export function clearLiveApiCache(): void {
  recentLiveCache.clear();
  rateLimitUntilMs = 0;
}

export async function loadPersistedTheme(): Promise<ThemeMode | null> {
  try {
    const saved = await AsyncStorage.getItem(STORAGE_KEYS.theme);
    return saved === 'dark' || saved === 'light' ? saved : null;
  } catch {
    return null;
  }
}

export async function savePersistedTheme(theme: ThemeMode): Promise<void> {
  try {
    await AsyncStorage.setItem(STORAGE_KEYS.theme, theme);
  } catch {
    // Ignore storage errors
  }
}

export async function loadLastConnectedAt(): Promise<string | null> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEYS.lastConnectedAt);
    if (raw && Number.isFinite(Date.parse(raw))) return raw;
  } catch {
    // Ignore storage errors
  }
  return null;
}

export async function saveLastConnectedAt(iso: string): Promise<void> {
  try {
    await AsyncStorage.setItem(STORAGE_KEYS.lastConnectedAt, iso);
  } catch {
    // Ignore storage errors
  }
}

export async function loadCachedLiveObservations(): Promise<Record<string, TrainObservation>> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEYS.liveObservations);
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

export async function saveCachedLiveObservations(
  observations: Record<string, TrainObservation>
): Promise<void> {
  try {
    const entries = Object.entries(observations).slice(-24);
    await AsyncStorage.setItem(
      STORAGE_KEYS.liveObservations,
      JSON.stringify(Object.fromEntries(entries))
    );
  } catch {
    // Ignore storage errors
  }
}

export async function loadCachedLiveRouteSnapshots(): Promise<
  Record<string, LiveTrainRouteSnapshot>
> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEYS.liveSnapshots);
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

async function saveLiveRouteSnapshot(snapshot: LiveTrainRouteSnapshot): Promise<void> {
  try {
    const existing = await loadCachedLiveRouteSnapshots();
    existing[`${snapshot.trainNumber}#${snapshot.travelDate}`] = snapshot;
    const entries = Object.entries(existing).slice(-24);
    await AsyncStorage.setItem(
      STORAGE_KEYS.liveSnapshots,
      JSON.stringify(Object.fromEntries(entries))
    );
  } catch {
    // Ignore storage errors
  }
}

export async function loadAlertHistory(): Promise<AlertHistoryEntry[]> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEYS.alertHistory);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.slice(0, 12) as AlertHistoryEntry[];
  } catch {
    return [];
  }
}

export async function saveAlertHistory(entries: AlertHistoryEntry[]): Promise<void> {
  try {
    await AsyncStorage.setItem(STORAGE_KEYS.alertHistory, JSON.stringify(entries.slice(0, 12)));
  } catch {
    // Ignore storage errors
  }
}

export async function loadTripAlertState(tripAlertKey: string): Promise<TripAlertState | null> {
  if (!tripAlertKey) return null;
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEYS.alertStates);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, TripAlertState>;
    return parsed[tripAlertKey] ?? null;
  } catch {
    return null;
  }
}

export async function saveTripAlertState(
  tripAlertKey: string,
  state: TripAlertState
): Promise<void> {
  if (!tripAlertKey) return;
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEYS.alertStates);
    const parsed = raw ? (JSON.parse(raw) as Record<string, TripAlertState>) : {};
    parsed[tripAlertKey] = state;
    const pruned = Object.fromEntries(Object.entries(parsed).slice(-24));
    await AsyncStorage.setItem(STORAGE_KEYS.alertStates, JSON.stringify(pruned));
  } catch {
    // Ignore storage errors
  }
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
    return buildIstIsoTimestamp(travelDate, `${hhmm[1].padStart(2, '0')}:${hhmm[2]}`, dayOffset);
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
    const actualOrPredictedArrivalIso = parseStopTimestamp(
      rec.actualArrival ??
        rec.actual_arrival ??
        rec.predictedArrival ??
        rec.expectedArrival ??
        rec.arrives,
      travelDate,
      dayVal
    );
    const actualOrPredictedDepartureIso = parseStopTimestamp(
      rec.actualDeparture ??
        rec.actual_departure ??
        rec.predictedDeparture ??
        rec.expectedDeparture ??
        rec.departs,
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
    throw new Error(`${contextLabel} returned HTML instead of JSON.`);
  }
  return JSON.parse(rawText) as T;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  externalSignal?: AbortSignal
): Promise<Response> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timeoutId);
      const err = new Error('Aborted');
      err.name = 'AbortError';
      throw err;
    }
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timeoutId);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

export async function checkInternetConnectivity(): Promise<boolean> {
  try {
    const net = await NetInfo.fetch();
    if (net.isConnected === false || net.isInternetReachable === false) {
      return false;
    }
    return true;
  } catch {
    return false;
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

  const cacheKey = `${config.endpointUrl || API_BASE_URL}#${query.trainNumber}#${query.travelDate}`;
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

  const existing = inFlightLiveRequests.get(cacheKey);
  if (existing) return existing;

  const executeFetch = async (): Promise<TrainObservation> => {
    const retrievalTime = new Date().toISOString();

    if (config.enabled && config.endpointUrl.length > 0) {
      const req = buildThirdPartyRequest(
        {
          endpointUrl: config.endpointUrl,
          apiKey: config.apiKey,
          authMode: config.authMode,
          rapidApiHost: config.rapidApiHost,
          trainParam: config.trainParam,
          dateParam: config.dateParam,
        },
        query
      );

      const res = await fetchWithTimeout(req.url, { headers: req.headers }, options.signal);

      if (res.status === 429) {
        const retrySec = parseRetryAfterSeconds(res);
        rateLimitUntilMs = Date.now() + retrySec * 1000;
        throw new RateLimitError(
          `Upstream rate limit (HTTP 429) for train ${query.trainNumber}; pausing ${retrySec}s`,
          retrySec
        );
      }

      if (!res.ok) {
        throw new Error(`Upstream HTTP ${res.status} for train ${query.trainNumber}`);
      }

      const payload = await parseJsonResponse<unknown>(
        res,
        `Live API for train ${query.trainNumber}`
      );
      const normalized = normalizeThirdPartyResponse(payload, {
        trainNumber: query.trainNumber,
        travelDate: query.travelDate,
        providerName: config.providerName || 'live_rail_api',
        retrievalTime,
        providerClass: 'official_feed',
      });

      if (normalized.provenance.dataState === 'unavailable') {
        throw new LiveFeedUnavailableError(
          normalized.provenance.note ?? `Live data unavailable for ${query.trainNumber}`
        );
      }

      const routeSnapshot = extractLiveRouteSnapshot(payload, query.trainNumber, query.travelDate);
      if (routeSnapshot) {
        await saveLiveRouteSnapshot(routeSnapshot);
      }

      recentLiveCache.set(cacheKey, { observation: normalized, cachedAtMs: Date.now() });
      return normalized;
    }

    if (!API_BASE_URL) {
      throw new Error('Backend API URL is not configured.');
    }
    const base = API_BASE_URL;
    const isLocalHost = /:\/\/(localhost|127\.0\.0\.1|10\.0\.2\.2)(:\d+)?/i.test(base);
    const primaryUrl = new URL(
      isLocalHost || base.endsWith('/api')
        ? buildApiUrl('/api/trains/status')
        : `${base}/trains/status`,
      base
    );
    primaryUrl.searchParams.set('trainNumber', query.trainNumber);
    primaryUrl.searchParams.set('travelDate', query.travelDate);
    let res = await fetchWithTimeout(primaryUrl.toString(), {}, options.signal);

    if (res.status === 404 && !isLocalHost && !base.endsWith('/api')) {
      const fallbackUrl = new URL(buildApiUrl('/api/trains/status'), base);
      fallbackUrl.searchParams.set('trainNumber', query.trainNumber);
      fallbackUrl.searchParams.set('travelDate', query.travelDate);
      res = await fetchWithTimeout(fallbackUrl.toString(), {}, options.signal);
    }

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

    const payload = await parseJsonResponse<TrainObservation>(
      res,
      `Backend API for train ${query.trainNumber}`
    );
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
      await saveLiveRouteSnapshot(routeSnapshot);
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

export async function syncTripToBackend(trip: Trip): Promise<boolean> {
  if (!isRemoteApiConfigured()) return false;
  try {
    const res = await fetch(buildApiUrl('/api/trips'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(trip),
    });
    return res.ok;
  } catch {
    return false;
  }
}
