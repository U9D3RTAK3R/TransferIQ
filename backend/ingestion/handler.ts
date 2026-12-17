import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb';
import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import type { TrainObservation } from '../domain/index.ts';
import { AuthorizedFeedAdapter } from './adapters/authorized-adapter.ts';
import { DemoFeedAdapter } from './adapters/demo-adapter.ts';
import type { FeedQuery, TrainStatusAdapter } from './adapters/adapter.ts';

const ddbClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const ebClient = new EventBridgeClient({});

function selectAdapter(): TrainStatusAdapter {
  const mode = process.env.TRAIN_FEED_PROVIDER ?? 'demo';
  if (mode === 'authorized_ntes') {
    return new AuthorizedFeedAdapter({
      baseUrl: process.env.AUTHORIZED_FEED_BASE_URL,
      apiKey: process.env.AUTHORIZED_FEED_API_KEY,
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
  const queries = event.queries ?? [
    { trainNumber: '12004', travelDate: new Date().toISOString().slice(0, 10) },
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
