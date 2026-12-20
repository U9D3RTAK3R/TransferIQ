import type { Provenance, TrainObservation } from '../../domain/index.ts';
import type { FeedQuery } from './adapter.ts';

export type ThirdPartyAuthMode = 'bearer' | 'x-api-key' | 'x-rapidapi-key' | 'query' | 'none';

export interface ThirdPartyRequestConfig {
  endpointUrl: string;
  apiKey?: string;
  authMode?: ThirdPartyAuthMode;
  rapidApiHost?: string;
  statusPath?: string;
  trainParam?: string;
  dateParam?: string;
  apiKeyParam?: string;
}

export interface NormalizedThirdPartyContext {
  trainNumber: string;
  travelDate: string;
  providerName: string;
  retrievalTime?: string;
  providerClass?: Provenance['providerClass'];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function parseDelayMinutes(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Math.round(raw);
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim().toLowerCase();
    if (trimmed === 'on time' || trimmed === 'right time' || trimmed === 'ontime') {
      return 0;
    }
    const match = trimmed.match(/(-?\d+)/);
    if (match) {
      const parsed = Number.parseInt(match[1], 10);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return null;
}

function parseValidIsoTimestamp(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  const trimmed = raw.trim();
  // Interpret Indian Railways timestamps without explicit timezone (e.g., "24 Oct 2026 12:58") as IST (+05:30)
  const hasTimezone = /(?:Z|[+-]\d{2}:?\d{2}|GMT|UTC)$/i.test(trimmed);
  const candidate = hasTimezone ? trimmed : `${trimmed} +05:30`;
  const ms = Date.parse(candidate);
  if (Number.isFinite(ms)) return new Date(ms).toISOString();
  const fallbackMs = Date.parse(trimmed);
  return Number.isFinite(fallbackMs) ? new Date(fallbackMs).toISOString() : null;
}

function pickFirstString(record: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim() !== '') {
      return value.trim();
    }
  }
  return undefined;
}

/**
 * Build a URL and headers for a 3rd-party live train status API.
 * Supports `{trainNumber}` / `{travelDate}` path templates as well as standard query parameters.
 */
export function buildThirdPartyRequest(
  config: ThirdPartyRequestConfig,
  query: FeedQuery
): { url: string; headers: Record<string, string> } {
  const rawEndpoint = config.endpointUrl.trim();
  const rawStatusPath = config.statusPath?.trim() ?? '';
  const combinedTemplate = `${rawEndpoint} ${rawStatusPath}`;
  const hasTrainPlaceholder = combinedTemplate.includes('{trainNumber}');
  const hasDatePlaceholder = combinedTemplate.includes('{travelDate}');

  const substitute = (input: string) =>
    input
      .replaceAll('{trainNumber}', encodeURIComponent(query.trainNumber))
      .replaceAll('{travelDate}', encodeURIComponent(query.travelDate));

  const resolvedEndpoint = substitute(rawEndpoint);
  const resolvedStatusPath = rawStatusPath ? substitute(rawStatusPath) : '';
  const isAbsoluteUrl = /^https?:\/\//i.test(resolvedEndpoint);
  const fallbackOrigin =
    typeof globalThis !== 'undefined' && 'location' in globalThis && (globalThis as { location?: { origin?: string } }).location?.origin
      ? (globalThis as { location: { origin: string } }).location.origin
      : 'http://localhost:5173';

  const url =
    resolvedStatusPath && !rawEndpoint.includes('{trainNumber}')
      ? new URL(resolvedStatusPath, isAbsoluteUrl ? resolvedEndpoint : new URL(resolvedEndpoint, fallbackOrigin))
      : isAbsoluteUrl
        ? new URL(resolvedEndpoint)
        : new URL(resolvedEndpoint, fallbackOrigin);

  if (!hasTrainPlaceholder) {
    const trainParam = config.trainParam?.trim() || 'trainNumber';
    if (!url.searchParams.has(trainParam)) {
      url.searchParams.set(trainParam, query.trainNumber);
    }
  }

  if (!hasDatePlaceholder) {
    const dateParam = config.dateParam?.trim() || 'travelDate';
    if (!url.searchParams.has(dateParam)) {
      url.searchParams.set(dateParam, query.travelDate);
    }
  }

  const headers: Record<string, string> = {
    Accept: 'application/json',
  };

  const apiKey = config.apiKey?.trim();
  const authMode = config.authMode ?? 'bearer';

  if (apiKey && authMode !== 'none') {
    if (authMode === 'bearer') {
      headers.Authorization = `Bearer ${apiKey}`;
    } else if (authMode === 'x-api-key') {
      headers['x-api-key'] = apiKey;
    } else if (authMode === 'x-rapidapi-key') {
      headers['x-rapidapi-key'] = apiKey;
      if (config.rapidApiHost?.trim()) {
        headers['x-rapidapi-host'] = config.rapidApiHost.trim();
      }
    } else if (authMode === 'query') {
      const apiKeyParam = config.apiKeyParam?.trim() || 'apikey';
      url.searchParams.set(apiKeyParam, apiKey);
    }
  }

  return {
    url: url.toString(),
    headers,
  };
}

