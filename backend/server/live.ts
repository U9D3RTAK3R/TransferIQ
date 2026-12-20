import { AuthorizedFeedAdapter } from '../ingestion/adapters/authorized-adapter.ts';
import type { TrainObservation } from '../domain/index.ts';

function env(...names: string[]): string | undefined {
  for (const name of names) {
    const v = process.env[name];
    if (v && v.trim()) return v.trim();
  }
  return undefined;
}

const DEFAULT_CACHE_TTL_MS = 60_000;
const observationCache = new Map<string, { obs: TrainObservation; expiresAtMs: number }>();
const inFlightRequests = new Map<string, Promise<TrainObservation | null>>();

function getCacheTtlMs(): number {
  const raw = env('LIVE_FEED_CACHE_TTL_MS');
  const parsed = raw ? Number(raw) : NaN;
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_CACHE_TTL_MS;
}

export function clearLiveObservationCache(): void {
  observationCache.clear();
  inFlightRequests.clear();
}

/**
 * Fetch live observation using configured provider with server-side TTL caching
 * and in-flight request deduplication (prevents hitting 3rd-party rate limits).
 * Supports LIVE_TRAIN_* and legacy AUTHORIZED_FEED_* env names.
 * Returns null when no live provider is configured (local dev / timetable-only mode).
 */
export async function fetchLiveObservation(
  trainNumber: string,
  travelDate: string,
  opts?: { bypassCache?: boolean; nowMs?: number }
): Promise<TrainObservation | null> {
  const baseUrl = env('LIVE_TRAIN_API_URL', 'AUTHORIZED_FEED_BASE_URL');
  if (!baseUrl) return null;

  const mode = env('TRAIN_FEED_PROVIDER');
  if (mode === 'demo') return null;

  const key = `${trainNumber.trim()}#${travelDate.trim()}`;
  const nowMs = opts?.nowMs ?? Date.now();
  const ttlMs = getCacheTtlMs();

  if (!opts?.bypassCache && ttlMs > 0) {
    const cached = observationCache.get(key);
    if (cached && cached.expiresAtMs > nowMs) {
      return cached.obs;
    }
  }

  const existing = inFlightRequests.get(key);
  if (existing) return existing;

  const adapter = new AuthorizedFeedAdapter({
    baseUrl,
    apiKey: env('LIVE_TRAIN_API_KEY', 'AUTHORIZED_FEED_API_KEY'),
    providerName: env('LIVE_TRAIN_PROVIDER_NAME', 'AUTHORIZED_FEED_PROVIDER_NAME') ?? 'Live Rail Feed',
    statusPath: env('LIVE_TRAIN_STATUS_PATH', 'AUTHORIZED_FEED_STATUS_PATH'),
    authMode: (env('LIVE_TRAIN_AUTH_MODE', 'AUTHORIZED_FEED_AUTH_MODE')) as any,
    rapidApiHost: env('LIVE_TRAIN_RAPIDAPI_HOST', 'AUTHORIZED_FEED_RAPIDAPI_HOST'),
    trainParam: env('LIVE_TRAIN_TRAIN_PARAM', 'AUTHORIZED_FEED_TRAIN_PARAM'),
    dateParam: env('LIVE_TRAIN_DATE_PARAM', 'AUTHORIZED_FEED_DATE_PARAM'),
    apiKeyParam: env('AUTHORIZED_FEED_API_KEY_PARAM', 'LIVE_TRAIN_API_KEY_PARAM'),
  });

  const promise = adapter
    .fetchObservation({ trainNumber, travelDate })
    .then((obs) => {
      if (ttlMs > 0) {
        observationCache.set(key, { obs, expiresAtMs: (opts?.nowMs ?? Date.now()) + ttlMs });
      }
      return obs;
    })
    .finally(() => {
      inFlightRequests.delete(key);
    });

  inFlightRequests.set(key, promise);
  return promise;
}
