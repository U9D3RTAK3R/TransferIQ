import type { StationMetadata, TrainSchedule, TrainStop } from '../domain/models';

export interface StaticTrainSummary {
  trainNumber: string;
  trainName: string;
  fromStationCode: string | null;
  toStationCode: string | null;
  distanceKm?: number | null;
  durationMinutes?: number | null;
  type?: string | null;
}

export interface StaticCatalogSummary {
  stations: StationMetadata[];
  stationTrains: Record<string, string[]>;
  trains: StaticTrainSummary[];
}

type PackedBucket = Record<string, [string, string]>;

let cachedCatalog: StaticCatalogSummary | null = null;
const decodedScheduleCache = new Map<string, TrainSchedule>();
const bucketCache = new Map<number, PackedBucket>();

function loadPackedBucket(bucketDigit: number): PackedBucket {
  const existing = bucketCache.get(bucketDigit);
  if (existing) return existing;

  let loaded: PackedBucket;
  switch (bucketDigit) {
    case 0:
      loaded = require('./catalog/schedules-b0.json') as PackedBucket;
      break;
    case 1:
      loaded = require('./catalog/schedules-b1.json') as PackedBucket;
      break;
    case 2:
      loaded = require('./catalog/schedules-b2.json') as PackedBucket;
      break;
    case 3:
      loaded = require('./catalog/schedules-b3.json') as PackedBucket;
      break;
    case 4:
      loaded = require('./catalog/schedules-b4.json') as PackedBucket;
      break;
    case 5:
      loaded = require('./catalog/schedules-b5.json') as PackedBucket;
      break;
    case 6:
      loaded = require('./catalog/schedules-b6.json') as PackedBucket;
      break;
    case 7:
      loaded = require('./catalog/schedules-b7.json') as PackedBucket;
      break;
    case 8:
      loaded = require('./catalog/schedules-b8.json') as PackedBucket;
      break;
    default:
      loaded = require('./catalog/schedules-b9.json') as PackedBucket;
      break;
  }

  bucketCache.set(bucketDigit, loaded);
  return loaded;
}

function decodePackedSchedule(trainNumber: string, packed: [string, string]): TrainSchedule {
  const [trainName, rawStops] = packed;
  const stops: TrainStop[] = rawStops
    ? rawStops.split(';').map((row) => {
        const [stationCode, arr, dep, dayStr] = row.split(',');
        return {
          stationCode,
          scheduledArrival: arr || null,
          scheduledDeparture: dep || null,
          dayOffset: dayStr ? Number.parseInt(dayStr, 10) || 0 : 0,
        };
      })
    : [];
  return {
    trainNumber,
    trainName,
    stops,
  };
}

export async function loadDataMeetCatalog(): Promise<StaticCatalogSummary> {
  if (!cachedCatalog) {
    const stations = require('./catalog/stations.json') as StationMetadata[];
    const stationTrains = require('./catalog/station-trains.json') as Record<string, string[]>;
    const trains = require('./catalog/trains.json') as StaticTrainSummary[];
    cachedCatalog = { stations, stationTrains, trains };
  }
  return cachedCatalog;
}

export async function fetchScheduleShard(trainNumber: string): Promise<TrainSchedule | null> {
  const clean = trainNumber.trim();
  if (!clean) return null;
  const cached = decodedScheduleCache.get(clean);
  if (cached) return cached;

  const bucketDigit = /^[0-9]/.test(clean) ? Number(clean[0]) : 0;
  const bucket = loadPackedBucket(bucketDigit);
  const packed = bucket[clean];
  if (!packed) return null;

  const decoded = decodePackedSchedule(clean, packed);
  decodedScheduleCache.set(clean, decoded);
  return decoded;
}

function hasStopTime(stop: TrainStop): boolean {
  return stop.scheduledDeparture !== null || stop.scheduledArrival !== null;
}

function findForwardFromIndex(
  schedule: TrainSchedule,
  fromStation: string,
  toStation: string
): number {
  const fromIdx = schedule.stops.findIndex(
    (s, idx) =>
      idx < schedule.stops.length - 1 &&
      s.stationCode === fromStation &&
      hasStopTime(s)
  );
  if (fromIdx === -1) return -1;
  const toIdx = schedule.stops.findIndex(
    (s, idx) => idx > fromIdx && s.stationCode === toStation && hasStopTime(s)
  );
  return toIdx !== -1 ? fromIdx : -1;
}

export async function fetchCorridorSchedules(
  catalog: StaticCatalogSummary,
  fromStation: string,
  toStation: string
): Promise<TrainSchedule[]> {
  if (!fromStation || !toStation || fromStation === toStation) return [];
  const fromTrains = new Set(catalog.stationTrains[fromStation] ?? []);
  const common = (catalog.stationTrains[toStation] ?? []).filter((t) => fromTrains.has(t));
  if (common.length === 0) return [];

  const settled = await Promise.allSettled(common.map((num) => fetchScheduleShard(num)));

  const forwardWithDep: Array<{ schedule: TrainSchedule; dep: string }> = [];
  for (const result of settled) {
    if (result.status !== 'fulfilled' || !result.value) continue;
    const schedule = result.value;
    const fromIdx = findForwardFromIndex(schedule, fromStation, toStation);
    if (fromIdx === -1) continue;
    const stop = schedule.stops[fromIdx];
    forwardWithDep.push({
      schedule,
      dep: stop?.scheduledDeparture ?? stop?.scheduledArrival ?? '99:99',
    });
  }

  forwardWithDep.sort((a, b) =>
    a.dep !== b.dep
      ? a.dep.localeCompare(b.dep)
      : a.schedule.trainNumber.localeCompare(b.schedule.trainNumber)
  );
  return forwardWithDep.map((item) => item.schedule);
}
