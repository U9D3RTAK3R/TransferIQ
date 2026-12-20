import fs from 'node:fs';
import type { ConnectionEvaluation, FallbackOption, TrainSchedule, Trip } from '../domain/index.ts';
import { findFallbackServices } from './fallback-search.ts';
import { StaticCatalogLoader } from './static-catalog-loader.ts';

let cachedLoader: { dir: string; loader: StaticCatalogLoader } | null = null;

function getCatalogSchedules(interchange: string, destination: string): TrainSchedule[] {
  const catalogDir = process.env.STATIC_CATALOG_DIR?.trim();
  if (!catalogDir || !fs.existsSync(catalogDir)) return [];
  if (!cachedLoader || cachedLoader.dir !== catalogDir) {
    cachedLoader = { dir: catalogDir, loader: new StaticCatalogLoader(catalogDir) };
  }
  return cachedLoader.loader.getCorridorSchedules(interchange, destination);
}

export interface StepFunctionsFallbackInput {
  trip: Trip;
  evaluation: ConnectionEvaluation;
  schedules?: TrainSchedule[];
}

export interface StepFunctionsFallbackOutput {
  trip: Trip;
  evaluation: ConnectionEvaluation;
  fallbackOptions: FallbackOption[];
}

export async function fallbackSearchTaskHandler(
  input: StepFunctionsFallbackInput
): Promise<StepFunctionsFallbackOutput> {
  const schedules =
    input.schedules && input.schedules.length > 0
      ? input.schedules
      : getCatalogSchedules(input.trip.interchange, input.trip.destination);

  const fallbackOptions = findFallbackServices({
    interchangeStation: input.trip.interchange,
    destinationStation: input.trip.destination,
    travelDate: input.trip.travelDate,
    earliestDepartureIso: input.evaluation.predictedLeg1Arrival.latestIso,
    excludeTrainNumber: input.trip.leg2.trainNumber,
    schedules,
  });

  return {
    trip: input.trip,
    evaluation: input.evaluation,
    fallbackOptions,
  };
}
