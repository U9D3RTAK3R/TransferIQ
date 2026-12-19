import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGaugeViewModel,
  buildIstIsoTimestamp,
  evaluateConnection,
  type StationMetadata,
  type Trip,
} from '../../backend/domain/index.ts';

const stations: StationMetadata[] = [
  { code: 'NDLS', name: 'New Delhi', platforms: 16, defaultMinTransferMinutes: 20, transferTimeSource: 'user_configurable_estimate', accessibilityBufferMinutes: 8, boardingCutoffMinutes: 5 },
  { code: 'CNB', name: 'Kanpur Central', platforms: 10, defaultMinTransferMinutes: 20, transferTimeSource: 'user_configurable_estimate', accessibilityBufferMinutes: 8, boardingCutoffMinutes: 5 },
  { code: 'LKO', name: 'Lucknow NR', platforms: 9, defaultMinTransferMinutes: 20, transferTimeSource: 'user_configurable_estimate', accessibilityBufferMinutes: 8, boardingCutoffMinutes: 5 },
];

function makeTrip(): Trip {
  return {
    tripId: 'trip-1',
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

test('gauge advances to LEG_2 when leg 1 completed and no live data (reported bug)', () => {
  const trip = makeTrip();
  const nowIso = buildIstIsoTimestamp('2026-12-18', '12:30'); // after leg2 departure
  const evaluation = evaluateConnection(trip, null, null, { nowIso });
  const gauge = buildGaugeViewModel({
    trip,
    evaluation,
    stations,
    leg1Schedule: null,
    leg2Schedule: null,
    leg1Observation: null,
    leg2Observation: null,
    leg1Snapshot: null,
    leg2Snapshot: null,
    nowIso,
  });

  assert.equal(gauge.phase, 'LEG_2');
  assert.match(gauge.positionLabel, /second train|estimated/i);
  assert.ok(gauge.trainPercent > 50);
});

test('gauge shows AT_INTERCHANGE when between leg1 arrival and leg2 departure', () => {
  const trip = makeTrip();
  const nowIso = buildIstIsoTimestamp('2026-12-18', '11:40');
  const evaluation = evaluateConnection(trip, null, null, { nowIso });
  const gauge = buildGaugeViewModel({
    trip, evaluation, stations,
    leg1Schedule: null, leg2Schedule: null,
    leg1Observation: null, leg2Observation: null,
    leg1Snapshot: null, leg2Snapshot: null,
    nowIso,
  });

  assert.equal(gauge.phase, 'AT_INTERCHANGE');
  assert.match(gauge.positionLabel, /interchange|estimated/i);
});

test('gauge shows ARRIVED after leg2 arrival', () => {
  const trip = makeTrip();
  const nowIso = buildIstIsoTimestamp('2026-12-18', '14:10');
  const evaluation = evaluateConnection(trip, null, null, { nowIso });
  const gauge = buildGaugeViewModel({
    trip, evaluation, stations,
    leg1Schedule: null, leg2Schedule: null,
    leg1Observation: null, leg2Observation: null,
    leg1Snapshot: null, leg2Snapshot: null,
    nowIso,
  });

  assert.equal(gauge.phase, 'ARRIVED');
  assert.equal(gauge.trainPercent, 100);
});

test('gauge stays on LEG_1 before leg1 arrival', () => {
  const trip = makeTrip();
  const nowIso = buildIstIsoTimestamp('2026-12-18', '09:00');
  const evaluation = evaluateConnection(trip, null, null, { nowIso });
  const gauge = buildGaugeViewModel({
    trip, evaluation, stations,
    leg1Schedule: null, leg2Schedule: null,
    leg1Observation: null, leg2Observation: null,
    leg1Snapshot: null, leg2Snapshot: null,
    nowIso,
  });

  assert.equal(gauge.phase, 'LEG_1');
  assert.ok(gauge.trainPercent < 50);
});
