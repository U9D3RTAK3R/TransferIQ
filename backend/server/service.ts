import {
  buildGaugeViewModel,
  buildSelectionTripId,
  computeTripExpiry,
  evaluateConnection,
  normalizePhoneE164,
  type FallbackOption,
  type StationMetadata,
  type TrainObservation,
  type TrainSchedule,
  type Trip,
} from '../domain/index.ts';
import { fetchLiveObservation } from './live.ts';
import { findFallbackServices } from '../connection-engine/fallback-search.ts';
import type { CatalogSource } from '../connection-engine/static-catalog-loader.ts';
import { buildIstIsoTimestamp } from '../domain/index.ts';
import { getLatestObservation, maskPhone, obsKey, putObservation, type AppStore } from './store.ts';
import type { TripContactRecord, TripPackViewModel, TripRecord } from './types.ts';
import { maybeSendSmsForEvaluation } from './alerts.ts';
import type { Notifier } from './notifier.ts';

function buildTripRecord(input: Trip, nowIso: string): TripRecord {
  const expiry = computeTripExpiry({
    journeyStartIso: input.leg1.scheduledDepartureIso,
    journeyEndIso: input.leg2.scheduledArrivalIso,
  });
  return {
    ...input,
    status: 'ACTIVE',
    createdAtIso: nowIso,
    journeyStartIso: expiry.journeyStartIso,
    journeyEndIso: expiry.journeyEndIso,
    expiresAtIso: expiry.expiresAtIso,
    smsAlertsEnabled: false,
  };
}

function stationMetaFromCatalog(catalog: CatalogSource, trip: TripRecord): StationMetadata {
  const fromCatalog = catalog.getStations().find((s) => s.code === trip.interchange);
  if (fromCatalog) return fromCatalog;
  return {
    code: trip.interchange,
    name: trip.interchange,
    platforms: 8,
    defaultMinTransferMinutes: trip.minTransferMinutes,
    transferTimeSource: trip.transferTimeSource,
    accessibilityBufferMinutes: 8,
    boardingCutoffMinutes: trip.boardingCutoffMinutes,
  };
}

export function listStations(catalog: CatalogSource) {
  return catalog.getStations().map((s) => ({ code: s.code, name: s.name }));
}

export function listCorridorTrains(catalog: CatalogSource, from: string, to: string) {
  const fromCode = from.trim().toUpperCase();
  const toCode = to.trim().toUpperCase();
  if (!fromCode || !toCode || fromCode === toCode) return [];

  return catalog.getCorridorSchedules(fromCode, toCode).flatMap((t) => {
    const fromIdx = t.stops.findIndex((s) => s.stationCode.toUpperCase() === fromCode);
    const toIdx = t.stops.findIndex((s) => s.stationCode.toUpperCase() === toCode);
    if (fromIdx < 0 || toIdx < 0 || fromIdx >= toIdx) return [];
    const fromStop = t.stops[fromIdx];
    const toStop = t.stops[toIdx];
    return [{
      trainNumber: t.trainNumber,
      trainName: t.trainName,
      departure: fromStop?.scheduledDeparture ?? fromStop?.scheduledArrival ?? null,
      arrival: toStop?.scheduledArrival ?? toStop?.scheduledDeparture ?? null,
      fromDayOffset: fromStop?.dayOffset ?? 0,
      toDayOffset: toStop?.dayOffset ?? 0,
    }];
  }).sort((a,b)=> (a.departure ?? '99:99').localeCompare(b.departure ?? '99:99') || a.trainNumber.localeCompare(b.trainNumber));
}

export interface CreateTripSelection {
  origin: string;
  interchange: string;
  destination: string;
  travelDate: string;
  leg1TrainNumber: string;
  leg2TrainNumber: string;
  leg1DepartureIso?: string;
  leg1ArrivalIso?: string;
  leg2DepartureIso?: string;
  leg2ArrivalIso?: string;
  minTransferMinutes?: number;
  alertThresholdMinutes?: number;
}

