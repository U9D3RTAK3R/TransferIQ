import {
  buildIstIsoTimestamp,
  type ConnectionEvaluation,
  type DataState,
  type StationMetadata,
  type TrainObservation,
  type TrainSchedule,
  type TrainStop,
  type Trip,
} from '../../../backend/domain/index.ts';
import type { LiveStopSnapshot, LiveTrainRouteSnapshot } from '../api/client';

export type SegmentStatus = 'on_time' | 'little_late' | 'very_late' | 'no_data';

export interface SegmentColorInfo {
  status: SegmentStatus;
  label: string;
}

export interface RouteStopPoint {
  id: string;
  stationCode: string;
  stationName: string;
  leg: 'leg1' | 'interchange' | 'leg2';
  roleLabel: string;
  scheduledArrivalMs: number | null;
  scheduledDepartureMs: number | null;
  actualOrPredictedArrivalMs: number | null;
  actualOrPredictedDepartureMs: number | null;
  liveDelayMinutes: number | null;
  haltMinutes: number | null;
  distanceKm?: number | null;
  isPredicted?: boolean;
  platform?: string;
  dataState: DataState;
  sourceNote: string;
  isCurrentTrain: boolean;
  isKeyStop: boolean;
  dotStatus: SegmentColorInfo;
}

export interface RouteSegment {
  id: string;
  fromStop: RouteStopPoint;
  toStop: RouteStopPoint;
  leg: 'leg1' | 'leg2';
  extraMinutes: number | null;
  colorInfo: SegmentColorInfo;
  isUpcoming: boolean;
}

export interface UnifiedRouteModel {
  allStops: RouteStopPoint[];
  visibleStops: RouteStopPoint[];
  segments: RouteSegment[];
  trainPercent: number;
  trainStationIndex: number;
  positionConfirmed: boolean;
  positionLabel: string;
  hasFetchedApiStops: boolean;
  hasIntermediateStops: boolean;
  hasKeyStopReduction: boolean;
  hasUnfetchedStops: boolean;
}

function normalizeStationKey(raw?: string): string {
  return (raw ?? '')
    .toLowerCase()
    .replace(/\b(jn|junction|central|terminus|cantt|csmt|city)\b/g, '')
    .replace(/[^a-z0-9]/g, '');
}

function toMs(iso?: string | null): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function matchLiveStop(
  stop: TrainStop,
  stationName: string,
  liveStops: LiveStopSnapshot[]
): LiveStopSnapshot | undefined {
  if (liveStops.length === 0) return undefined;
  const codeUpper = stop.stationCode.toUpperCase();
  const byCode = liveStops.find((ls) => ls.stationCode?.toUpperCase() === codeUpper);
  if (byCode) return byCode;

  const targetNorm = normalizeStationKey(stationName);
  if (!targetNorm) return undefined;
  return liveStops.find((ls) => {
    const liveNorm = normalizeStationKey(ls.stationName);
    return (
      liveNorm.length >= 3 &&
      (liveNorm === targetNorm || liveNorm.includes(targetNorm) || targetNorm.includes(liveNorm))
    );
  });
}

function matchesLocation(
  stop: TrainStop,
  stationName: string,
  locationText?: string
): boolean {
  if (!locationText) return false;
  const clean = locationText.trim().toUpperCase();
  if (clean === stop.stationCode.toUpperCase()) return true;
  const locNorm = normalizeStationKey(locationText);
  const nameNorm = normalizeStationKey(stationName);
  return (
    locNorm.length >= 3 &&
    nameNorm.length >= 3 &&
    (locNorm === nameNorm || locNorm.includes(nameNorm) || nameNorm.includes(locNorm))
  );
}

