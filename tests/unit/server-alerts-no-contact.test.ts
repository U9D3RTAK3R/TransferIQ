import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { StaticCatalogLoader } from '../../backend/connection-engine/static-catalog-loader.ts';
import { createStore } from '../../backend/server/store.ts';
import { buildTripPack, createTrip } from '../../backend/server/service.ts';
import { MockSmsSender } from '../../backend/server/notifier.ts';
import { maybeSendSmsForEvaluation } from '../../backend/server/alerts.ts';
import { buildIstIsoTimestamp, type Trip } from '../../backend/domain/index.ts';

const catalog = new StaticCatalogLoader(path.resolve('data/static/normalized'));

function makeTrip(): Trip {
  return {
    tripId: 't-no-contact',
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

test('does not send SMS when smsAlertsEnabled is true but contact record is missing', async () => {
  const store = createStore();
  const trip = createTrip(store, makeTrip(), '2026-12-18T05:00:00.000Z');
  // Simulate orphaned flag with no contact record
  trip.smsAlertsEnabled = true;
  store.trips.set(trip.tripId, trip);

  const notifier = new MockSmsSender();
  const pack = (await buildTripPack(store, catalog, trip.tripId, '2026-12-18T05:00:00.000Z'))!;
  const res = await maybeSendSmsForEvaluation(
    store,
    notifier,
    trip,
    { ...pack.latestEvaluation, riskLevel: 'MISSED_LIKELY' },
    pack.fallbackOptions,
    '2026-12-18T06:00:00.000Z',
  );
  assert.equal(res.sent, false);
  assert.equal(res.reason, 'no_contact');
  assert.equal(notifier.outbox.length, 0);
});
