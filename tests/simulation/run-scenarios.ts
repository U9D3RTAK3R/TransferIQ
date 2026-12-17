import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildIstIsoTimestamp,
  evaluateConnection,
  type StationMetadata,
  type TrainObservation,
  type TrainSchedule,
  type Trip,
} from '../../packages/domain/dist/index.js';
import { findFallbackServices } from '../../services/connection-engine/dist/fallback-search.js';
import { evaluateAlertPolicy, type PreviousAlertRecord } from '../../services/notifications/dist/policy.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const dataDir = path.resolve(__dirname, '../../data/demo');

const stations = JSON.parse(
  fs.readFileSync(path.join(dataDir, 'stations/stations.json'), 'utf8')
).stations as StationMetadata[];
const schedules = JSON.parse(
  fs.readFileSync(path.join(dataDir, 'timetables/corridors.json'), 'utf8')
).trains as TrainSchedule[];
const scenarios = JSON.parse(
  fs.readFileSync(path.join(dataDir, 'scenarios/fog-delay-and-outages.json'), 'utf8')
).scenarios as Array<{
  id: string;
  name: string;
  travelDate: string;
  sampleTrip: {
    origin: string;
    interchange: string;
    destination: string;
    leg1TrainNumber: string;
    leg2TrainNumber: string;
    minTransferMinutes: number;
    alertThresholdMinutes: number;
  };
  timeline: Array<{
    step: number;
    label: string;
    offsetMinutesFromObservation: number;
    leg1DelayMinutes: number;
    leg2DelayMinutes: number;
    feedAvailable: boolean;
  }>;
}>;

for (const scenario of scenarios) {
  console.log(`\n=== Running Scenario: ${scenario.name} ===`);
  const station = stations.find((s) => s.code === scenario.sampleTrip.interchange)!;
  const leg1 = schedules.find((t) => t.trainNumber === scenario.sampleTrip.leg1TrainNumber)!;
  const leg2 = schedules.find((t) => t.trainNumber === scenario.sampleTrip.leg2TrainNumber)!;

  const l1Start = leg1.stops.find((s) => s.stationCode === scenario.sampleTrip.origin)!;
  const l1End = leg1.stops.find((s) => s.stationCode === scenario.sampleTrip.interchange)!;
  const l2Start = leg2.stops.find((s) => s.stationCode === scenario.sampleTrip.interchange)!;
  const l2End = leg2.stops.find((s) => s.stationCode === scenario.sampleTrip.destination)!;

  const trip: Trip = {
    tripId: `sim-${scenario.id}`,
    origin: scenario.sampleTrip.origin,
    interchange: scenario.sampleTrip.interchange,
    destination: scenario.sampleTrip.destination,
    travelDate: scenario.travelDate,
    leg1: {
      trainNumber: leg1.trainNumber,
      trainName: leg1.trainName,
      boardingStation: l1Start.stationCode,
      alightingStation: l1End.stationCode,
      scheduledDepartureIso: buildIstIsoTimestamp(scenario.travelDate, l1Start.scheduledDeparture!, l1Start.dayOffset),
      scheduledArrivalIso: buildIstIsoTimestamp(scenario.travelDate, l1End.scheduledArrival!, l1End.dayOffset),
    },
    leg2: {
      trainNumber: leg2.trainNumber,
      trainName: leg2.trainName,
      boardingStation: l2Start.stationCode,
      alightingStation: l2End.stationCode,
      scheduledDepartureIso: buildIstIsoTimestamp(scenario.travelDate, l2Start.scheduledDeparture!, l2Start.dayOffset),
      scheduledArrivalIso: buildIstIsoTimestamp(scenario.travelDate, l2End.scheduledArrival!, l2End.dayOffset),
    },
    minTransferMinutes: scenario.sampleTrip.minTransferMinutes,
    transferTimeSource: station.transferTimeSource,
    boardingCutoffMinutes: station.boardingCutoffMinutes,
    alertThresholdMinutes: scenario.sampleTrip.alertThresholdMinutes,
    quietHours: { enabled: false, startHourLocal: 23, endHourLocal: 6, allowCriticalOverride: true },
    updatedAt: new Date().toISOString(),
    deviceSyncVersion: 1,
  };

  let previousAlert: PreviousAlertRecord | null = null;

  for (const step of scenario.timeline) {
    const nowIso = buildIstIsoTimestamp(scenario.travelDate, '10:30', 0);
    const obsTime = new Date(Date.parse(nowIso) - step.offsetMinutesFromObservation * 60_000).toISOString();

    const obs: TrainObservation | null = step.feedAvailable
      ? {
          trainNumber: trip.leg1.trainNumber,
          travelDate: trip.travelDate,
          delayMinutes: step.leg1DelayMinutes,
          provenance: {
            provider: 'demo_ntes_fixture',
            providerClass: 'demo',
            observationTime: obsTime,
            retrievalTime: nowIso,
            dataState: 'live/verified',
            confidenceScore: 0.9,
          },
        }
      : null;

    const evaluation = evaluateConnection(trip, obs, null, { nowIso });
    const fallbacks = findFallbackServices({
      interchangeStation: trip.interchange,
      destinationStation: trip.destination,
      travelDate: trip.travelDate,
      earliestDepartureIso: evaluation.predictedLeg1Arrival.latestIso,
      excludeTrainNumber: trip.leg2.trainNumber,
      schedules,
    });

    const alert = evaluateAlertPolicy(trip, evaluation, fallbacks, previousAlert, { nowIso });
    if (alert.shouldNotify) {
      previousAlert = {
        lastSentAtIso: nowIso,
        lastRiskLevel: evaluation.riskLevel,
        lastConservativeSlackMinutes: evaluation.conservativeSlackMinutes,
      };
    }

    console.log(
      `Step ${step.step} (${step.label}): state=${evaluation.leg1ObservationState}, risk=${evaluation.riskLevel}, slack=${evaluation.conservativeSlackMinutes}m, fallbacks=${fallbacks.length}, alert=${alert.shouldNotify ? alert.alertType : `SUPPRESSED (${alert.suppressedReason})`}`
    );
    assert.ok(evaluation.explanation.length > 0);
  }
}
console.log('\nAll scenario simulations completed successfully.');