function sliceLegStops(
  schedule: TrainSchedule | null,
  fromCode: string,
  toCode: string,
  fallbackFromDep: string,
  fallbackToArr: string
): TrainStop[] {
  if (!schedule || schedule.stops.length === 0) {
    return [
      { stationCode: fromCode, scheduledArrival: null, scheduledDeparture: fallbackFromDep, dayOffset: 0 },
      { stationCode: toCode, scheduledArrival: fallbackToArr, scheduledDeparture: null, dayOffset: 0 },
    ];
  }

  const startIdx = schedule.stops.findIndex((s) => s.stationCode === fromCode);
  const endIdx = schedule.stops.findIndex((s) => s.stationCode === toCode);
  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    return schedule.stops.slice(startIdx, endIdx + 1);
  }

  const startStop = startIdx !== -1 ? schedule.stops[startIdx] : schedule.stops[0];
  const endStop =
    endIdx !== -1 ? schedule.stops[endIdx] : schedule.stops[schedule.stops.length - 1];
  return [startStop, endStop];
}

/**
 * Compute extra minutes accumulated on segment `prevStop -> currStop`.
 * Prefers segment travel-time delta when actual/predicted timestamps exist at both endpoints,
 * otherwise falls back to station arrival delay. Returns null when no live/predicted data exists.
 */
export function computeSegmentExtraMinutes(
  prevStop: RouteStopPoint | null,
  currStop: RouteStopPoint
): number | null {
  if (
    prevStop &&
    prevStop.actualOrPredictedDepartureMs !== null &&
    currStop.actualOrPredictedArrivalMs !== null &&
    prevStop.scheduledDepartureMs !== null &&
    currStop.scheduledArrivalMs !== null
  ) {
    const actualLegMin =
      (currStop.actualOrPredictedArrivalMs - prevStop.actualOrPredictedDepartureMs) / 60_000;
    const scheduledLegMin =
      (currStop.scheduledArrivalMs - prevStop.scheduledDepartureMs) / 60_000;
    return Math.round(actualLegMin - scheduledLegMin);
  }

  if (currStop.actualOrPredictedArrivalMs !== null && currStop.scheduledArrivalMs !== null) {
    return Math.round((currStop.actualOrPredictedArrivalMs - currStop.scheduledArrivalMs) / 60_000);
  }

  if (currStop.liveDelayMinutes !== null) {
    return Math.round(currStop.liveDelayMinutes);
  }

  return null;
}

/**
 * Map segment/station extra minutes into exact On time (<=0m) / Little late (1-30m) / Very late (>30m) / No data.
 */
export function getSegmentColor(extraMin: number | null): SegmentColorInfo {
  if (extraMin === null) {
    return { status: 'no_data', label: 'No live data' };
  }
  if (extraMin <= 0) {
    return { status: 'on_time', label: 'On time' };
  }
  if (extraMin <= 30) {
    return { status: 'little_late', label: 'A little late' };
  }
  return { status: 'very_late', label: 'Very late' };
}

