import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fallbackSearchTaskHandler } from '../../backend/connection-engine/fallback-task.ts';
import {
  apiHandler,
  createTripFromSelectionPayload,
  normalizeApiRouteKey,
} from '../../backend/connection-engine/api-handler.ts';
import { buildIngestionQueriesFromTrips } from '../../backend/ingestion/handler.ts';
import { clearIrctcCatalogCache } from '../../backend/server/irctc-catalog.ts';
import { buildIstIsoTimestamp, evaluateConnection, type Trip } from '../../backend/domain/index.ts';

function makeTrip(): Trip {
  return {
    tripId: 'trip-fb-task-1',
    origin: 'NDLS',
    interchange: 'CNB',
    destination: 'LKO',
    travelDate: '2026-12-18',
    leg1: {
      trainNumber: '12004',
      trainName: 'Swarna Shatabdi',
      boardingStation: 'NDLS',
      alightingStation: 'CNB',
      scheduledDepartureIso: buildIstIsoTimestamp('2026-12-18', '06:10'),
      scheduledArrivalIso: buildIstIsoTimestamp('2026-12-18', '11:20'),
    },
    leg2: {
      trainNumber: '12420',
      trainName: 'Gomti Express',
      boardingStation: 'CNB',
      alightingStation: 'LKO',
      scheduledDepartureIso: buildIstIsoTimestamp('2026-12-18', '12:10'),
      scheduledArrivalIso: buildIstIsoTimestamp('2026-12-18', '13:45'),
    },
    minTransferMinutes: 20,
    transferTimeSource: 'user_configurable_estimate',
    boardingCutoffMinutes: 5,
    alertThresholdMinutes: 15,
    quietHours: { enabled: false, startHourLocal: 23, endHourLocal: 6, allowCriticalOverride: true },
    updatedAt: '2026-12-18T04:00:00.000Z',
    deviceSyncVersion: 1,
  };
}

test('fallbackSearchTaskHandler loads corridor fallbacks from STATIC_CATALOG_DIR when schedules omitted', async () => {
  const prev = process.env.STATIC_CATALOG_DIR;
  process.env.STATIC_CATALOG_DIR = path.resolve('data/static/normalized');
  try {
    const trip = makeTrip();
    const evaluation = evaluateConnection(trip, null, null, { nowIso: '2026-12-18T04:00:00.000Z' });
    const out = await fallbackSearchTaskHandler({ trip, evaluation });
    assert.ok(out.fallbackOptions.length > 0);
    assert.ok(out.fallbackOptions.every((f) => f.trainNumber !== trip.leg2.trainNumber));
  } finally {
    if (prev === undefined) delete process.env.STATIC_CATALOG_DIR;
    else process.env.STATIC_CATALOG_DIR = prev;
  }
});

test('apiHandler validates SMS opt-in consent and phone format before DynamoDB access', async () => {
  const noConsent = await apiHandler({
    routeKey: 'POST /trips/{tripId}/notifications/sms',
    pathParameters: { tripId: 't1' },
    body: JSON.stringify({ phoneE164: '+919876543210', consent: false }),
  });
  assert.equal(noConsent.statusCode, 400);

  const badPhone = await apiHandler({
    routeKey: 'POST /api/trips/{tripId}/notifications/sms',
    pathParameters: { tripId: 't1' },
    body: JSON.stringify({ phoneE164: '9876543210', consent: true }),
  });
  assert.equal(badPhone.statusCode, 400);

  const inbound = await apiHandler({
    routeKey: 'POST /webhooks/sms/inbound',
    body: '{}',
  });
  assert.equal(inbound.statusCode, 501);
});

