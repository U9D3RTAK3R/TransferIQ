import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildIstIsoTimestamp,
  evaluateConnection,
  type TrainObservation,
  type Trip,
} from '../../backend/domain/index.ts';
import { evaluateAlertPolicy } from '../../backend/notifications/policy.ts';

function makeTrip(): Trip {
  return {
    tripId: 'trip-notif-1',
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

test('suppresses duplicate alert within cooldown unless severity escalates', () => {
  const trip = makeTrip();
  const nowIso = buildIstIsoTimestamp('2026-12-18', '10:15');
  const obs: TrainObservation = {
    trainNumber: '12004',
    travelDate: '2026-12-18',
    delayMinutes: 15,
    provenance: {
      provider: 'demo_ntes',
      providerClass: 'demo',
      observationTime: buildIstIsoTimestamp('2026-12-18', '10:12'),
      retrievalTime: nowIso,
      dataState: 'live/verified',
      confidenceScore: 0.9,
    },
  };

  const evalAtRisk = evaluateConnection(trip, obs, null, { nowIso });
  assert.equal(evalAtRisk.riskLevel, 'AT_RISK');

  // First alert fires
  const first = evaluateAlertPolicy(trip, evalAtRisk, [], null, { nowIso });
  assert.equal(first.shouldNotify, true);

  // Duplicate 5m later at same risk level is suppressed
  const laterIso = buildIstIsoTimestamp('2026-12-18', '10:20');
  const duplicate = evaluateAlertPolicy(
    trip,
    { ...evalAtRisk, evaluatedAt: laterIso },
    [],
    {
      lastSentAtIso: nowIso,
      lastRiskLevel: 'AT_RISK',
      lastConservativeSlackMinutes: evalAtRisk.conservativeSlackMinutes,
    },
    { nowIso: laterIso }
  );
  assert.equal(duplicate.shouldNotify, false);
  assert.match(duplicate.suppressedReason ?? '', /Duplicate alert suppressed/);

  // Escalation to MISSED_LIKELY overrides cooldown
  const severeObs: TrainObservation = { ...obs, delayMinutes: 40 };
  const evalMissed = evaluateConnection(trip, severeObs, null, { nowIso: laterIso });
  assert.equal(evalMissed.riskLevel, 'MISSED_LIKELY');

  const escalated = evaluateAlertPolicy(
    trip,
    evalMissed,
    [],
    {
      lastSentAtIso: nowIso,
      lastRiskLevel: 'AT_RISK',
      lastConservativeSlackMinutes: evalAtRisk.conservativeSlackMinutes,
    },
    { nowIso: laterIso }
  );
  assert.equal(escalated.shouldNotify, true);
  assert.equal(escalated.alertType, 'RISK_ESCALATED');
});
