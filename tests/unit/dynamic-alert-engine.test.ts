import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildIstIsoTimestamp,
  evaluateConnection,
  type FallbackOption,
  type StationMetadata,
  type TrainObservation,
  type Trip,
} from '../../backend/domain/index.ts';
import {
  classifyDynamicRisk,
  deriveDynamicPolicy,
  evaluateDynamicAlert,
  type AlertRouteSnapshot,
  type DynamicAlertEvaluation,
} from '../../frontend/src/notifications/dynamic-alert-engine.ts';
import { buildConnectionAlertCopy } from '../../frontend/src/notifications/alert-sender.ts';

const TRAVEL_DATE = '2026-12-18';

function makeTrip(): Trip {
  return {
    tripId: 'trip-dynamic-1',
    origin: 'NDLS',
    interchange: 'CNB',
    destination: 'LKO',
    travelDate: TRAVEL_DATE,
    leg1: {
      trainNumber: '12004',
      trainName: 'Swarna Shatabdi',
      boardingStation: 'NDLS',
      alightingStation: 'CNB',
      scheduledDepartureIso: buildIstIsoTimestamp(TRAVEL_DATE, '06:10'),
      scheduledArrivalIso: buildIstIsoTimestamp(TRAVEL_DATE, '11:20'),
    },
    leg2: {
      trainNumber: '12420',
      trainName: 'Gomti Express',
      boardingStation: 'CNB',
      alightingStation: 'LKO',
      scheduledDepartureIso: buildIstIsoTimestamp(TRAVEL_DATE, '12:10'),
      scheduledArrivalIso: buildIstIsoTimestamp(TRAVEL_DATE, '13:45'),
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

function makeStation(): StationMetadata {
  return {
    code: 'CNB',
    name: 'Kanpur Central',
    platforms: 4,
    defaultMinTransferMinutes: 12,
    transferTimeSource: 'verified_station_data',
    accessibilityBufferMinutes: 0,
    boardingCutoffMinutes: 5,
  };
}

function makeObservation(
  trainNumber: string,
  delayMinutes: number,
  observationTimeIso: string,
  overrides: Partial<TrainObservation['provenance']> = {}
): TrainObservation {
  return {
    trainNumber,
    travelDate: TRAVEL_DATE,
    delayMinutes,
    provenance: {
      provider: 'demo_ntes',
      providerClass: 'demo',
      observationTime: observationTimeIso,
      retrievalTime: observationTimeIso,
      dataState: 'live/verified',
      confidenceScore: 0.95,
      ...overrides,
    },
  };
}

function makeSnapshot(trainNumber: string, platform: string): AlertRouteSnapshot {
  return {
    stops: [{ stationCode: 'CNB', platform }],
  };
}

function makeFallback(departureTime: string, trainNumber = '12180'): FallbackOption {
  return {
    trainNumber,
    trainName: 'Agra - Lucknow Intercity',
    departureStation: 'CNB',
    arrivalStation: 'LKO',
    scheduledDepartureIso: buildIstIsoTimestamp(TRAVEL_DATE, departureTime),
    scheduledArrivalIso: buildIstIsoTimestamp(TRAVEL_DATE, '14:35'),
    platform: '5',
    liveStatusAvailable: false,
    dataState: 'unavailable',
    provenanceNote: 'Static timetable only',
  };
}

function evaluateScenario(options: {
  nowTime?: string;
  leg1Delay?: number;
  leg1ObservationTime?: string;
  leg1Overrides?: Partial<TrainObservation['provenance']>;
  leg1Platform?: string;
  leg2Platform?: string;
  fallbacks?: FallbackOption[];
}) {
  const trip = makeTrip();
  const nowIso = buildIstIsoTimestamp(TRAVEL_DATE, options.nowTime ?? '10:15');
  const leg1ObservationTime =
    options.leg1ObservationTime ?? buildIstIsoTimestamp(TRAVEL_DATE, '10:12');
  const leg1Observation = makeObservation(
    '12004',
    options.leg1Delay ?? 0,
    leg1ObservationTime,
    options.leg1Overrides
  );
  const leg2Observation = makeObservation(
    '12420',
    0,
    buildIstIsoTimestamp(TRAVEL_DATE, '10:12')
  );
  const leg1Snapshot = makeSnapshot('12004', options.leg1Platform ?? '3');
  const leg2Snapshot = makeSnapshot('12420', options.leg2Platform ?? '3');
  const fallbackOptions = options.fallbacks ?? [makeFallback('12:30')];
  const station = makeStation();

  const baseEvaluation = evaluateConnection(trip, leg1Observation, leg2Observation, { nowIso });
  const policy = deriveDynamicPolicy({
    trip,
    evaluation: baseEvaluation,
    station,
    leg1Observation,
    leg2Observation,
    leg1Snapshot,
    leg2Snapshot,
    fallbackOptions,
    nowIso,
  });
  const effectiveTrip: Trip = {
    ...trip,
    minTransferMinutes: policy.transferMinutes,
    alertThresholdMinutes: policy.thresholdMinutes,
  };
  const evaluation = evaluateConnection(effectiveTrip, leg1Observation, leg2Observation, {
    nowIso,
  });

  return { trip: effectiveTrip, policy, evaluation, fallbackOptions, nowIso };
}

test('safe fresh live connection does not notify', () => {
  const { trip, policy, evaluation, fallbackOptions, nowIso } = evaluateScenario({
    leg1Delay: 5,
  });

  assert.equal(policy.transferMinutes, 12);
  assert.equal(policy.thresholdMinutes, 10);
  assert.equal(evaluation.riskLevel, 'SAFE');
  assert.equal(classifyDynamicRisk(evaluation, policy), 'SAFE');

  const result = evaluateDynamicAlert({
    trip,
    evaluation,
    policy,
    fallbackOptions,
    state: null,
    nowIso,
  });

  assert.equal(result.shouldNotify, false);
  assert.equal(result.status, 'SAFE');
  assert.match(result.suppressedReason ?? '', /above the 10m alert limit/);
});

test('marginal AT_RISK needs a second reading, then suppresses unchanged polls', () => {
  const { trip, policy, evaluation, fallbackOptions, nowIso } = evaluateScenario({
    leg1Delay: 17,
  });
  assert.equal(policy.thresholdMinutes, 10);
  assert.equal(evaluation.conservativeSlackMinutes, 8);
  assert.equal(classifyDynamicRisk(evaluation, policy), 'AT_RISK');

  const first = evaluateDynamicAlert({
    trip,
    evaluation,
    policy,
    fallbackOptions,
    state: null,
    nowIso,
  });
  assert.equal(first.shouldNotify, false);
  assert.equal(first.nextState.pendingStatus, 'AT_RISK');
  assert.equal(first.nextState.pendingCount, 1);
  assert.match(first.suppressedReason ?? '', /second reading/);

  const second = evaluateDynamicAlert({
    trip,
    evaluation,
    policy,
    fallbackOptions,
    state: first.nextState,
    nowIso: new Date(Date.parse(nowIso) + 60_000).toISOString(),
  });
  assert.equal(second.shouldNotify, true);
  assert.equal(second.alertType, 'RISK_THRESHOLD_CROSSED');
  assert.equal(second.nextState.pendingCount, 0);

  const third = evaluateDynamicAlert({
    trip,
    evaluation,
    policy,
    fallbackOptions,
    state: second.nextState,
    nowIso: new Date(Date.parse(nowIso) + 120_000).toISOString(),
  });
  assert.equal(third.shouldNotify, false);
  assert.match(third.suppressedReason ?? '', /No material change/);
});

test('risk escalation bypasses cooldown', () => {
  const firstScenario = evaluateScenario({ leg1Delay: 22 });
  const first = evaluateDynamicAlert({
    trip: firstScenario.trip,
    evaluation: firstScenario.evaluation,
    policy: firstScenario.policy,
    fallbackOptions: firstScenario.fallbackOptions,
    state: null,
    nowIso: firstScenario.nowIso,
  });
  assert.equal(first.shouldNotify, true);
  assert.equal(first.status, 'AT_RISK');
  assert.equal(first.alertType, 'RISK_THRESHOLD_CROSSED');

  const secondScenario = evaluateScenario({
    nowTime: '10:18',
    leg1Delay: 30,
    leg1ObservationTime: buildIstIsoTimestamp(TRAVEL_DATE, '10:16'),
  });
  assert.equal(secondScenario.evaluation.conservativeSlackMinutes, -5);
  assert.equal(classifyDynamicRisk(secondScenario.evaluation, secondScenario.policy), 'MISSED_LIKELY');

  const escalated = evaluateDynamicAlert({
    trip: secondScenario.trip,
    evaluation: secondScenario.evaluation,
    policy: secondScenario.policy,
    fallbackOptions: secondScenario.fallbackOptions,
    state: first.nextState,
    nowIso: secondScenario.nowIso,
  });
  assert.equal(escalated.shouldNotify, true);
  assert.equal(escalated.alertType, 'RISK_ESCALATED');
  assert.match(escalated.triggerReason, /Risk increased/);
});

test('stale/patchy updates widen the threshold and trigger a patchy-data advisory', () => {
  const live = evaluateScenario({ leg1Delay: 0 });
  const stale = evaluateScenario({
    leg1Delay: 2,
    leg1ObservationTime: buildIstIsoTimestamp(TRAVEL_DATE, '09:45'),
  });

  assert.equal(live.evaluation.leg1ObservationState, 'live/verified');
  assert.equal(stale.evaluation.leg1ObservationState, 'delayed/stale');
  assert.ok(
    stale.policy.thresholdMinutes > live.policy.thresholdMinutes,
    'stale data should widen the alert horizon'
  );
  assert.ok(
    stale.policy.factors.thresholdReasons.some((reason) => /Stale first-train update/.test(reason))
  );
  assert.equal(classifyDynamicRisk(stale.evaluation, stale.policy), 'AT_RISK');

  const first = evaluateDynamicAlert({
    trip: stale.trip,
    evaluation: stale.evaluation,
    policy: stale.policy,
    fallbackOptions: stale.fallbackOptions,
    state: null,
    nowIso: stale.nowIso,
  });
  assert.equal(first.shouldNotify, false);

  const second = evaluateDynamicAlert({
    trip: stale.trip,
    evaluation: stale.evaluation,
    policy: stale.policy,
    fallbackOptions: stale.fallbackOptions,
    state: first.nextState,
    nowIso: new Date(Date.parse(stale.nowIso) + 60_000).toISOString(),
  });
  assert.equal(second.shouldNotify, true);
  assert.equal(second.alertType, 'PATCHY_DATA_ADVISORY');
  assert.match(second.triggerReason, /patchy/);
});

test('missing fallback raises threshold and fallback loss escalates during cooldown', () => {
  const withFallback = evaluateScenario({ leg1Delay: 17, fallbacks: [makeFallback('12:30')] });
  const noFallback = evaluateScenario({ leg1Delay: 17, fallbacks: [] });
  assert.equal(withFallback.policy.thresholdMinutes, 10);
  assert.equal(noFallback.policy.thresholdMinutes, 18);
  assert.ok(
    noFallback.policy.factors.thresholdReasons.some((reason) => /No later train found/.test(reason))
  );

  const firstScenario = evaluateScenario({ leg1Delay: 22, fallbacks: [makeFallback('12:30')] });
  const first = evaluateDynamicAlert({
    trip: firstScenario.trip,
    evaluation: firstScenario.evaluation,
    policy: firstScenario.policy,
    fallbackOptions: firstScenario.fallbackOptions,
    state: null,
    nowIso: firstScenario.nowIso,
  });
  assert.equal(first.shouldNotify, true);
  assert.equal(first.nextState.lastNotifiedFallbackTrain, '12180');

  const secondScenario = evaluateScenario({
    nowTime: '10:18',
    leg1Delay: 22,
    leg1ObservationTime: buildIstIsoTimestamp(TRAVEL_DATE, '10:16'),
    fallbacks: [],
  });
  const second = evaluateDynamicAlert({
    trip: secondScenario.trip,
    evaluation: secondScenario.evaluation,
    policy: secondScenario.policy,
    fallbackOptions: secondScenario.fallbackOptions,
    state: first.nextState,
    nowIso: secondScenario.nowIso,
  });
  assert.equal(second.shouldNotify, true);
  assert.equal(second.alertType, 'RISK_ESCALATED');
  assert.match(second.triggerReason, /next train option changed/);
});

test('different platforms increase transfer time and threshold', () => {
  const samePlatform = evaluateScenario({ leg1Platform: '3', leg2Platform: '3' });
  const differentPlatform = evaluateScenario({ leg1Platform: '3', leg2Platform: '7' });

  assert.equal(samePlatform.policy.transferMinutes, 12);
  assert.equal(samePlatform.policy.factors.platformTransferPenalty, 0);
  assert.equal(samePlatform.policy.factors.platformLabel, 'Same platform (Platform 3)');

  assert.ok(differentPlatform.policy.transferMinutes > samePlatform.policy.transferMinutes);
  assert.ok(differentPlatform.policy.thresholdMinutes > samePlatform.policy.thresholdMinutes);
  assert.ok(differentPlatform.policy.factors.platformTransferPenalty > 0);
  assert.equal(differentPlatform.policy.factors.platformLabel, 'Platform 3 → Platform 7');
});

test('no alert before the active trip window, then alerts once the window opens', () => {
  const early = evaluateScenario({
    nowTime: '03:30',
    leg1Delay: 22,
    leg1ObservationTime: buildIstIsoTimestamp(TRAVEL_DATE, '03:27'),
  });
  assert.equal(classifyDynamicRisk(early.evaluation, early.policy), 'AT_RISK');

  const blocked = evaluateDynamicAlert({
    trip: early.trip,
    evaluation: early.evaluation,
    policy: early.policy,
    fallbackOptions: early.fallbackOptions,
    state: null,
    nowIso: early.nowIso,
  });
  assert.equal(blocked.shouldNotify, false);
  assert.equal(blocked.inActiveWindow, false);
  assert.match(blocked.suppressedReason ?? '', /outside the automatic alert window/);

  const active = evaluateScenario({
    nowTime: '04:15',
    leg1Delay: 22,
    leg1ObservationTime: buildIstIsoTimestamp(TRAVEL_DATE, '04:12'),
  });
  const opened = evaluateDynamicAlert({
    trip: active.trip,
    evaluation: active.evaluation,
    policy: active.policy,
    fallbackOptions: active.fallbackOptions,
    state: blocked.nextState,
    nowIso: active.nowIso,
  });
  assert.equal(opened.shouldNotify, true);
  assert.equal(opened.status, 'AT_RISK');
});

test('alert copy explains the dynamic limit and next train', () => {
  const scenario = evaluateScenario({ leg1Delay: 22 });
  const result: DynamicAlertEvaluation = evaluateDynamicAlert({
    trip: scenario.trip,
    evaluation: scenario.evaluation,
    policy: scenario.policy,
    fallbackOptions: scenario.fallbackOptions,
    state: null,
    nowIso: scenario.nowIso,
  });
  assert.equal(result.shouldNotify, true);

  const copy = buildConnectionAlertCopy({
    trip: scenario.trip,
    evaluation: scenario.evaluation,
    policy: scenario.policy,
    alertType: result.alertType,
    triggerReason: result.triggerReason,
    nextFallback: scenario.fallbackOptions[0] ?? null,
    leg1DelayMinutes: 22,
  });

  assert.match(copy.title, /NDLS → CNB → LKO/);
  assert.match(copy.body, /12m transfer/);
  assert.match(copy.body, /alert limit 10m/);
  assert.match(copy.body, /12180/);
  assert.match(copy.body, /Platform 5/);
  assert.match(copy.body, /Advisory only/);
  assert.match(copy.toastMessage, /Next train/);
});

test('missing station platform metadata (e.g. MLDT) stays finite', () => {
  const scenario = evaluateScenario({ leg1Delay: 0 });
  const trip = makeTrip();
  const station = makeStation() as StationMetadata & { platforms?: number };
  station.defaultMinTransferMinutes = 20;
  const nowIso = buildIstIsoTimestamp(TRAVEL_DATE, '10:15');
  const obs = makeObservation('12004', 0, buildIstIsoTimestamp(TRAVEL_DATE, '10:12'));
  const baseEvaluation = evaluateConnection(trip, obs, null, { nowIso });
  // Simulate the static catalog entry for MLDT, which omits `platforms`.
  delete (station as { platforms?: number }).platforms;

  const policy = deriveDynamicPolicy({
    trip,
    evaluation: baseEvaluation,
    station,
    leg1Observation: obs,
    leg2Observation: null,
    leg1Snapshot: null,
    leg2Snapshot: null,
    fallbackOptions: scenario.fallbackOptions,
    nowIso,
  });

  assert.ok(Number.isFinite(policy.transferMinutes));
  assert.ok(Number.isFinite(policy.thresholdMinutes));
  assert.equal(policy.transferMinutes, 24);
  assert.ok(policy.transferMinutes >= 8 && policy.transferMinutes <= 45);
  assert.match(policy.reasons[0] ?? '', /needs about 24m/);
});
