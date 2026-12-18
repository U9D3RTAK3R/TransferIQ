import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AuthorizedFeedAdapter,
  DemoFeedAdapter,
  buildThirdPartyRequest,
  normalizeCrowdsourcedObservation,
  normalizeThirdPartyResponse,
} from '../../backend/ingestion/index.ts';
import { apiHandler } from '../../backend/connection-engine/api-handler.ts';

test('AuthorizedFeedAdapter fails safely to unavailable when API key is missing', async () => {
  const adapter = new AuthorizedFeedAdapter();
  const obs = await adapter.fetchObservation({ trainNumber: '12004', travelDate: '2026-12-18' });
  assert.equal(obs.provenance.dataState, 'unavailable');
  assert.equal(obs.provenance.providerClass, 'official_feed');
});

test('AuthorizedFeedAdapter maps mocked 3rd-party JSON response to live/verified observation', async () => {
  const mockFetch: typeof fetch = async (input, init) => {
    const reqUrl = String(input);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    assert.ok(reqUrl.includes('trainNumber=12004'));
    assert.equal(headers['x-rapidapi-key'], 'test-secret');
    assert.equal(headers['x-rapidapi-host'], 'irctc1.p.rapidapi.com');

    return new Response(
      JSON.stringify({
        success: true,
        data: {
          delay_minutes: '+24m',
          current_station_code: 'GZB',
          updated_at: '2026-12-18T05:00:00.000Z',
        },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  const adapter = new AuthorizedFeedAdapter({
    baseUrl: 'https://irctc1.p.rapidapi.com',
    statusPath: '/api/v1/liveTrainStatus',
    apiKey: 'test-secret',
    authMode: 'x-rapidapi-key',
    rapidApiHost: 'irctc1.p.rapidapi.com',
    providerName: 'rapidapi_irctc',
    fetchImpl: mockFetch,
  });

  const obs = await adapter.fetchObservation({ trainNumber: '12004', travelDate: '2026-12-18' });
  assert.equal(obs.delayMinutes, 24);
  assert.equal(obs.currentStationCode, 'GZB');
  assert.equal(obs.provenance.provider, 'rapidapi_irctc');
  assert.equal(obs.provenance.dataState, 'live/verified');
  assert.equal(obs.provenance.observationTime, '2026-12-18T05:00:00.000Z');
});

test('AuthorizedFeedAdapter parses irctc.dev endpoint template, x-api-key, and IST lastUpdated', async () => {
  const mockFetch: typeof fetch = async (input, init) => {
    const reqUrl = String(input);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    assert.equal(reqUrl, 'https://api.irctc.dev/api/v1/live/12004?date=2026-10-24');
    assert.equal(headers['x-api-key'], 'irctc-dev-secret');

    return new Response(
      JSON.stringify({
        success: true,
        data: {
          trainNumber: '12004',
          currentLocation: 'Chakia',
          locationStatus: 'departed from',
          currentDelayMin: 33,
          currentDelayStr: '+33 min',
          lastUpdated: '24 Oct 2026 12:58',
        },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  const adapter = new AuthorizedFeedAdapter({
    baseUrl: 'https://api.irctc.dev',
    statusPath: '/api/v1/live/{trainNumber}',
    dateParam: 'date',
    apiKey: 'irctc-dev-secret',
    authMode: 'x-api-key',
    providerName: 'irctc_dev',
    fetchImpl: mockFetch,
  });

  const obs = await adapter.fetchObservation({ trainNumber: '12004', travelDate: '2026-10-24' });
  assert.equal(obs.delayMinutes, 33);
  assert.equal(obs.currentStationCode, 'Chakia');
  assert.equal(obs.provenance.observationTime, '2026-10-24T07:28:00.000Z');
  assert.equal(obs.provenance.note, 'departed from Chakia (+33 min)');
});

test('buildThirdPartyRequest substitutes path placeholders and query apiKey', () => {
  const req = buildThirdPartyRequest(
    {
      endpointUrl: 'https://rail.example.com/trains/{trainNumber}/on/{travelDate}',
      apiKey: 'abc123',
      authMode: 'query',
      apiKeyParam: 'token',
    },
    { trainNumber: '12004', travelDate: '2026-12-18' }
  );

  assert.equal(req.url, 'https://rail.example.com/trains/12004/on/2026-12-18?token=abc123');
});

test('normalizeThirdPartyResponse degrades cleanly on API failure payloads', () => {
  const obs = normalizeThirdPartyResponse(
    { success: false, message: 'Rate limit exceeded' },
    { trainNumber: '12004', travelDate: '2026-12-18', providerName: 'custom_rail' }
  );
  assert.equal(obs.provenance.dataState, 'unavailable');
  assert.match(obs.provenance.note ?? '', /Rate limit exceeded/);
});

test('apiHandler GET /trains/status validates params and serves adapter observation', async () => {
  const badRes = await apiHandler({
    routeKey: 'GET /trains/status',
    queryStringParameters: {},
  });
  assert.equal(badRes.statusCode, 400);

  const prevProvider = process.env.TRAIN_FEED_PROVIDER;
  process.env.TRAIN_FEED_PROVIDER = 'demo';
  try {
    const okRes = await apiHandler({
      routeKey: 'GET /trains/status',
      queryStringParameters: { trainNumber: '12004', travelDate: '2026-12-18' },
    });
    assert.equal(okRes.statusCode, 200);
    const body = JSON.parse(okRes.body);
    assert.equal(body.trainNumber, '12004');
    assert.equal(body.provenance.providerClass, 'demo');
  } finally {
    if (prevProvider === undefined) delete process.env.TRAIN_FEED_PROVIDER;
    else process.env.TRAIN_FEED_PROVIDER = prevProvider;
  }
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
