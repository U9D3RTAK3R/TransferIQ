import type { StationMetadata, TrainSchedule } from '../../../backend/domain/index.ts';

export interface StaticCatalogSummary {
  stations: StationMetadata[];
  stationTrains: Record<string, string[]>;
  trains: Array<{
    trainNumber: string;
    trainName: string;
    fromStationCode: string | null;
    toStationCode: string | null;
    distanceKm?: number | null;
    durationMinutes?: number | null;
    type?: string | null;
  }>;
}

let catalogPromise: Promise<StaticCatalogSummary> | null = null;
const shardCache = new Map<string, Promise<Record<string, TrainSchedule>>>();

async function fetchJsonAsset<T>(url: string, optional = false): Promise<T | null> {
  const res = await fetch(url);
  if (!res.ok) {
    if (optional) return null;
    throw new Error(`Failed to load ${url} (HTTP ${res.status})`);
  }
  const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
  const text = await res.text();
  if (text.trimStart().startsWith('<') || contentType.includes('text/html')) {
    if (optional) return null;
    throw new Error(`Expected JSON from ${url}, received HTML`);
  }
  return JSON.parse(text) as T;
}

export async function loadDataMeetCatalog(): Promise<StaticCatalogSummary> {
  if (!catalogPromise) {
    catalogPromise = Promise.all([
      fetchJsonAsset<StationMetadata[]>('/data/stations.json'),
      fetchJsonAsset<Record<string, string[]>>('/data/station-trains.json'),
      fetchJsonAsset<StaticCatalogSummary['trains']>('/data/trains.json'),
    ])
      .then(([stations, stationTrains, trains]) => ({
        stations: stations ?? [],
        stationTrains: stationTrains ?? {},
        trains: trains ?? [],
      }))
      .catch((err) => {
        catalogPromise = null;
        throw err;
      });
  }
  return catalogPromise;
}

export async function fetchScheduleShard(trainNumber: string): Promise<TrainSchedule | null> {
  const prefix = /^[0-9]{2}/.test(trainNumber) ? trainNumber.slice(0, 2) : 'other';
  if (!shardCache.has(prefix)) {
    const promise = fetchJsonAsset<Record<string, TrainSchedule>>(
      `/data/schedules/schedules-${prefix}.json`,
      true
    )
      .then((data) => data ?? {})
      .catch((err) => {
        shardCache.delete(prefix);
        throw err;
      });
    shardCache.set(prefix, promise);
  }
  const shard = await shardCache.get(prefix)!;
  return shard[trainNumber] ?? null;
}

function hasStopTime(stop: TrainSchedule['stops'][number]): boolean {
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
      (s.scheduledDeparture !== null || s.scheduledArrival !== null)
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
    a.dep !== b.dep ? a.dep.localeCompare(b.dep) : a.schedule.trainNumber.localeCompare(b.schedule.trainNumber)
  );
  return forwardWithDep.map((item) => item.schedule);
}
