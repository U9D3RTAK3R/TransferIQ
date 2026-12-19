import type { CatalogSource } from '../connection-engine/static-catalog-loader.ts';
import { irctcCorridorTrainToSchedule } from '../catalog/irctc-normalizer.ts';
import type { StationMetadata, TrainSchedule, Trip } from '../domain/index.ts';
import { fetchIrctcCorridorTrains, fetchIrctcTrainSchedule } from './irctc-catalog.ts';

function corridorKey(from: string, to: string): string {
  return `${from.trim().toUpperCase()}->${to.trim().toUpperCase()}`;
}

/**
 * Wraps the static DataMeet catalog with in-memory overlays populated from
 * irctc.dev on demand. Static schedules always take precedence so existing
 * routes remain deterministic; newer trains not present in DataMeet are added
 * to both schedule lookups and corridor fallback discovery.
 */
export class AugmentedCatalogSource implements CatalogSource {
  private readonly base: CatalogSource;
  private readonly remoteSchedules = new Map<string, TrainSchedule>();
  private readonly remoteCorridors = new Map<string, TrainSchedule[]>();
  private readonly pendingSchedules = new Map<string, Promise<TrainSchedule | null>>();
  private readonly pendingCorridors = new Map<string, Promise<void>>();

  constructor(base: CatalogSource) {
    this.base = base;
  }

  getStations(): StationMetadata[] {
    return this.base.getStations();
  }

  getTrainNumbersAtStation(stationCode: string): string[] {
    return this.base.getTrainNumbersAtStation(stationCode);
  }

  getTrainSchedule(trainNumber: string): TrainSchedule | null {
    const clean = trainNumber.trim();
    if (!clean) return null;
    return this.base.getTrainSchedule(clean) ?? this.remoteSchedules.get(clean) ?? null;
  }

  getCorridorSchedules(fromStation: string, toStation: string): TrainSchedule[] {
    const baseSchedules = this.base.getCorridorSchedules(fromStation, toStation);
    const extra = this.remoteCorridors.get(corridorKey(fromStation, toStation)) ?? [];
    if (extra.length === 0) return baseSchedules;

    const merged = new Map<string, TrainSchedule>();
    for (const schedule of baseSchedules) merged.set(schedule.trainNumber, schedule);
    for (const schedule of extra) {
      if (!merged.has(schedule.trainNumber)) merged.set(schedule.trainNumber, schedule);
    }
    return Array.from(merged.values());
  }

  async ensureTrainSchedule(trainNumber: string): Promise<TrainSchedule | null> {
    const clean = trainNumber.trim();
    if (!clean) return null;
    const existing = this.getTrainSchedule(clean);
    if (existing) return existing;

    const pending = this.pendingSchedules.get(clean);
    if (pending) return pending;

    const promise = fetchIrctcTrainSchedule(clean)
      .then((schedule) => {
        if (schedule) this.remoteSchedules.set(schedule.trainNumber, schedule);
        return schedule;
      })
      .catch(() => null)
      .finally(() => {
        this.pendingSchedules.delete(clean);
      });
    this.pendingSchedules.set(clean, promise);
    return promise;
  }

  async ensureCorridorSchedules(fromStation: string, toStation: string): Promise<void> {
    const from = fromStation.trim().toUpperCase();
    const to = toStation.trim().toUpperCase();
    if (!from || !to || from === to) return;

    const key = corridorKey(from, to);
    if (this.remoteCorridors.has(key)) return;

    const pending = this.pendingCorridors.get(key);
    if (pending) return pending;

    const promise = fetchIrctcCorridorTrains(from, to)
      .then((trains) => {
        const schedules = trains
          .filter((train) => train.departure !== null || train.arrival !== null)
          .map(irctcCorridorTrainToSchedule);
        this.remoteCorridors.set(key, schedules);
      })
      .catch(() => {
        // Leave the corridor absent; static catalog results remain usable.
      })
      .finally(() => {
        this.pendingCorridors.delete(key);
      });
    this.pendingCorridors.set(key, promise);
    return promise;
  }

  async prepareForTripSelection(input: {
    origin: string;
    interchange: string;
    destination: string;
    leg1TrainNumber: string;
    leg2TrainNumber: string;
  }): Promise<void> {
    await Promise.allSettled([
      this.ensureTrainSchedule(input.leg1TrainNumber),
      this.ensureTrainSchedule(input.leg2TrainNumber),
      this.ensureCorridorSchedules(input.interchange, input.destination),
      this.ensureCorridorSchedules(input.origin, input.interchange),
    ]);
  }

  async prepareForTripRecord(trip: Pick<Trip, 'origin' | 'interchange' | 'destination' | 'leg1' | 'leg2'>): Promise<void> {
    await this.prepareForTripSelection({
      origin: trip.origin,
      interchange: trip.interchange,
      destination: trip.destination,
      leg1TrainNumber: trip.leg1.trainNumber,
      leg2TrainNumber: trip.leg2.trainNumber,
    });
  }
}
