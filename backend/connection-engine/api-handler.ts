import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import {
  assessObservationFreshness,
  buildGaugeViewModel,
  computeTripExpiry,
  evaluateConnection,
  maskPhoneNumber,
  normalizePhoneE164,
  type OfflineJourneyPack,
  type StationMetadata,
  type TrainObservation,
  type TrainSchedule,
  type Trip,
  type TripLifecycleStatus,
} from '../domain/index.ts';
import { persistAndPublishObservation, selectAdapter } from '../ingestion/handler.ts';
import { findFallbackServices } from './fallback-search.ts';
import { reconcileTripUpdate } from './evaluator-handler.ts';
import {
  fetchIrctcCorridorTrains,
  fetchIrctcStations,
  fetchIrctcTrainSchedule,
  isIrctcCatalogConfigured,
} from '../server/irctc-catalog.ts';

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

async function deleteTripScopedRecords(
  tripsTable: string,
  contactsTable: string,
  dedupTable: string,
  tripId: string
): Promise<void> {
  const ops: Promise<unknown>[] = [];
  if (tripsTable) {
    ops.push(ddb.send(new DeleteCommand({ TableName: tripsTable, Key: { pk: `TRIP#${tripId}`, sk: 'META' } })));
  }
  if (contactsTable) {
    ops.push(ddb.send(new DeleteCommand({ TableName: contactsTable, Key: { pk: `TRIP#${tripId}` } })));
  }
  if (dedupTable) {
    ops.push(ddb.send(new DeleteCommand({ TableName: dedupTable, Key: { pk: `TRIP#${tripId}#ALERT#CONNECTION` } })));
  }
  await Promise.all(ops);
}

