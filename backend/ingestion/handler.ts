import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import type { TrainObservation } from '../domain/index.ts';
import { AuthorizedFeedAdapter } from './adapters/authorized-adapter.ts';
import { DemoFeedAdapter } from './adapters/demo-adapter.ts';
import type { FeedQuery, TrainStatusAdapter } from './adapters/adapter.ts';
import type { ThirdPartyAuthMode } from './adapters/payload-normalizer.ts';

const ddbClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const ebClient = new EventBridgeClient({});

const VALID_AUTH_MODES = new Set<ThirdPartyAuthMode>([
  'bearer',
  'x-api-key',
  'x-rapidapi-key',
  'query',
  'none',
]);

function envFirst(...names: string[]): string | undefined {
  for (const name of names) {
    const value = process.env[name];
    if (value && value.trim()) return value.trim();
  }
  return undefined;
}

export function selectAdapter(): TrainStatusAdapter {
  const mode = envFirst('TRAIN_FEED_PROVIDER') ?? 'demo';
  const baseUrl = envFirst('LIVE_TRAIN_API_URL', 'AUTHORIZED_FEED_BASE_URL');
  const isLiveMode =
    mode === 'live' ||
    mode === 'authorized_ntes' ||
    mode === 'third_party' ||
    (mode !== 'demo' && Boolean(baseUrl));

  if (isLiveMode) {
    const rawAuthMode = (
      envFirst('LIVE_TRAIN_AUTH_MODE', 'AUTHORIZED_FEED_AUTH_MODE') ?? 'bearer'
    ) as ThirdPartyAuthMode;
    return new AuthorizedFeedAdapter({
      baseUrl,
      apiKey: envFirst('LIVE_TRAIN_API_KEY', 'AUTHORIZED_FEED_API_KEY'),
      providerName:
        envFirst('LIVE_TRAIN_PROVIDER_NAME', 'AUTHORIZED_FEED_PROVIDER_NAME') ??
        'authorized_ntes_adapter',
      statusPath:
        envFirst('LIVE_TRAIN_STATUS_PATH', 'AUTHORIZED_FEED_STATUS_PATH') ??
        '/v1/trains/status',
      authMode: VALID_AUTH_MODES.has(rawAuthMode) ? rawAuthMode : 'bearer',
      rapidApiHost: envFirst('LIVE_TRAIN_RAPIDAPI_HOST', 'AUTHORIZED_FEED_RAPIDAPI_HOST'),
      trainParam: envFirst('LIVE_TRAIN_TRAIN_PARAM', 'AUTHORIZED_FEED_TRAIN_PARAM'),
      dateParam: envFirst('LIVE_TRAIN_DATE_PARAM', 'AUTHORIZED_FEED_DATE_PARAM'),
      apiKeyParam: envFirst('AUTHORIZED_FEED_API_KEY_PARAM', 'LIVE_TRAIN_API_KEY_PARAM'),
    });
  }
  return new DemoFeedAdapter();
}

export async function persistAndPublishObservation(observation: TrainObservation): Promise<void> {
  const tableName = process.env.OBSERVATIONS_TABLE_NAME;
  const eventBusName = process.env.EVENT_BUS_NAME;
  const ttlEpoch = Math.floor(Date.now() / 1000) + 48 * 3600;

  if (tableName) {
    await ddbClient.send(
      new PutCommand({
        TableName: tableName,
        Item: {
          pk: `TRAIN#${observation.trainNumber}#DATE#${observation.travelDate}`,
          sk: `SOURCE#${observation.provenance.providerClass}#TS#${observation.provenance.retrievalTime}`,
          ...observation,
          ttlEpochSeconds: ttlEpoch,
        },
      })
    );
  }

  if (eventBusName) {
    await ebClient.send(
      new PutEventsCommand({
        Entries: [
          {
            EventBusName: eventBusName,
            Source: 'transferiq.ingestion',
            DetailType: 'TrainStatusUpdated',
            Detail: JSON.stringify(observation),
          },
        ],
      })
    );
  }
}

