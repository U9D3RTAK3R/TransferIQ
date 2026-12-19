import {
  diffMinutes,
  type ConnectionEvaluation,
  type FallbackOption,
  type StationMetadata,
  type TrainObservation,
  type Trip,
} from '../../../backend/domain/index.ts';

export interface AlertRouteStopSnapshot {
  stationCode?: string;
  platform?: string;
}

export interface AlertRouteSnapshot {
  stops: AlertRouteStopSnapshot[];
}

export type DynamicAlertStatus =
  | 'SAFE'
  | 'WATCH'
  | 'AT_RISK'
  | 'MISSED_LIKELY'
  | 'TIMETABLE_ONLY';

export type DynamicAlertType =
  | 'RISK_THRESHOLD_CROSSED'
  | 'RISK_ESCALATED'
  | 'TIMETABLE_ONLY_ADVISORY'
  | 'PATCHY_DATA_ADVISORY';

export interface DynamicPolicyFactors {
  baseTransferMinutes: number;
  platformTransferPenalty: number;
  stationComplexityPenalty: number;
  platformLabel: string;
  baseHorizonMinutes: number;
  dataQualityPenalty: number;
  leg2QualityPenalty: number;
  platformUncertaintyPenalty: number;
  fallbackPenalty: number;
  thresholdReasons: string[];
}

export interface DynamicAlertPolicy {
  transferMinutes: number;
  thresholdMinutes: number;
  factors: DynamicPolicyFactors;
  reasons: string[];
  activeWindowStartIso: string;
  activeWindowEndIso: string;
}

export interface DynamicPolicyInput {
  trip: Trip;
  evaluation: ConnectionEvaluation;
  station: StationMetadata;
  leg1Observation: TrainObservation | null;
  leg2Observation: TrainObservation | null;
  leg1Snapshot: AlertRouteSnapshot | null;
  leg2Snapshot: AlertRouteSnapshot | null;
  fallbackOptions: FallbackOption[];
  nowIso: string;
}

export interface TripAlertState {
  status: DynamicAlertStatus;
  fingerprint: string;
  lastProcessedAtIso: string | null;
  lastNotifiedAtIso: string | null;
  lastNotifiedStatus: DynamicAlertStatus | null;
  lastNotifiedSlackMinutes: number | null;
  lastNotifiedFallbackTrain: string | null;
  pendingStatus: DynamicAlertStatus | null;
  pendingCount: number;
  pendingSinceIso: string | null;
}

export interface DynamicAlertEvaluation {
  shouldNotify: boolean;
  status: DynamicAlertStatus;
  alertType: DynamicAlertType;
  suppressedReason?: string;
  triggerReason: string;
  cooldownMinutes: number;
  inActiveWindow: boolean;
  nextState: TripAlertState;
}

function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function finiteNumber(value: unknown, fallback: number): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function findPlatform(
  snapshot: AlertRouteSnapshot | null,
  stationCode: string
): string | null {
  if (!snapshot || !stationCode) return null;
  const target = stationCode.toUpperCase();
  const stop = snapshot.stops?.find((s) => s.stationCode?.toUpperCase() === target);
  return stop?.platform ?? null;
}

function formatDurationShort(minutes: number): string {
  const abs = Math.abs(Math.round(minutes));
  if (abs < 60) return `${abs} min`;
  const hours = Math.floor(abs / 60);
  const rest = abs % 60;
  return rest === 0 ? `${hours} hr` : `${hours} hr ${rest} min`;
}

/**
 * Derive a per-trip transfer assumption and alert horizon from station layout,
 * platform data, live-data quality, and fallback availability.
 */
