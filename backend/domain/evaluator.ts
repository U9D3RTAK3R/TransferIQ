import type {
  ArrivalInterval,
  ConnectionEvaluation,
  DataState,
  Provenance,
  RiskLevel,
  TrainObservation,
  Trip,
} from './models.ts';
import {
  addMinutesIso,
  BASE_RECOVERY_MARGIN_MINUTES,
  BASE_UNCERTAINTY_MARGIN_MINUTES,
  DEFAULT_FRESHNESS_WINDOW_MINUTES,
  DEFAULT_STALE_MAX_MINUTES,
  diffMinutes,
  formatDurationMinutes,
} from './time.ts';

export interface EvaluationOptions {
  nowIso?: string;
  freshnessWindowMinutes?: number;
  staleMaxMinutes?: number;
}

/**
 * Evaluate observation freshness and downgrade stale/missing observations.
 * Never promotes a crowdsourced_experimental source to official live status.
 */
export function assessObservationFreshness(
  observation: TrainObservation | null | undefined,
  nowIso: string,
  freshnessWindowMinutes = DEFAULT_FRESHNESS_WINDOW_MINUTES,
  staleMaxMinutes = DEFAULT_STALE_MAX_MINUTES
): { effectiveState: DataState; ageMinutes: number | null; provenance: Provenance } {
  if (!observation || observation.provenance.dataState === 'unavailable') {
    return {
      effectiveState: 'unavailable',
      ageMinutes: null,
      provenance: observation?.provenance ?? {
        provider: 'static_timetable_only',
        providerClass: 'timetable',
        observationTime: null,
        retrievalTime: nowIso,
        dataState: 'unavailable',
        confidenceScore: 0.25,
        note: 'No live observation available; operating in timetable-only mode.',
      },
    };
  }

  if (observation.provenance.providerClass === 'crowdsourced_experimental') {
    return {
      effectiveState: 'predicted',
      ageMinutes: observation.provenance.observationTime
        ? Math.max(0, diffMinutes(nowIso, observation.provenance.observationTime))
        : null,
      provenance: {
        ...observation.provenance,
        dataState: 'predicted',
        note: 'Experimental crowdsourced estimate; separate from official railway feeds.',
      },
    };
  }

  const obsTime = observation.provenance.observationTime ?? observation.provenance.retrievalTime;
  const ageMinutes = Math.max(0, diffMinutes(nowIso, obsTime));

  if (ageMinutes > staleMaxMinutes) {
    return {
      effectiveState: 'unavailable',
      ageMinutes,
      provenance: {
        ...observation.provenance,
        dataState: 'unavailable',
        confidenceScore: 0.2,
        note: `Observation expired (${ageMinutes}m old > ${staleMaxMinutes}m limit); switched to timetable-only mode.`,
      },
    };
  }

  if (ageMinutes > freshnessWindowMinutes) {
    return {
      effectiveState: 'delayed/stale',
      ageMinutes,
      provenance: {
        ...observation.provenance,
        dataState: 'delayed/stale',
        confidenceScore: Math.max(0.35, Number((observation.provenance.confidenceScore * 0.65).toFixed(2))),
        note: `Observation is stale (${ageMinutes}m old > ${freshnessWindowMinutes}m freshness window); uncertainty widened.`,
      },
    };
  }

  return {
    effectiveState: observation.provenance.dataState === 'predicted' ? 'predicted' : 'live/verified',
    ageMinutes,
    provenance: {
      ...observation.provenance,
      dataState: observation.provenance.dataState === 'predicted' ? 'predicted' : 'live/verified',
    },
  };
}

/**
 * Estimate a train arrival interval rather than a falsely precise single timestamp.
 */
export function estimateArrivalInterval(
  scheduledArrivalIso: string,
  delayMinutes: number,
  effectiveState: DataState,
  ageMinutes: number | null
): ArrivalInterval {
  if (effectiveState === 'unavailable') {
    const fallbackMargin = 20;
    return {
      earliestIso: scheduledArrivalIso,
      expectedIso: scheduledArrivalIso,
      latestIso: addMinutesIso(scheduledArrivalIso, fallbackMargin),
      uncertaintyMarginMinutes: fallbackMargin,
    };
  }

  const stalenessPenalty =
    effectiveState === 'delayed/stale' && ageMinutes !== null
      ? Math.min(25, Math.max(5, Math.round(ageMinutes * 0.5)))
      : 0;

  const uncertaintyMargin = BASE_UNCERTAINTY_MARGIN_MINUTES + stalenessPenalty;
  const expectedIso = addMinutesIso(scheduledArrivalIso, delayMinutes);
  const earliestIso = addMinutesIso(expectedIso, -BASE_RECOVERY_MARGIN_MINUTES);
  const latestIso = addMinutesIso(expectedIso, uncertaintyMargin);

  return {
    earliestIso,
    expectedIso,
    latestIso,
    uncertaintyMarginMinutes: uncertaintyMargin,
  };
}

