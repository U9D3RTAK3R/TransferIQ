import type { StationMetadata, TrainSchedule } from '../../../backend/domain/index.ts';

export interface StaticCatalogSummary {
  stations: StationMetadata[];
  stationTrains: Record<string, string[]>;
  trains: Array<{
    trainNumber: string;
    trainName: string;
    fromStationCode: string | null;
    toStationCode: string | null;
  }>;
}

let catalogPromise: Promise<StaticCatalogSummary> | null = null;
const shardCache = new Map<string, Promise<Record<string, TrainSchedule>>>();

export async function loadDataMeetCatalog(): Promise<StaticCatalogSummary> {
  if (!catalogPromise) {
    catalogPromise = Promise.all([
      fetch('/data/stations.json').then((r) => r.json() as Promise<StationMetadata[]>),
      fetch('/data/station-trains.json').then((r) => r.json() as Promise<Record<string, string[]>>),
      fetch('/data/trains.json').then((r) => r.json() as Promise<StaticCatalogSummary['trains']>),
    ]).then(([stations, stationTrains, trains]) => ({
      stations,
      stationTrains,
      trains,
    }));
  }
  return catalogPromise;
}

export async function fetchScheduleShard(trainNumber: string): Promise<TrainSchedule | null> {
  const prefix = /^[0-9]{2}/.test(trainNumber) ? trainNumber.slice(0, 2) : 'other';
  if (!shardCache.has(prefix)) {
    shardCache.set(
      prefix,
      fetch(`/data/schedules/schedules-${prefix}.json`).then((r) =>
        r.ok ? (r.json() as Promise<Record<string, TrainSchedule>>) : {}
      )
    );
  }
  const shard = await shardCache.get(prefix)!;
  return shard[trainNumber] ?? null;
}

function findForwardFromIndex(
  schedule: TrainSchedule,
  fromStation: string,
  toStation: string
): number {
  const fromIdx = schedule.stops.findIndex(
    (s) => s.stationCode === fromStation && s.scheduledDeparture !== null
  );
  if (fromIdx === -1) return -1;
  const toIdx = schedule.stops.findIndex(
    (s, idx) => idx > fromIdx && s.stationCode === toStation && s.scheduledArrival !== null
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
  const loaded = await Promise.all(common.map((num) => fetchScheduleShard(num)));

  const forwardWithDep: Array<{ schedule: TrainSchedule; dep: string }> = [];
  for (const schedule of loaded) {
    if (!schedule) continue;
    const fromIdx = findForwardFromIndex(schedule, fromStation, toStation);
    if (fromIdx === -1) continue;
    forwardWithDep.push({
      schedule,
      dep: schedule.stops[fromIdx]?.scheduledDeparture ?? '99:99',
    });
  }

  forwardWithDep.sort((a, b) =>
    a.dep !== b.dep ? a.dep.localeCompare(b.dep) : a.schedule.trainNumber.localeCompare(b.schedule.trainNumber)
  );
  return forwardWithDep.map((item) => item.schedule);
}
