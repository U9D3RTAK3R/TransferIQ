import type { OfflineJourneyPack, TrainObservation, Trip } from '../../../backend/domain/index.ts';
import {
  buildThirdPartyRequest,
  normalizeThirdPartyResponse,
  type ThirdPartyAuthMode,
} from '../../../backend/ingestion/adapters/payload-normalizer.ts';
import type { PendingSyncMutation } from '../offline/journey-pack-store';

const API_BASE_URL = ((import.meta.env.VITE_API_BASE_URL as string | undefined) ?? '').replace(/\/+$/, '');
const ENV_LIVE_API_URL = (import.meta.env.VITE_LIVE_TRAIN_API_URL as string | undefined) ?? '';
const ENV_LIVE_API_KEY = (import.meta.env.VITE_LIVE_TRAIN_API_KEY as string | undefined) ?? '';
const ENV_LIVE_AUTH_MODE =
  ((import.meta.env.VITE_LIVE_TRAIN_AUTH_MODE as string | undefined) as ThirdPartyAuthMode | undefined) ??
  'bearer';
const ENV_LIVE_PROVIDER_NAME =
  (import.meta.env.VITE_LIVE_TRAIN_PROVIDER_NAME as string | undefined) ?? 'third_party_live_api';
const ENV_LIVE_RAPIDAPI_HOST =
  (import.meta.env.VITE_LIVE_TRAIN_RAPIDAPI_HOST as string | undefined) ?? '';
const ENV_LIVE_TRAIN_PARAM =
  (import.meta.env.VITE_LIVE_TRAIN_PARAM as string | undefined) ?? 'trainNumber';
const ENV_LIVE_DATE_PARAM =
  (import.meta.env.VITE_LIVE_DATE_PARAM as string | undefined) ?? 'travelDate';

const LIVE_FEED_STORAGE_KEY = 'transferiq:live_feed_config';

