import { AuthorizedFeedAdapter } from '../ingestion/adapters/authorized-adapter.ts';
import type { TrainObservation } from '../domain/index.ts';

function env(name: string): string | undefined {
  const v = process.env[name];
  return v && v.trim() ? v.trim() : undefined;
}

/**
 * Fetch live observation using configured provider.
 * Supports LIVE_TRAIN_* and legacy AUTHORIZED_FEED_* env names.
 * Returns null when no live provider is configured (local dev / timetable-only mode).
 */
export async function fetchLiveObservation(trainNumber: string, travelDate: string): Promise<TrainObservation | null> {
  const baseUrl = env('LIVE_TRAIN_API_URL') ?? env('AUTHORIZED_FEED_BASE_URL');
  if (!baseUrl) return null;

  const mode = env('TRAIN_FEED_PROVIDER');
  if (mode === 'demo') return null;

  const adapter = new AuthorizedFeedAdapter({
    baseUrl,
    apiKey: env('LIVE_TRAIN_API_KEY') ?? env('AUTHORIZED_FEED_API_KEY'),
    providerName: env('LIVE_TRAIN_PROVIDER_NAME') ?? env('AUTHORIZED_FEED_PROVIDER_NAME') ?? 'Live Rail Feed',
    statusPath: env('LIVE_TRAIN_STATUS_PATH') ?? env('AUTHORIZED_FEED_STATUS_PATH'),
    authMode: (env('LIVE_TRAIN_AUTH_MODE') ?? env('AUTHORIZED_FEED_AUTH_MODE')) as any,
    rapidApiHost: env('LIVE_TRAIN_RAPIDAPI_HOST') ?? env('AUTHORIZED_FEED_RAPIDAPI_HOST'),
    trainParam: env('LIVE_TRAIN_TRAIN_PARAM') ?? env('AUTHORIZED_FEED_TRAIN_PARAM'),
    dateParam: env('LIVE_TRAIN_DATE_PARAM') ?? env('AUTHORIZED_FEED_DATE_PARAM'),
    apiKeyParam: env('AUTHORIZED_FEED_API_KEY_PARAM'),
  });

  const obs = await adapter.fetchObservation({ trainNumber, travelDate });
  // If provider is configured but returned unavailable, still store it so evaluator can mark state explicitly.
  return obs;
}
