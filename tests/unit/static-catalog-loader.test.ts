import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildIstIsoTimestamp } from '../../backend/domain/index.ts';
import { findFallbackServices } from '../../backend/connection-engine/fallback-search.ts';
import { StaticCatalogLoader } from '../../backend/connection-engine/static-catalog-loader.ts';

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
