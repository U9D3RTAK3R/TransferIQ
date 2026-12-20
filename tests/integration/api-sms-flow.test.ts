import test from 'node:test';
import assert from 'node:assert/strict';
import { startApiServer } from '../../backend/server/dev-api.ts';

const NOW = '2026-12-18T05:00:00.000Z';
const NOW_AFTER_DELAY = '2026-12-18T06:00:00.000Z';
const q = (path: string, now = NOW) => `${path}${path.includes('?') ? '&' : '?'}nowIso=${encodeURIComponent(now)}`;

async function postJson(base: string, path: string, body: unknown, now = NOW) {
  const res = await fetch(`${base}${q(path, now)}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, data: await res.json() as any };
}
async function getJson(base: string, path: string, now = NOW) {
  const res = await fetch(`${base}${q(path, now)}`);
  return { status: res.status, data: await res.json() as any };
}

test('api flow: create trip -> opt-in sms -> inject delay observation -> refresh sends mock sms (deduped)', async (t) => {
  const server = startApiServer(0);
  t.after(() => server.close());
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const base = `http://127.0.0.1:${port}`;

  const created = await postJson(base, '/api/trips', {
    origin: 'NDLS', interchange: 'CNB', destination: 'LKO', travelDate: '2026-12-18',
    leg1TrainNumber: '12260', leg2TrainNumber: '51813',
  });
  assert.equal(created.status, 201);
  const tripId = created.data.tripId as string;
  assert.ok(tripId);
  assert.equal(created.data.pack.notificationState.enabled, false);

  const optIn = await postJson(base, `/api/trips/${encodeURIComponent(tripId)}/notifications/sms`, { phoneE164: '+919876543210', consent: true });
  assert.equal(optIn.status, 200);
  assert.equal(optIn.data.notificationState.enabled, true);
  assert.match(optIn.data.notificationState.maskedPhone, /\*+10$/);

  // Inject a big delay for leg 1 to force MISSED_LIKELY/AT_RISK.
  const obs = {
    trainNumber: '12260',
    travelDate: '2026-12-18',
    delayMinutes: 180,
    provenance: {
      provider: 'integration_test',
      providerClass: 'official_feed',
      observationTime: '2026-12-18T06:00:00.000Z',
      retrievalTime: '2026-12-18T06:00:00.000Z',
      dataState: 'live/verified',
      confidenceScore: 0.95,
    },
  };
  const inj = await postJson(base, '/api/dev/observations', obs, NOW_AFTER_DELAY);
  assert.equal(inj.status, 200);

  const refreshed = await getJson(base, `/api/trips/${encodeURIComponent(tripId)}/pack?refresh=1`, NOW_AFTER_DELAY);
  assert.equal(refreshed.status, 200);
  assert.equal(refreshed.data.notificationState.enabled, true);
  assert.match(refreshed.data.latestEvaluation.riskLevel, /AT_RISK|MISSED_LIKELY/);

  const outbox1 = await getJson(base, '/api/debug/sms-outbox', NOW_AFTER_DELAY);
  assert.equal(outbox1.status, 200);
  assert.ok(outbox1.data.messages.length >= 1); // may include immediate opt-in notify + escalation notify
  assert.doesNotMatch(outbox1.data.messages[0].to, /9876543210/); // masked
  assert.match(outbox1.data.messages.at(-1).body, /TransferIQ/);

  // Second refresh with no state change should not spam.
  const refreshed2 = await getJson(base, `/api/trips/${encodeURIComponent(tripId)}/pack?refresh=1`, NOW_AFTER_DELAY);
  assert.equal(refreshed2.status, 200);
  const outbox2 = await getJson(base, '/api/debug/sms-outbox', NOW_AFTER_DELAY);
  assert.equal(outbox2.data.messages.length, outbox1.data.messages.length);

  // Complete trip deletes server records.
  const done = await postJson(base, `/api/trips/${encodeURIComponent(tripId)}/complete`, {}, NOW_AFTER_DELAY);
  assert.equal(done.status, 200);
  const after = await getJson(base, `/api/trips/${encodeURIComponent(tripId)}/pack`, NOW_AFTER_DELAY);
  assert.equal(after.status, 404);
});

test('api preferences patch updates server-computed pack', async (t) => {
  const server = startApiServer(0);
  t.after(() => server.close());
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const base = `http://127.0.0.1:${port}`;

  const created = await postJson(base, '/api/trips', {
    origin: 'NDLS', interchange: 'CNB', destination: 'LKO', travelDate: '2026-12-18',
    leg1TrainNumber: '12260', leg2TrainNumber: '51813', minTransferMinutes: 20, alertThresholdMinutes: 15,
  });
  assert.equal(created.status, 201);
  const tripId = created.data.tripId as string;

  const patched = await fetch(`${base}/api/trips/${encodeURIComponent(tripId)}/preferences?nowIso=2026-12-18T05:00:00.000Z`, {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ minTransferMinutes: 45, alertThresholdMinutes: 30 })
  });
  assert.equal(patched.status, 200);
  const data = await patched.json() as any;
  assert.equal(data.pack.trip.minTransferMinutes, 45);
  assert.equal(data.pack.trip.alertThresholdMinutes, 30);
});

test('sms opt-in returns pack and enables notification state for already-risky trip', async (t) => {
  const server = startApiServer(0);
  t.after(() => server.close());
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const base = `http://127.0.0.1:${port}`;

  const created = await postJson(base, '/api/trips', {
    origin: 'NDLS', interchange: 'CNB', destination: 'LKO', travelDate: '2026-12-18',
    leg1TrainNumber: '12260', leg2TrainNumber: '51813',
  }, NOW);
  const tripId = created.data.tripId as string;

  // Delay observation exists before opt-in
  await postJson(base, '/api/dev/observations', {
    trainNumber: '12260', travelDate: '2026-12-18', delayMinutes: 180,
    provenance: { provider: 'integration_test', providerClass: 'official_feed', observationTime: NOW, retrievalTime: NOW, dataState: 'live/verified', confidenceScore: 0.95 },
  }, NOW);

  const optIn = await postJson(base, `/api/trips/${encodeURIComponent(tripId)}/notifications/sms`, { phoneE164: '+919876543210', consent: true }, NOW);
  assert.equal(optIn.status, 200);
  assert.equal(optIn.data.notificationState.enabled, true);
  assert.ok(optIn.data.pack);
  assert.match(optIn.data.pack.latestEvaluation.riskLevel, /AT_RISK|MISSED_LIKELY/);
  assert.equal(optIn.data.pack.notificationState.enabled, true);
});

test('expired trip is cleaned up lazily and pack returns 404', async (t) => {
  const server = startApiServer(0);
  t.after(() => server.close());
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const base = `http://127.0.0.1:${port}`;

  const created = await postJson(base, '/api/trips', {
    origin: 'NDLS', interchange: 'CNB', destination: 'LKO', travelDate: '2026-12-18',
    leg1TrainNumber: '12260', leg2TrainNumber: '51813',
  }, '2026-12-18T05:00:00.000Z');
  const tripId = created.data.tripId as string;
  const before = await getJson(base, `/api/trips/${encodeURIComponent(tripId)}/pack`, '2026-12-18T07:00:00.000Z');
  assert.equal(before.status, 200);

  const afterExpiry = await getJson(base, `/api/trips/${encodeURIComponent(tripId)}/pack`, '2026-12-20T00:00:00.000Z');
  assert.equal(afterExpiry.status, 404);
});
