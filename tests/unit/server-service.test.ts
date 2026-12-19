import test from 'node:test';
import assert from 'node:assert/strict';
import { StaticCatalogLoader } from '../../backend/connection-engine/static-catalog-loader.ts';
import { buildTripPack, cleanupExpiredTrips, completeTrip, createTrip, createTripFromSelection, removeSmsOptIn, startExpiryCleanupScheduler, upsertSmsOptIn } from '../../backend/server/service.ts';
import { clearLiveObservationCache, fetchLiveObservation } from '../../backend/server/live.ts';
import { createStore } from '../../backend/server/store.ts';
import { buildIstIsoTimestamp, type Trip } from '../../backend/domain/index.ts';
import path from 'node:path';

const catalog = new StaticCatalogLoader(path.resolve('data/static/normalized'));

function makeTrip(): Trip {
  return {
    tripId: 'trip-srv-1',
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

test('server builds trip pack with server-computed evaluation and gauge', async () => {
  const store = createStore();
  const trip = makeTrip();
  createTrip(store, trip, '2026-12-18T05:00:00.000Z');
  const pack = await buildTripPack(store, catalog, trip.tripId, '2026-12-18T07:00:00.000Z');
  assert.ok(pack);
  assert.equal(pack.trip.status, 'ACTIVE');
  assert.equal(pack.latestEvaluation.tripId, trip.tripId);
  assert.ok(pack.gauge.phase === 'LEG_1' || pack.gauge.phase === 'AT_INTERCHANGE' || pack.gauge.phase === 'LEG_2');
  assert.equal(pack.notificationState.enabled, false);
  assert.equal(pack.notificationState.maskedPhone, null);
});

test('sms opt-in stores ephemeral contact and masks phone; delete removes it', async () => {
  const store = createStore();
  const trip = makeTrip();
  createTrip(store, trip, '2026-12-18T05:00:00.000Z');

  const bad = upsertSmsOptIn(store, trip.tripId, '99999', true, '2026-12-18T05:10:00.000Z');
  assert.equal(bad.ok, false);

  const ok = upsertSmsOptIn(store, trip.tripId, '+919876543210', true, '2026-12-18T05:10:00.000Z');
  assert.equal(ok.ok, true);
  if (ok.ok) assert.match(ok.maskedPhone, /\+91\*+10$/);

  const pack = await buildTripPack(store, catalog, trip.tripId, '2026-12-18T05:15:00.000Z');
  assert.ok(pack);
  assert.equal(pack.notificationState.enabled, true);
  assert.match(pack.notificationState.maskedPhone ?? '', /\*+10$/);
  assert.equal((pack as any).notificationState.phoneE164, undefined);

  const removed = removeSmsOptIn(store, trip.tripId);
  assert.equal(removed, true);
  const pack2 = await buildTripPack(store, catalog, trip.tripId, '2026-12-18T05:20:00.000Z');
  assert.ok(pack2);
  assert.equal(pack2.notificationState.enabled, false);
  assert.equal(pack2.notificationState.maskedPhone, null);
});

test('complete trip deletes trip and contact records', async () => {
  const store = createStore();
  const trip = makeTrip();
  createTrip(store, trip, '2026-12-18T05:00:00.000Z');
  upsertSmsOptIn(store, trip.tripId, '+919876543210', true, '2026-12-18T05:10:00.000Z');

  const done = completeTrip(store, trip.tripId, '2026-12-18T14:00:00.000Z');
  assert.equal(done.ok, true);
  assert.equal(done.deleted, true);
  assert.equal(store.trips.has(trip.tripId), false);
  assert.equal(store.contacts.has(trip.tripId), false);
  assert.equal(await buildTripPack(store, catalog, trip.tripId, '2026-12-18T14:01:00.000Z'), null);
});

test('expired trips are cleaned up with contact records (buffered expiry)', async () => {
  const store = createStore();
  const trip = makeTrip();
  const record = createTrip(store, trip, '2026-12-18T05:00:00.000Z');
  upsertSmsOptIn(store, trip.tripId, '+919876543210', true, '2026-12-18T05:10:00.000Z');

  // expiresAt is journey end + buffer; before expiry it remains
  const before = await buildTripPack(store, catalog, trip.tripId, '2026-12-18T09:00:00.000Z');
  assert.ok(before);
  assert.equal(store.contacts.has(trip.tripId), true);

  const expiredIds = cleanupExpiredTrips(store, '2026-12-20T00:00:00.000Z');
  assert.deepEqual(expiredIds, [record.tripId]);
  assert.equal(store.trips.has(trip.tripId), false);
  assert.equal(store.contacts.has(trip.tripId), false);
});

test('multi-day layover: Leg 1 on 19 Dec and Leg 2 on 22 Dec stays active and tracks Leg 2 on 22 Dec', async () => {
  const store = createStore();
  const res = createTripFromSelection(store, catalog, {
    origin: 'NDLS',
    interchange: 'CNB',
    destination: 'LKO',
    travelDate: '2026-12-19',
    leg1TrainNumber: '12004',
    leg2TrainNumber: '12420',
    leg1DepartureIso: buildIstIsoTimestamp('2026-12-19', '06:10'),
    leg1ArrivalIso: buildIstIsoTimestamp('2026-12-19', '11:20'),
    leg2DepartureIso: buildIstIsoTimestamp('2026-12-22', '00:20'),
    leg2ArrivalIso: buildIstIsoTimestamp('2026-12-22', '01:55'),
  }, '2026-12-19T05:00:00.000Z');
  assert.equal(res.ok, true);
  if (!res.ok) return;

  // Expiry must be strictly after Leg 2 arrival on 22 Dec
  assert.ok(Date.parse(res.trip.expiresAtIso) > Date.parse(res.trip.leg2.scheduledArrivalIso));

  // During layover on 20 Dec, trip is NOT expired and gauge shows AT_INTERCHANGE
  const layoverPack = await buildTripPack(store, catalog, res.trip.tripId, buildIstIsoTimestamp('2026-12-20', '14:00'));
  assert.ok(layoverPack);
  assert.equal(layoverPack.trip.status, 'ACTIVE');
  assert.equal(layoverPack.gauge.phase, 'AT_INTERCHANGE');

  // On Leg 2 travel day (22 Dec) after Leg 2 departs, trip is active and gauge tracks LEG_2
  const leg2Pack = await buildTripPack(store, catalog, res.trip.tripId, buildIstIsoTimestamp('2026-12-22', '01:00'));
  assert.ok(leg2Pack);
  assert.equal(leg2Pack.trip.status, 'ACTIVE');
  assert.equal(leg2Pack.gauge.phase, 'LEG_2');
  assert.equal(leg2Pack.trip.leg1.trainNumber, '12004');
  assert.equal(leg2Pack.trip.leg2.trainNumber, '12420');
});

test('startExpiryCleanupScheduler removes expired trips on interval tick and stops cleanly', async () => {
  const store = createStore();
  const expiredTrip = createTrip(store, makeTrip(), '2026-12-18T05:00:00.000Z');
  upsertSmsOptIn(store, expiredTrip.tripId, '+919876543210', true, '2026-12-18T05:10:00.000Z');

  let cleaned: string[] = [];
  const scheduler = startExpiryCleanupScheduler(store, {
    intervalMs: 15,
    nowIso: () => '2026-12-20T00:00:00.000Z',
    onCleanup: (ids) => { cleaned = ids; },
  });
  try {
    await new Promise((r) => setTimeout(r, 45));
  } finally {
    scheduler.stop();
  }

  assert.deepEqual(cleaned, [expiredTrip.tripId]);
  assert.equal(store.trips.has(expiredTrip.tripId), false);
  assert.equal(store.contacts.has(expiredTrip.tripId), false);
});

test('fetchLiveObservation returns null safely when no live provider is configured', async () => {
  clearLiveObservationCache();
  const prevUrl = process.env.LIVE_TRAIN_API_URL;
  const prevAuthUrl = process.env.AUTHORIZED_FEED_BASE_URL;
  delete process.env.LIVE_TRAIN_API_URL;
  delete process.env.AUTHORIZED_FEED_BASE_URL;
  try {
    const obs = await fetchLiveObservation('12004', '2026-12-19');
    assert.equal(obs, null);
  } finally {
    if (prevUrl !== undefined) process.env.LIVE_TRAIN_API_URL = prevUrl;
    if (prevAuthUrl !== undefined) process.env.AUTHORIZED_FEED_BASE_URL = prevAuthUrl;
    clearLiveObservationCache();
  }
});
