import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeTripExpiry,
  maskPhoneNumber,
  normalizePhoneE164,
} from '../../backend/domain/trip-lifecycle.ts';

test('normalizePhoneE164 accepts valid E.164 with separators and rejects invalid inputs', () => {
  assert.equal(normalizePhoneE164('+91 98765-43210'), '+919876543210');
  assert.equal(normalizePhoneE164(' (+1) 415 555 0199 '), '+14155550199');
  assert.equal(normalizePhoneE164('9876543210'), null);
  assert.equal(normalizePhoneE164('+0123456789'), null);
  assert.equal(normalizePhoneE164('+1234'), null);
  assert.equal(normalizePhoneE164(''), null);
});

test('maskPhoneNumber hides middle digits and never returns raw phone', () => {
  const masked = maskPhoneNumber('+919876543210');
  assert.doesNotMatch(masked, /9876543210/);
  assert.match(masked, /^\+91\*+10$/);
  assert.equal(maskPhoneNumber('1234'), '****');
});

test('computeTripExpiry enforces min 2h buffer on short journeys', () => {
  const res = computeTripExpiry({
    journeyStartIso: '2026-12-18T05:00:00.000Z',
    journeyEndIso: '2026-12-18T06:00:00.000Z',
  });
  assert.equal(res.journeyMinutes, 60);
  assert.equal(res.bufferMinutes, 120);
  assert.equal(res.expiresAtIso, '2026-12-18T08:00:00.000Z');
});

test('computeTripExpiry uses 30% buffer on medium overnight journeys', () => {
  const res = computeTripExpiry({
    journeyStartIso: '2026-12-18T18:00:00.000Z',
    journeyEndIso: '2026-12-19T14:00:00.000Z', // 20h = 1200m -> 30% = 360m (6h)
  });
  assert.equal(res.journeyMinutes, 1200);
  assert.equal(res.bufferMinutes, 360);
  assert.equal(res.expiresAtIso, '2026-12-19T20:00:00.000Z');
});

test('computeTripExpiry clamps buffer at max 12h for very long journeys', () => {
  const res = computeTripExpiry({
    journeyStartIso: '2026-12-18T00:00:00.000Z',
    journeyEndIso: '2026-12-20T06:00:00.000Z', // 54h = 3240m -> 30% = 972m, clamped to 720m
  });
  assert.equal(res.bufferMinutes, 720);
  assert.equal(res.expiresAtIso, '2026-12-20T18:00:00.000Z');
});

test('computeTripExpiry extends expiry when predicted leg2 arrival is delayed past schedule', () => {
  const res = computeTripExpiry({
    journeyStartIso: '2026-12-18T05:00:00.000Z',
    journeyEndIso: '2026-12-18T15:00:00.000Z',
    predictedLeg2ArrivalIso: '2026-12-18T20:00:00.000Z', // 5h delayed -> 15h = 900m -> 30% = 270m
  });
  assert.equal(res.journeyMinutes, 900);
  assert.equal(res.bufferMinutes, 270);
  assert.equal(res.expiresAtIso, '2026-12-19T00:30:00.000Z');
});
