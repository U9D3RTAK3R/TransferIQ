import type { ConnectionEvaluation } from '../domain/index.ts';
import type { TripRecord } from './types.ts';
import type { AppStore } from './store.ts';
import type { Notifier } from './notifier.ts';

export function shouldSendSms(store: AppStore, trip: TripRecord, evaluation: ConnectionEvaluation, nowIso: string): { send: boolean; reason: string } {
  if (!trip.smsAlertsEnabled) return { send: false, reason: 'sms_disabled' };
  if (!store.contacts.get(trip.tripId)) return { send: false, reason: 'no_contact' };
  const shouldNotify = evaluation.riskLevel === 'AT_RISK' || evaluation.riskLevel === 'MISSED_LIKELY' || evaluation.timetableOnlyMode;
  if (!shouldNotify) return { send: false, reason: 'policy_no_notify' };

  const key = `TRIP#${trip.tripId}#ALERT#CONNECTION`;
  const prev = store.alertDedup.get(key);
  const cooldownMs = 10 * 60 * 1000;
  const severityRank = (r: string) => (r === 'LIKELY_MISSED' ? 3 : r === 'AT_RISK' ? 2 : r === 'SAFE' ? 1 : 0);
  if (prev) {
    const since = Date.parse(nowIso) - Date.parse(prev.lastSentAtIso);
    const escalated = severityRank(evaluation.riskLevel) > severityRank(prev.lastRiskLevel);
    const slackChanged = Math.abs((evaluation.conservativeSlackMinutes ?? -999) - prev.lastConservativeSlackMinutes) >= 5;
    if (!escalated && !slackChanged && since < cooldownMs) return { send: false, reason: 'dedup_cooldown' };
  }
  return { send: true, reason: 'notify' };
}

export async function maybeSendSmsForEvaluation(
  store: AppStore,
  notifier: Notifier,
  trip: TripRecord,
  evaluation: ConnectionEvaluation,
  nowIso = new Date().toISOString(),
): Promise<{ sent: boolean; reason: string }> {
  const decision = shouldSendSms(store, trip, evaluation, nowIso);
  if (!decision.send) return { sent: false, reason: decision.reason };

  const contact = store.contacts.get(trip.tripId);
  if (!contact) return { sent: false, reason: 'no_contact' };

  const body = `TransferIQ: ${evaluation.riskLevel}. ${evaluation.explanation}`.slice(0, 480);
  await notifier.sendSms({
    to: contact.phoneE164,
    body,
    tripId: trip.tripId,
    idempotencyKey: `${trip.tripId}:${evaluation.riskLevel}:${evaluation.conservativeSlackMinutes ?? 'na'}:${Math.floor(Date.parse(nowIso) / (10 * 60 * 1000))}`,
  });
  store.alertDedup.set(`TRIP#${trip.tripId}#ALERT#CONNECTION`, {
    lastSentAtIso: nowIso,
    lastRiskLevel: evaluation.riskLevel,
    lastConservativeSlackMinutes: evaluation.conservativeSlackMinutes ?? -999,
  });
  return { sent: true, reason: 'sent' };
}
