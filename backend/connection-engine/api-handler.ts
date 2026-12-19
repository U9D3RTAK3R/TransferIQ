import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import {
  assessObservationFreshness,
  evaluateConnection,
  type OfflineJourneyPack,
  type StationMetadata,
  type TrainObservation,
  type TrainSchedule,
  type Trip,
} from '../domain/index.ts';
import { persistAndPublishObservation, selectAdapter } from '../ingestion/handler.ts';
import { findFallbackServices } from './fallback-search.ts';
import { reconcileTripUpdate } from './evaluator-handler.ts';

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));

export interface ApiGatewayHttpEvent {
  routeKey: string;
  pathParameters?: Record<string, string>;
  queryStringParameters?: Record<string, string>;
  body?: string;
}

export interface ApiGatewayHttpResponse {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
}

const jsonHeaders = {
  'Content-Type': 'application/json',
  'Access-Control-Allow-Origin': '*',
};

function respond(statusCode: number, payload: unknown): ApiGatewayHttpResponse {
  return {
    statusCode,
    headers: jsonHeaders,
    body: JSON.stringify(payload),
  };
}

async function fetchLatestOfficialObservation(
  obsTable: string,
  trainNumber: string,
  travelDate: string
): Promise<TrainObservation | null> {
  if (!obsTable) return null;
  const res = await ddb.send(
    new QueryCommand({
      TableName: obsTable,
      KeyConditionExpression: 'pk = :pk AND begins_with(sk, :prefix)',
      ExpressionAttributeValues: {
        ':pk': `TRAIN#${trainNumber}#DATE#${travelDate}`,
        ':prefix': 'SOURCE#',
      },
      ScanIndexForward: false,
      Limit: 5,
    })
  );

  const items = (res.Items ?? []) as TrainObservation[];
  return items.find((i) => i.provenance.providerClass !== 'crowdsourced_experimental') ?? null;
}

export async function apiHandler(event: ApiGatewayHttpEvent): Promise<ApiGatewayHttpResponse> {
  const tripsTable = process.env.TRIPS_TABLE_NAME ?? '';
  const obsTable = process.env.OBSERVATIONS_TABLE_NAME ?? '';

  if (event.routeKey === 'GET /trains/status') {
    const trainNumber = event.queryStringParameters?.trainNumber?.trim();
    const travelDate = event.queryStringParameters?.travelDate?.trim();
    if (!trainNumber || !travelDate) {
      return respond(400, { error: 'Missing trainNumber or travelDate query parameter' });
    }

    const nowIso = new Date().toISOString();
    const cached = await fetchLatestOfficialObservation(obsTable, trainNumber, travelDate);
    if (cached) {
      const freshness = assessObservationFreshness(cached, nowIso);
      if (freshness.effectiveState === 'live/verified') {
        return respond(200, cached);
      }
    }

    const liveObservation = await selectAdapter().fetchObservation({ trainNumber, travelDate });
    if (liveObservation.provenance.dataState !== 'unavailable') {
      await persistAndPublishObservation(liveObservation);
      return respond(200, liveObservation);
    }

    return respond(200, cached ?? liveObservation);
  }

  if (event.routeKey === 'POST /trips') {
    const trip = JSON.parse(event.body ?? '{}') as Trip;
    if (!trip.tripId || !trip.leg1?.trainNumber || !trip.leg2?.trainNumber) {
      return respond(400, { error: 'Invalid trip payload' });
    }

    await ddb.send(
      new PutCommand({
        TableName: tripsTable,
        Item: {
          pk: `TRIP#${trip.tripId}`,
          sk: 'META',
          leg1TrainKey: `${trip.leg1.trainNumber}#${trip.travelDate}`,
          leg2TrainKey: `${trip.leg2.trainNumber}#${trip.travelDate}`,
          ...trip,
        },
      })
    );

    return respond(201, { tripId: trip.tripId, stored: true });
  }

  if (event.routeKey === 'GET /trips/{tripId}/pack') {
    const tripId = event.pathParameters?.tripId;
    if (!tripId) return respond(400, { error: 'Missing tripId' });

    const tripRes = await ddb.send(
      new GetCommand({
        TableName: tripsTable,
        Key: { pk: `TRIP#${tripId}`, sk: 'META' },
      })
    );

    if (!tripRes.Item) return respond(404, { error: 'Trip not found' });
    const trip = tripRes.Item as Trip;

    const [leg1Obs, leg2Obs] = await Promise.all([
      fetchLatestOfficialObservation(obsTable, trip.leg1.trainNumber, trip.travelDate),
      fetchLatestOfficialObservation(obsTable, trip.leg2.trainNumber, trip.travelDate),
    ]);
    const evaluation = evaluateConnection(trip, leg1Obs, leg2Obs);

    const fallbackStation: StationMetadata = {
      code: trip.interchange,
      name: trip.interchange,
      platforms: 8,
      defaultMinTransferMinutes: trip.minTransferMinutes,
      transferTimeSource: trip.transferTimeSource,
      accessibilityBufferMinutes: 8,
      boardingCutoffMinutes: trip.boardingCutoffMinutes,
    };

    const schedules: TrainSchedule[] = [];
    const fallbackOptions = findFallbackServices({
      interchangeStation: trip.interchange,
      destinationStation: trip.destination,
      travelDate: trip.travelDate,
      earliestDepartureIso: evaluation.predictedLeg1Arrival.latestIso,
      excludeTrainNumber: trip.leg2.trainNumber,
      schedules,
    });

    const pack: OfflineJourneyPack = {
      packVersion: '1.0.0',
      generatedAt: new Date().toISOString(),
      trip,
      interchangeStation: fallbackStation,
      latestEvaluation: evaluation,
      fallbackOptions,
      timetableVersion: 'demo-2026.12.1',
    };

    return respond(200, pack);
  }

  if (event.routeKey === 'PATCH /trips/{tripId}') {
    const tripId = event.pathParameters?.tripId;
    if (!tripId) return respond(400, { error: 'Missing tripId' });

    const body = JSON.parse(event.body ?? '{}') as {
      minTransferMinutes?: number;
      alertThresholdMinutes?: number;
      deviceSyncVersion: number;
    };

    const result = await reconcileTripUpdate(tripsTable, tripId, body);
    return respond(result.applied ? 200 : 409, result);
  }

  return respond(404, { error: `Unsupported route: ${event.routeKey}` });
}