export function deriveDynamicPolicy(input: DynamicPolicyInput): DynamicAlertPolicy {
  const {
    trip,
    evaluation,
    station,
    leg1Snapshot,
    leg2Snapshot,
    fallbackOptions,
  } = input;

  const leg1Platform =
    findPlatform(leg1Snapshot, trip.interchange) ?? trip.leg1.platform ?? null;
  const leg2Platform =
    findPlatform(leg2Snapshot, trip.interchange) ?? trip.leg2.platform ?? null;

  let platformTransferPenalty = 4;
  let platformUncertaintyPenalty = 3;
  let platformLabel = 'Platforms not known yet';

  // The static station catalog omits platform counts for many stations (e.g. MLDT),
  // so treat missing metadata as a neutral station size instead of letting it become NaN.
  const platformCount = Math.max(1, Math.round(finiteNumber(station.platforms, 4)));
  const baseTransferMinutes = Math.max(
    8,
    Math.round(finiteNumber(station.defaultMinTransferMinutes, 20))
  );

  if (leg1Platform && leg2Platform) {
    if (leg1Platform === leg2Platform) {
      platformTransferPenalty = 0;
      platformUncertaintyPenalty = 0;
      platformLabel = `Same platform (Platform ${leg1Platform})`;
    } else {
      platformTransferPenalty = clampNumber(platformCount * 0.75, 4, 8);
      platformUncertaintyPenalty = 2;
      platformLabel = `Platform ${leg1Platform} → Platform ${leg2Platform}`;
    }
  }

  const stationComplexityPenalty = clampNumber((platformCount - 4) * 0.5, 0, 4);
  const transferMinutes = clampNumber(
    baseTransferMinutes + platformTransferPenalty + stationComplexityPenalty,
    8,
    45
  );

  const baseHorizonMinutes = 10;
  const reasons: string[] = [];

  let dataQualityPenalty = 0;
  if (evaluation.leg1ObservationState === 'live/verified') {
    dataQualityPenalty = evaluation.leg1Provenance.confidenceScore >= 0.85 ? 0 : 3;
    if (dataQualityPenalty > 0) reasons.push(`Lower-confidence live data +${dataQualityPenalty}m`);
  } else if (evaluation.leg1ObservationState === 'predicted') {
    dataQualityPenalty = 5;
    reasons.push(`Estimated first-train update +${dataQualityPenalty}m`);
  } else if (evaluation.leg1ObservationState === 'delayed/stale') {
    dataQualityPenalty = 6;
    reasons.push(`Stale first-train update +${dataQualityPenalty}m`);
  } else {
    dataQualityPenalty = 8;
    reasons.push(`No live first-train data +${dataQualityPenalty}m`);
  }

  const leg2QualityPenalty =
    evaluation.leg2ObservationState === 'live/verified'
      ? 0
      : evaluation.leg2ObservationState === 'delayed/stale'
        ? 3
        : 3;
  if (leg2QualityPenalty > 0) {
    reasons.push(`Second train not live-verified +${leg2QualityPenalty}m`);
  }

  if (platformUncertaintyPenalty > 0) {
    reasons.push(
      platformLabel === 'Platforms not known yet'
        ? `Platforms unknown +${platformUncertaintyPenalty}m`
        : `Different platforms +${platformUncertaintyPenalty}m`
    );
  }

  let fallbackPenalty = 0;
  if (fallbackOptions.length === 0) {
    fallbackPenalty = 8;
    reasons.push(`No later train found +${fallbackPenalty}m`);
  } else {
    const nextFallback = fallbackOptions[0];
    const fallbackGapMinutes = diffMinutes(
      nextFallback.scheduledDepartureIso,
      evaluation.leg2EffectiveDepartureIso
    );
    if (fallbackGapMinutes > 90) {
      fallbackPenalty = 5;
      reasons.push(`Next train is ${formatDurationShort(fallbackGapMinutes)} later +${fallbackPenalty}m`);
    } else if (fallbackGapMinutes > 45) {
      fallbackPenalty = 2;
      reasons.push(`Limited backup trains +${fallbackPenalty}m`);
    }
  }

  const thresholdMinutes = clampNumber(
    baseHorizonMinutes +
      dataQualityPenalty +
      leg2QualityPenalty +
      platformUncertaintyPenalty +
      fallbackPenalty,
    10,
    32
  );

  const activeWindowStartIso = new Date(
    Date.parse(trip.leg1.scheduledDepartureIso) - 120 * 60_000
  ).toISOString();
  const activeWindowEndIso =
    Date.parse(evaluation.leg2EffectiveDepartureIso) > Date.parse(trip.leg2.scheduledDepartureIso)
      ? evaluation.leg2EffectiveDepartureIso
      : trip.leg2.scheduledDepartureIso;

  return {
    transferMinutes,
    thresholdMinutes,
    reasons: [
      `Changing trains needs about ${transferMinutes}m (${baseTransferMinutes}m station estimate + ${platformTransferPenalty}m platform change + ${stationComplexityPenalty}m station size)`,
      `Alert limit is ${thresholdMinutes}m spare (${baseHorizonMinutes}m base${reasons.length > 0 ? ` + ${reasons.join(', ')}` : ''})`,
    ],
    activeWindowStartIso,
    activeWindowEndIso,
    factors: {
      baseTransferMinutes,
      platformTransferPenalty,
      stationComplexityPenalty,
      platformLabel,
      baseHorizonMinutes,
      dataQualityPenalty,
      leg2QualityPenalty,
      platformUncertaintyPenalty,
      fallbackPenalty,
      thresholdReasons: reasons,
    },
  };
}