export async function apiHandler(event: ApiGatewayHttpEvent): Promise<ApiGatewayHttpResponse> {
  const tripsTable = process.env.TRIPS_TABLE_NAME ?? '';
  const obsTable = process.env.OBSERVATIONS_TABLE_NAME ?? '';
  const contactsTable = process.env.TRIP_CONTACTS_TABLE_NAME ?? '';
  const dedupTable = process.env.ALERT_DEDUP_TABLE_NAME ?? '';

  const normalizedRouteKey = event.routeKey.replace(/^([A-Z]+)\s+\/api(\/|$)/, '$1 $2');

  if (normalizedRouteKey === 'GET /health') {
    return respond(200, { ok: true, serverTimeIso: new Date().toISOString() });
  }

  if (normalizedRouteKey === 'GET /catalog/stations') {
    const query = event.queryStringParameters?.q?.trim() ?? '';
    if (!query || !isIrctcCatalogConfigured()) {
      return respond(200, { source: 'irctc', available: false, stations: [] });
    }
    try {
      const stations = await fetchIrctcStations(query);
      return respond(200, { source: 'irctc', available: true, stations });
    } catch (error) {
      return respond(200, {
        source: 'irctc',
        available: false,
        stations: [],
        error: error instanceof Error ? error.message : 'irctc.dev stations unavailable',
      });
    }
  }

  if (normalizedRouteKey === 'GET /catalog/corridor') {
    const from = event.queryStringParameters?.from?.trim() ?? '';
    const to = event.queryStringParameters?.to?.trim() ?? '';
    const date = event.queryStringParameters?.date?.trim() || undefined;
    if (!from || !to) return respond(400, { error: 'Missing from or to station code' });
    if (!isIrctcCatalogConfigured()) {
      return respond(200, { source: 'irctc', available: false, trains: [] });
    }
    try {
      const trains = await fetchIrctcCorridorTrains(from, to, { date });
      return respond(200, { source: 'irctc', available: true, trains });
    } catch (error) {
      return respond(200, {
        source: 'irctc',
        available: false,
        trains: [],
        error: error instanceof Error ? error.message : 'irctc.dev catalog unavailable',
      });
    }
  }

  if (
    normalizedRouteKey === 'GET /catalog/trains/{trainNo}' ||
    normalizedRouteKey.startsWith('GET /catalog/trains/')
  ) {
    const routeTrainNumber =
      normalizedRouteKey === 'GET /catalog/trains/{trainNo}'
        ? undefined
        : normalizedRouteKey.slice('GET /catalog/trains/'.length);
    const trainNumber =
      event.pathParameters?.trainNo?.trim() ??
      (routeTrainNumber ? decodeURIComponent(routeTrainNumber).trim() : '');
    if (!trainNumber) return respond(400, { error: 'Missing train number' });
    if (!isIrctcCatalogConfigured()) {
      return respond(200, { source: 'irctc', available: false, schedule: null });
    }
    try {
      const schedule = await fetchIrctcTrainSchedule(trainNumber);
      return respond(200, { source: 'irctc', available: true, schedule });
    } catch (error) {
      return respond(200, {
        source: 'irctc',
        available: false,
        schedule: null,
        error: error instanceof Error ? error.message : 'irctc.dev catalog unavailable',
      });
    }
  }

  if (normalizedRouteKey === 'GET /trains/status') {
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

    const nowIso = new Date().toISOString();
    const expiry = computeTripExpiry({
      journeyStartIso: trip.leg1.scheduledDepartureIso,
      journeyEndIso: trip.leg2.scheduledArrivalIso,
    });

    await ddb.send(
      new PutCommand({
        TableName: tripsTable,
        Item: {
          pk: `TRIP#${trip.tripId}`,
          sk: 'META',
          leg1TrainKey: `${trip.leg1.trainNumber}#${trip.travelDate}`,
          leg2TrainKey: `${trip.leg2.trainNumber}#${trip.travelDate}`,
          ...trip,
          status: 'ACTIVE' as TripLifecycleStatus,
          createdAtIso: nowIso,
          journeyStartIso: expiry.journeyStartIso,
          journeyEndIso: expiry.journeyEndIso,
          expiresAtIso: expiry.expiresAtIso,
          ttlEpochSeconds: expiry.ttlEpochSeconds,
          smsAlertsEnabled: false,
        },
      })
    );

    return respond(201, { tripId: trip.tripId, stored: true, expiresAtIso: expiry.expiresAtIso });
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
    const trip = tripRes.Item as Trip & {
      status?: TripLifecycleStatus;
      expiresAtIso?: string;
      smsAlertsEnabled?: boolean;
    };
    const nowIso = new Date().toISOString();
    if (
      (trip.status && trip.status !== 'ACTIVE') ||
      (trip.expiresAtIso && Date.parse(trip.expiresAtIso) <= Date.parse(nowIso))
    ) {
      await deleteTripScopedRecords(tripsTable, contactsTable, dedupTable, tripId);
      return respond(404, { error: 'Trip expired or completed' });
    }

    const [leg1Obs, leg2Obs, contactRes] = await Promise.all([
      fetchLatestOfficialObservation(obsTable, trip.leg1.trainNumber, trip.travelDate),
      fetchLatestOfficialObservation(obsTable, trip.leg2.trainNumber, trip.travelDate),
      contactsTable
        ? ddb.send(new GetCommand({ TableName: contactsTable, Key: { pk: `TRIP#${tripId}` } }))
        : Promise.resolve({ Item: undefined }),
    ]);
    const evaluation = evaluateConnection(trip, leg1Obs, leg2Obs, { nowIso });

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

    const gauge = buildGaugeViewModel({
      trip,
      evaluation,
      stations: [fallbackStation],
      leg1Schedule: null,
      leg2Schedule: null,
      leg1Observation: leg1Obs,
      leg2Observation: leg2Obs,
      leg1Snapshot: null,
      leg2Snapshot: null,
      nowIso,
    });

    const contact = contactRes.Item as { phoneE164?: string; status?: string; consentAtIso?: string } | undefined;
    const notificationState = {
      enabled: Boolean(contact && contact.status === 'ACTIVE'),
      maskedPhone: contact?.phoneE164 ? maskPhoneNumber(contact.phoneE164) : null,
      consentAtIso: contact?.consentAtIso ?? null,
    };

    const pack: OfflineJourneyPack & { gauge: typeof gauge; notificationState: typeof notificationState } = {
      packVersion: '2.0.0-server',
      generatedAt: nowIso,
      trip,
      interchangeStation: fallbackStation,
      latestEvaluation: evaluation,
      fallbackOptions,
      timetableVersion: 'demo-2026.12.1',
      gauge,
      notificationState,
    };

    return respond(200, pack);
  }

  if (event.routeKey === 'POST /trips/{tripId}/notifications/sms') {
    const tripId = event.pathParameters?.tripId;
    if (!tripId) return respond(400, { error: 'Missing tripId' });
    const body = JSON.parse(event.body ?? '{}') as { phoneE164?: string; consent?: boolean };
    if (!body.consent) return respond(400, { error: 'Consent is required' });
    const phone = normalizePhoneE164(body.phoneE164 ?? '');
    if (!phone) return respond(400, { error: 'Invalid phone number. Use E.164 format, e.g. +919876543210' });

    const tripRes = await ddb.send(new GetCommand({ TableName: tripsTable, Key: { pk: `TRIP#${tripId}`, sk: 'META' } }));
    const trip = tripRes.Item as (Trip & { status?: TripLifecycleStatus; expiresAtIso?: string }) | undefined;
    if (!trip) return respond(404, { error: 'Trip not found' });
    const nowIso = new Date().toISOString();
    if ((trip.status && trip.status !== 'ACTIVE') || (trip.expiresAtIso && Date.parse(trip.expiresAtIso) <= Date.parse(nowIso))) {
      await deleteTripScopedRecords(tripsTable, contactsTable, dedupTable, tripId);
      return respond(404, { error: 'Trip expired or completed' });
    }

    const ttlEpochSeconds = trip.expiresAtIso
      ? Math.floor(Date.parse(trip.expiresAtIso) / 1000)
      : computeTripExpiry({ journeyStartIso: trip.leg1.scheduledDepartureIso, journeyEndIso: trip.leg2.scheduledArrivalIso }).ttlEpochSeconds;

    if (contactsTable) {
      await ddb.send(
        new PutCommand({
          TableName: contactsTable,
          Item: {
            pk: `TRIP#${tripId}`,
            tripId,
            phoneE164: phone,
            consentAtIso: nowIso,
            channel: 'sms',
            status: 'ACTIVE',
            ttlEpochSeconds,
            createdAtIso: nowIso,
          },
        })
      );
    }

    await ddb.send(
      new UpdateCommand({
        TableName: tripsTable,
        Key: { pk: `TRIP#${tripId}`, sk: 'META' },
        UpdateExpression: 'SET smsAlertsEnabled = :enabled, updatedAt = :now',
        ExpressionAttributeValues: { ':enabled': true, ':now': nowIso },
      })
    );

    return respond(200, {
      ok: true,
      notificationState: { enabled: true, maskedPhone: maskPhoneNumber(phone), consentAtIso: nowIso },
    });
  }

  if (event.routeKey === 'DELETE /trips/{tripId}/notifications/sms') {
    const tripId = event.pathParameters?.tripId;
    if (!tripId) return respond(400, { error: 'Missing tripId' });
    if (contactsTable) {
      await ddb.send(new DeleteCommand({ TableName: contactsTable, Key: { pk: `TRIP#${tripId}` } }));
    }
    if (tripsTable) {
      await ddb.send(
        new UpdateCommand({
          TableName: tripsTable,
          Key: { pk: `TRIP#${tripId}`, sk: 'META' },
          UpdateExpression: 'SET smsAlertsEnabled = :enabled, updatedAt = :now',
          ConditionExpression: 'attribute_exists(pk)',
          ExpressionAttributeValues: { ':enabled': false, ':now': new Date().toISOString() },
        })
      ).catch(() => undefined);
    }
    return respond(200, { ok: true, notificationState: { enabled: false, maskedPhone: null, consentAtIso: null } });
  }

  if (event.routeKey === 'POST /trips/{tripId}/complete') {
    const tripId = event.pathParameters?.tripId;
    if (!tripId) return respond(400, { error: 'Missing tripId' });
    const existing = await ddb.send(new GetCommand({ TableName: tripsTable, Key: { pk: `TRIP#${tripId}`, sk: 'META' } }));
    await deleteTripScopedRecords(tripsTable, contactsTable, dedupTable, tripId);
    return respond(200, { ok: true, deleted: Boolean(existing.Item), idempotent: !existing.Item });
  }

  if (event.routeKey === 'POST /webhooks/sms/inbound') {
    return respond(501, {
      error: 'Inbound SMS not implemented yet',
      note: 'Reserved for provider-authenticated webhook (STOP/STATUS/START). See docs/adr-inbound-sms.md.',
    });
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
