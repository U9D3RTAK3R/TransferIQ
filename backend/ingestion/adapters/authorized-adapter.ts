import type { TrainObservation } from '../../domain/index.ts';
import type { FeedQuery, TrainStatusAdapter } from './adapter.ts';
import {
  buildThirdPartyRequest,
  normalizeThirdPartyResponse,
  type ThirdPartyAuthMode,
} from './payload-normalizer.ts';

export interface AuthorizedFeedConfig {
  baseUrl?: string;
  apiKey?: string;
  providerName?: string;
  timeoutMs?: number;
  statusPath?: string;
  authMode?: ThirdPartyAuthMode;
  rapidApiHost?: string;
  trainParam?: string;
  dateParam?: string;
  apiKeyParam?: string;
  fetchImpl?: typeof fetch;
}

/**
 * Provider-adapter boundary for an authorized NTES or permitted 3rd-party commercial rail API.
 * Intentionally refuses to scrape public HTML portals; returns `unavailable` cleanly
 * when credentials or machine-readable endpoint are not configured.
 */
export class AuthorizedFeedAdapter implements TrainStatusAdapter {
  readonly adapterName: string;
  private readonly baseUrl?: string;
  private readonly apiKey?: string;
  private readonly timeoutMs: number;
  private readonly statusPath: string;
  private readonly authMode: ThirdPartyAuthMode;
  private readonly rapidApiHost?: string;
  private readonly trainParam?: string;
  private readonly dateParam?: string;
  private readonly apiKeyParam?: string;
  private readonly fetchImpl: typeof fetch;

  constructor(config: AuthorizedFeedConfig = {}) {
    this.adapterName = config.providerName ?? 'authorized_ntes_adapter';
    this.baseUrl = config.baseUrl;
    this.apiKey = config.apiKey;
    this.timeoutMs = config.timeoutMs ?? 5000;
    this.statusPath = config.statusPath ?? '/v1/trains/status';
    this.authMode = config.authMode ?? 'bearer';
    this.rapidApiHost = config.rapidApiHost;
    this.trainParam = config.trainParam;
    this.dateParam = config.dateParam;
    this.apiKeyParam = config.apiKeyParam;
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  async fetchObservation(query: FeedQuery): Promise<TrainObservation> {
    const retrievalTime = new Date().toISOString();
    const requiresApiKey = this.authMode !== 'none';

    if (!this.baseUrl || (requiresApiKey && !this.apiKey)) {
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
      const request = buildThirdPartyRequest(
        {
          endpointUrl: this.baseUrl,
          apiKey: this.apiKey,
          authMode: this.authMode,
          rapidApiHost: this.rapidApiHost,
          statusPath: this.statusPath,
          trainParam: this.trainParam,
          dateParam: this.dateParam,
          apiKeyParam: this.apiKeyParam,
        },
        query
      );

      const response = await this.fetchImpl(request.url, {
        headers: request.headers,
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new Error(`Upstream status ${response.status}`);
      }

      const payload: unknown = await response.json();
      return normalizeThirdPartyResponse(payload, {
        trainNumber: query.trainNumber,
        travelDate: query.travelDate,
        providerName: this.adapterName,
        retrievalTime,
        providerClass: 'official_feed',
      });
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
