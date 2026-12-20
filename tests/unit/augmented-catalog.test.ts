import test from 'node:test';
import assert from 'node:assert/strict';
import type { CatalogSource } from '../../backend/connection-engine/static-catalog-loader.ts';
import type { StationMetadata, TrainSchedule } from '../../backend/domain/index.ts';
import { AugmentedCatalogSource } from '../../backend/server/augmented-catalog.ts';
import { clearIrctcCatalogCache } from '../../backend/server/irctc-catalog.ts';

const ENV_KEYS = [
  'IRCTC_CATALOG_BASE_URL',
  'IRCTC_CATALOG_API_KEY',
  'LIVE_TRAIN_API_URL',
  'LIVE_TRAIN_API_KEY',
  'AUTHORIZED_FEED_BASE_URL',
  'AUTHORIZED_FEED_API_KEY',
] as const;

function setCatalogEnv(values: Partial<Record<(typeof ENV_KEYS)[number], string>>): void {
  for (const key of ENV_KEYS) {
    const value = values[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

function makeStaticSchedule(trainNumber: string, trainName: string): TrainSchedule {
  return {
    trainNumber,
    trainName,
    stops: [
      { stationCode: 'HWH', scheduledArrival: null, scheduledDeparture: '08:00', dayOffset: 0 },
      { stationCode: 'MLDT', scheduledArrival: '12:00', scheduledDeparture: null, dayOffset: 0 },
    ],
  };
}

function makeStaticCatalog(): CatalogSource {
  const stale = makeStaticSchedule('15611', 'STALE STATIC');
  const baseSchedule = makeStaticSchedule('22301', 'STALE 22301');
  return {
    getStations(): StationMetadata[] {
      return [];
    },
    getTrainNumbersAtStation(): string[] {
      return ['15611', '22301'];
    },
    getTrainSchedule(trainNumber: string): TrainSchedule | null {
      if (trainNumber === '15611') return stale;
      if (trainNumber === '22301') return baseSchedule;
      return null;
    },
    getCorridorSchedules(): TrainSchedule[] {
      return [stale];
    },
  };
}

const originalFetch = globalThis.fetch;

test('AugmentedCatalogSource keeps static results when irctc is not configured', async () => {
  clearIrctcCatalogCache();
  setCatalogEnv({});
  try {
    const source = new AugmentedCatalogSource(makeStaticCatalog());
    await source.ensureCorridorSchedules('HWH', 'MLDT');
    assert.deepEqual(
      source.getCorridorSchedules('HWH', 'MLDT').map((s) => s.trainNumber),
      ['15611']
    );
    const schedule = await source.ensureTrainSchedule('15611');
    assert.equal(schedule?.trainName, 'STALE STATIC');
  } finally {
    clearIrctcCatalogCache();
  }
});

test('AugmentedCatalogSource replaces stale corridors with filtered irctc results and prefers remote schedules', async () => {
  clearIrctcCatalogCache();
  setCatalogEnv({
    IRCTC_CATALOG_BASE_URL: 'https://api.irctc.dev',
    IRCTC_CATALOG_API_KEY: 'test-key',
  });
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('/api/v1/trains/search')) {
      return new Response(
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
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    if (url.includes('/api/v1/trains/22301')) {
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            trainNo: '22301',
            trainName: 'VANDE BHARAT EX',
            stations: [
              { seq: 1, code: 'HWH', departure: '06:00' },
              { seq: 2, code: 'MLDT', arrival: '09:30' },
            ],
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;

  try {
    const source = new AugmentedCatalogSource(makeStaticCatalog());
    await source.ensureCorridorSchedules('HWH', 'MLDT');
    const corridor = source.getCorridorSchedules('HWH', 'MLDT');
    assert.deepEqual(
      corridor.map((s) => s.trainNumber),
      ['22301']
    );
    assert.equal(corridor[0].trainName, 'VANDE BHARAT EX');

    const schedule = await source.ensureTrainSchedule('22301');
    assert.equal(schedule?.trainName, 'VANDE BHARAT EX');
    assert.equal(source.getTrainSchedule('22301')?.stops.length, 2);
  } finally {
    globalThis.fetch = originalFetch;
    clearIrctcCatalogCache();
    setCatalogEnv({});
  }
});

test('AugmentedCatalogSource drops static trains when irctc returns a valid empty corridor', async () => {
  clearIrctcCatalogCache();
  setCatalogEnv({
    IRCTC_CATALOG_BASE_URL: 'https://api.irctc.dev',
    IRCTC_CATALOG_API_KEY: 'test-key',
  });
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ success: true, data: [] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })) as typeof fetch;

  try {
    const source = new AugmentedCatalogSource(makeStaticCatalog());
    await source.ensureCorridorSchedules('HWH', 'MLDT');
    assert.deepEqual(source.getCorridorSchedules('HWH', 'MLDT'), []);
  } finally {
    globalThis.fetch = originalFetch;
    clearIrctcCatalogCache();
    setCatalogEnv({});
  }
});