function istDateFromIso(iso: string | undefined, fallbackDate: string): string {
  if (!iso) return fallbackDate;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return fallbackDate;
  const ist = new Date(ms + 330 * 60_000);
  const y = ist.getUTCFullYear();
  const m = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const d = String(ist.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function createTripFromSelection(store: AppStore, catalog: CatalogSource, input: CreateTripSelection, nowIso = new Date().toISOString()): { ok: true; trip: TripRecord } | { ok: false; error: string } {
  const { origin, interchange, destination, travelDate, leg1TrainNumber, leg2TrainNumber } = input;
  if (!origin || !interchange || !destination || !travelDate || !leg1TrainNumber || !leg2TrainNumber) {
    return { ok: false, error: 'Missing required fields' };
  }
  if (new Set([origin, interchange, destination]).size !== 3) return { ok: false, error: 'Origin, interchange, and destination must be different' };
  if (leg1TrainNumber === leg2TrainNumber) return { ok: false, error: 'Leg 1 and leg 2 must be different trains' };

  const leg1Schedule = catalog.getTrainSchedule(leg1TrainNumber);
  const leg2Schedule = catalog.getTrainSchedule(leg2TrainNumber);
  if (!leg1Schedule || !leg2Schedule) return { ok: false, error: 'Train schedule not found' };

  const l1Board = leg1Schedule.stops.find((s) => s.stationCode === origin);
  const l1Alight = leg1Schedule.stops.find((s) => s.stationCode === interchange);
  const l2Board = leg2Schedule.stops.find((s) => s.stationCode === interchange);
  const l2Alight = leg2Schedule.stops.find((s) => s.stationCode === destination);
  if (!l1Board || !l1Alight || !l2Board || !l2Alight) return { ok: false, error: 'Selected trains do not stop at the chosen stations in order' };
  if (leg1Schedule.stops.indexOf(l1Board) >= leg1Schedule.stops.indexOf(l1Alight)) return { ok: false, error: 'Leg 1 does not travel in selected direction' };
  if (leg2Schedule.stops.indexOf(l2Board) >= leg2Schedule.stops.indexOf(l2Alight)) return { ok: false, error: 'Leg 2 does not travel in selected direction' };

  const l1Dep = l1Board.scheduledDeparture ?? l1Board.scheduledArrival;
  const l1Arr = l1Alight.scheduledArrival ?? l1Alight.scheduledDeparture;
  const l2Dep = l2Board.scheduledDeparture ?? l2Board.scheduledArrival;
  const l2Arr = l2Alight.scheduledArrival ?? l2Alight.scheduledDeparture;
  if (!l1Dep || !l1Arr || !l2Dep || !l2Arr) return { ok: false, error: 'Missing schedule times for selected stops' };

  const interchangeStation = catalog.getStations().find((s) => s.code === interchange);
  const minTransferMinutes = input.minTransferMinutes ?? interchangeStation?.defaultMinTransferMinutes ?? 20;
  const alertThresholdMinutes = input.alertThresholdMinutes ?? 15;

  const trip: Trip = {
    tripId: buildSelectionTripId({
      origin,
      interchange,
      destination,
      travelDate,
      leg1TrainNumber,
      leg2TrainNumber,
    }),
    origin, interchange, destination, travelDate,
    leg1: {
      trainNumber: leg1Schedule.trainNumber,
      trainName: leg1Schedule.trainName,
      boardingStation: origin,
      alightingStation: interchange,
      scheduledDepartureIso:
        input.leg1DepartureIso && Number.isFinite(Date.parse(input.leg1DepartureIso))
          ? input.leg1DepartureIso
          : buildIstIsoTimestamp(travelDate, l1Dep, l1Board.dayOffset),
      scheduledArrivalIso:
        input.leg1ArrivalIso && Number.isFinite(Date.parse(input.leg1ArrivalIso))
          ? input.leg1ArrivalIso
          : buildIstIsoTimestamp(travelDate, l1Arr, l1Alight.dayOffset),
      platform: l1Alight.platform,
    },
    leg2: {
      trainNumber: leg2Schedule.trainNumber,
      trainName: leg2Schedule.trainName,
      boardingStation: interchange,
      alightingStation: destination,
      scheduledDepartureIso:
        input.leg2DepartureIso && Number.isFinite(Date.parse(input.leg2DepartureIso))
          ? input.leg2DepartureIso
          : buildIstIsoTimestamp(travelDate, l2Dep, l2Board.dayOffset),
      scheduledArrivalIso:
        input.leg2ArrivalIso && Number.isFinite(Date.parse(input.leg2ArrivalIso))
          ? input.leg2ArrivalIso
          : buildIstIsoTimestamp(travelDate, l2Arr, l2Alight.dayOffset),
      platform: l2Board.platform,
    },
    minTransferMinutes,
    transferTimeSource: interchangeStation?.transferTimeSource ?? 'user_configurable_estimate',
    boardingCutoffMinutes: interchangeStation?.boardingCutoffMinutes ?? 5,
    alertThresholdMinutes,
    quietHours: { enabled: false, startHourLocal: 23, endHourLocal: 6, allowCriticalOverride: true },
    updatedAt: nowIso,
    deviceSyncVersion: 1,
  };

  const record = createTrip(store, trip, nowIso);
  return { ok: true, trip: record };
}

export function createTrip(store: AppStore, input: Trip, nowIso = new Date().toISOString()): TripRecord {
  const record = buildTripRecord(input, nowIso);
  // Re-syncing the same trip must not silently disable an existing active SMS opt-in.
  const existingContact = store.contacts.get(record.tripId);
  if (store.trips.get(record.tripId)?.smsAlertsEnabled && existingContact?.status === 'ACTIVE') {
    record.smsAlertsEnabled = true;
  }
  store.trips.set(record.tripId, record);
  return record;
}

export function cleanupExpiredTrips(store: AppStore, nowIso = new Date().toISOString()): string[] {
  const nowMs = Date.parse(nowIso);
  const expired: string[] = [];
  for (const [tripId, trip] of store.trips.entries()) {
    if (trip.status === 'ACTIVE' && Date.parse(trip.expiresAtIso) <= nowMs) {
      store.trips.delete(tripId);
      store.contacts.delete(tripId);
      store.alertDedup.delete(`TRIP#${tripId}#ALERT#CONNECTION`);
      expired.push(tripId);
    }
  }
  return expired;
}

/**
 * Starts a periodic background cleanup timer for expired trips and ephemeral SMS contacts.
 * Uses `.unref()` so the timer does not prevent graceful process exit.
 */
export function startExpiryCleanupScheduler(
  store: AppStore,
  options?: { intervalMs?: number; nowIso?: () => string; onCleanup?: (expiredTripIds: string[]) => void }
): { stop: () => void } {
  const intervalMs = Math.max(10, options?.intervalMs ?? 15 * 60_000);
  const timer = setInterval(() => {
    const expired = cleanupExpiredTrips(store, options?.nowIso?.() ?? new Date().toISOString());
    if (expired.length > 0) options?.onCleanup?.(expired);
  }, intervalMs);
  if (typeof timer.unref === 'function') timer.unref();
  return { stop: () => clearInterval(timer) };
}

export function getTrip(store: AppStore, tripId: string, nowIso = new Date().toISOString()): TripRecord | null {
  cleanupExpiredTrips(store, nowIso);
  return store.trips.get(tripId) ?? null;
}

export function completeTrip(store: AppStore, tripId: string, nowIso = new Date().toISOString()): { ok: boolean; deleted: boolean } {
  const trip = store.trips.get(tripId);
  if (!trip) {
    // idempotent: already deleted/expired
    store.contacts.delete(tripId);
    store.alertDedup.delete(`TRIP#${tripId}#ALERT#CONNECTION`);
    return { ok: true, deleted: false };
  }
  store.trips.delete(tripId);
  store.contacts.delete(tripId);
  store.alertDedup.delete(`TRIP#${tripId}#ALERT#CONNECTION`);
  return { ok: true, deleted: true };
}

export function upsertSmsOptIn(store: AppStore, tripId: string, phoneRaw: string, consent: boolean, nowIso = new Date().toISOString()): { ok: true; maskedPhone: string } | { ok: false; error: string } {
  const trip = store.trips.get(tripId);
  if (!trip) return { ok: false, error: 'Trip not found' };
  if (trip.status !== 'ACTIVE') return { ok: false, error: 'Trip is not active' };
  if (!consent) return { ok: false, error: 'Consent is required' };
  const phone = normalizePhoneE164(phoneRaw);
  if (!phone) return { ok: false, error: 'Invalid phone number. Use E.164 format, e.g. +919876543210' };
  const ttlEpochSeconds = Math.floor(Date.parse(trip.expiresAtIso) / 1000);
  const record: TripContactRecord = { tripId, phoneE164: phone, consentAtIso: nowIso, channel: 'sms', status: 'ACTIVE', ttlEpochSeconds, createdAtIso: nowIso };
  store.contacts.set(tripId, record);
  trip.smsAlertsEnabled = true;
  store.trips.set(tripId, trip);
  return { ok: true, maskedPhone: maskPhone(phone) };
}

export function removeSmsOptIn(store: AppStore, tripId: string): boolean {
  const trip = store.trips.get(tripId);
  if (!trip) return false;
  store.contacts.delete(tripId);
  trip.smsAlertsEnabled = false;
  store.trips.set(tripId, trip);
  return true;
}

export function getNotificationState(store: AppStore, tripId: string) {
  const contact = store.contacts.get(tripId);
  return {
    enabled: Boolean(contact && contact.status === 'ACTIVE'),
    maskedPhone: contact ? maskPhone(contact.phoneE164) : null,
    consentAtIso: contact?.consentAtIso ?? null,
  };
}

function schedulesForTrip(catalog: CatalogSource, trip: TripRecord): TrainSchedule[] {
  const nums = [trip.leg1.trainNumber, trip.leg2.trainNumber];
  const out: TrainSchedule[] = [];
  for (const n of nums) { const s = catalog.getTrainSchedule(n); if (s) out.push(s); }
  // also include corridor options for fallback discovery
  for (const s of catalog.getCorridorSchedules(trip.interchange, trip.destination)) {
    if (!out.find((x) => x.trainNumber === s.trainNumber)) out.push(s);
  }
  return out;
}

export async function refreshTripLiveObservations(store: AppStore, trip: TripRecord): Promise<void> {
  const leg1Date = istDateFromIso(trip.leg1.scheduledDepartureIso, trip.travelDate);
  const leg2Date = istDateFromIso(trip.leg2.scheduledDepartureIso, trip.travelDate);
  const [leg1, leg2] = await Promise.all([
    fetchLiveObservation(trip.leg1.trainNumber, leg1Date).catch(() => null),
    fetchLiveObservation(trip.leg2.trainNumber, leg2Date).catch(() => null),
  ]);
  // Store only useful observations; absence is treated as unavailable/timetable-only.
  if (leg1 && leg1.provenance.dataState !== 'unavailable') putObservation(store, leg1);
  if (leg2 && leg2.provenance.dataState !== 'unavailable') putObservation(store, leg2);
}

export async function buildTripPack(
  store: AppStore,
  catalog: CatalogSource,
  tripId: string,
  nowIso = new Date().toISOString(),
  options: { refreshLive?: boolean; notifier?: Notifier } = {},
): Promise<TripPackViewModel | null> {
  cleanupExpiredTrips(store, nowIso);
  const trip = store.trips.get(tripId);
  if (!trip) return null;

  if (options.refreshLive) {
    await refreshTripLiveObservations(store, trip);
  }

  const leg1Date = istDateFromIso(trip.leg1.scheduledDepartureIso, trip.travelDate);
  const leg2Date = istDateFromIso(trip.leg2.scheduledDepartureIso, trip.travelDate);
  const leg1Obs = getLatestObservation(store, trip.leg1.trainNumber, leg1Date);
  const leg2Obs = getLatestObservation(store, trip.leg2.trainNumber, leg2Date);
  const evaluation = evaluateConnection(trip, leg1Obs, leg2Obs, { nowIso });

  const schedules = schedulesForTrip(catalog, trip);
  const fallbackOptions: FallbackOption[] = findFallbackServices({
    interchangeStation: trip.interchange,
    destinationStation: trip.destination,
    travelDate: trip.travelDate,
    earliestDepartureIso: evaluation.predictedLeg1Arrival.latestIso,
    excludeTrainNumber: trip.leg2.trainNumber,
    schedules,
  }).slice(0, 6);

  if (options.notifier) {
    await maybeSendSmsForEvaluation(store, options.notifier, trip, evaluation, fallbackOptions, nowIso).catch(() => {
      // never fail pack build because SMS send failed
    });
  }

  const leg1Schedule = catalog.getTrainSchedule(trip.leg1.trainNumber);
  const leg2Schedule = catalog.getTrainSchedule(trip.leg2.trainNumber);
  const interchangeStation = stationMetaFromCatalog(catalog, trip);
  const gauge = buildGaugeViewModel({
    trip,
    evaluation,
    stations: catalog.getStations(),
    leg1Schedule,
    leg2Schedule,
    leg1Observation: leg1Obs,
    leg2Observation: leg2Obs,
    leg1Snapshot: null,
    leg2Snapshot: null,
    nowIso,
  });

  const dataFreshnessNote = evaluation.timetableOnlyMode
    ? 'Showing schedule-based info (no live train update).'
    : `Using latest available train updates. Leg 1: ${evaluation.leg1ObservationState}. Leg 2: ${evaluation.leg2ObservationState}.`;

  return {
    packVersion: '2.0.0-server',
    generatedAtIso: nowIso,
    serverTimeIso: nowIso,
    trip,
    interchangeStation,
    latestEvaluation: evaluation,
    fallbackOptions,
    gauge,
    notificationState: getNotificationState(store, tripId),
    dataFreshnessNote,
  };
}

export function updateTripPreferences(
  store: AppStore,
  tripId: string,
  patch: { minTransferMinutes?: number; alertThresholdMinutes?: number },
  nowIso = new Date().toISOString(),
): TripRecord | null {
  const trip = store.trips.get(tripId);
  if (!trip) return null;
  if (typeof patch.minTransferMinutes === 'number' && Number.isFinite(patch.minTransferMinutes)) {
    trip.minTransferMinutes = Math.max(1, Math.round(patch.minTransferMinutes));
  }
  if (typeof patch.alertThresholdMinutes === 'number' && Number.isFinite(patch.alertThresholdMinutes)) {
    trip.alertThresholdMinutes = Math.max(0, Math.round(patch.alertThresholdMinutes));
  }
  trip.updatedAt = nowIso;
  store.trips.set(tripId, trip);
  return trip;
}

export function recordObservation(store: AppStore, obs: TrainObservation): void {
  putObservation(store, obs);
}
