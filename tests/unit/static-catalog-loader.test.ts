import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildIstIsoTimestamp } from '../../backend/domain/index.ts';
import { findFallbackServices } from '../../backend/connection-engine/fallback-search.ts';
import { StaticCatalogLoader } from '../../backend/connection-engine/static-catalog-loader.ts';
import { listCorridorTrains } from '../../backend/server/service.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const normalizedDir = path.resolve(__dirname, '../../data/static/normalized');

test('StaticCatalogLoader queries DataMeet normalized dataset for CNB -> LKO fallbacks', () => {
  const loader = new StaticCatalogLoader(normalizedDir);
  const stations = loader.getStations();
  assert.ok(stations.length > 8000);

  const cnbToLko = loader.getCorridorSchedules('CNB', 'LKO');
  assert.ok(cnbToLko.length > 10);

  const fallbacks = findFallbackServices({
    interchangeStation: 'CNB',
    destinationStation: 'LKO',
    travelDate: '2026-12-18',
    earliestDepartureIso: buildIstIsoTimestamp('2026-12-18', '11:30'),
    excludeTrainNumber: '12004',
    schedules: cnbToLko,
  });

  assert.ok(fallbacks.length > 0);
  assert.equal(fallbacks[0].liveStatusAvailable, false);
});

test('getCorridorSchedules includes intermediate-stop trains and excludes reverse-direction trains', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiq-catalog-'));
  try {
    fs.mkdirSync(path.join(tmpDir, 'schedules'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, 'stations.json'),
      JSON.stringify([
        { code: 'HWH', name: 'HOWRAH JN', platforms: 23, defaultMinTransferMinutes: 25, transferTimeSource: 'station_default_estimate', accessibilityBufferMinutes: 10, boardingCutoffMinutes: 5 },
        { code: 'KGP', name: 'KHARAGPUR JN', platforms: 12, defaultMinTransferMinutes: 20, transferTimeSource: 'station_default_estimate', accessibilityBufferMinutes: 8, boardingCutoffMinutes: 5 },
        { code: 'ROU', name: 'ROURKELA', platforms: 6, defaultMinTransferMinutes: 15, transferTimeSource: 'station_default_estimate', accessibilityBufferMinutes: 8, boardingCutoffMinutes: 5 },
      ])
    );
    fs.writeFileSync(
      path.join(tmpDir, 'station-trains.json'),
      JSON.stringify({
        HWH: ['20871', '20872'],
        KGP: ['20871', '20872'],
        ROU: ['20871', '20872'],
      })
    );
    fs.writeFileSync(
      path.join(tmpDir, 'schedules/schedules-20.json'),
      JSON.stringify({
        '20871': {
          trainNumber: '20871',
          trainName: 'Howrah-Rourkela Vande Bharat Express',
          stops: [
            { stationCode: 'HWH', scheduledArrival: null, scheduledDeparture: '06:00', dayOffset: 0 },
            { stationCode: 'KGP', scheduledArrival: '07:38', scheduledDeparture: '07:40', dayOffset: 0 },
            { stationCode: 'ROU', scheduledArrival: '11:50', scheduledDeparture: null, dayOffset: 0 },
          ],
        },
        '20872': {
          trainNumber: '20872',
          trainName: 'Rourkela-Howrah Vande Bharat Express',
          stops: [
            { stationCode: 'ROU', scheduledArrival: null, scheduledDeparture: '13:40', dayOffset: 0 },
            { stationCode: 'KGP', scheduledArrival: '17:50', scheduledDeparture: '17:52', dayOffset: 0 },
            { stationCode: 'HWH', scheduledArrival: '19:40', scheduledDeparture: null, dayOffset: 0 },
          ],
        },
      })
    );

    const loader = new StaticCatalogLoader(tmpDir);
    const hwhToKgp = loader.getCorridorSchedules('HWH', 'KGP');
    assert.deepEqual(
      hwhToKgp.map((t) => t.trainNumber),
      ['20871']
    );

    const corridorList = listCorridorTrains(loader, 'hwh', 'kgp');
    assert.equal(corridorList.length, 1);
    assert.equal(corridorList[0].trainNumber, '20871');
    assert.equal(corridorList[0].departure, '06:00');
    assert.equal(corridorList[0].arrival, '07:38');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('StaticCatalogLoader returns only forward intermediate-stop trains for HWH -> KGP', () => {
  const loader = new StaticCatalogLoader(normalizedDir);
  const hwhToKgp = loader.getCorridorSchedules('HWH', 'KGP');
  assert.ok(hwhToKgp.length > 30);

  for (const sched of hwhToKgp) {
    const fromIdx = sched.stops.findIndex((s) => s.stationCode === 'HWH');
    const toIdx = sched.stops.findIndex((s) => s.stationCode === 'KGP');
    assert.ok(fromIdx >= 0 && toIdx > fromIdx, `Expected forward order for ${sched.trainNumber}`);
  }

  // Verify trains whose destination extends beyond KGP (e.g., 12881 HWH -> PURI) are included
  assert.ok(hwhToKgp.some((t) => t.trainNumber === '12881'));
});
