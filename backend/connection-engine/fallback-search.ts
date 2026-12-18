import {
  buildIstIsoTimestamp,
  diffMinutes,
  formatDurationMinutes,
  type FallbackOption,
  type TrainObservation,
  type TrainSchedule,
} from '../domain/index.ts';

export interface FallbackSearchParams {
  interchangeStation: string;
  destinationStation: string;
  travelDate: string;
  earliestDepartureIso: string;
  excludeTrainNumber: string;
  schedules: TrainSchedule[];
  liveObservationsByTrain?: Map<string, TrainObservation>;
}

/**
 * Finds later services from the interchange to the destination from verified static
 * timetable data, and clearly marks when live status is unavailable.
 */
export function findFallbackServices(params: FallbackSearchParams): FallbackOption[] {
  const options: FallbackOption[] = [];

  for (const train of params.schedules) {
    if (train.trainNumber === params.excludeTrainNumber) continue;

    const depStopIndex = train.stops.findIndex(
      (s) => s.stationCode === params.interchangeStation && s.scheduledDeparture !== null
    );
    const arrStopIndex = train.stops.findIndex(
      (s) => s.stationCode === params.destinationStation && s.scheduledArrival !== null
    );

    if (depStopIndex === -1 || arrStopIndex === -1 || arrStopIndex <= depStopIndex) {
      continue;
    }

    const depStop = train.stops[depStopIndex];
    const arrStop = train.stops[arrStopIndex];
    const depIso = buildIstIsoTimestamp(
      params.travelDate,
      depStop.scheduledDeparture!,
      depStop.dayOffset
    );
    const arrIso = buildIstIsoTimestamp(
      params.travelDate,
      arrStop.scheduledArrival!,
      arrStop.dayOffset
    );

    const marginMinutes = diffMinutes(depIso, params.earliestDepartureIso);
    if (marginMinutes < 0) continue;

    const liveObs = params.liveObservationsByTrain?.get(train.trainNumber);
    const liveAvailable =
      liveObs !== undefined &&
      liveObs.provenance.dataState !== 'unavailable' &&
      liveObs.provenance.providerClass !== 'crowdsourced_experimental';

    options.push({
      trainNumber: train.trainNumber,
      trainName: train.trainName,
      departureStation: params.interchangeStation,
      arrivalStation: params.destinationStation,
      scheduledDepartureIso: depIso,
      scheduledArrivalIso: arrIso,
      platform: depStop.platform,
      liveStatusAvailable: liveAvailable,
      dataState: liveAvailable ? liveObs.provenance.dataState : 'unavailable',
      provenanceNote: liveAvailable
        ? `Timetable + ${liveObs.provenance.provider} (${liveObs.delayMinutes === 0 ? '+0m' : formatDurationMinutes(liveObs.delayMinutes, { signed: true })} delay)`
        : 'Sourced from verified static timetable; live running status unavailable.',
      estimatedSlackMinutes: marginMinutes,
    });
  }

  return options.sort((a, b) =>
    a.scheduledDepartureIso.localeCompare(b.scheduledDepartureIso)
  );
}