export interface ThirdPartyFeedConfig {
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

export function getDefaultThirdPartyConfig(): ThirdPartyFeedConfig {
  return {
    enabled: ENV_LIVE_API_URL.trim().length > 0,
    endpointUrl: ENV_LIVE_API_URL.trim(),
    apiKey: ENV_LIVE_API_KEY.trim(),
    authMode: ENV_LIVE_AUTH_MODE,
    providerName: ENV_LIVE_PROVIDER_NAME.trim() || 'third_party_live_api',
    rapidApiHost: ENV_LIVE_RAPIDAPI_HOST.trim(),
    trainParam: ENV_LIVE_TRAIN_PARAM.trim() || 'trainNumber',
    dateParam: ENV_LIVE_DATE_PARAM.trim() || 'travelDate',
    pollIntervalSeconds: 180,
  };
}

export function loadThirdPartyConfig(): ThirdPartyFeedConfig {
  const defaults = getDefaultThirdPartyConfig();
  try {
    const raw = localStorage.getItem(LIVE_FEED_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<ThirdPartyFeedConfig>;
    return {
      ...defaults,
      ...parsed,
      pollIntervalSeconds: Math.max(15, Number(parsed.pollIntervalSeconds) || defaults.pollIntervalSeconds),
    };
  } catch {
    return defaults;
  }
}

export function saveThirdPartyConfig(config: ThirdPartyFeedConfig): void {
  try {
    localStorage.setItem(LIVE_FEED_STORAGE_KEY, JSON.stringify(config));
  } catch {
    // Ignore storage quota errors
  }
}

export function clearThirdPartyConfig(): ThirdPartyFeedConfig {
  try {
    localStorage.removeItem(LIVE_FEED_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
  return getDefaultThirdPartyConfig();
}

export function isRemoteApiConfigured(): boolean {
  return API_BASE_URL.length > 0;
}

export function hasLiveFeedSource(config: ThirdPartyFeedConfig): boolean {
  return (config.enabled && config.endpointUrl.trim().length > 0) || isRemoteApiConfigured();
}

const LIVE_CACHE_TTL_MS = 120_000;
const recentLiveCache = new Map<string, { observation: TrainObservation; cachedAtMs: number }>();
const inFlightLiveRequests = new Map<string, Promise<TrainObservation | null>>();
let rateLimitUntilMs = 0;

export class RateLimitError extends Error {
  readonly retryAfterSeconds: number;
  constructor(message: string, retryAfterSeconds: number) {
    super(message);
    this.name = 'RateLimitError';
    this.retryAfterSeconds = retryAfterSeconds;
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

export async function fetchLiveTrainObservation(
  query: { trainNumber: string; travelDate: string },
  config: ThirdPartyFeedConfig,
  options: { signal?: AbortSignal; forceRefresh?: boolean } = {}
): Promise<TrainObservation | null> {
  const cacheKey = `${config.endpointUrl.trim() || API_BASE_URL}#${query.trainNumber}#${query.travelDate}`;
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
      `API rate-limit cooldown active (${remainingSec}s remaining for HTTP 429)`,
      remainingSec
    );
  }

  const existingInFlight = inFlightLiveRequests.get(cacheKey);
  if (existingInFlight) {
    return existingInFlight;
  }

  const executeFetch = async (): Promise<TrainObservation | null> => {
    const retrievalTime = new Date().toISOString();

    if (config.enabled && config.endpointUrl.trim().length > 0) {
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

      let targetUrl = req.url;
      if (import.meta.env.DEV && targetUrl.startsWith('https://api.irctc.dev/')) {
        targetUrl = targetUrl.replace('https://api.irctc.dev', '/api/irctc');
      }

      let res: Response;
      try {
        res = await fetch(targetUrl, { headers: req.headers, signal: options.signal });
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') {
          throw error;
        }
        const message = error instanceof Error ? error.message : 'Network error';
        throw new Error(
          `${message} (browser CORS or network block on ${targetUrl} — use backend VITE_API_BASE_URL or local dev proxy)`
        );
      }

      if (res.status === 429) {
        const retrySec = parseRetryAfterSeconds(res);
        rateLimitUntilMs = Date.now() + retrySec * 1000;
        throw new RateLimitError(
          `HTTP 429 rate limit exceeded for train ${query.trainNumber} — auto-refresh paused for ${retrySec}s`,
          retrySec
        );
      }

      if (!res.ok) {
        throw new Error(`3rd-party API returned HTTP ${res.status} for train ${query.trainNumber}`);
      }

      const payload: unknown = await res.json();
      const normalized = normalizeThirdPartyResponse(payload, {
        trainNumber: query.trainNumber,
        travelDate: query.travelDate,
        providerName: config.providerName.trim() || 'third_party_live_api',
        retrievalTime,
        providerClass: 'official_feed',
      });
      if (normalized.provenance.dataState !== 'unavailable') {
        recentLiveCache.set(cacheKey, { observation: normalized, cachedAtMs: Date.now() });
      }
      return normalized;
    }

    if (isRemoteApiConfigured()) {
      const url = new URL(`${API_BASE_URL}/trains/status`);
      url.searchParams.set('trainNumber', query.trainNumber);
      url.searchParams.set('travelDate', query.travelDate);
      const res = await fetch(url.toString(), { signal: options.signal });
      if (res.status === 429) {
        const retrySec = parseRetryAfterSeconds(res);
        rateLimitUntilMs = Date.now() + retrySec * 1000;
        throw new RateLimitError(
          `Backend live status returned HTTP 429 — paused for ${retrySec}s`,
          retrySec
        );
      }
      if (!res.ok) {
        throw new Error(`Backend live status returned HTTP ${res.status} for train ${query.trainNumber}`);
      }
      const payload = (await res.json()) as TrainObservation;
      const obs =
        payload && payload.provenance && typeof payload.delayMinutes === 'number'
          ? payload
          : normalizeThirdPartyResponse(payload, {
              trainNumber: query.trainNumber,
              travelDate: query.travelDate,
              providerName: 'transferiq_backend_api',
              retrievalTime,
              providerClass: 'official_feed',
            });
      if (obs.provenance.dataState !== 'unavailable') {
        recentLiveCache.set(cacheKey, { observation: obs, cachedAtMs: Date.now() });
      }
      return obs;
    }

    return null;
  };

  const promise = executeFetch().finally(() => {
    inFlightLiveRequests.delete(cacheKey);
  });
  inFlightLiveRequests.set(cacheKey, promise);
  return promise;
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
