import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AuthorizedFeedAdapter,
  DemoFeedAdapter,
  normalizeCrowdsourcedObservation,
} from '../../backend/ingestion/index.ts';

test('AuthorizedFeedAdapter fails safely to unavailable when API key is missing', async () => {
  const adapter = new AuthorizedFeedAdapter();
  const obs = await adapter.fetchObservation({ trainNumber: '12004', travelDate: '2026-12-18' });
  assert.equal(obs.provenance.dataState, 'unavailable');
  assert.equal(obs.provenance.providerClass, 'official_feed');
});

test('DemoFeedAdapter labels observations explicitly as demo', async () => {
  const adapter = new DemoFeedAdapter();
  adapter.setOverride('12004', '2026-12-18', { delayMinutes: 35 });
  const obs = await adapter.fetchObservation({ trainNumber: '12004', travelDate: '2026-12-18' });
  assert.equal(obs.delayMinutes, 35);
  assert.equal(obs.provenance.providerClass, 'demo');
});

test('Crowdsourced adapter requires explicit consent and keeps provenance separate', () => {
  assert.throws(() =>
    normalizeCrowdsourcedObservation({
      trainNumber: '12004',
      travelDate: '2026-12-18',
      stationCode: 'CNB',
      estimatedDelayMinutes: 20,
      observedAtIso: '2026-12-18T05:00:00.000Z',
      userConsentGranted: false,
      signalContext: 'cell_tower_experimental',
    })
  );

  const obs = normalizeCrowdsourcedObservation({
    trainNumber: '12004',
    travelDate: '2026-12-18',
    stationCode: 'CNB',
    estimatedDelayMinutes: 20,
    observedAtIso: '2026-12-18T05:00:00.000Z',
    userConsentGranted: true,
    signalContext: 'cell_tower_experimental',
  });

  assert.equal(obs.provenance.providerClass, 'crowdsourced_experimental');
  assert.equal(obs.provenance.dataState, 'predicted');
});
