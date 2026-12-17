import type { TrainObservation } from '../../domain/index.ts';
import type { FeedQuery, TrainStatusAdapter } from './adapter.ts';

export interface AuthorizedFeedConfig {
  baseUrl?: string;
  apiKey?: string;
  providerName?: string;
  timeoutMs?: number;
}

/**
 * Provider-adapter boundary for an authorized NTES or permitted commercial rail API.
 * Intentionally refuses to scrape public HTML portals; returns `unavailable` cleanly
 * when credentials or machine-readable endpoint are not configured.
 */
export class AuthorizedFeedAdapter implements TrainStatusAdapter {
  readonly adapterName: string;
  private readonly baseUrl?: string;
  private readonly apiKey?: string;
  private readonly timeoutMs: number;

  constructor(config: AuthorizedFeedConfig = {}) {
    this.adapterName = config.providerName ?? 'authorized_ntes_adapter';
    this.baseUrl = config.baseUrl;
    this.apiKey = config.apiKey;
    this.timeoutMs = config.timeoutMs ?? 5000;
  }

  async fetchObservation(query: FeedQuery): Promise<TrainObservation> {
    const retrievalTime = new Date().toISOString();

    if (!this.baseUrl || !this.apiKey) {
      return {
        trainNumber: query.trainNumber,
        travelDate: query.travelDate,
        delayMinutes: 0,
        provenance: {
          provider: this.adapterName,
          providerClass: 'official_feed',
          observationTime: null,
          retrievalTime,
          dataState: 'unavailable',
          confidenceScore: 0,
          note: 'Authorized live feed endpoint/API key not configured; falling back to timetable-only mode.',
        },
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const url = new URL('/v1/trains/status', this.baseUrl);
      url.searchParams.set('trainNumber', query.trainNumber);
      url.searchParams.set('travelDate', query.travelDate);

      const response = await fetch(url.toString(), {
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          Accept: 'application/json',
        },
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new Error(`Upstream status ${response.status}`);
      }

      const payload = (await response.json()) as {
        delayMinutes?: number;
        observationTime?: string;
        currentStationCode?: string;
      };

      return {
        trainNumber: query.trainNumber,
        travelDate: query.travelDate,
        currentStationCode: payload.currentStationCode,
        delayMinutes: payload.delayMinutes ?? 0,
        provenance: {
          provider: this.adapterName,
          providerClass: 'official_feed',
          observationTime: payload.observationTime ?? retrievalTime,
          retrievalTime,
          dataState: 'live/verified',
          confidenceScore: 0.95,
        },
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown upstream error';
      return {
        trainNumber: query.trainNumber,
        travelDate: query.travelDate,
        delayMinutes: 0,
        provenance: {
          provider: this.adapterName,
          providerClass: 'official_feed',
          observationTime: null,
          retrievalTime,
          dataState: 'unavailable',
          confidenceScore: 0,
          note: `Authorized feed request failed (${message}); operating in timetable-only mode.`,
        },
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