export function buildUnifiedRouteModel(params: {
  trip: Trip;
  evaluation: ConnectionEvaluation;
  stations: StationMetadata[];
  leg1Schedule: TrainSchedule | null;
  leg2Schedule: TrainSchedule | null;
  leg1Observation: TrainObservation | null;
  leg2Observation: TrainObservation | null;
  leg1Snapshot: LiveTrainRouteSnapshot | null;
  leg2Snapshot: LiveTrainRouteSnapshot | null;
  showAllStops: boolean;
  nowMs: number;
}): UnifiedRouteModel {
  const {
    trip,
    evaluation,
    stations,
    leg1Schedule,
    leg2Schedule,
    leg1Observation,
    leg2Observation,
    leg1Snapshot,
    leg2Snapshot,
    showAllStops,
    nowMs,
  } = params;

  const stationNameByCode = new Map<string, string>();
  for (const st of stations) {
    stationNameByCode.set(st.code.toUpperCase(), st.name);
  }

  const leg1Stops = sliceLegStops(
    leg1Schedule,
    trip.origin,
    trip.interchange,
    trip.leg1.scheduledDepartureIso.slice(11, 16),
    trip.leg1.scheduledArrivalIso.slice(11, 16)
  );
  const leg2Stops = sliceLegStops(
    leg2Schedule,
    trip.interchange,
    trip.destination,
    trip.leg2.scheduledDepartureIso.slice(11, 16),
    trip.leg2.scheduledArrivalIso.slice(11, 16)
  );

  const leg1LiveAvailable = evaluation.leg1ObservationState !== 'unavailable';
  const leg2LiveAvailable = evaluation.leg2ObservationState !== 'unavailable';
  const leg1LiveStops = leg1Snapshot?.stops ?? [];
  const leg2LiveStops = leg2Snapshot?.stops ?? [];
  const leg1ActiveLoc = leg1Snapshot?.currentLocation ?? leg1Observation?.currentStationCode;
  const leg2ActiveLoc = leg2Snapshot?.currentLocation ?? leg2Observation?.currentStationCode;

  const points: RouteStopPoint[] = [];

  // 1. Leg 1 stops excluding final interchange (joined below as single transfer hub)
  for (let i = 0; i < leg1Stops.length - 1; i += 1) {
    const stop = leg1Stops[i];
    const isOrigin = i === 0;
    const stationName = stationNameByCode.get(stop.stationCode.toUpperCase()) ?? stop.stationCode;

    const schedArrMs = isOrigin
      ? null
      : stop.scheduledArrival
        ? toMs(buildIstIsoTimestamp(trip.travelDate, stop.scheduledArrival, stop.dayOffset))
        : null;
    const schedDepMs = isOrigin
      ? toMs(trip.leg1.scheduledDepartureIso)
      : stop.scheduledDeparture
        ? toMs(buildIstIsoTimestamp(trip.travelDate, stop.scheduledDeparture, stop.dayOffset))
        : null;

    const haltMinutes =
      schedArrMs !== null && schedDepMs !== null && schedDepMs > schedArrMs
        ? Math.round((schedDepMs - schedArrMs) / 60_000)
        : null;

    const liveMatch = leg1LiveAvailable ? matchLiveStop(stop, stationName, leg1LiveStops) : undefined;
    const matchedCurrent =
      leg1LiveAvailable &&
      (liveMatch?.status === 'current' || matchesLocation(stop, stationName, leg1ActiveLoc));

    const liveDelay =
      liveMatch?.delayMinutes !== undefined && liveMatch.delayMinutes !== null
        ? liveMatch.delayMinutes
        : matchedCurrent && leg1Observation
          ? leg1Observation.delayMinutes
          : null;

    const actArrMs =
      toMs(liveMatch?.actualOrPredictedArrivalIso) ??
      (schedArrMs !== null && liveDelay !== null ? schedArrMs + liveDelay * 60_000 : null);
    const actDepMs =
      toMs(liveMatch?.actualOrPredictedDepartureIso) ??
      (schedDepMs !== null && liveDelay !== null ? schedDepMs + liveDelay * 60_000 : null);

    const stopExtra =
      actArrMs !== null && schedArrMs !== null
        ? Math.round((actArrMs - schedArrMs) / 60_000)
        : liveDelay;

    const dataState: DataState =
      liveDelay !== null || actArrMs !== null || actDepMs !== null
        ? evaluation.leg1ObservationState
        : 'unavailable';

    points.push({
      id: `leg1-${i}-${stop.stationCode}`,
      stationCode: stop.stationCode,
      stationName,
      leg: 'leg1',
      roleLabel: isOrigin ? 'Start' : 'First train stop',
      scheduledArrivalMs: schedArrMs,
      scheduledDepartureMs: schedDepMs,
      actualOrPredictedArrivalMs: actArrMs,
      actualOrPredictedDepartureMs: actDepMs,
      liveDelayMinutes: liveDelay,
      haltMinutes,
      distanceKm: liveMatch?.distanceKm ?? null,
      isPredicted: false,
      platform: liveMatch?.platform ?? stop.platform,
      dataState,
      sourceNote:
        dataState === 'unavailable'
          ? 'Timetable only (no live stop data)'
          : `${evaluation.leg1Provenance.provider} (${evaluation.leg1ObservationState})`,
      isCurrentTrain: matchedCurrent,
      isKeyStop: isOrigin || matchedCurrent || (haltMinutes !== null && haltMinutes > 0),
      dotStatus: getSegmentColor(isOrigin && liveDelay === null ? null : stopExtra),
    });
  }

  // 2. Unified Interchange stop (Leg 1 Arrival + Leg 2 Departure)
  const interLeg1Stop = leg1Stops[leg1Stops.length - 1];
  const interLeg2Stop = leg2Stops[0];
  const interName = stationNameByCode.get(trip.interchange.toUpperCase()) ?? trip.interchange;
  const interSchedArrMs = toMs(trip.leg1.scheduledArrivalIso);
  const interSchedDepMs = toMs(trip.leg2.scheduledDepartureIso);
  const interLeg1LiveMatch = leg1LiveAvailable
    ? matchLiveStop(interLeg1Stop, interName, leg1LiveStops)
    : undefined;
  const interLeg2LiveMatch = leg2LiveAvailable
    ? matchLiveStop(interLeg2Stop, interName, leg2LiveStops)
    : undefined;

  const interLeg1Delay =
    interLeg1LiveMatch?.delayMinutes !== undefined && interLeg1LiveMatch.delayMinutes !== null
      ? interLeg1LiveMatch.delayMinutes
      : leg1LiveAvailable && leg1Observation
        ? leg1Observation.delayMinutes
        : null;

  const interActArrMs =
    toMs(interLeg1LiveMatch?.actualOrPredictedArrivalIso) ??
    (leg1LiveAvailable ? toMs(evaluation.predictedLeg1Arrival.expectedIso) : null);

  const interLeg2Delay =
    interLeg2LiveMatch?.delayMinutes !== undefined && interLeg2LiveMatch.delayMinutes !== null
      ? interLeg2LiveMatch.delayMinutes
      : leg2LiveAvailable && leg2Observation
        ? leg2Observation.delayMinutes
        : null;

  const interActDepMs =
    toMs(interLeg2LiveMatch?.actualOrPredictedDepartureIso) ??
    (leg2LiveAvailable && evaluation.leg2ObservationState === 'live/verified'
      ? toMs(evaluation.leg2EffectiveDepartureIso)
      : interSchedDepMs !== null && interLeg2Delay !== null
        ? interSchedDepMs + interLeg2Delay * 60_000
        : null);

  const interCurrentTrain =
    (leg1LiveAvailable &&
      (interLeg1LiveMatch?.status === 'current' || matchesLocation(interLeg1Stop, interName, leg1ActiveLoc))) ||
    (leg2LiveAvailable &&
      (interLeg2LiveMatch?.status === 'current' || matchesLocation(interLeg2Stop, interName, leg2ActiveLoc)));

  const interExtra =
    interActArrMs !== null && interSchedArrMs !== null
      ? Math.round((interActArrMs - interSchedArrMs) / 60_000)
      : interLeg1Delay;

  points.push({
    id: `interchange-${trip.interchange}`,
    stationCode: trip.interchange,
    stationName: interName,
    leg: 'interchange',
    roleLabel: 'Change station',
    scheduledArrivalMs: interSchedArrMs,
    scheduledDepartureMs: interSchedDepMs,
    actualOrPredictedArrivalMs: interActArrMs,
    actualOrPredictedDepartureMs: interActDepMs,
    liveDelayMinutes: interLeg1Delay,
    haltMinutes:
      interSchedArrMs !== null && interSchedDepMs !== null
        ? Math.max(0, Math.round((interSchedDepMs - interSchedArrMs) / 60_000))
        : null,
    distanceKm: interLeg1LiveMatch?.distanceKm ?? null,
    isPredicted: false,
    platform:
      interLeg1LiveMatch?.platform ??
      interLeg2LiveMatch?.platform ??
      trip.leg1.platform ??
      trip.leg2.platform,
    dataState: leg1LiveAvailable ? evaluation.leg1ObservationState : 'unavailable',
    sourceNote: leg1LiveAvailable
      ? `Transfer ${evaluation.minimumTransferMinutes}m + ${evaluation.boardingCutoffMinutes}m cutoff`
      : 'Timetable only (no live stop data)',
    isCurrentTrain: interCurrentTrain,
    isKeyStop: true,
    dotStatus: getSegmentColor(interExtra),
  });

  // 3. Leg 2 stops after Interchange -> Destination
  const leg2DepDateMs = toMs(trip.leg2.scheduledDepartureIso);
  const leg2BaseDateStr = (() => {
    if (leg2DepDateMs === null) return trip.travelDate;
    const boardOffset = leg2Stops[0]?.dayOffset ?? 0;
    const ist = new Date(leg2DepDateMs + 330 * 60_000 - boardOffset * 86_400_000);
    return `${ist.getUTCFullYear()}-${String(ist.getUTCMonth() + 1).padStart(2, '0')}-${String(ist.getUTCDate()).padStart(2, '0')}`;
  })();

  for (let i = 1; i < leg2Stops.length; i += 1) {
    const stop = leg2Stops[i];
    const isDest = i === leg2Stops.length - 1;
    const stationName = stationNameByCode.get(stop.stationCode.toUpperCase()) ?? stop.stationCode;

    const schedArrMs = isDest
      ? toMs(trip.leg2.scheduledArrivalIso)
      : stop.scheduledArrival
        ? toMs(buildIstIsoTimestamp(leg2BaseDateStr, stop.scheduledArrival, stop.dayOffset))
        : null;
    const schedDepMs = isDest
      ? null
      : stop.scheduledDeparture
        ? toMs(buildIstIsoTimestamp(leg2BaseDateStr, stop.scheduledDeparture, stop.dayOffset))
        : null;

    const haltMinutes =
      schedArrMs !== null && schedDepMs !== null && schedDepMs > schedArrMs
        ? Math.round((schedDepMs - schedArrMs) / 60_000)
        : null;

    const liveMatch = leg2LiveAvailable ? matchLiveStop(stop, stationName, leg2LiveStops) : undefined;
    const matchedCurrent =
      leg2LiveAvailable &&
      (liveMatch?.status === 'current' || matchesLocation(stop, stationName, leg2ActiveLoc));

    const liveDelay =
      liveMatch?.delayMinutes !== undefined && liveMatch.delayMinutes !== null
        ? liveMatch.delayMinutes
        : matchedCurrent && leg2Observation
          ? leg2Observation.delayMinutes
          : null;

    const actArrMs =
      toMs(liveMatch?.actualOrPredictedArrivalIso) ??
      (schedArrMs !== null && liveDelay !== null ? schedArrMs + liveDelay * 60_000 : null);
    const actDepMs =
      toMs(liveMatch?.actualOrPredictedDepartureIso) ??
      (schedDepMs !== null && liveDelay !== null ? schedDepMs + liveDelay * 60_000 : null);

    const stopExtra =
      actArrMs !== null && schedArrMs !== null
        ? Math.round((actArrMs - schedArrMs) / 60_000)
        : liveDelay;

    const dataState: DataState =
      liveDelay !== null || actArrMs !== null || actDepMs !== null
        ? evaluation.leg2ObservationState
        : 'unavailable';

    points.push({
      id: `leg2-${i}-${stop.stationCode}`,
      stationCode: stop.stationCode,
      stationName,
      leg: 'leg2',
      roleLabel: isDest ? 'Destination' : 'Second train stop',
      scheduledArrivalMs: schedArrMs,
      scheduledDepartureMs: schedDepMs,
      actualOrPredictedArrivalMs: actArrMs,
      actualOrPredictedDepartureMs: actDepMs,
      liveDelayMinutes: liveDelay,
      haltMinutes,
      distanceKm: liveMatch?.distanceKm ?? null,
      isPredicted: false,
      platform: liveMatch?.platform ?? stop.platform,
      dataState,
      sourceNote:
        dataState === 'unavailable'
          ? 'Timetable only (no live stop data)'
          : `${evaluation.leg2Provenance.provider} (${evaluation.leg2ObservationState})`,
      isCurrentTrain: matchedCurrent,
      isKeyStop: isDest || matchedCurrent || (haltMinutes !== null && haltMinutes > 0),
      dotStatus: getSegmentColor(stopExtra),
    });
  }

  const hasFetchedApiStops = leg1LiveAvailable || leg2LiveAvailable;

  // Project future/upcoming station arrival times & colors using observed vs scheduled speed ratio
  const fullMatchedIdx = hasFetchedApiStops
    ? points.reduce((acc, p, idx) => (p.isCurrentTrain ? idx : acc), -1)
    : -1;

  if (fullMatchedIdx !== -1 && fullMatchedIdx < points.length - 1) {
    const activeLeg = points[fullMatchedIdx].leg === 'leg2' ? 'leg2' : 'leg1';
    const legObsDelay =
      activeLeg === 'leg2' ? leg2Observation?.delayMinutes : leg1Observation?.delayMinutes;
    const anchorStop = points[fullMatchedIdx];
    const currentDelayMin = anchorStop.liveDelayMinutes ?? legObsDelay ?? 0;

    let passedDistKm = 0;
    let passedActualMin = 0;
    let passedSchedMin = 0;
    for (let i = 1; i <= fullMatchedIdx; i += 1) {
      const prev = points[i - 1];
      const curr = points[i];
      if (activeLeg === 'leg2' && prev.leg === 'leg1') continue;
      if (
        prev.distanceKm != null &&
        curr.distanceKm != null &&
        curr.distanceKm > prev.distanceKm
      ) {
        const pSched = prev.scheduledDepartureMs ?? prev.scheduledArrivalMs;
        const cSched = curr.scheduledArrivalMs ?? curr.scheduledDepartureMs;
        const pAct = prev.actualOrPredictedDepartureMs ?? prev.actualOrPredictedArrivalMs;
        const cAct = curr.actualOrPredictedArrivalMs ?? curr.actualOrPredictedDepartureMs;
        if (
          pSched != null &&
          cSched != null &&
          cSched > pSched &&
          pAct != null &&
          cAct != null &&
          cAct > pAct
        ) {
          passedDistKm += curr.distanceKm - prev.distanceKm;
          passedSchedMin += (cSched - pSched) / 60_000;
          passedActualMin += (cAct - pAct) / 60_000;
        }
      }
    }

    const speedRatio =
      passedDistKm > 0 && passedSchedMin > 0 && passedActualMin > 0
        ? Math.max(0.65, Math.min(1.35, passedActualMin / passedSchedMin))
        : 1;

    for (let i = fullMatchedIdx + 1; i < points.length; i += 1) {
      const prev = points[i - 1];
      const curr = points[i];
      if (activeLeg === 'leg1' && curr.leg === 'leg2') break;
      if (curr.actualOrPredictedArrivalMs !== null && curr.liveDelayMinutes !== null) continue;

      const currSchedArr = curr.scheduledArrivalMs ?? curr.scheduledDepartureMs;
      const prevSchedDep = prev.scheduledDepartureMs ?? prev.scheduledArrivalMs;
      if (currSchedArr === null) continue;

      let projArrMs: number;
      if (
        prev.distanceKm != null &&
        curr.distanceKm != null &&
        curr.distanceKm > prev.distanceKm &&
        prevSchedDep != null &&
        currSchedArr > prevSchedDep
      ) {
        const schedSegMin = (currSchedArr - prevSchedDep) / 60_000;
        const projSegMin = schedSegMin * speedRatio;
        const prevEffDep =
          prev.actualOrPredictedDepartureMs ??
          prev.actualOrPredictedArrivalMs ??
          prevSchedDep;
        projArrMs = prevEffDep + projSegMin * 60_000;
      } else {
        projArrMs = currSchedArr + currentDelayMin * 60_000;
      }

      const projDelayMin = Math.round((projArrMs - currSchedArr) / 60_000);
      curr.actualOrPredictedArrivalMs = projArrMs;
      if (curr.haltMinutes !== null && curr.scheduledDepartureMs !== null) {
        curr.actualOrPredictedDepartureMs = projArrMs + curr.haltMinutes * 60_000;
      }
      curr.liveDelayMinutes = projDelayMin;
      curr.isPredicted = true;
      curr.dotStatus = getSegmentColor(projDelayMin);
    }
  }

  // Ensure any stop with a known liveDelayMinutes also has a computed clock time
  for (const stop of points) {
    if (stop.liveDelayMinutes !== null) {
      if (stop.actualOrPredictedArrivalMs === null && stop.scheduledArrivalMs !== null) {
        stop.actualOrPredictedArrivalMs = stop.scheduledArrivalMs + stop.liveDelayMinutes * 60_000;
      }
      if (stop.actualOrPredictedDepartureMs === null && stop.scheduledDepartureMs !== null) {
        stop.actualOrPredictedDepartureMs =
          stop.scheduledDepartureMs + stop.liveDelayMinutes * 60_000;
      }
    }
  }

  // Fallback: propagate known anchor delay (from leg observation or any anchor stop like CNB)
  // to every remaining stop on that leg that lacks explicit live timestamps
  const leg1AnchorStopDelay =
    points.find(
      (p) => (p.leg === 'leg1' || p.leg === 'interchange') && p.liveDelayMinutes !== null
    )?.liveDelayMinutes ?? null;
  const leg2AnchorStopDelay =
    points.find((p) => p.leg === 'leg2' && p.liveDelayMinutes !== null)?.liveDelayMinutes ?? null;

  const leg1KnownDelay = leg1LiveAvailable
    ? (leg1Observation?.delayMinutes ?? leg1AnchorStopDelay)
    : leg1AnchorStopDelay;
  const leg2KnownDelay = leg2LiveAvailable
    ? (leg2Observation?.delayMinutes ?? leg2AnchorStopDelay)
    : leg2AnchorStopDelay;

  for (let i = 0; i < points.length; i += 1) {
    const curr = points[i];
    const knownDelay = curr.leg === 'leg2' ? leg2KnownDelay : leg1KnownDelay;
    if (knownDelay === null) continue;
    if (curr.actualOrPredictedArrivalMs !== null && curr.liveDelayMinutes !== null) continue;

    const currSched = curr.scheduledArrivalMs ?? curr.scheduledDepartureMs;
    if (currSched !== null && curr.actualOrPredictedArrivalMs === null) {
      curr.actualOrPredictedArrivalMs = currSched + knownDelay * 60_000;
    }
    if (curr.scheduledDepartureMs !== null && curr.actualOrPredictedDepartureMs === null) {
      curr.actualOrPredictedDepartureMs = curr.scheduledDepartureMs + knownDelay * 60_000;
    }
    if (curr.liveDelayMinutes === null) {
      curr.liveDelayMinutes = knownDelay;
    }
    curr.isPredicted = true;
    curr.dotStatus = getSegmentColor(curr.liveDelayMinutes);
  }

  const interPoint = points.find((p) => p.leg === 'interchange');
  const endpointStops =
    points.length >= 2
      ? interPoint && interPoint !== points[0] && interPoint !== points[points.length - 1]
        ? [points[0], interPoint, points[points.length - 1]]
        : [points[0], points[points.length - 1]]
      : points;

  const keyStops = points.filter((p) => p.isKeyStop);
  const hasKeyStopReduction = points.length > keyStops.length && keyStops.length >= 2;
  const visibleStops = showAllStops
    ? points
    : !hasFetchedApiStops
      ? endpointStops
      : hasKeyStopReduction
        ? keyStops
        : points;

  // Locate current train index in visibleStops (Leg 2 active match takes precedence over Leg 1)
  let matchedIndex = -1;
  if (hasFetchedApiStops) {
    for (let i = visibleStops.length - 1; i >= 0; i -= 1) {
      if (visibleStops[i].isCurrentTrain) {
        matchedIndex = i;
        break;
      }
    }
  }

  const activeLegState =
    matchedIndex !== -1 && visibleStops[matchedIndex].leg === 'leg2'
      ? evaluation.leg2ObservationState
      : evaluation.leg1ObservationState;
  const positionConfirmed =
    matchedIndex !== -1 && (activeLegState === 'live/verified' || activeLegState === 'predicted');

  const safeIndex = matchedIndex !== -1 ? matchedIndex : 0;
  let fraction = 0;

  if (matchedIndex !== -1 && matchedIndex < visibleStops.length - 1 && positionConfirmed) {
    const curr = visibleStops[matchedIndex];
    const next = visibleStops[matchedIndex + 1];
    const activeLocStatus =
      (curr.leg === 'leg2' ? leg2Snapshot?.locationStatus : leg1Snapshot?.locationStatus)?.toLowerCase() ??
      '';
    const depMs = curr.actualOrPredictedDepartureMs ?? curr.scheduledDepartureMs;
    const arrMs = next.actualOrPredictedArrivalMs ?? next.scheduledArrivalMs;

    if (depMs !== null && arrMs !== null && arrMs > depMs && nowMs > depMs && nowMs < arrMs) {
      fraction = Math.min(0.85, Math.max(0.15, (nowMs - depMs) / (arrMs - depMs)));
    } else if (activeLocStatus.includes('depart') || activeLocStatus.includes('cross')) {
      fraction = 0.35;
    }
  }

  const trainPercent =
    visibleStops.length > 1
      ? Math.max(0, Math.min(100, ((safeIndex + fraction) / (visibleStops.length - 1)) * 100))
      : 0;

  const segments: RouteSegment[] = [];
  for (let i = 1; i < visibleStops.length; i += 1) {
    const prev = visibleStops[i - 1];
    const curr = visibleStops[i];
    const extraMinutes =
      curr.liveDelayMinutes !== null || prev.liveDelayMinutes !== null
        ? Math.max(prev.liveDelayMinutes ?? 0, curr.liveDelayMinutes ?? 0)
        : null;
    const colorInfo = getSegmentColor(extraMinutes);
    const isUpcoming =
      matchedIndex === -1
        ? true
        : i > safeIndex + (fraction > 0 ? 1 : 0);

    segments.push({
      id: `${prev.id}--${curr.id}`,
      fromStop: prev,
      toStop: curr,
      leg: curr.leg === 'leg2' ? 'leg2' : 'leg1',
      extraMinutes,
      colorInfo,
      isUpcoming,
    });
  }

  const hasUnfetchedStops =
    segments.some((s) => s.colorInfo.status === 'no_data') ||
    visibleStops.some((s) => s.dotStatus.status === 'no_data');

  const positionLabel = !hasFetchedApiStops
    ? 'Awaiting live API'
    : matchedIndex === -1
      ? 'Position unconfirmed'
      : fraction > 0 && visibleStops[safeIndex + 1]
        ? `Between ${visibleStops[safeIndex].stationCode} & ${visibleStops[safeIndex + 1].stationCode}`
        : `Train at ${visibleStops[safeIndex].stationCode}`;

  return {
    allStops: points,
    visibleStops,
    segments,
    trainPercent,
    trainStationIndex: safeIndex,
    positionConfirmed,
    positionLabel,
    hasFetchedApiStops,
    hasIntermediateStops: points.length > 3,
    hasKeyStopReduction,
    hasUnfetchedStops,
  };
}
