import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fallbackSearchTaskHandler } from '../../backend/connection-engine/fallback-task.ts';
import { apiHandler } from '../../backend/connection-engine/api-handler.ts';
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
    routeKey: 'POST /trips/{tripId}/notifications/sms',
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
