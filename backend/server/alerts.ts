import type { ConnectionEvaluation, FallbackOption } from '../domain/index.ts';
import type { TripRecord } from './types.ts';
import type { AppStore } from './store.ts';
import type { Notifier } from './notifier.ts';
import { evaluateAlertPolicy } from '../notifications/policy.ts';

export async function maybeSendSmsForEvaluation(
  store: AppStore,
  notifier: Notifier,
  trip: TripRecord,
  evaluation: ConnectionEvaluation,
  fallbackOptions: FallbackOption[],
  nowIso = new Date().toISOString(),
): Promise<{ sent: boolean; reason: string }> {
  if (!trip.smsAlertsEnabled) return { sent: false, reason: 'sms_disabled' };
  const contact = store.contacts.get(trip.tripId);
  if (!contact) return { sent: false, reason: 'no_contact' };

  const key = `TRIP#${trip.tripId}#ALERT#CONNECTION`;
  const prev = store.alertDedup.get(key);
  const decision = evaluateAlertPolicy(
    trip,
    evaluation,
    fallbackOptions,
    prev
      ? {
          lastSentAtIso: prev.lastSentAtIso,
          lastRiskLevel: prev.lastRiskLevel as any,
          lastConservativeSlackMinutes: prev.lastConservativeSlackMinutes,
        }
      : null,
    { nowIso }
  );

  if (!decision.shouldNotify) {
    return { sent: false, reason: decision.suppressedReason ?? 'policy_no_notify' };
  }

  const body = `TransferIQ: ${decision.headline}\n${decision.body}`.slice(0, 480);
  await notifier.sendSms({
    to: contact.phoneE164,
    body,
    tripId: trip.tripId,
    idempotencyKey: `${trip.tripId}:${decision.alertType}:${evaluation.riskLevel}:${Math.floor(Date.parse(nowIso) / (10 * 60 * 1000))}`,
  });
  store.alertDedup.set(key, {
    lastSentAtIso: nowIso,
    lastRiskLevel: evaluation.riskLevel,
    lastConservativeSlackMinutes: evaluation.conservativeSlackMinutes,
  });
  return { sent: true, reason: 'sent' };
}
