import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb';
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

export function selectAdapter(): TrainStatusAdapter {
  const mode = (process.env.TRAIN_FEED_PROVIDER ?? 'demo').trim();
  const baseUrl = process.env.LIVE_TRAIN_API_URL ?? process.env.AUTHORIZED_FEED_BASE_URL;
  const isLiveMode =
    mode === 'live' ||
    mode === 'authorized_ntes' ||
    mode === 'third_party' ||
    (mode !== 'demo' && Boolean(baseUrl));

  if (isLiveMode) {
    const rawAuthMode = (
      process.env.LIVE_TRAIN_AUTH_MODE ??
      process.env.AUTHORIZED_FEED_AUTH_MODE ??
      'bearer'
    ) as ThirdPartyAuthMode;
    return new AuthorizedFeedAdapter({
      baseUrl,
      apiKey: process.env.LIVE_TRAIN_API_KEY ?? process.env.AUTHORIZED_FEED_API_KEY,
      providerName:
        process.env.LIVE_TRAIN_PROVIDER_NAME ??
        process.env.AUTHORIZED_FEED_PROVIDER_NAME ??
        'authorized_ntes_adapter',
      statusPath:
        process.env.LIVE_TRAIN_STATUS_PATH ??
        process.env.AUTHORIZED_FEED_STATUS_PATH ??
        '/v1/trains/status',
      authMode: VALID_AUTH_MODES.has(rawAuthMode) ? rawAuthMode : 'bearer',
      rapidApiHost:
        process.env.LIVE_TRAIN_RAPIDAPI_HOST ?? process.env.AUTHORIZED_FEED_RAPIDAPI_HOST,
      trainParam:
        process.env.LIVE_TRAIN_TRAIN_PARAM ?? process.env.AUTHORIZED_FEED_TRAIN_PARAM,
      dateParam:
        process.env.LIVE_TRAIN_DATE_PARAM ?? process.env.AUTHORIZED_FEED_DATE_PARAM,
      apiKeyParam: process.env.AUTHORIZED_FEED_API_KEY_PARAM,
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

export interface IngestionPollEvent {
  queries?: FeedQuery[];
}

export async function handler(event: IngestionPollEvent): Promise<{ processed: number; observations: TrainObservation[] }> {
  const adapter = selectAdapter();
  const istToday = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  const queries = event.queries ?? [
    { trainNumber: '12004', travelDate: istToday },
  ];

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