test('normalizeApiRouteKey strips only the /api prefix for prefixed and unprefixed routes', () => {
  assert.equal(normalizeApiRouteKey('POST /api/trips'), 'POST /trips');
  assert.equal(normalizeApiRouteKey('GET /api/trips/{tripId}/pack'), 'GET /trips/{tripId}/pack');
  assert.equal(normalizeApiRouteKey('PATCH /api/trips/{tripId}/preferences'), 'PATCH /trips/{tripId}/preferences');
  assert.equal(normalizeApiRouteKey('GET /trips/{tripId}/pack'), 'GET /trips/{tripId}/pack');
  assert.equal(normalizeApiRouteKey('GET /api/health'), 'GET /health');
});

test('createTripFromSelectionPayload builds deterministic full trip and rejects invalid input', () => {
  const nowIso = '2026-12-18T05:00:00.000Z';
  const built = createTripFromSelectionPayload(
    {
      origin: 'ndls',
      interchange: 'cnb',
      destination: 'lko',
      travelDate: '2026-12-18',
      leg1TrainNumber: '12004',
      leg2TrainNumber: '12420',
      leg1TrainName: 'Swarna Shatabdi',
      leg2TrainName: 'Gomti Express',
      leg1DepartureIso: buildIstIsoTimestamp('2026-12-18', '06:10'),
      leg1ArrivalIso: buildIstIsoTimestamp('2026-12-18', '11:20'),
      leg2DepartureIso: buildIstIsoTimestamp('2026-12-18', '12:10'),
      leg2ArrivalIso: buildIstIsoTimestamp('2026-12-18', '13:45'),
      minTransferMinutes: 25,
      alertThresholdMinutes: 10,
    },
    nowIso
  );
  assert.equal(built.ok, true);
  if (!built.ok) return;
  assert.equal(built.trip.tripId, 'trip-NDLS-CNB-LKO-2026-12-18-12004-12420');
  assert.equal(built.trip.leg1.trainName, 'Swarna Shatabdi');
  assert.equal(built.trip.minTransferMinutes, 25);
  assert.equal(built.trip.alertThresholdMinutes, 10);

  const sameStations = createTripFromSelectionPayload({
    origin: 'NDLS',
    interchange: 'NDLS',
    destination: 'LKO',
    travelDate: '2026-12-18',
    leg1TrainNumber: '12004',
    leg2TrainNumber: '12420',
    leg1DepartureIso: built.trip.leg1.scheduledDepartureIso,
    leg1ArrivalIso: built.trip.leg1.scheduledArrivalIso,
    leg2DepartureIso: built.trip.leg2.scheduledDepartureIso,
    leg2ArrivalIso: built.trip.leg2.scheduledArrivalIso,
  });
  assert.equal(sameStations.ok, false);

  const missingTimes = createTripFromSelectionPayload({
    origin: 'NDLS',
    interchange: 'CNB',
    destination: 'LKO',
    travelDate: '2026-12-18',
    leg1TrainNumber: '12004',
    leg2TrainNumber: '12420',
  });
  assert.equal(missingTimes.ok, false);
});

function createFakeDdb() {
  const tables = new Map<string, Map<string, any>>();
  const tableMap = (name: string) => {
    let map = tables.get(name);
    if (!map) {
      map = new Map();
      tables.set(name, map);
    }
    return map;
  };
  const keyFor = (key: any) => (key.sk ? `${key.pk}|${key.sk}` : `${key.pk}`);
  const clone = (value: any) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
  return {
    tables,
    async send(command: any) {
      const name = command.constructor.name;
      const input = command.input ?? {};
      if (name === 'PutCommand') {
        tableMap(input.TableName).set(keyFor(input.Item), clone(input.Item));
        return {};
      }
      if (name === 'GetCommand') {
        const item = tableMap(input.TableName).get(keyFor(input.Key));
        return { Item: clone(item) };
      }
      if (name === 'DeleteCommand') {
        tableMap(input.TableName).delete(keyFor(input.Key));
        return {};
      }
      if (name === 'QueryCommand') {
        return { Items: [] };
      }
      if (name === 'UpdateCommand') {
        const map = tableMap(input.TableName);
        const key = keyFor(input.Key);
        const existing = map.get(key);
        const requiresExisting = String(input.ConditionExpression ?? '').includes('attribute_exists');
        if (requiresExisting && !existing) throw new Error('ConditionalCheckFailedException');
        if (existing && input.UpdateExpression && input.ExpressionAttributeValues) {
          for (const match of String(input.UpdateExpression).matchAll(
            /([A-Za-z0-9_]+)\s*=\s*(:[A-Za-z0-9_]+)/g
          )) {
            existing[match[1]] = clone(input.ExpressionAttributeValues[match[2]]);
          }
        }
        return {};
      }
      throw new Error(`Unhandled command ${name}`);
    },
  };
}