function istDateFromIso(iso: string | undefined, fallbackDate: string): string {
  if (!iso) return fallbackDate;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return fallbackDate;
  const ist = new Date(ms + 330 * 60_000);
  const y = ist.getUTCFullYear();
  const m = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const d = String(ist.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export interface ActiveTripLike {
  status?: string;
  expiresAtIso?: string;
  travelDate?: string;
  leg1?: { trainNumber?: string; scheduledDepartureIso?: string };
  leg2?: { trainNumber?: string; scheduledDepartureIso?: string };
}

/**
 * Builds deduped feed queries for active, non-expired trips. Pure helper so
 * ingestion query derivation is unit-testable without DynamoDB.
 */
export function buildIngestionQueriesFromTrips(
  trips: ActiveTripLike[],
  nowMs: number = Date.now(),
  maxQueries = 50
): FeedQuery[] {
  const queries: FeedQuery[] = [];
  const seen = new Set<string>();
  for (const trip of trips) {
    if (trip.status && trip.status !== 'ACTIVE') continue;
    if (trip.expiresAtIso && Date.parse(trip.expiresAtIso) <= nowMs) continue;
    const travelDate = typeof trip.travelDate === 'string' ? trip.travelDate : '';
    const legs = [trip.leg1, trip.leg2];
    for (const leg of legs) {
      const trainNumber = typeof leg?.trainNumber === 'string' ? leg.trainNumber.trim() : '';
      if (!trainNumber) continue;
      const date = istDateFromIso(leg?.scheduledDepartureIso, travelDate);
      if (!date) continue;
      const key = `${trainNumber}#${date}`;
      if (seen.has(key)) continue;
      seen.add(key);
      queries.push({ trainNumber, travelDate: date });
      if (queries.length >= maxQueries) return queries;
    }
  }
  return queries;
}

async function listActiveTripQueries(nowMs: number): Promise<FeedQuery[]> {
  const tableName = process.env.TRIPS_TABLE_NAME;
  if (!tableName) return [];
  const nowIso = new Date(nowMs).toISOString();
  const res = await ddbClient.send(
    new ScanCommand({
      TableName: tableName,
      FilterExpression:
        '(attribute_not_exists(#status) OR #status = :active) AND (attribute_not_exists(expiresAtIso) OR expiresAtIso > :now)',
      ExpressionAttributeNames: { '#status': 'status' },
      ExpressionAttributeValues: { ':active': 'ACTIVE', ':now': nowIso },
    })
  );
  return buildIngestionQueriesFromTrips((res.Items ?? []) as ActiveTripLike[], nowMs);
}

export interface IngestionPollEvent {
  queries?: FeedQuery[];
}

export async function handler(
  event: IngestionPollEvent = {}
): Promise<{ processed: number; observations: TrainObservation[] }> {
  const adapter = selectAdapter();
  const nowMs = Date.now();
  const mode = envFirst('TRAIN_FEED_PROVIDER') ?? 'demo';

  let queries = event?.queries;
  if (!queries || queries.length === 0) {
    try {
      queries = await listActiveTripQueries(nowMs);
    } catch (error) {
      console.error(
        '[transferiq-ingestion] failed to scan active trips:',
        error instanceof Error ? error.message : error
      );
      queries = [];
    }
    if (queries.length === 0 && mode === 'demo') {
      const istToday = new Date(nowMs + 330 * 60_000).toISOString().slice(0, 10);
      queries = [{ trainNumber: '12004', travelDate: istToday }];
    }
  }

  const observations: TrainObservation[] = [];
  for (const query of queries) {
    const observation = await adapter.fetchObservation(query);
    await persistAndPublishObservation(observation);
    observations.push(observation);
  }

  return {
    processed: observations.length,
    observations,
  };
}
