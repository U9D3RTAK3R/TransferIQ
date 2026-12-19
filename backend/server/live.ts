import { AuthorizedFeedAdapter } from '../ingestion/adapters/authorized-adapter.ts';
import type { TrainObservation } from '../domain/index.ts';

export async function fetchLiveObservation(trainNumber: string, travelDate: string): Promise<TrainObservation | null> {
  // Local-dev friendly: skip network call when no live feed is configured.
  if (!process.env.LIVE_TRAIN_API_URL) return null;
  const adapter = new AuthorizedFeedAdapter({
    baseUrl: process.env.LIVE_TRAIN_API_URL,
    apiKey: process.env.LIVE_TRAIN_API_KEY,
    providerName: process.env.LIVE_TRAIN_PROVIDER_NAME || 'Live Rail Feed',
    statusPath: process.env.LIVE_TRAIN_STATUS_PATH,
    authMode: (process.env.LIVE_TRAIN_AUTH_MODE as any) || undefined,
    rapidApiHost: process.env.LIVE_TRAIN_RAPIDAPI_HOST,
    trainParam: process.env.LIVE_TRAIN_TRAIN_PARAM,
    dateParam: process.env.LIVE_TRAIN_DATE_PARAM,
  });
  return adapter.fetchObservation({ trainNumber, travelDate });
}