export function classifyDynamicRisk(
  evaluation: ConnectionEvaluation,
  policy: DynamicAlertPolicy
): DynamicAlertStatus {
  const slack = evaluation.conservativeSlackMinutes;
  if (evaluation.timetableOnlyMode) {
    return slack <= policy.thresholdMinutes ? 'TIMETABLE_ONLY' : 'SAFE';
  }
  if (slack < 0) return 'MISSED_LIKELY';
  if (slack <= policy.thresholdMinutes) return 'AT_RISK';
  if (slack <= policy.thresholdMinutes + 5) return 'WATCH';
  return 'SAFE';
}

export function createEmptyTripAlertState(): TripAlertState {
  return {
    status: 'SAFE',
    fingerprint: '',
    lastProcessedAtIso: null,
    lastNotifiedAtIso: null,
    lastNotifiedStatus: null,
    lastNotifiedSlackMinutes: null,
    lastNotifiedFallbackTrain: null,
    pendingStatus: null,
    pendingCount: 0,
    pendingSinceIso: null,
  };
}

function statusRank(status: DynamicAlertStatus): number {
  if (status === 'MISSED_LIKELY') return 3;
  if (status === 'AT_RISK') return 2;
  if (status === 'TIMETABLE_ONLY') return 1;
  if (status === 'WATCH') return 1;
  return 0;
}

function isAlertable(status: DynamicAlertStatus): boolean {
  return status === 'AT_RISK' || status === 'MISSED_LIKELY' || status === 'TIMETABLE_ONLY';
}

function buildFingerprint(
  evaluation: ConnectionEvaluation,
  policy: DynamicAlertPolicy,
  status: DynamicAlertStatus,
  fallbackOptions: FallbackOption[]
): string {
  const nextFallback = fallbackOptions[0] ?? null;
  return [
    status,
    Math.round(evaluation.conservativeSlackMinutes / 2),
    evaluation.leg1ObservationState,
    evaluation.leg2ObservationState,
    evaluation.leg1Provenance.observationTime ?? '',
    evaluation.leg2Provenance.observationTime ?? '',
    policy.thresholdMinutes,
    policy.transferMinutes,
    nextFallback?.trainNumber ?? 'none',
    nextFallback?.scheduledDepartureIso ?? '',
  ].join('|');
}

function computeCooldownMinutes(
  policy: DynamicAlertPolicy,
  trip: Trip,
  status: DynamicAlertStatus,
  nowMs: number
): number {
  let cooldown = clampNumber(policy.thresholdMinutes * 1.5, 15, 40);
  const minutesToSecondTrain = Math.max(
    0,
    (Date.parse(trip.leg2.scheduledDepartureIso) - nowMs) / 60_000
  );
  if (minutesToSecondTrain <= 60) cooldown = Math.min(cooldown, 15);
  if (status === 'MISSED_LIKELY') cooldown = Math.min(cooldown, 15);
  if (status === 'TIMETABLE_ONLY') cooldown = Math.max(cooldown, 45);
  return cooldown;
}

export interface DynamicAlertInput {
  trip: Trip;
  evaluation: ConnectionEvaluation;
  policy: DynamicAlertPolicy;
  fallbackOptions: FallbackOption[];
  state: TripAlertState | null;
  nowIso: string;
}

/**
 * State machine deciding whether a risk observation should become a notification.
 * Pure and deterministic so it can be unit tested and reused by a future app/backend.
 */