/**
 * Compute transfer slack:
 *   slack = second-train departure - first-train predicted arrival - minimum transfer time (- boarding cutoff)
 */
export function evaluateConnection(
  trip: Trip,
  leg1Observation: TrainObservation | null | undefined,
  leg2Observation: TrainObservation | null | undefined,
  options: EvaluationOptions = {}
): ConnectionEvaluation {
  const nowIso = options.nowIso ?? new Date().toISOString();
  const freshnessWindow = options.freshnessWindowMinutes ?? DEFAULT_FRESHNESS_WINDOW_MINUTES;
  const staleMax = options.staleMaxMinutes ?? DEFAULT_STALE_MAX_MINUTES;

  const leg1Fresh = assessObservationFreshness(leg1Observation, nowIso, freshnessWindow, staleMax);
  const leg2Fresh = assessObservationFreshness(leg2Observation, nowIso, freshnessWindow, staleMax);

  const leg1Delay = leg1Fresh.effectiveState === 'unavailable' ? 0 : leg1Observation?.delayMinutes ?? 0;
  const leg2Delay = leg2Fresh.effectiveState === 'unavailable' ? 0 : leg2Observation?.delayMinutes ?? 0;

  const predictedLeg1Arrival = estimateArrivalInterval(
    trip.leg1.scheduledArrivalIso,
    leg1Delay,
    leg1Fresh.effectiveState,
    leg1Fresh.ageMinutes
  );

  // Conservative: only credit Leg 2 departure delay if it's live/verified; otherwise rely on scheduled departure.
  const leg2EffectiveDepartureIso =
    leg2Fresh.effectiveState === 'live/verified' && leg2Delay > 0
      ? addMinutesIso(trip.leg2.scheduledDepartureIso, leg2Delay)
      : trip.leg2.scheduledDepartureIso;

  const requiredAllowance = trip.minTransferMinutes + trip.boardingCutoffMinutes;

  const optimisticSlackMinutes =
    diffMinutes(leg2EffectiveDepartureIso, predictedLeg1Arrival.earliestIso) - requiredAllowance;
  const conservativeSlackMinutes =
    diffMinutes(leg2EffectiveDepartureIso, predictedLeg1Arrival.latestIso) - requiredAllowance;

  const timetableOnlyMode = leg1Fresh.effectiveState === 'unavailable';

  let riskLevel: RiskLevel;
  if (timetableOnlyMode) {
    riskLevel = conservativeSlackMinutes <= trip.alertThresholdMinutes ? 'AT_RISK' : 'TIMETABLE_ONLY';
  } else if (conservativeSlackMinutes < 0) {
    riskLevel = 'MISSED_LIKELY';
  } else if (conservativeSlackMinutes <= trip.alertThresholdMinutes) {
    riskLevel = 'AT_RISK';
  } else {
    riskLevel = 'SAFE';
  }

  const transferLabel =
    trip.transferTimeSource === 'verified_station_data'
      ? 'verified station transfer'
      : 'user-configurable transfer estimate';

  const formattedSlack = formatDurationMinutes(conservativeSlackMinutes);
  const formattedDelay = leg1Delay === 0 ? '+0m' : formatDurationMinutes(leg1Delay, { signed: true });
  const explanation = timetableOnlyMode
    ? `Timetable-only mode (live feed unavailable). Based on schedule, conservative slack at ${trip.interchange} is ${formattedSlack} (transfer: ${formatDurationMinutes(trip.minTransferMinutes)} ${transferLabel} + ${trip.boardingCutoffMinutes}m boarding cutoff).`
    : `Train ${trip.leg1.trainNumber} delay ${formattedDelay} (${leg1Fresh.effectiveState}, source: ${leg1Fresh.provenance.provider}). Predicted arrival window adds ±${predictedLeg1Arrival.uncertaintyMarginMinutes}m uncertainty; conservative slack before ${trip.leg2.trainNumber} is ${formattedSlack} (transfer: ${formatDurationMinutes(trip.minTransferMinutes)} ${transferLabel} + ${trip.boardingCutoffMinutes}m cutoff).`;

  return {
    tripId: trip.tripId,
    evaluatedAt: nowIso,
    leg1ObservationState: leg1Fresh.effectiveState,
    leg2ObservationState: leg2Fresh.effectiveState,
    leg1Provenance: leg1Fresh.provenance,
    leg2Provenance: leg2Fresh.provenance,
    predictedLeg1Arrival,
    leg2EffectiveDepartureIso,
    minimumTransferMinutes: trip.minTransferMinutes,
    transferTimeSource: trip.transferTimeSource,
    boardingCutoffMinutes: trip.boardingCutoffMinutes,
    optimisticSlackMinutes,
    conservativeSlackMinutes,
    riskLevel,
    timetableOnlyMode,
    explanation,
  };
}
