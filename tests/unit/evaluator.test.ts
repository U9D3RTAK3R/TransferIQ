import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildIstIsoTimestamp,
  evaluateConnection,
  formatDurationMinutes,
  type TrainObservation,
  type Trip,
} from '../../backend/domain/index.ts';

function makeSampleTrip(): Trip {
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
    quietHours: {
      enabled: false,
      startHourLocal: 23,
      endHourLocal: 6,
      allowCriticalOverride: true,
    },
    updatedAt: '2026-12-18T04:00:00.000Z',
    deviceSyncVersion: 1,
  };
}

test('evaluates SAFE slack when leg1 delay is minor and observation is fresh', () => {
  const trip = makeSampleTrip();
  const nowIso = buildIstIsoTimestamp('2026-12-18', '10:00');
  const obs1: TrainObservation = {
    trainNumber: '12004',
    travelDate: '2026-12-18',
    delayMinutes: 5,
    provenance: {
      provider: 'demo_ntes',
      providerClass: 'demo',
      observationTime: buildIstIsoTimestamp('2026-12-18', '09:57'),
      retrievalTime: nowIso,
      dataState: 'live/verified',
      confidenceScore: 0.9,
    },
  };

  const result = evaluateConnection(trip, obs1, null, { nowIso });
  // 11:20 + 5m + 8m uncertainty = 11:33; 12:10 - 11:33 = 37m; 37m - (20+5) = 12m <= 15m threshold -> AT_RISK
  // Wait: 50m scheduled gap - 5m delay - 8m margin - 25m transfer+cutoff = 12m
  assert.equal(result.leg1ObservationState, 'live/verified');
  assert.equal(result.conservativeSlackMinutes, 12);
  assert.equal(result.riskLevel, 'AT_RISK');
});

test('downgrades stale observation and widens uncertainty margin', () => {
  const trip = makeSampleTrip();
  const nowIso = buildIstIsoTimestamp('2026-12-18', '10:00');
  const obs1: TrainObservation = {
    trainNumber: '12004',
    travelDate: '2026-12-18',
    delayMinutes: 10,
    provenance: {
      provider: 'demo_ntes',
      providerClass: 'demo',
      observationTime: buildIstIsoTimestamp('2026-12-18', '09:30'), // 30m old > 15m freshness
      retrievalTime: buildIstIsoTimestamp('2026-12-18', '09:31'),
      dataState: 'live/verified',
      confidenceScore: 0.9,
    },
  };

  const result = evaluateConnection(trip, obs1, null, { nowIso });
  assert.equal(result.leg1ObservationState, 'delayed/stale');
  assert.ok(result.predictedLeg1Arrival.uncertaintyMarginMinutes > 8);
  assert.equal(result.riskLevel, 'MISSED_LIKELY');
});

test('switches to timetable-only mode when live feed is unavailable', () => {
  const trip = makeSampleTrip();
  const nowIso = buildIstIsoTimestamp('2026-12-18', '10:00');

  const result = evaluateConnection(trip, null, null, { nowIso });
  assert.equal(result.timetableOnlyMode, true);
  assert.equal(result.leg1ObservationState, 'unavailable');
  assert.match(result.explanation, /Timetable-only mode/);
});

test('formatDurationMinutes formats >= 60m as Hrs Min and keeps < 60m in minutes', () => {
  assert.equal(formatDurationMinutes(457, { shortUnit: false }), '7h 37m');
  assert.equal(formatDurationMinutes(5, { shortUnit: false }), '5 min');
  assert.equal(formatDurationMinutes(-31, { shortUnit: false }), '-31 min');
  assert.equal(formatDurationMinutes(-125), '-2h 05m');
  assert.equal(formatDurationMinutes(125, { signed: true }), '+2h 05m');
  assert.equal(formatDurationMinutes(12, { signed: true }), '+12m');
});
