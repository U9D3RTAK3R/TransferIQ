import test from 'node:test';
import assert from 'node:assert/strict';
import {
  irctcCorridorTrainToSchedule,
  isUsableIrctcCorridorTrain,
  normalizeIrctcCorridorTrains,
  normalizeIrctcTrainSchedule,
} from '../../backend/catalog/irctc-normalizer.ts';
import {
  clearIrctcCatalogCache,
  fetchIrctcCorridorTrains,
  fetchIrctcStations,
  fetchIrctcTrainSchedule,
} from '../../backend/server/irctc-catalog.ts';

test('normalizes irctc.dev corridor search and train detail payloads', () => {
  const trains = normalizeIrctcCorridorTrains(
    {
      success: true,
      data: [
        {
          trainNo: '22435',
          trainName: 'VANDE BHARAT EX',
          trainType: 'VANDE_BHARAT',
          fromStation: 'NDLS',
          toStation: 'CNB',
          departure: '6:10',
          arrival: '11:20',
          fromStationDayOffset: 0,
          toStationDayOffset: 0,
          distance: '441',
          durationMin: 310,
        },
      ],
    },
    'ndls',
    'cnb'
  );
  assert.equal(trains.length, 1);
  assert.deepEqual(trains[0], {
    trainNumber: '22435',
    trainName: 'VANDE BHARAT EX',
    fromStation: 'NDLS',
    toStation: 'CNB',
    departure: '06:10',
    arrival: '11:20',
    fromDayOffset: 0,
    toDayOffset: 0,
    distanceKm: 441,
    durationMinutes: 310,
    trainType: 'VANDE_BHARAT',
  });

  const minimal = irctcCorridorTrainToSchedule(trains[0]);
  assert.equal(minimal.stops[0].scheduledDeparture, '06:10');
  assert.equal(minimal.stops[1].scheduledArrival, '11:20');

  const detail = normalizeIrctcTrainSchedule(
    {
      success: true,
      data: {
        trainNo: '12230',
        trainName: 'LUCKNOW MAIL',
        stations: [
          { seq: 2, code: 'GZB', arrival: '22:43', departure: '22:45', dayOffset: 0 },
          { seq: 1, code: 'NDLS', arrival: null, departure: '22:00', dayOffset: 0 },
          { seq: 3, code: 'LKO', arrival: '06:40', departure: null, dayOffset: 1, arrivalDayOffset: 1 },
        ],
      },
    },
    '12230'
  );
  assert.ok(detail);
  assert.equal(detail.trainNumber, '12230');
  assert.deepEqual(
    detail.stops.map((s) => [s.stationCode, s.scheduledArrival, s.scheduledDeparture, s.dayOffset]),
    [
      ['NDLS', null, '22:00', 0],
      ['GZB', '22:43', '22:45', 0],
      ['LKO', '06:40', null, 1],
    ]
  );
});

test('fetches irctc.dev catalog with auth header and caches results', async () => {
  clearIrctcCatalogCache();
  let calls = 0;
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    calls += 1;
    const url = String(input);
    assert.equal((init?.headers as Record<string, string>)['x-api-key'], 'test-key');
    if (url.includes('/api/v1/trains/search')) {
      assert.match(url, /from=NDLS/);
      assert.match(url, /to=CNB/);
      return new Response(
        JSON.stringify({
          success: true,
          data: [
            {
              trainNo: '22435',
              trainName: 'VANDE BHARAT EX',
              fromStation: 'NDLS',
              toStation: 'CNB',
              departure: '06:10',
              arrival: '11:20',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    assert.match(url, /\/api\/v1\/trains\/22435$/);
    return new Response(
      JSON.stringify({
        success: true,
        data: {
          trainNo: '22435',
          trainName: 'VANDE BHARAT EX',
          stations: [
            { seq: 1, code: 'NDLS', departure: '06:10' },
            { seq: 2, code: 'CNB', arrival: '11:20' },
          ],
        },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }) as typeof fetch;

  const opts = { baseUrl: 'https://api.irctc.dev', apiKey: 'test-key', fetchImpl, nowMs: 1_000 };
  const trains = await fetchIrctcCorridorTrains('NDLS', 'CNB', opts);
  const trainsCached = await fetchIrctcCorridorTrains('NDLS', 'CNB', opts);
  assert.equal(trains.length, 1);
  assert.equal(trainsCached.length, 1);
  assert.equal(calls, 1);

  const schedule = await fetchIrctcTrainSchedule('22435', opts);
  const scheduleCached = await fetchIrctcTrainSchedule('22435', opts);
  assert.equal(schedule?.stops.length, 2);
  assert.equal(scheduleCached?.stops.length, 2);
  assert.equal(calls, 2);
  clearIrctcCatalogCache();
});

test('drops corridor trains without valid results and keeps newer Vande Bharat trains', async () => {
  clearIrctcCatalogCache();
  const fetchImpl = (async () =>
    new Response(
      JSON.stringify({
        success: true,
        data: [
          {
            trainNo: '22301',
            trainName: 'VANDE BHARAT EX',
            fromStation: 'HWH',
            toStation: 'MLDT',
            departure: '06:00',
            arrival: '09:30',
          },
          {
            trainNo: '99991',
            trainName: 'NO ARRIVAL',
            fromStation: 'HWH',
            toStation: 'MLDT',
            departure: '07:00',
            arrival: null,
          },
          {
            trainNo: '99992',
            trainName: 'NO DEPARTURE',
            fromStation: 'HWH',
            toStation: 'MLDT',
            departure: null,
            arrival: '11:00',
          },
        ],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    )) as typeof fetch;

  const opts = { baseUrl: 'https://api.irctc.dev', apiKey: 'test-key', fetchImpl, nowMs: 2_000 };
  const trains = await fetchIrctcCorridorTrains('HWH', 'MLDT', opts);
  assert.deepEqual(
    trains.map((t) => t.trainNumber),
    ['22301']
  );
  assert.equal(isUsableIrctcCorridorTrain(trains[0]), true);
  assert.equal(
    isUsableIrctcCorridorTrain({ ...trains[0], trainNumber: '1', departure: null }),
    false
  );
  clearIrctcCatalogCache();
});

test('normalizes and caches irctc station autocomplete results', async () => {
  clearIrctcCatalogCache();
  let calls = 0;
  const fetchImpl = (async (input: string | URL | Request) => {
    calls += 1;
    const url = String(input);
    assert.match(url, /\/api\/v1\/trains\/stations\?q=how/);
    return new Response(
      JSON.stringify({
        success: true,
        data: [
          { code: 'hwh', name: 'Howrah Jn', state: 'West Bengal' },
          { code: 'HWH', name: 'Duplicate Howrah' },
        ],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }) as typeof fetch;

  const opts = { baseUrl: 'https://api.irctc.dev', apiKey: 'test-key', fetchImpl, nowMs: 3_000 };
  const stations = await fetchIrctcStations('how', opts);
  const cached = await fetchIrctcStations('how', opts);
  assert.deepEqual(stations, [{ code: 'HWH', name: 'Howrah Jn', state: 'West Bengal' }]);
  assert.deepEqual(cached, stations);
  assert.equal(calls, 1);
  clearIrctcCatalogCache();
});
