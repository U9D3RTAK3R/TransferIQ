import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import {
  evaluateConnection,
  type OfflineJourneyPack,
  type StationMetadata,
  type TrainObservation,
  type TrainSchedule,
  type Trip,
} from '../domain/index.ts';
import { findFallbackServices } from './fallback-search.ts';
import { reconcileTripUpdate } from './evaluator-handler.ts';

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));

export interface ApiGatewayHttpEvent {
  routeKey: string;
  pathParameters?: Record<string, string>;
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

export async function apiHandler(event: ApiGatewayHttpEvent): Promise<ApiGatewayHttpResponse> {
  const tripsTable = process.env.TRIPS_TABLE_NAME ?? '';
  const obsTable = process.env.OBSERVATIONS_TABLE_NAME ?? '';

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

    const obsRes = await ddb.send(
      new QueryCommand({
        TableName: obsTable,
        KeyConditionExpression: 'pk = :pk',
        ExpressionAttributeValues: {
          ':pk': `TRAIN#${trip.leg1.trainNumber}#DATE#${trip.travelDate}`,
        },
        ScanIndexForward: false,
        Limit: 1,
      })
    );

    const leg1Obs = (obsRes.Items?.[0] as TrainObservation | undefined) ?? null;
    const evaluation = evaluateConnection(trip, leg1Obs, null);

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
