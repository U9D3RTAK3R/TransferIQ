import {
  ADVISORY_DISCLAIMER,
  type AlertDecision,
  type ConnectionEvaluation,
  type FallbackOption,
  type RiskLevel,
  type Trip,
} from '@transferiq/domain';

export interface PreviousAlertRecord {
  lastSentAtIso: string;
  lastRiskLevel: RiskLevel;
  lastConservativeSlackMinutes: number;
}

export interface AlertPolicyOptions {
  nowIso?: string;
  cooldownMinutes?: number;
  escalationSlackDropMinutes?: number;
}

function isWithinQuietHours(trip: Trip, nowIso: string): boolean {
  if (!trip.quietHours.enabled) return false;
  // Convert to IST (+05:30) local hour for Indian Railways journeys
  const istDate = new Date(Date.parse(nowIso) + 330 * 60_000);
  const hour = istDate.getUTCHours();
  const { startHourLocal, endHourLocal } = trip.quietHours;

  if (startHourLocal <= endHourLocal) {
    return hour >= startHourLocal && hour < endHourLocal;
  }
  return hour >= startHourLocal || hour < endHourLocal;
}

const riskRank: Record<RiskLevel, number> = {
  SAFE: 0,
  TIMETABLE_ONLY: 1,
  AT_RISK: 2,
  MISSED_LIKELY: 3,
};

/**
 * Evaluates whether a connection risk alert should fire, enforcing thresholds,
 * quiet hours, deduplication cooldowns, and explainable alert bodies.
 */
export function evaluateAlertPolicy(
  trip: Trip,
  evaluation: ConnectionEvaluation,
  fallbackOptions: FallbackOption[],
  previousAlert: PreviousAlertRecord | null,
  options: AlertPolicyOptions = {}
): AlertDecision {
  const nowIso = options.nowIso ?? evaluation.evaluatedAt;
  const cooldownMinutes = options.cooldownMinutes ?? 25;
  const escalationDrop = options.escalationSlackDropMinutes ?? 15;

  const escalatedFromPrevious =
    previousAlert !== null &&
    (riskRank[evaluation.riskLevel] > riskRank[previousAlert.lastRiskLevel] ||
      previousAlert.lastConservativeSlackMinutes - evaluation.conservativeSlackMinutes >=
        escalationDrop);

  const alertType: AlertDecision['alertType'] = evaluation.timetableOnlyMode
    ? 'TIMETABLE_ONLY_ADVISORY'
    : escalatedFromPrevious
      ? 'RISK_ESCALATED'
      : 'RISK_THRESHOLD_CROSSED';

  if (evaluation.riskLevel === 'SAFE') {
    return {
      shouldNotify: false,
      suppressedReason: 'Slack remains above configured alert threshold (SAFE).',
      alertType,
      riskLevel: evaluation.riskLevel,
      headline: '',
      body: '',
      advisoryDisclaimer: ADVISORY_DISCLAIMER,
    };
  }

  if (isWithinQuietHours(trip, nowIso)) {
    const canOverride =
      trip.quietHours.allowCriticalOverride && evaluation.riskLevel === 'MISSED_LIKELY';
    if (!canOverride) {
      return {
        shouldNotify: false,
        suppressedReason: 'Suppressed by user quiet-hours policy.',
        alertType,
        riskLevel: evaluation.riskLevel,
        headline: '',
        body: '',
        advisoryDisclaimer: ADVISORY_DISCLAIMER,
      };
    }
  }

  if (previousAlert) {
    const elapsedMinutes = Math.round(
      (Date.parse(nowIso) - Date.parse(previousAlert.lastSentAtIso)) / 60_000
    );
    const escalatedSeverity =
      riskRank[evaluation.riskLevel] > riskRank[previousAlert.lastRiskLevel];
    const significantSlackDrop =
      previousAlert.lastConservativeSlackMinutes - evaluation.conservativeSlackMinutes >=
      escalationDrop;

    if (elapsedMinutes < cooldownMinutes && !escalatedSeverity && !significantSlackDrop) {
      return {
        shouldNotify: false,
        suppressedReason: `Duplicate alert suppressed (${elapsedMinutes}m < ${cooldownMinutes}m cooldown and no severity escalation).`,
        alertType,
        riskLevel: evaluation.riskLevel,
        headline: '',
        body: '',
        advisoryDisclaimer: ADVISORY_DISCLAIMER,
      };
    }
  }

  const fallbackSummary =
    fallbackOptions.length > 0
      ? `Suggested fallback: ${fallbackOptions[0].trainNumber} (${fallbackOptions[0].trainName}) departing ${trip.interchange} at ${fallbackOptions[0].scheduledDepartureIso} [${fallbackOptions[0].liveStatusAvailable ? 'live status' : 'timetable-only'}].`
      : 'No later scheduled fallback services found in cached timetable.';

  const headline = `[${evaluation.riskLevel}] ${trip.origin} -> ${trip.interchange} -> ${trip.destination} (${trip.leg1.trainNumber}/${trip.leg2.trainNumber})`;
  const body = `${evaluation.explanation} ${fallbackSummary} ${ADVISORY_DISCLAIMER}`;

  return {
    shouldNotify: true,
    alertType,
    riskLevel: evaluation.riskLevel,
    headline,
    body,
    advisoryDisclaimer: ADVISORY_DISCLAIMER,
  };
}
