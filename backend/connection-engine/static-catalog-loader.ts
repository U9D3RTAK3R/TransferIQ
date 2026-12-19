import fs from 'node:fs';
import path from 'node:path';
import type { StationMetadata, TrainSchedule } from '../domain/index.ts';

export interface CatalogSource {
  getStations(): StationMetadata[];
  getTrainNumbersAtStation(stationCode: string): string[];
  getTrainSchedule(trainNumber: string): TrainSchedule | null;
  getCorridorSchedules(fromStation: string, toStation: string): TrainSchedule[];
}

export class StaticCatalogLoader implements CatalogSource {
  private readonly baseDir: string;
  private stationsCache: StationMetadata[] | null = null;
  private stationTrainsCache: Record<string, string[]> | null = null;
  private readonly shardCache = new Map<string, Record<string, TrainSchedule>>();

  constructor(baseDir: string) {
    this.baseDir = baseDir;
  }

  getStations(): StationMetadata[] {
    if (!this.stationsCache) {
      const raw = fs.readFileSync(path.join(this.baseDir, 'stations.json'), 'utf8');
      this.stationsCache = JSON.parse(raw) as StationMetadata[];
    }
    return this.stationsCache;
  }

  getTrainNumbersAtStation(stationCode: string): string[] {
    if (!this.stationTrainsCache) {
      const raw = fs.readFileSync(path.join(this.baseDir, 'station-trains.json'), 'utf8');
      this.stationTrainsCache = JSON.parse(raw) as Record<string, string[]>;
    }
    return this.stationTrainsCache[stationCode] ?? [];
  }

  getTrainSchedule(trainNumber: string): TrainSchedule | null {
    const prefix = /^[0-9]{2}/.test(trainNumber) ? trainNumber.slice(0, 2) : 'other';
    if (!this.shardCache.has(prefix)) {
      const shardPath = path.join(this.baseDir, 'schedules', `schedules-${prefix}.json`);
      if (!fs.existsSync(shardPath)) return null;
      this.shardCache.set(prefix, JSON.parse(fs.readFileSync(shardPath, 'utf8')) as Record<string, TrainSchedule>);
    }
    return this.shardCache.get(prefix)?.[trainNumber] ?? null;
  }

  /**
   * Returns all candidate TrainSchedules that stop at both `fromStation` and `toStation`
   * in forward travel order (`fromIdx < toIdx`), including trains whose terminal
   * origin/destination extend beyond the requested corridor.
   */
  getCorridorSchedules(fromStation: string, toStation: string): TrainSchedule[] {
    const fromCode = fromStation.trim().toUpperCase();
    const toCode = toStation.trim().toUpperCase();
    if (!fromCode || !toCode || fromCode === toCode) return [];

    const fromSet = new Set(this.getTrainNumbersAtStation(fromCode));
    const toList = this.getTrainNumbersAtStation(toCode);
    const common = toList.filter((t) => fromSet.has(t));

    const results: TrainSchedule[] = [];
    for (const trainNumber of common) {
      const sched = this.getTrainSchedule(trainNumber);
      if (!sched) continue;
      const fromIdx = sched.stops.findIndex((s) => s.stationCode.toUpperCase() === fromCode);
      const toIdx = sched.stops.findIndex((s) => s.stationCode.toUpperCase() === toCode);
      if (fromIdx >= 0 && toIdx >= 0 && fromIdx < toIdx) {
        results.push(sched);
      }
    }
    return results;
  }
}
