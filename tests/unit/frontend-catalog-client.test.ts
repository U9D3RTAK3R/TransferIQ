import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearStaticCatalogCaches,
  fetchCorridorSchedules,
  fetchScheduleShard,
  setBackendCatalogAvailability,
  type StaticCatalogSummary,
} from '../../frontend/src/data/static-catalog-client.ts';

const originalFetch = globalThis.fetch;

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function urlOf(input: string | URL | Request): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

test('frontend corridor catalog prefers irctc results and drops invalid trains', async () => {
  clearStaticCatalogCaches();
  setBackendCatalogAvailability(true);
  const requested: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = urlOf(input);
    requested.push(url);
    if (url.includes('/api/catalog/corridor')) {
      return jsonResponse({
        source: 'irctc',
        available: true,
        trains: [
          {
            trainNumber: '22301',
            trainName: 'VANDE BHARAT EX',
            fromStation: 'HWH',
            toStation: 'MLDT',
            departure: '06:00',
            arrival: '09:30',
          },
          {
            trainNumber: '99991',
            trainName: 'MISSING ARRIVAL',
            fromStation: 'HWH',
            toStation: 'MLDT',
            departure: '07:00',
            arrival: null,
          },
          {
            trainNumber: '99992',
            trainName: 'MISSING DEPARTURE',
            fromStation: 'HWH',
            toStation: 'MLDT',
            departure: null,
            arrival: '11:00',
          },
        ],
      });
    }
    return jsonResponse({ error: 'not found' }, 404);
  }) as typeof fetch;

  try {
    const catalog: StaticCatalogSummary = {
      stations: [],
      stationTrains: { HWH: ['15611'], MLDT: ['15611'] },
      trains: [],
    };
    const schedules = await fetchCorridorSchedules(catalog, 'HWH', 'MLDT');
    assert.deepEqual(
      schedules.map((s) => s.trainNumber),
      ['22301']
    );
    assert.equal(schedules[0].trainName, 'VANDE BHARAT EX');
    assert.equal(schedules[0].stops[0].scheduledDeparture, '06:00');
    assert.equal(schedules[0].stops[1].scheduledArrival, '09:30');
    assert.ok(!requested.some((url) => url.includes('/data/schedules/')));
  } finally {
    globalThis.fetch = originalFetch;
    clearStaticCatalogCaches();
  }
});

test('frontend corridor catalog accepts a valid empty irctc response without merging static trains', async () => {
  clearStaticCatalogCaches();
  setBackendCatalogAvailability(true);
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = urlOf(input);
    if (url.includes('/api/catalog/corridor')) {
      return jsonResponse({ source: 'irctc', available: true, trains: [] });
    }
    return jsonResponse({ error: 'not found' }, 404);
  }) as typeof fetch;

  try {
    const catalog: StaticCatalogSummary = {
      stations: [],
      stationTrains: { HWH: ['15611'], MLDT: ['15611'] },
      trains: [],
    };
    const schedules = await fetchCorridorSchedules(catalog, 'HWH', 'MLDT');
    assert.deepEqual(schedules, []);
  } finally {
    globalThis.fetch = originalFetch;
    clearStaticCatalogCaches();
  }
});

test('frontend corridor catalog falls back to static shards and filters invalid schedules', async () => {
  clearStaticCatalogCaches();
  setBackendCatalogAvailability(true);
  const schedulesByTrain = {
    '15611': {
      trainNumber: '15611',
      trainName: 'Valid Forward',
      stops: [
        { stationCode: 'HWH', scheduledArrival: null, scheduledDeparture: '07:50', dayOffset: 0 },
        { stationCode: 'MLDT', scheduledArrival: '11:30', scheduledDeparture: null, dayOffset: 0 },
      ],
    },
    '53003': {
      trainNumber: '53003',
      trainName: 'Reverse Direction',
      stops: [
        { stationCode: 'MLDT', scheduledArrival: null, scheduledDeparture: '06:00', dayOffset: 0 },
        { stationCode: 'HWH', scheduledArrival: '09:00', scheduledDeparture: null, dayOffset: 0 },
      ],
    },
    '99999': {
      trainNumber: '99999',
      trainName: 'No Times',
      stops: [
        { stationCode: 'HWH', scheduledArrival: null, scheduledDeparture: null, dayOffset: 0 },
        { stationCode: 'MLDT', scheduledArrival: null, scheduledDeparture: null, dayOffset: 0 },
      ],
    },
  };
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = urlOf(input);
    if (url.includes('/data/schedules/')) return jsonResponse(schedulesByTrain);
    return jsonResponse({ error: 'not found' }, 404);
  }) as typeof fetch;

  try {
    const catalog: StaticCatalogSummary = {
      stations: [],
      stationTrains: {
        HWH: ['15611', '53003', '99999'],
        MLDT: ['15611', '53003', '99999'],
      },
      trains: [],
    };
    const schedules = await fetchCorridorSchedules(catalog, 'HWH', 'MLDT');
    assert.deepEqual(
      schedules.map((s) => s.trainNumber),
      ['15611']
    );
  } finally {
    globalThis.fetch = originalFetch;
    clearStaticCatalogCaches();
  }
});

test('frontend schedule loader prefers irctc schedule over static data', async () => {
  clearStaticCatalogCaches();
  setBackendCatalogAvailability(true);
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = urlOf(input);
    if (url.includes('/api/catalog/trains/22301')) {
      return jsonResponse({
        source: 'irctc',
        available: true,
        schedule: {
          trainNumber: '22301',
          trainName: 'VANDE BHARAT EX',
          stops: [
            { stationCode: 'HWH', scheduledArrival: null, scheduledDeparture: '06:00', dayOffset: 0 },
            { stationCode: 'MLDT', scheduledArrival: '09:30', scheduledDeparture: null, dayOffset: 0 },
          ],
        },
      });
    }
    if (url.includes('/data/schedules/')) {
      return jsonResponse({
        '22301': {
          trainNumber: '22301',
          trainName: 'STALE STATIC',
          stops: [],
        },
      });
    }
    return jsonResponse({ error: 'not found' }, 404);
  }) as typeof fetch;

  try {
    const schedule = await fetchScheduleShard('22301');
    assert.equal(schedule?.trainName, 'VANDE BHARAT EX');
    assert.equal(schedule?.stops.length, 2);
  } finally {
    globalThis.fetch = originalFetch;
    clearStaticCatalogCaches();
  }
});
