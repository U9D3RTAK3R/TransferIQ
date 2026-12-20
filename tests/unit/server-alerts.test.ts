import test from 'node:test';
import assert from 'node:assert/strict';
import { StaticCatalogLoader } from '../../backend/connection-engine/static-catalog-loader.ts';
import { buildTripPack, createTrip, upsertSmsOptIn } from '../../backend/server/service.ts';
import { createStore } from '../../backend/server/store.ts';
import { maybeSendSmsForEvaluation } from '../../backend/server/alerts.ts';
import { MockSmsSender } from '../../backend/server/notifier.ts';
import { buildIstIsoTimestamp, type Trip } from '../../backend/domain/index.ts';
import path from 'node:path';

const catalog = new StaticCatalogLoader(path.resolve('data/static/normalized'));

function makeTrip(): Trip {
  return {
    tripId: 'trip-sms-1',
    origin: 'NDLS', interchange: 'CNB', destination: 'LKO', travelDate: '2026-12-18',
    leg1: { trainNumber: '12004', trainName: 'Swarna Shatabdi', boardingStation: 'NDLS', alightingStation: 'CNB', scheduledDepartureIso: buildIstIsoTimestamp('2026-12-18', '06:10'), scheduledArrivalIso: buildIstIsoTimestamp('2026-12-18', '11:20') },
    leg2: { trainNumber: '12420', trainName: 'Gomti Express', boardingStation: 'CNB', alightingStation: 'LKO', scheduledDepartureIso: buildIstIsoTimestamp('2026-12-18', '12:10'), scheduledArrivalIso: buildIstIsoTimestamp('2026-12-18', '13:45') },
    minTransferMinutes: 20, transferTimeSource: 'user_configurable_estimate', boardingCutoffMinutes: 5, alertThresholdMinutes: 15,
    quietHours: { enabled: false, startHourLocal: 23, endHourLocal: 6, allowCriticalOverride: true },
    updatedAt: '2026-12-18T04:00:00.000Z', deviceSyncVersion: 1,
  };
}

test('sms not sent when opt-in disabled', async () => {
  const store = createStore();
  const trip = createTrip(store, makeTrip());
  const pack = (await buildTripPack(store, catalog, trip.tripId, '2026-12-18T07:00:00.000Z'))!;
  const notifier = new MockSmsSender();
  const res = await maybeSendSmsForEvaluation(store, notifier, pack.trip, { ...pack.latestEvaluation, riskLevel: 'AT_RISK', conservativeSlackMinutes: 2, timetableOnlyMode: false }, pack.fallbackOptions);
  assert.equal(res.sent, false);
  assert.equal(notifier.outbox.length, 0);
});

test('sms sent when enabled and policy notifies; dedup suppresses repeat', async () => {
  const store = createStore();
  const trip = createTrip(store, makeTrip());
  upsertSmsOptIn(store, trip.tripId, '+919876543210', true, '2026-12-18T05:00:00.000Z');
  const pack = (await buildTripPack(store, catalog, trip.tripId, '2026-12-18T07:00:00.000Z'))!;
  const notifier = new MockSmsSender();
  const evalAtRisk = { ...pack.latestEvaluation, riskLevel: 'AT_RISK' as const, conservativeSlackMinutes: 2, explanation: 'Tight transfer' };

  const first = await maybeSendSmsForEvaluation(store, notifier, pack.trip, evalAtRisk, pack.fallbackOptions, '2026-12-18T07:00:00.000Z');
  assert.equal(first.sent, true);
  assert.equal(notifier.outbox.length, 1);
  assert.match(notifier.outbox[0].body, /AT_RISK/);

  const second = await maybeSendSmsForEvaluation(store, notifier, pack.trip, evalAtRisk, pack.fallbackOptions, '2026-12-18T07:05:00.000Z');
  assert.equal(second.sent, false);
  assert.equal(notifier.outbox.length, 1);
});
