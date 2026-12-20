import type { CatalogSource } from '../connection-engine/static-catalog-loader.ts';
import { irctcCorridorTrainToSchedule } from '../catalog/irctc-normalizer.ts';
import type { StationMetadata, TrainSchedule, Trip } from '../domain/index.ts';
import {
  fetchIrctcCorridorTrains,
  fetchIrctcTrainSchedule,
  isIrctcCatalogConfigured,
} from './irctc-catalog.ts';

function corridorKey(from: string, to: string): string {
  return `${from.trim().toUpperCase()}->${to.trim().toUpperCase()}`;
}

/**
 * Wraps the static DataMeet catalog with in-memory overlays populated from
 * irctc.dev on demand. When irctc.dev responds for a corridor, its results
 * replace the stale static corridor list so new trains appear and invalid
 * trains disappear. Static data remains available when irctc.dev is not
 * configured or the corridor has not been fetched.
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
    return this.remoteSchedules.get(clean) ?? this.base.getTrainSchedule(clean) ?? null;
  }

  getCorridorSchedules(fromStation: string, toStation: string): TrainSchedule[] {
    const baseSchedules = this.base.getCorridorSchedules(fromStation, toStation);
    const extra = this.remoteCorridors.get(corridorKey(fromStation, toStation));
    if (!extra) return baseSchedules;
    return extra;
  }

  async ensureTrainSchedule(trainNumber: string): Promise<TrainSchedule | null> {
    const clean = trainNumber.trim();
    if (!clean) return null;

    const remoteExisting = this.remoteSchedules.get(clean);
    if (remoteExisting) return remoteExisting;

    const baseExisting = this.base.getTrainSchedule(clean);
    if (!isIrctcCatalogConfigured()) return baseExisting;

    const pending = this.pendingSchedules.get(clean);
    if (pending) return pending;

    const promise = (async () => {
      try {
        const schedule = await fetchIrctcTrainSchedule(clean);
        if (schedule) {
          this.remoteSchedules.set(schedule.trainNumber, schedule);
          return schedule;
        }
      } catch {
        // Fall back to the static schedule while the remote catalog is unavailable.
      }
      return baseExisting;
    })().finally(() => {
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
    if (!isIrctcCatalogConfigured()) return;

    const pending = this.pendingCorridors.get(key);
    if (pending) return pending;

    const promise = fetchIrctcCorridorTrains(from, to)
      .then((trains) => {
        const schedules = trains
          .filter((train) => train.departure !== null && train.arrival !== null)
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