export function evaluateDynamicAlert(input: DynamicAlertInput): DynamicAlertEvaluation {
  const { trip, evaluation, policy, fallbackOptions, nowIso } = input;
  const previous = input.state ?? createEmptyTripAlertState();
  const status = classifyDynamicRisk(evaluation, policy);
  const fingerprint = buildFingerprint(evaluation, policy, status, fallbackOptions);
  const nowMs = Date.parse(nowIso);
  const activeStartMs = Date.parse(policy.activeWindowStartIso);
  const activeEndMs = Date.parse(policy.activeWindowEndIso);
  const inActiveWindow = nowMs >= activeStartMs && nowMs <= activeEndMs;
  const cooldownMinutes = computeCooldownMinutes(policy, trip, status, nowMs);
  const fallbackTrain = fallbackOptions[0]?.trainNumber ?? null;

  const baseNext: TripAlertState = {
    ...previous,
    status,
    fingerprint,
    lastProcessedAtIso: nowIso,
  };

  const settleWithoutNotify = (reason: string, clearPending: boolean): DynamicAlertEvaluation => ({
    shouldNotify: false,
    status,
    alertType:
      status === 'TIMETABLE_ONLY' ? 'TIMETABLE_ONLY_ADVISORY' : 'RISK_THRESHOLD_CROSSED',
    suppressedReason: reason,
    triggerReason: reason,
    cooldownMinutes,
    inActiveWindow,
    nextState: {
      ...baseNext,
      pendingStatus: clearPending ? null : previous.pendingStatus,
      pendingCount: clearPending ? 0 : previous.pendingCount,
      pendingSinceIso: clearPending ? null : previous.pendingSinceIso,
    },
  });

  if (!isAlertable(status)) {
    const recovered =
      status === 'SAFE' &&
      evaluation.conservativeSlackMinutes >= policy.thresholdMinutes + 5;
    const nextState: TripAlertState = {
      ...baseNext,
      pendingStatus: null,
      pendingCount: 0,
      pendingSinceIso: null,
      lastNotifiedStatus: recovered ? null : previous.lastNotifiedStatus,
      lastNotifiedSlackMinutes: recovered ? null : previous.lastNotifiedSlackMinutes,
      lastNotifiedFallbackTrain: recovered ? null : previous.lastNotifiedFallbackTrain,
    };
    return {
      shouldNotify: false,
      status,
      alertType: 'RISK_THRESHOLD_CROSSED',
      suppressedReason:
        status === 'WATCH'
          ? `Spare time (${evaluation.conservativeSlackMinutes}m) is approaching the ${policy.thresholdMinutes}m alert limit.`
          : `Spare time (${evaluation.conservativeSlackMinutes}m) is above the ${policy.thresholdMinutes}m alert limit.`,
      triggerReason: 'No alert needed.',
      cooldownMinutes,
      inActiveWindow,
      nextState,
    };
  }

  if (!inActiveWindow) {
    const reason =
      nowMs < activeStartMs
        ? 'Trip is outside the automatic alert window (alerts start 2 hours before the first train).'
        : 'The second train has already departed.';
    return {
      shouldNotify: false,
      status,
      alertType:
        status === 'TIMETABLE_ONLY' ? 'TIMETABLE_ONLY_ADVISORY' : 'RISK_THRESHOLD_CROSSED',
      suppressedReason: reason,
      triggerReason: reason,
      cooldownMinutes,
      inActiveWindow,
      nextState: {
        ...baseNext,
        fingerprint: previous.fingerprint,
        pendingStatus: null,
        pendingCount: 0,
        pendingSinceIso: null,
      },
    };
  }

  if (fingerprint === previous.fingerprint && previous.pendingStatus !== status) {
    return settleWithoutNotify('No material change since the last check.', false);
  }

  const slack = evaluation.conservativeSlackMinutes;
  const immediateMissed =
    status === 'MISSED_LIKELY' &&
    slack <= -5 &&
    evaluation.leg1ObservationState === 'live/verified';
  const immediateAtRisk =
    status === 'AT_RISK' &&
    slack <= policy.thresholdMinutes - 5 &&
    evaluation.leg1ObservationState === 'live/verified';
  const requiresConfirmation =
    !immediateMissed && !immediateAtRisk && status !== 'MISSED_LIKELY' && status !== 'AT_RISK'
      ? true
      : status === 'MISSED_LIKELY'
        ? !immediateMissed
        : status === 'AT_RISK'
          ? !immediateAtRisk
          : true;

  const pendingSinceMs = previous.pendingSinceIso
    ? Date.parse(previous.pendingSinceIso)
    : null;
  const pendingFresh =
    previous.pendingStatus === status &&
    pendingSinceMs !== null &&
    nowMs - pendingSinceMs <= 10 * 60_000;
  const pendingCount = pendingFresh ? previous.pendingCount + 1 : 1;
  const pendingSinceIso = pendingFresh ? previous.pendingSinceIso : nowIso;

  if (requiresConfirmation && pendingCount < 2) {
    return {
      shouldNotify: false,
      status,
      alertType:
        status === 'TIMETABLE_ONLY' ? 'TIMETABLE_ONLY_ADVISORY' : 'RISK_THRESHOLD_CROSSED',
      suppressedReason: 'Waiting for a second reading to confirm this patchy update.',
      triggerReason: 'Risk signal needs confirmation.',
      cooldownMinutes,
      inActiveWindow,
      nextState: {
        ...baseNext,
        pendingStatus: status,
        pendingCount,
        pendingSinceIso,
      },
    };
  }

  const lastNotifiedAtMs = previous.lastNotifiedAtIso
    ? Date.parse(previous.lastNotifiedAtIso)
    : null;
  const elapsedMinutes =
    lastNotifiedAtMs !== null ? Math.max(0, (nowMs - lastNotifiedAtMs) / 60_000) : Infinity;
  const prevStatus = previous.lastNotifiedStatus;
  const prevSlack = previous.lastNotifiedSlackMinutes;
  const statusEscalated =
    prevStatus !== null && statusRank(status) > statusRank(prevStatus);
  const escalationDrop = Math.max(8, Math.round(policy.thresholdMinutes * 0.5));
  const significantSlackDrop =
    prevSlack !== null && prevSlack - slack >= escalationDrop;
  const fallbackChanged =
    statusRank(status) >= 2 &&
    prevStatus !== null &&
    statusRank(prevStatus) >= 2 &&
    fallbackTrain !== previous.lastNotifiedFallbackTrain;
  const bypassCooldown =
    statusEscalated || significantSlackDrop || fallbackChanged;

  if (lastNotifiedAtMs !== null && elapsedMinutes < cooldownMinutes && !bypassCooldown) {
    const remaining = Math.ceil(cooldownMinutes - elapsedMinutes);
    return settleWithoutNotify(
      `Duplicate alert suppressed: ${Math.round(elapsedMinutes)}m since last alert, cooldown is ${cooldownMinutes}m (${remaining}m left).`,
      true
    );
  }

  const isPatchy =
    evaluation.leg1ObservationState === 'delayed/stale' ||
    evaluation.leg1ObservationState === 'predicted' ||
    evaluation.leg2ObservationState === 'delayed/stale' ||
    evaluation.leg2ObservationState === 'predicted';

  const alertType: DynamicAlertType =
    status === 'TIMETABLE_ONLY'
      ? 'TIMETABLE_ONLY_ADVISORY'
      : statusEscalated || significantSlackDrop || fallbackChanged
        ? 'RISK_ESCALATED'
        : isPatchy
          ? 'PATCHY_DATA_ADVISORY'
          : 'RISK_THRESHOLD_CROSSED';

  let triggerReason: string;
  if (status === 'TIMETABLE_ONLY') {
    triggerReason = 'Live data is unavailable and the timetable shows a tight connection.';
  } else if (statusEscalated && prevStatus) {
    triggerReason = `Risk increased from ${prevStatus.toLowerCase().replace('_', ' ')} to ${status.toLowerCase().replace('_', ' ')}.`;
  } else if (significantSlackDrop && prevSlack !== null) {
    triggerReason = `Worst-case spare time dropped by ${Math.round(prevSlack - slack)}m since the last alert.`;
  } else if (fallbackChanged) {
    triggerReason = 'The next train option changed since the last alert.';
  } else if (isPatchy) {
    triggerReason = 'Live data is patchy, so the alert uses a wider safety margin.';
  } else {
    triggerReason = `Worst-case spare time (${slack}m) is below the ${policy.thresholdMinutes}m alert limit.`;
  }

  return {
    shouldNotify: true,
    status,
    alertType,
    triggerReason,
    cooldownMinutes,
    inActiveWindow,
    nextState: {
      ...baseNext,
      lastNotifiedAtIso: nowIso,
      lastNotifiedStatus: status,
      lastNotifiedSlackMinutes: slack,
      lastNotifiedFallbackTrain: fallbackTrain,
      pendingStatus: null,
      pendingCount: 0,
      pendingSinceIso: null,
    },
  };
}