/**
 * Normalize common Indian Railways / 3rd-party JSON payloads into TransferIQ's canonical TrainObservation.
 * Unwraps nested `data` / `body` / `result` envelopes and degrades explicitly on error responses.
 */
export function normalizeThirdPartyResponse(
  rawPayload: unknown,
  context: NormalizedThirdPartyContext
): TrainObservation {
  const retrievalTime = context.retrievalTime ?? new Date().toISOString();
  const providerClass = context.providerClass ?? 'official_feed';

  const root = asRecord(rawPayload);
  if (!root) {
    return {
      trainNumber: context.trainNumber,
      travelDate: context.travelDate,
      delayMinutes: 0,
      provenance: {
        provider: context.providerName,
        providerClass,
        observationTime: null,
        retrievalTime,
        dataState: 'unavailable',
        confidenceScore: 0,
        note: 'Third-party API returned an unreadable non-object payload.',
      },
    };
  }

  const nested = asRecord(root.data) ?? asRecord(root.body) ?? asRecord(root.result) ?? root;
  const errorMessage =
    pickFirstString(root, ['error', 'message', 'errorMessage']) ??
    pickFirstString(nested, ['error', 'errorMessage']);

  const explicitFailure =
    root.success === false ||
    root.status === false ||
    nested.success === false ||
    nested.dataState === 'unavailable';

  if (explicitFailure || (errorMessage && parseDelayMinutes(nested.delayMinutes ?? nested.delay ?? nested.delay_minutes) === null)) {
    return {
      trainNumber: context.trainNumber,
      travelDate: context.travelDate,
      delayMinutes: 0,
      provenance: {
        provider: context.providerName,
        providerClass,
        observationTime: null,
        retrievalTime,
        dataState: 'unavailable',
        confidenceScore: 0,
        note: errorMessage
          ? `Third-party API reported error: ${errorMessage}`
          : 'Third-party API marked train status unavailable.',
      },
    };
  }

  const delayCandidates = [
    nested.currentDelayMin,
    nested.delayMinutes,
    nested.delay_minutes,
    nested.delayInMinutes,
    nested.delayMin,
    nested.lateMinutes,
    nested.late_mins,
    nested.delay,
    nested.currentDelayStr,
    root.currentDelayMin,
    root.delayMinutes,
    root.delay_minutes,
    root.delay,
  ];
  let delayMinutes = 0;
  for (const candidate of delayCandidates) {
    const parsed = parseDelayMinutes(candidate);
    if (parsed !== null) {
      delayMinutes = parsed;
      break;
    }
  }

  const observationTime =
    parseValidIsoTimestamp(nested.observationTime) ??
    parseValidIsoTimestamp(nested.observation_time) ??
    parseValidIsoTimestamp(nested.updatedAt) ??
    parseValidIsoTimestamp(nested.updated_at) ??
    parseValidIsoTimestamp(nested.lastUpdated) ??
    parseValidIsoTimestamp(nested.status_as_of) ??
    parseValidIsoTimestamp(root.observationTime) ??
    parseValidIsoTimestamp(root.timestamp) ??
    retrievalTime;

  const currentStationCode =
    pickFirstString(nested, [
      'currentStationCode',
      'current_station_code',
      'currentStation',
      'current_station',
      'stationCode',
      'currentLocation',
      'current_location',
      'current_station_name',
    ]) ?? pickFirstString(root, ['currentStationCode', 'current_station_code', 'currentLocation']);

  const locationStatus = pickFirstString(nested, ['locationStatus', 'location_status']);
  const delayStr = pickFirstString(nested, ['currentDelayStr']);
  const descriptiveStatus =
    locationStatus && currentStationCode
      ? `${locationStatus} ${currentStationCode}${delayStr ? ` (${delayStr})` : ''}`
      : undefined;

  const rawConfidence = Number(nested.confidenceScore ?? root.confidenceScore);
  const confidenceScore = Number.isFinite(rawConfidence)
    ? Math.max(0, Math.min(1, rawConfidence))
    : 0.95;

  const rawDistance = Number(nested.totalDistanceKm ?? root.totalDistanceKm);
  const totalDistanceKm =
    Number.isFinite(rawDistance) && rawDistance > 0 ? rawDistance : undefined;
  const rawStops = Array.isArray(nested.stops)
    ? nested.stops
    : Array.isArray(root.stops)
      ? root.stops
      : undefined;

  return {
    trainNumber:
      pickFirstString(nested, ['trainNumber', 'train_number']) ?? context.trainNumber,
    travelDate:
      pickFirstString(nested, ['travelDate', 'travel_date', 'startDate']) ?? context.travelDate,
    currentStationCode,
    ...(currentStationCode ? { currentLocation: currentStationCode } : {}),
    ...(locationStatus ? { locationStatus } : {}),
    ...(totalDistanceKm !== undefined ? { totalDistanceKm } : {}),
    ...(rawStops ? { stops: rawStops } : {}),
    delayMinutes,
    provenance: {
      provider: context.providerName,
      providerClass,
      observationTime,
      retrievalTime,
      dataState: 'live/verified',
      confidenceScore,
      note:
        pickFirstString(nested, ['statusMessage', 'note']) ??
        descriptiveStatus ??
        `Live status from ${context.providerName}`,
    },
  };
}
