import type { ConnectionEvaluation, FallbackOption, TrainSchedule, Trip } from '@transferiq/domain';
import { findFallbackServices } from './fallback-search.js';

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
  const schedules = input.schedules ?? [];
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