test('apiHandler AWS flow: selection trip, pack contract, preferences, SMS opt-in/out, complete', async () => {
  const fakeDdb = createFakeDdb();
  const envKeys = [
    'TRIPS_TABLE_NAME',
    'TRIP_CONTACTS_TABLE_NAME',
    'ALERT_DEDUP_TABLE_NAME',
    'OBSERVATIONS_TABLE_NAME',
    'EVENT_BUS_NAME',
    'TRAIN_FEED_PROVIDER',
  ] as const;
  const previous = new Map<string, string | undefined>();
  for (const key of envKeys) previous.set(key, process.env[key]);
  process.env.TRIPS_TABLE_NAME = 'trips-test';
  process.env.TRIP_CONTACTS_TABLE_NAME = 'contacts-test';
  process.env.ALERT_DEDUP_TABLE_NAME = 'dedup-test';
  process.env.OBSERVATIONS_TABLE_NAME = '';
  process.env.EVENT_BUS_NAME = '';
  process.env.TRAIN_FEED_PROVIDER = 'demo';

  const dispatched: unknown[] = [];
  const testSmsCalls: Array<{ tripId: string; phoneE164: string; message: string }> = [];
  const deps = {
    ddb: fakeDdb,
    dispatchAlert: async (input: unknown) => {
      dispatched.push(input);
    },
    sendTestSms: async (input: { tripId: string; phoneE164: string; message: string }) => {
      testSmsCalls.push(input);
      return { messageId: 'sms-test-message-id', smsSent: true };
    },
  };

  try {
    const futureDate = new Date(Date.now() + 7 * 24 * 60 * 60_000 + 330 * 60_000)
      .toISOString()
      .slice(0, 10);
    const selection = {
      origin: 'NDLS',
      interchange: 'CNB',
      destination: 'LKO',
      travelDate: futureDate,
      leg1TrainNumber: '12004',
      leg2TrainNumber: '12420',
      leg1TrainName: 'Swarna Shatabdi',
      leg2TrainName: 'Gomti Express',
      leg1DepartureIso: buildIstIsoTimestamp(futureDate, '06:10'),
      leg1ArrivalIso: buildIstIsoTimestamp(futureDate, '11:20'),
      leg2DepartureIso: buildIstIsoTimestamp(futureDate, '12:10'),
      leg2ArrivalIso: buildIstIsoTimestamp(futureDate, '13:45'),
    };

    const created = await apiHandler(
      { routeKey: 'POST /api/trips', body: JSON.stringify(selection) },
      deps
    );
    assert.equal(created.statusCode, 201);
    const createdBody = JSON.parse(created.body);
    const tripId = `trip-NDLS-CNB-LKO-${futureDate}-12004-12420`;
    assert.equal(createdBody.tripId, tripId);
    assert.equal(createdBody.pack.trip.status, 'ACTIVE');
    assert.ok(createdBody.pack.generatedAtIso);
    assert.ok(createdBody.pack.serverTimeIso);
    assert.ok(createdBody.pack.dataFreshnessNote);
    assert.equal(createdBody.pack.notificationState.enabled, false);
    assert.equal(createdBody.pack.notificationState.consentAtIso, null);
    assert.equal(createdBody.pack.trip.leg1TrainKey, undefined);

    const pack = await apiHandler(
      { routeKey: 'GET /api/trips/{tripId}/pack', pathParameters: { tripId } },
      deps
    );
    assert.equal(pack.statusCode, 200);
    assert.equal(JSON.parse(pack.body).trip.tripId, tripId);

    const patched = await apiHandler(
      {
        routeKey: 'PATCH /api/trips/{tripId}/preferences',
        pathParameters: { tripId },
        body: JSON.stringify({ minTransferMinutes: 45, alertThresholdMinutes: 30 }),
      },
      deps
    );
    assert.equal(patched.statusCode, 200);
    const patchedBody = JSON.parse(patched.body);
    assert.equal(patchedBody.ok, true);
    assert.equal(patchedBody.pack.trip.minTransferMinutes, 45);
    assert.equal(patchedBody.pack.trip.alertThresholdMinutes, 30);

    const optIn = await apiHandler(
      {
        routeKey: 'POST /api/trips/{tripId}/notifications/sms',
        pathParameters: { tripId },
        body: JSON.stringify({ phoneE164: '+919876543210', consent: true }),
      },
      deps
    );
    assert.equal(optIn.statusCode, 200);
    const optInBody = JSON.parse(optIn.body);
    assert.equal(optInBody.notificationState.enabled, true);
    assert.ok(optInBody.notificationState.consentAtIso);
    assert.match(optInBody.notificationState.maskedPhone, /\*+10$/);
    assert.equal(optInBody.pack.notificationState.enabled, true);
    assert.equal(optInBody.pack.trip.smsAlertsEnabled, true);
    assert.equal(dispatched.length, 1);

    const testSms = await apiHandler(
      {
        routeKey: 'POST /api/trips/{tripId}/notifications/sms/test',
        pathParameters: { tripId },
        body: '{}',
      },
      deps
    );
    assert.equal(testSms.statusCode, 200);
    const testSmsBody = JSON.parse(testSms.body);
    assert.equal(testSmsBody.ok, true);
    assert.equal(testSmsBody.smsSent, true);
    assert.equal(testSmsBody.smsMessageId, 'sms-test-message-id');
    assert.match(testSmsBody.maskedPhone, /\*+10$/);
    assert.equal(testSmsCalls.length, 1);
    assert.equal(testSmsCalls[0].phoneE164, '+919876543210');
    assert.match(testSmsCalls[0].message, /TransferIQ test alert/);

    // Re-syncing the same selection must preserve the active SMS opt-in.
    const resynced = await apiHandler(
      { routeKey: 'POST /trips', body: JSON.stringify(selection) },
      deps
    );
    assert.equal(resynced.statusCode, 201);
    assert.equal(JSON.parse(resynced.body).pack.notificationState.enabled, true);

    const optOut = await apiHandler(
      {
        routeKey: 'DELETE /api/trips/{tripId}/notifications/sms',
        pathParameters: { tripId },
      },
      deps
    );
    assert.equal(optOut.statusCode, 200);
    assert.equal(JSON.parse(optOut.body).notificationState.enabled, false);

    const optOutAgain = await apiHandler(
      {
        routeKey: 'DELETE /trips/{tripId}/notifications/sms',
        pathParameters: { tripId },
      },
      deps
    );
    assert.equal(optOutAgain.statusCode, 200);

    const testSmsWithoutContact = await apiHandler(
      {
        routeKey: 'POST /trips/{tripId}/notifications/sms/test',
        pathParameters: { tripId },
        body: '{}',
      },
      deps
    );
    assert.equal(testSmsWithoutContact.statusCode, 400);
    assert.equal(testSmsCalls.length, 1);

    const completed = await apiHandler(
      {
        routeKey: 'POST /api/trips/{tripId}/complete',
        pathParameters: { tripId },
      },
      deps
    );
    assert.equal(completed.statusCode, 200);
    assert.equal(JSON.parse(completed.body).deleted, true);

    const afterComplete = await apiHandler(
      {
        routeKey: 'GET /api/trips/{tripId}/complete',
        pathParameters: { tripId },
      },
      deps
    );
    assert.equal(afterComplete.statusCode, 404);

    const completeAgain = await apiHandler(
      {
        routeKey: 'POST /api/trips/{tripId}/complete',
        pathParameters: { tripId },
      },
      deps
    );
    assert.equal(completeAgain.statusCode, 200);
    assert.equal(JSON.parse(completeAgain.body).idempotent, true);
  } finally {
    for (const key of envKeys) {
      const value = previous.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('buildIngestionQueriesFromTrips polls active non-expired legs with deduplication', () => {
  const nowMs = Date.parse('2026-12-18T05:00:00.000Z');
  const leg1Dep = buildIstIsoTimestamp('2026-12-18', '06:10');
  const leg2Dep = buildIstIsoTimestamp('2026-12-18', '12:10');
  const queries = buildIngestionQueriesFromTrips(
    [
      {
        status: 'ACTIVE',
        expiresAtIso: '2026-12-19T00:00:00.000Z',
        travelDate: '2026-12-18',
        leg1: { trainNumber: '12004', scheduledDepartureIso: leg1Dep },
        leg2: { trainNumber: '12420', scheduledDepartureIso: leg2Dep },
      },
      {
        status: 'ACTIVE',
        expiresAtIso: '2026-12-19T00:00:00.000Z',
        travelDate: '2026-12-18',
        leg1: { trainNumber: '12004', scheduledDepartureIso: leg1Dep },
        leg2: { trainNumber: '12420', scheduledDepartureIso: leg2Dep },
      },
      { status: 'COMPLETED', expiresAtIso: '2026-12-19T00:00:00.000Z', travelDate: '2026-12-18', leg1: { trainNumber: '99999' } },
      { status: 'ACTIVE', expiresAtIso: '2026-12-17T00:00:00.000Z', travelDate: '2026-12-16', leg1: { trainNumber: '88888' } },
    ],
    nowMs
  );
  assert.deepEqual(queries, [
    { trainNumber: '12004', travelDate: '2026-12-18' },
    { trainNumber: '12420', travelDate: '2026-12-18' },
  ]);
});

test('apiHandler exposes catalog proxy routes and reports unconfigured irctc as unavailable', async () => {
  const envKeys = [
    'IRCTC_CATALOG_BASE_URL',
    'IRCTC_CATALOG_API_KEY',
    'LIVE_TRAIN_API_URL',
    'LIVE_TRAIN_API_KEY',
    'AUTHORIZED_FEED_BASE_URL',
    'AUTHORIZED_FEED_API_KEY',
  ] as const;
  const previous = new Map<string, string | undefined>();
  for (const key of envKeys) {
    previous.set(key, process.env[key]);
    delete process.env[key];
  }
  clearIrctcCatalogCache();
  try {
    const corridor = await apiHandler({
      routeKey: 'GET /catalog/corridor',
      queryStringParameters: { from: 'HWH', to: 'MLDT' },
    });
    assert.equal(corridor.statusCode, 200);
    const corridorBody = JSON.parse(corridor.body);
    assert.equal(corridorBody.available, false);
    assert.deepEqual(corridorBody.trains, []);

    const schedule = await apiHandler({
      routeKey: 'GET /catalog/trains/{trainNo}',
      pathParameters: { trainNo: '22301' },
    });
    assert.equal(schedule.statusCode, 200);
    const scheduleBody = JSON.parse(schedule.body);
    assert.equal(scheduleBody.available, false);
    assert.equal(scheduleBody.schedule, null);

    const stations = await apiHandler({
      routeKey: 'GET /catalog/stations',
      queryStringParameters: { q: 'how' },
    });
    assert.equal(stations.statusCode, 200);
    assert.equal(JSON.parse(stations.body).available, false);
  } finally {
    clearIrctcCatalogCache();
    for (const key of envKeys) {
      const value = previous.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
