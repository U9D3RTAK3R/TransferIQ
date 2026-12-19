export type TripLifecycleStatus = 'ACTIVE' | 'COMPLETED' | 'EXPIRED' | 'CANCELLED';

export interface TripExpiryResult {
  journeyStartIso: string;
  journeyEndIso: string;
  journeyMinutes: number;
  bufferMinutes: number;
  expiresAtIso: string;
  ttlEpochSeconds: number;
}

/**
 * Validate and normalize a phone number to strict E.164 format (+[1-9]\d{7,14}).
 * Returns null if invalid.
 */
export function normalizePhoneE164(raw: string): string | null {
  const cleaned = raw.trim().replace(/[\s\-()]/g, '');
  if (!/^\+[1-9]\d{7,14}$/.test(cleaned)) return null;
  return cleaned;
}

/**
 * Mask a phone number for responses and logs so raw PII is never leaked.
 */
export function maskPhoneNumber(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length <= 4) return '****';
  return `${phone.slice(0, 3)}******${digits.slice(-2)}`;
}

/**
 * Compute buffered trip expiry:
 * - journeyMinutes = max(1, round((journeyEnd - journeyStart) / 60s))
 * - bufferMinutes = clamp(round(journeyMinutes * 0.30), 120, 720)  (30%, min 2h, max 12h)
 * - expiresAt = max(scheduledLeg2Arrival, predictedLeg2ArrivalIfKnown) + bufferMinutes
 */
export function computeTripExpiry(input: {
  journeyStartIso: string;
  journeyEndIso: string;
  predictedLeg2ArrivalIso?: string | null;
}): TripExpiryResult {
  const startMs = Date.parse(input.journeyStartIso);
  const scheduledEndMs = Date.parse(input.journeyEndIso);
  const predictedEndMs = input.predictedLeg2ArrivalIso ? Date.parse(input.predictedLeg2ArrivalIso) : NaN;
  const effectiveEndMs = Number.isFinite(predictedEndMs)
    ? Math.max(scheduledEndMs, predictedEndMs)
    : scheduledEndMs;

  const journeyMinutes = Math.max(1, Math.round((effectiveEndMs - startMs) / 60_000));
  const bufferMinutes = Math.min(720, Math.max(120, Math.round(journeyMinutes * 0.3)));
  const expiresMs = effectiveEndMs + bufferMinutes * 60_000;

  return {
    journeyStartIso: input.journeyStartIso,
    journeyEndIso: new Date(effectiveEndMs).toISOString(),
    journeyMinutes,
    bufferMinutes,
    expiresAtIso: new Date(expiresMs).toISOString(),
    ttlEpochSeconds: Math.floor(expiresMs / 1000),
  };
}
