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

export async function fetchCorridorSchedules(
  catalog: StaticCatalogSummary,
  fromStation: string,
  toStation: string
): Promise<TrainSchedule[]> {
  const fromTrains = new Set(catalog.stationTrains[fromStation] ?? []);
  const common = (catalog.stationTrains[toStation] ?? []).filter((t) => fromTrains.has(t));
  const limited = common.slice(0, 40);
  const loaded = await Promise.all(limited.map((num) => fetchScheduleShard(num)));
  return loaded.filter((s): s is TrainSchedule => s !== null);
}
