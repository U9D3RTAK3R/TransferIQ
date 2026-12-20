import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { SFNClient, StartExecutionCommand } from '@aws-sdk/client-sfn';
import {
  evaluateConnection,
  type ConnectionEvaluation,
  type TrainObservation,
  type Trip,
} from '../domain/index.ts';

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const sfn = new SFNClient({});

export interface SqsEventBridgeEnvelope {
  Records: Array<{
    messageId: string;
    body: string;
  }>;
}

async function fetchLatestOfficialObservation(
  tableName: string,
  trainNumber: string,
  travelDate: string
): Promise<TrainObservation | null> {
  const res = await ddb.send(
    new QueryCommand({
      TableName: tableName,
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
  // Strictly exclude crowdsourced_experimental from official evaluation
  return items.find((i) => i.provenance.providerClass !== 'crowdsourced_experimental') ?? null;
}

async function findTripsForTrain(
  tripsTable: string,
  trainNumber: string,
  travelDate: string
): Promise<Trip[]> {
  const key = `${trainNumber}#${travelDate}`;
  const [leg1Res, leg2Res] = await Promise.all([
    ddb.send(
      new QueryCommand({
        TableName: tripsTable,
        IndexName: 'TrainDateIndex',
        KeyConditionExpression: 'leg1TrainKey = :key',
        ExpressionAttributeValues: { ':key': key },
      })
    ),
    ddb.send(
      new QueryCommand({
        TableName: tripsTable,
        IndexName: 'TrainDateIndexLeg2',
        KeyConditionExpression: 'leg2TrainKey = :key',
        ExpressionAttributeValues: { ':key': key },
      })
    ).catch(() => ({ Items: [] as any[] })),
  ]);
  const items = [...((leg1Res.Items ?? []) as Trip[]), ...((leg2Res.Items ?? []) as Trip[])];
  const seen = new Set<string>();
  return items.filter((t) => {
    if (seen.has(t.tripId)) return false;
    seen.add(t.tripId);
    return true;
  });
}

export async function processObservationUpdate(
  observation: TrainObservation
): Promise<ConnectionEvaluation[]> {
  const obsTable = process.env.OBSERVATIONS_TABLE_NAME;
  const tripsTable = process.env.TRIPS_TABLE_NAME;
  const stateMachineArn = process.env.FALLBACK_WORKFLOW_ARN;

  if (!obsTable || !tripsTable) {
    return [];
  }

  const trips = await findTripsForTrain(
    tripsTable,
    observation.trainNumber,
    observation.travelDate
  );

  const evaluations: ConnectionEvaluation[] = [];
  const nowMs = Date.now();

  for (const trip of trips) {
    const tripRecord = trip as Trip & { status?: string; expiresAtIso?: string };
    if (tripRecord.status && tripRecord.status !== 'ACTIVE') continue;
    if (tripRecord.expiresAtIso && Date.parse(tripRecord.expiresAtIso) <= nowMs) continue;

    let leg1Obs: TrainObservation | null = null;
    let leg2Obs: TrainObservation | null = null;
    if (observation.trainNumber === trip.leg1.trainNumber) {
      leg1Obs = observation;
      leg2Obs = await fetchLatestOfficialObservation(obsTable, trip.leg2.trainNumber, trip.travelDate);
    } else if (observation.trainNumber === trip.leg2.trainNumber) {
      leg1Obs = await fetchLatestOfficialObservation(obsTable, trip.leg1.trainNumber, trip.travelDate);
      leg2Obs = observation;
    } else {
      continue;
    }

    const evaluation = evaluateConnection(trip, leg1Obs, leg2Obs);
    evaluations.push(evaluation);

    await ddb.send(
      new UpdateCommand({
        TableName: tripsTable,
        Key: { pk: `TRIP#${trip.tripId}`, sk: 'META' },
        UpdateExpression:
          'SET latestEvaluation = :eval, updatedAt = :now',
        ExpressionAttributeValues: {
          ':eval': evaluation,
          ':now': evaluation.evaluatedAt,
        },
      })
    );

    if (
      stateMachineArn &&
      (evaluation.riskLevel === 'AT_RISK' ||
        evaluation.riskLevel === 'MISSED_LIKELY' ||
        evaluation.timetableOnlyMode)
    ) {
      await sfn.send(
        new StartExecutionCommand({
          stateMachineArn,
          input: JSON.stringify({
            trip: {
              ...trip,
              smsAlertsEnabled:
                (tripRecord as Trip & { smsAlertsEnabled?: boolean }).smsAlertsEnabled ?? false,
            },
            evaluation,
            fallbackOptions: [],
          }),
        })
      );
    }
  }

  return evaluations;
}

export async function sqsEvaluatorHandler(event: SqsEventBridgeEnvelope): Promise<{ evaluated: number }> {
  let evaluated = 0;
  for (const record of event.Records) {
    const parsed = JSON.parse(record.body) as { detail?: TrainObservation } | TrainObservation;
    const observation = 'detail' in parsed && parsed.detail ? parsed.detail : (parsed as TrainObservation);
    const results = await processObservationUpdate(observation);
    evaluated += results.length;
  }
  return { evaluated };
}

/**
 * Conflict-safe trip preference reconciliation: updates user preferences only when
 * incoming deviceSyncVersion >= stored version, and NEVER touches TrainObservations.
 */
export async function reconcileTripUpdate(
  tripsTable: string,
  tripId: string,
  incoming: { minTransferMinutes?: number; alertThresholdMinutes?: number; deviceSyncVersion: number }
): Promise<{ applied: boolean; reason?: string }> {
  const existing = await ddb.send(
    new GetCommand({
      TableName: tripsTable,
      Key: { pk: `TRIP#${tripId}`, sk: 'META' },
    })
  );

  const currentTrip = existing.Item as Trip | undefined;
  if (!currentTrip) {
    return { applied: false, reason: 'Trip not found' };
  }

  if (incoming.deviceSyncVersion < currentTrip.deviceSyncVersion) {
    return { applied: false, reason: 'Stale client sync version ignored' };
  }

  await ddb.send(
    new PutCommand({
      TableName: tripsTable,
      Item: {
        ...currentTrip,
        minTransferMinutes: incoming.minTransferMinutes ?? currentTrip.minTransferMinutes,
        alertThresholdMinutes: incoming.alertThresholdMinutes ?? currentTrip.alertThresholdMinutes,
        deviceSyncVersion: incoming.deviceSyncVersion + 1,
        updatedAt: new Date().toISOString(),
      },
    })
  );

  return { applied: true };
}
