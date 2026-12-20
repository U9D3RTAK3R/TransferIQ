import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import {
  assessObservationFreshness,
  buildGaugeViewModel,
  buildIstIsoTimestamp,
  buildSelectionTripId,
  computeTripExpiry,
  evaluateConnection,
  maskPhoneNumber,
  normalizePhoneE164,
  type StationMetadata,
  type TrainObservation,
  type TrainSchedule,
  type Trip,
  type TripLifecycleStatus,
} from '../domain/index.ts';
import { persistAndPublishObservation, selectAdapter } from '../ingestion/handler.ts';
import { findFallbackServices } from './fallback-search.ts';
import { reconcileTripUpdate } from './evaluator-handler.ts';
import {
  dispatchNotificationHandler,
  sendTestSmsHandler,
  type NotificationTaskInput,
} from '../notifications/dispatcher.ts';
import {
  fetchIrctcCorridorTrains,
  fetchIrctcStations,
  fetchIrctcTrainSchedule,
  isIrctcCatalogConfigured,
} from '../server/irctc-catalog.ts';
import type { TripRecord } from '../server/types.ts';

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));

export interface ApiGatewayHttpEvent {
  routeKey: string;
  pathParameters?: Record<string, string>;
  queryStringParameters?: Record<string, string>;
  body?: string;
}

export interface ApiGatewayHttpResponse {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
}

type DdbLike = { send(command: any): Promise<any> };

export interface ApiHandlerDeps {
  ddb?: DdbLike;
  dispatchAlert?: (input: NotificationTaskInput) => Promise<unknown>;
  sendTestSms?: (input: { tripId: string; phoneE164: string; message: string }) => Promise<{ messageId?: string; smsSent?: boolean }>;
  now?: () => string;
}

interface ApiHandlerContext {
  ddb: DdbLike;
  dispatchAlert: (input: NotificationTaskInput) => Promise<unknown>;
  sendTestSms: (input: { tripId: string; phoneE164: string; message: string }) => Promise<{ messageId?: string; smsSent?: boolean }>;
  tripsTable: string;
  obsTable: string;
  contactsTable: string;
  dedupTable: string;
  nowIso: string;
}

const jsonHeaders = {
  'Content-Type': 'application/json',
  'Access-Control-Allow-Origin': '*',
};

function respond(statusCode: number, payload: unknown): ApiGatewayHttpResponse {
  return {
    statusCode,
    headers: jsonHeaders,
    body: JSON.stringify(payload),
  };
}

/**
 * API Gateway route keys are static per configured route (`GET /trips/...` or
 * `GET /api/trips/...`). Normalize both forms so the same Lambda handles both
 * prefixed and unprefixed routes.
 */
export function normalizeApiRouteKey(routeKey: string): string {
  return routeKey.trim().replace(/^([A-Z]+)\s+\/api(?=\/|$)/, '$1 ');
}

export interface SelectionTripPayload {
  origin?: string;
  interchange?: string;
  destination?: string;
  travelDate?: string;
  leg1TrainNumber?: string;
  leg2TrainNumber?: string;
  leg1TrainName?: string;
  leg2TrainName?: string;
  leg1DepartureIso?: string;
  leg1ArrivalIso?: string;
  leg2DepartureIso?: string;
  leg2ArrivalIso?: string;
  minTransferMinutes?: number;
  alertThresholdMinutes?: number;
}

function isIsoTimestamp(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && Number.isFinite(Date.parse(value));
}

function normalizeStation(value: unknown): string {
  return typeof value === 'string' ? value.trim().toUpperCase() : '';
}

function normalizeTrainNumber(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return typeof value === 'string' ? value.trim() : '';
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

/**
 * Pure selection -> Trip builder shared with the local API contract. Requires
 * resolved leg timestamps; the handler resolves those from the payload or the
 * irctc.dev schedule lookup before calling this.
 */
export function createTripFromSelectionPayload(
  input: SelectionTripPayload,
  nowIso = new Date().toISOString()
): { ok: true; trip: Trip } | { ok: false; error: string } {
  const origin = normalizeStation(input.origin);
  const interchange = normalizeStation(input.interchange);
  const destination = normalizeStation(input.destination);
  const travelDate = typeof input.travelDate === 'string' ? input.travelDate.trim() : '';
  const leg1TrainNumber = normalizeTrainNumber(input.leg1TrainNumber);
  const leg2TrainNumber = normalizeTrainNumber(input.leg2TrainNumber);

  if (
    !origin ||
    !interchange ||
    !destination ||
    !travelDate ||
    !leg1TrainNumber ||
    !leg2TrainNumber
  ) {
    return { ok: false, error: 'Missing required fields' };
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(travelDate)) {
    return { ok: false, error: 'travelDate must be YYYY-MM-DD' };
  }
  if (new Set([origin, interchange, destination]).size !== 3) {
    return { ok: false, error: 'Origin, interchange, and destination must be different' };
  }
  if (leg1TrainNumber === leg2TrainNumber) {
    return { ok: false, error: 'Leg 1 and leg 2 must be different trains' };
  }
  if (
    !isIsoTimestamp(input.leg1DepartureIso) ||
    !isIsoTimestamp(input.leg1ArrivalIso) ||
    !isIsoTimestamp(input.leg2DepartureIso) ||
    !isIsoTimestamp(input.leg2ArrivalIso)
  ) {
    return {
      ok: false,
      error: 'Missing leg schedule timestamps (leg1DepartureIso/leg1ArrivalIso/leg2DepartureIso/leg2ArrivalIso)',
    };
  }

  const minTransferMinutes =
    typeof input.minTransferMinutes === 'number' && Number.isFinite(input.minTransferMinutes)
      ? Math.max(1, Math.round(input.minTransferMinutes))
      : 20;
  const alertThresholdMinutes =
    typeof input.alertThresholdMinutes === 'number' && Number.isFinite(input.alertThresholdMinutes)
      ? Math.max(0, Math.round(input.alertThresholdMinutes))
      : 15;

  const leg1TrainName =
    typeof input.leg1TrainName === 'string' && input.leg1TrainName.trim()
      ? input.leg1TrainName.trim()
      : leg1TrainNumber;
  const leg2TrainName =
    typeof input.leg2TrainName === 'string' && input.leg2TrainName.trim()
      ? input.leg2TrainName.trim()
      : leg2TrainNumber;

  const trip: Trip = {
    tripId: buildSelectionTripId({
      origin,
      interchange,
      destination,
      travelDate,
      leg1TrainNumber,
      leg2TrainNumber,
    }),
    origin,
    interchange,
    destination,
    travelDate,
    leg1: {
      trainNumber: leg1TrainNumber,
      trainName: leg1TrainName,
      boardingStation: origin,
      alightingStation: interchange,
      scheduledDepartureIso: input.leg1DepartureIso.trim(),
      scheduledArrivalIso: input.leg1ArrivalIso.trim(),
    },
    leg2: {
      trainNumber: leg2TrainNumber,
      trainName: leg2TrainName,
      boardingStation: interchange,
      alightingStation: destination,
      scheduledDepartureIso: input.leg2DepartureIso.trim(),
      scheduledArrivalIso: input.leg2ArrivalIso.trim(),
    },
    minTransferMinutes,
    transferTimeSource: 'user_configurable_estimate',
    boardingCutoffMinutes: 5,
    alertThresholdMinutes,
    quietHours: {
      enabled: false,
      startHourLocal: 23,
      endHourLocal: 6,
      allowCriticalOverride: true,
    },
    updatedAt: nowIso,
    deviceSyncVersion: 1,
  };

  return { ok: true, trip };
}

async function resolveSelectionPayload(
  raw: SelectionTripPayload
): Promise<SelectionTripPayload> {
  const payload: SelectionTripPayload = { ...raw };
  const needLeg1 =
    !isIsoTimestamp(payload.leg1DepartureIso) ||
    !isIsoTimestamp(payload.leg1ArrivalIso) ||
    !payload.leg1TrainName?.trim();
  const needLeg2 =
    !isIsoTimestamp(payload.leg2DepartureIso) ||
    !isIsoTimestamp(payload.leg2ArrivalIso) ||
    !payload.leg2TrainName?.trim();

  if ((!needLeg1 && !needLeg2) || !isIrctcCatalogConfigured()) return payload;

  const origin = normalizeStation(payload.origin);
  const interchange = normalizeStation(payload.interchange);
  const destination = normalizeStation(payload.destination);
  const travelDate = typeof payload.travelDate === 'string' ? payload.travelDate.trim() : '';

  const deriveLeg = (
    schedule: TrainSchedule | null,
    fromCode: string,
    toCode: string
  ): { departureIso: string; arrivalIso: string; trainName: string } | null => {
    if (!schedule || !travelDate) return null;
    const fromIdx = schedule.stops.findIndex((s) => s.stationCode.toUpperCase() === fromCode);
    const toIdx = schedule.stops.findIndex((s) => s.stationCode.toUpperCase() === toCode);
    if (fromIdx < 0 || toIdx < 0 || fromIdx >= toIdx) return null;
    const fromStop = schedule.stops[fromIdx];
    const toStop = schedule.stops[toIdx];
    const dep = fromStop.scheduledDeparture ?? fromStop.scheduledArrival;
    const arr = toStop.scheduledArrival ?? toStop.scheduledDeparture;
    if (!dep || !arr) return null;
    return {
      departureIso: buildIstIsoTimestamp(travelDate, dep, fromStop.dayOffset),
      arrivalIso: buildIstIsoTimestamp(travelDate, arr, toStop.dayOffset),
      trainName: schedule.trainName,
    };
  };

  try {
    if (needLeg1) {
      const schedule = await fetchIrctcTrainSchedule(normalizeTrainNumber(payload.leg1TrainNumber)).catch(
        () => null
      );
      const derived = deriveLeg(schedule, origin, interchange);
      if (derived) {
        if (!isIsoTimestamp(payload.leg1DepartureIso)) payload.leg1DepartureIso = derived.departureIso;
        if (!isIsoTimestamp(payload.leg1ArrivalIso)) payload.leg1ArrivalIso = derived.arrivalIso;
        if (!payload.leg1TrainName?.trim()) payload.leg1TrainName = derived.trainName;
      }
    }
    if (needLeg2) {
      const schedule = await fetchIrctcTrainSchedule(normalizeTrainNumber(payload.leg2TrainNumber)).catch(
        () => null
      );
      const derived = deriveLeg(schedule, interchange, destination);
      if (derived) {
        if (!isIsoTimestamp(payload.leg2DepartureIso)) payload.leg2DepartureIso = derived.departureIso;
        if (!isIsoTimestamp(payload.leg2ArrivalIso)) payload.leg2ArrivalIso = derived.arrivalIso;
        if (!payload.leg2TrainName?.trim()) payload.leg2TrainName = derived.trainName;
      }
    }
  } catch {
    // Fall through to validation error with the original payload.
  }
  return payload;
}

async function fetchLatestOfficialObservation(
  ctx: ApiHandlerContext,
  trainNumber: string,
  travelDate: string
): Promise<TrainObservation | null> {
  if (!ctx.obsTable) return null;
  const res = await ctx.ddb.send(
    new QueryCommand({
      TableName: ctx.obsTable,
      KeyConditionExpression: 'pk = :pk AND begins_with(sk, :prefix)',
      ExpressionAttributeValues: {
        ':pk': `TRAIN#${trainNumber}#DATE#${travelDate}`,
        ':prefix': 'SOURCE#',
      },
      ScanIndexForward: false,
      Limit: 5,
    })
  );

  const items = (res.Items ?? []) as TrainObservation[];
  return items.find((i) => i.provenance.providerClass !== 'crowdsourced_experimental') ?? null;
}

async function fetchTripLegObservation(
  ctx: ApiHandlerContext,
  trainNumber: string,
  travelDate: string,
  refreshLive: boolean
): Promise<TrainObservation | null> {
  const cached = await fetchLatestOfficialObservation(ctx, trainNumber, travelDate);
  if (cached) {
    const fresh = assessObservationFreshness(cached, ctx.nowIso).effectiveState === 'live/verified';
    if (fresh || !refreshLive) return cached;
  }
  if (!refreshLive) return cached;

  try {
    const liveObservation = await selectAdapter().fetchObservation({ trainNumber, travelDate });
    if (liveObservation.provenance.dataState !== 'unavailable') {
      await persistAndPublishObservation(liveObservation);
      return liveObservation;
    }
  } catch (error) {
    console.error(
      '[transferiq-api] live status refresh failed:',
      error instanceof Error ? error.message : error
    );
  }
  return cached;
}

async function deleteTripScopedRecords(
  ctx: ApiHandlerContext,
  tripId: string
): Promise<void> {
  const ops: Promise<unknown>[] = [];
  if (ctx.tripsTable) {
    ops.push(
      ctx.ddb.send(
        new DeleteCommand({
          TableName: ctx.tripsTable,
          Key: { pk: `TRIP#${tripId}`, sk: 'META' },
        })
      )
    );
  }
  if (ctx.contactsTable) {
    ops.push(
      ctx.ddb.send(
        new DeleteCommand({
          TableName: ctx.contactsTable,
          Key: { pk: `TRIP#${tripId}` },
        })
      )
    );
  }
  if (ctx.dedupTable) {
    ops.push(
      ctx.ddb.send(
        new DeleteCommand({
          TableName: ctx.dedupTable,
          Key: { pk: `TRIP#${tripId}#ALERT#CONNECTION` },
        })
      )
    );
  }
  await Promise.all(ops);
}

type StoredTrip = TripRecord & {
  pk?: string;
  sk?: string;
  leg1TrainKey?: string;
  leg2TrainKey?: string;
  ttlEpochSeconds?: number;
};

async function loadActiveTrip(
  ctx: ApiHandlerContext,
  tripId: string
): Promise<
  | { kind: 'ok'; trip: StoredTrip }
  | { kind: 'not-found' }
  | { kind: 'expired' }
> {
  if (!ctx.tripsTable) return { kind: 'not-found' };
  const tripRes = await ctx.ddb.send(
    new GetCommand({
      TableName: ctx.tripsTable,
      Key: { pk: `TRIP#${tripId}`, sk: 'META' },
    })
  );
  if (!tripRes.Item) return { kind: 'not-found' };
  const trip = tripRes.Item as StoredTrip;
  if (
    (trip.status && trip.status !== 'ACTIVE') ||
    (trip.expiresAtIso && Date.parse(trip.expiresAtIso) <= Date.parse(ctx.nowIso))
  ) {
    await deleteTripScopedRecords(ctx, tripId);
    return { kind: 'expired' };
  }
  return { kind: 'ok', trip };
}

async function storeTripRecord(
  ctx: ApiHandlerContext,
  trip: Trip
): Promise<StoredTrip> {
  const expiry = computeTripExpiry({
    journeyStartIso: trip.leg1.scheduledDepartureIso,
    journeyEndIso: trip.leg2.scheduledArrivalIso,
  });

  // Re-syncing a route must never silently drop an existing active SMS opt-in.
  let previous: StoredTrip | undefined;
  if (ctx.tripsTable) {
    const existing = await ctx.ddb.send(
      new GetCommand({
        TableName: ctx.tripsTable,
        Key: { pk: `TRIP#${trip.tripId}`, sk: 'META' },
      })
    );
    previous = existing.Item as StoredTrip | undefined;
  }
  let smsAlertsEnabled = false;
  if (previous?.smsAlertsEnabled) {
    if (ctx.contactsTable) {
      const contactRes = await ctx.ddb.send(
        new GetCommand({
          TableName: ctx.contactsTable,
          Key: { pk: `TRIP#${trip.tripId}` },
        })
      );
      smsAlertsEnabled = contactRes.Item?.status === 'ACTIVE';
    } else {
      smsAlertsEnabled = true;
    }
  }

  const leg1Date = istDateFromIso(trip.leg1.scheduledDepartureIso, trip.travelDate);
  const leg2Date = istDateFromIso(trip.leg2.scheduledDepartureIso, trip.travelDate);
  const record: StoredTrip = {
    ...trip,
    status: 'ACTIVE' as TripLifecycleStatus,
    createdAtIso: previous?.createdAtIso ?? ctx.nowIso,
    journeyStartIso: expiry.journeyStartIso,
    journeyEndIso: expiry.journeyEndIso,
    expiresAtIso: expiry.expiresAtIso,
    smsAlertsEnabled,
  };

  await ctx.ddb.send(
    new PutCommand({
      TableName: ctx.tripsTable,
      Item: {
        pk: `TRIP#${trip.tripId}`,
        sk: 'META',
        leg1TrainKey: `${trip.leg1.trainNumber}#${leg1Date}`,
        leg2TrainKey: `${trip.leg2.trainNumber}#${leg2Date}`,
        ...record,
        ttlEpochSeconds: expiry.ttlEpochSeconds,
      },
    })
  );

  return record;
}

async function buildPackForTrip(
  ctx: ApiHandlerContext,
  storedTrip: StoredTrip,
  opts: { refreshLive?: boolean } = {}
) {
  const {
    pk: _pk,
    sk: _sk,
    leg1TrainKey: _leg1TrainKey,
    leg2TrainKey: _leg2TrainKey,
    ttlEpochSeconds: _ttlEpochSeconds,
    ...tripFields
  } = storedTrip;
  const trip = tripFields as TripRecord;

  const leg1Date = istDateFromIso(trip.leg1.scheduledDepartureIso, trip.travelDate);
  const leg2Date = istDateFromIso(trip.leg2.scheduledDepartureIso, trip.travelDate);
  const refreshLive = Boolean(opts.refreshLive);

  const [leg1Obs, leg2Obs, contactRes] = await Promise.all([
    fetchTripLegObservation(ctx, trip.leg1.trainNumber, leg1Date, refreshLive),
    fetchTripLegObservation(ctx, trip.leg2.trainNumber, leg2Date, refreshLive),
    ctx.contactsTable
      ? ctx.ddb.send(
          new GetCommand({ TableName: ctx.contactsTable, Key: { pk: `TRIP#${trip.tripId}` } })
        )
      : Promise.resolve({ Item: undefined }),
  ]);

  const evaluation = evaluateConnection(trip, leg1Obs, leg2Obs, { nowIso: ctx.nowIso });

  const fallbackStation: StationMetadata = {
    code: trip.interchange,
    name: trip.interchange,
    platforms: 8,
    defaultMinTransferMinutes: trip.minTransferMinutes,
    transferTimeSource: trip.transferTimeSource,
    accessibilityBufferMinutes: 8,
    boardingCutoffMinutes: trip.boardingCutoffMinutes,
  };

  const schedules: TrainSchedule[] = [];
  const fallbackOptions = findFallbackServices({
    interchangeStation: trip.interchange,
    destinationStation: trip.destination,
    travelDate: trip.travelDate,
    earliestDepartureIso: evaluation.predictedLeg1Arrival.latestIso,
    excludeTrainNumber: trip.leg2.trainNumber,
    schedules,
  }).slice(0, 6);

  const gauge = buildGaugeViewModel({
    trip,
    evaluation,
    stations: [fallbackStation],
    leg1Schedule: null,
    leg2Schedule: null,
    leg1Observation: leg1Obs,
    leg2Observation: leg2Obs,
    leg1Snapshot: null,
    leg2Snapshot: null,
    nowIso: ctx.nowIso,
  });

  const contact = contactRes.Item as
    | { phoneE164?: string; status?: string; consentAtIso?: string }
    | undefined;
  const notificationState = {
    enabled: Boolean(contact && contact.status === 'ACTIVE'),
    maskedPhone: contact?.phoneE164 ? maskPhoneNumber(contact.phoneE164) : null,
    consentAtIso: contact?.consentAtIso ?? null,
  };

  // Keep the embedded trip record consistent with the live contact state.
  const packTrip: TripRecord = {
    ...trip,
    smsAlertsEnabled: ctx.contactsTable
      ? notificationState.enabled
      : Boolean(trip.smsAlertsEnabled),
  };

  const dataFreshnessNote = evaluation.timetableOnlyMode
    ? 'Showing schedule-based info (no live train update).'
    : `Using latest available train updates. Leg 1: ${evaluation.leg1ObservationState}. Leg 2: ${evaluation.leg2ObservationState}.`;

  const pack = {
    packVersion: '2.0.0-server',
    generatedAtIso: ctx.nowIso,
    serverTimeIso: ctx.nowIso,
    trip: packTrip,
    interchangeStation: fallbackStation,
    latestEvaluation: evaluation,
    fallbackOptions,
    timetableVersion: 'demo-2026.12.1',
    gauge,
    notificationState,
    dataFreshnessNote,
  };

  return { pack, evaluation, fallbackOptions };
}

function parseJsonBody<T>(body: string | undefined): T {
  try {
    return JSON.parse(body ?? '{}') as T;
  } catch {
    return {} as T;
  }
}

export async function apiHandler(
  event: ApiGatewayHttpEvent,
  deps: ApiHandlerDeps = {}
): Promise<ApiGatewayHttpResponse> {
  const ctx: ApiHandlerContext = {
    ddb: deps.ddb ?? ({ send: (command: unknown) => ddb.send(command as any) } as DdbLike),
    dispatchAlert: deps.dispatchAlert ?? ((input) => dispatchNotificationHandler(input)),
    sendTestSms: deps.sendTestSms ?? ((input) => sendTestSmsHandler(input)),
    tripsTable: process.env.TRIPS_TABLE_NAME ?? '',
    obsTable: process.env.OBSERVATIONS_TABLE_NAME ?? '',
    contactsTable: process.env.TRIP_CONTACTS_TABLE_NAME ?? '',
    dedupTable: process.env.ALERT_DEDUP_TABLE_NAME ?? '',
    nowIso: deps.now?.() ?? new Date().toISOString(),
  };

  const normalizedRouteKey = normalizeApiRouteKey(event.routeKey);

  if (normalizedRouteKey === 'GET /health') {
    return respond(200, { ok: true, serverTimeIso: ctx.nowIso });
  }

  if (normalizedRouteKey === 'GET /catalog/stations') {
    const query = event.queryStringParameters?.q?.trim() ?? '';
    if (!query || !isIrctcCatalogConfigured()) {
      return respond(200, { source: 'irctc', available: false, stations: [] });
    }
    try {
      const stations = await fetchIrctcStations(query);
      return respond(200, { source: 'irctc', available: true, stations });
    } catch (error) {
      return respond(200, {
        source: 'irctc',
        available: false,
        stations: [],
        error: error instanceof Error ? error.message : 'irctc.dev stations unavailable',
      });
    }
  }

  if (normalizedRouteKey === 'GET /catalog/corridor') {
    const from = event.queryStringParameters?.from?.trim() ?? '';
    const to = event.queryStringParameters?.to?.trim() ?? '';
    const date = event.queryStringParameters?.date?.trim() || undefined;
    if (!from || !to) return respond(400, { error: 'Missing from or to station code' });
    if (!isIrctcCatalogConfigured()) {
      return respond(200, { source: 'irctc', available: false, trains: [] });
    }
    try {
      const trains = await fetchIrctcCorridorTrains(from, to, { date });
      return respond(200, { source: 'irctc', available: true, trains });
    } catch (error) {
      return respond(200, {
        source: 'irctc',
        available: false,
        trains: [],
        error: error instanceof Error ? error.message : 'irctc.dev catalog unavailable',
      });
    }
  }

  if (
    normalizedRouteKey === 'GET /catalog/trains/{trainNo}' ||
    normalizedRouteKey.startsWith('GET /catalog/trains/')
  ) {
    const routeTrainNumber =
      normalizedRouteKey === 'GET /catalog/trains/{trainNo}'
        ? undefined
        : normalizedRouteKey.slice('GET /catalog/trains/'.length);
    const trainNumber =
      event.pathParameters?.trainNo?.trim() ??
      (routeTrainNumber ? decodeURIComponent(routeTrainNumber).trim() : '');
    if (!trainNumber) return respond(400, { error: 'Missing train number' });
    if (!isIrctcCatalogConfigured()) {
      return respond(200, { source: 'irctc', available: false, schedule: null });
    }
    try {
      const schedule = await fetchIrctcTrainSchedule(trainNumber);
      return respond(200, { source: 'irctc', available: true, schedule });
    } catch (error) {
      return respond(200, {
        source: 'irctc',
        available: false,
        schedule: null,
        error: error instanceof Error ? error.message : 'irctc.dev catalog unavailable',
      });
    }
  }

  if (normalizedRouteKey === 'GET /trains/status') {
    const trainNumber = event.queryStringParameters?.trainNumber?.trim();
    const travelDate = event.queryStringParameters?.travelDate?.trim();
    if (!trainNumber || !travelDate) {
      return respond(400, { error: 'Missing trainNumber or travelDate query parameter' });
    }

    const cached = await fetchLatestOfficialObservation(ctx, trainNumber, travelDate);
    if (cached) {
      const freshness = assessObservationFreshness(cached, ctx.nowIso);
      if (freshness.effectiveState === 'live/verified') {
        return respond(200, cached);
      }
    }

    const liveObservation = await selectAdapter().fetchObservation({ trainNumber, travelDate });
    if (liveObservation.provenance.dataState !== 'unavailable') {
      await persistAndPublishObservation(liveObservation);
      return respond(200, liveObservation);
    }

    return respond(200, cached ?? liveObservation);
  }

  if (normalizedRouteKey === 'POST /trips') {
    const rawBody = parseJsonBody<Record<string, unknown>>(event.body);
    const isFullTripPayload = Boolean(rawBody?.leg1 && rawBody?.leg2 && rawBody?.tripId);

    if (isFullTripPayload) {
      const trip = rawBody as unknown as Trip;
      if (!trip.tripId || !trip.leg1?.trainNumber || !trip.leg2?.trainNumber) {
        return respond(400, { error: 'Invalid trip payload' });
      }
      if (
        !isIsoTimestamp(trip.leg1.scheduledDepartureIso) ||
        !isIsoTimestamp(trip.leg2.scheduledArrivalIso)
      ) {
        return respond(400, { error: 'Invalid trip schedule timestamps' });
      }
      const stored = await storeTripRecord(ctx, trip);
      const { pack } = await buildPackForTrip(ctx, stored, { refreshLive: true });
      return respond(201, { tripId: trip.tripId, pack });
    }

    const selection = await resolveSelectionPayload(rawBody as SelectionTripPayload);
    const built = createTripFromSelectionPayload(selection, ctx.nowIso);
    if (!built.ok) return respond(400, { error: built.error });
    const stored = await storeTripRecord(ctx, built.trip);
    const { pack } = await buildPackForTrip(ctx, stored, { refreshLive: true });
    return respond(201, { tripId: built.trip.tripId, pack });
  }

  const prefsMatch = normalizedRouteKey.match(/^PATCH \/trips\/([^/]+)\/preferences$/);
  if (prefsMatch) {
    const tripId = event.pathParameters?.tripId ?? decodeURIComponent(prefsMatch[1]);
    if (!tripId) return respond(400, { error: 'Missing tripId' });
    const loaded = await loadActiveTrip(ctx, tripId);
    if (loaded.kind !== 'ok') {
      return respond(404, {
        error: loaded.kind === 'expired' ? 'Trip expired or completed' : 'Trip not found',
      });
    }
    const body = parseJsonBody<{
      minTransferMinutes?: number;
      alertThresholdMinutes?: number;
    }>(event.body);
    const updatedTrip: StoredTrip = {
      ...loaded.trip,
      minTransferMinutes:
        typeof body.minTransferMinutes === 'number' && Number.isFinite(body.minTransferMinutes)
          ? Math.max(1, Math.round(body.minTransferMinutes))
          : loaded.trip.minTransferMinutes,
      alertThresholdMinutes:
        typeof body.alertThresholdMinutes === 'number' &&
        Number.isFinite(body.alertThresholdMinutes)
          ? Math.max(0, Math.round(body.alertThresholdMinutes))
          : loaded.trip.alertThresholdMinutes,
      updatedAt: ctx.nowIso,
    };
    await ctx.ddb.send(new PutCommand({ TableName: ctx.tripsTable, Item: updatedTrip }));
    const { pack } = await buildPackForTrip(ctx, updatedTrip, { refreshLive: false });
    return respond(200, { ok: true, pack });
  }

  if (normalizedRouteKey === 'GET /trips/{tripId}/pack') {
    const tripId = event.pathParameters?.tripId;
    if (!tripId) return respond(400, { error: 'Missing tripId' });

    const loaded = await loadActiveTrip(ctx, tripId);
    if (loaded.kind !== 'ok') {
      return respond(404, {
        error: loaded.kind === 'expired' ? 'Trip expired or completed' : 'Trip not found',
      });
    }
    const refresh =
      event.queryStringParameters?.refresh === '1' ||
      event.queryStringParameters?.refresh === 'true';
    const { pack } = await buildPackForTrip(ctx, loaded.trip, { refreshLive: refresh });
    return respond(200, pack);
  }

  if (normalizedRouteKey === 'POST /trips/{tripId}/notifications/sms') {
    const tripId = event.pathParameters?.tripId;
    if (!tripId) return respond(400, { error: 'Missing tripId' });
    const body = parseJsonBody<{ phoneE164?: string; consent?: boolean }>(event.body);
    if (!body.consent) return respond(400, { error: 'Consent is required' });
    const phone = normalizePhoneE164(body.phoneE164 ?? '');
    if (!phone) {
      return respond(400, {
        error: 'Invalid phone number. Use E.164 format, e.g. +919876543210',
      });
    }

    const loaded = await loadActiveTrip(ctx, tripId);
    if (loaded.kind !== 'ok') {
      return respond(404, {
        error: loaded.kind === 'expired' ? 'Trip expired or completed' : 'Trip not found',
      });
    }
    const trip = loaded.trip;
    const ttlEpochSeconds = trip.expiresAtIso
      ? Math.floor(Date.parse(trip.expiresAtIso) / 1000)
      : computeTripExpiry({
          journeyStartIso: trip.leg1.scheduledDepartureIso,
          journeyEndIso: trip.leg2.scheduledArrivalIso,
        }).ttlEpochSeconds;

    if (ctx.contactsTable) {
      await ctx.ddb.send(
        new PutCommand({
          TableName: ctx.contactsTable,
          Item: {
            pk: `TRIP#${tripId}`,
            tripId,
            phoneE164: phone,
            consentAtIso: ctx.nowIso,
            channel: 'sms',
            status: 'ACTIVE',
            ttlEpochSeconds,
            createdAtIso: ctx.nowIso,
          },
        })
      );
    }

    const updatedTrip: StoredTrip = {
      ...trip,
      smsAlertsEnabled: true,
      updatedAt: ctx.nowIso,
    };
    await ctx.ddb.send(new PutCommand({ TableName: ctx.tripsTable, Item: updatedTrip }));

    const { pack } = await buildPackForTrip(ctx, updatedTrip, { refreshLive: false });

    // Evaluate immediately after opt-in (policy/dedup still apply inside the dispatcher).
    if (ctx.contactsTable && pack.notificationState.enabled) {
      try {
        await ctx.dispatchAlert({
          trip: { ...pack.trip, smsAlertsEnabled: true },
          evaluation: pack.latestEvaluation,
          fallbackOptions: pack.fallbackOptions,
        });
      } catch (error) {
        console.error(
          '[transferiq-api] immediate SMS evaluation failed:',
          error instanceof Error ? error.message : error
        );
      }
    }

    return respond(200, {
      ok: true,
      notificationState: pack.notificationState,
      pack,
    });
  }

  if (normalizedRouteKey === 'POST /trips/{tripId}/notifications/sms/test') {
    const tripId = event.pathParameters?.tripId;
    if (!tripId) return respond(400, { error: 'Missing tripId' });

    const loaded = await loadActiveTrip(ctx, tripId);
    if (loaded.kind !== 'ok') {
      return respond(404, {
        error: loaded.kind === 'expired' ? 'Trip expired or completed' : 'Trip not found',
      });
    }
    if (!ctx.contactsTable) {
      return respond(400, { error: 'SMS alerts are not configured on this server.' });
    }
    const contactRes = await ctx.ddb.send(
      new GetCommand({ TableName: ctx.contactsTable, Key: { pk: `TRIP#${tripId}` } })
    );
    const contact = contactRes.Item as
      | { phoneE164?: string; status?: string; ttlEpochSeconds?: number }
      | undefined;
    const nowEpoch = Math.floor(Date.parse(ctx.nowIso) / 1000);
    const active =
      contact &&
      contact.status === 'ACTIVE' &&
      typeof contact.phoneE164 === 'string' &&
      contact.phoneE164.trim().length > 0 &&
      (!contact.ttlEpochSeconds || contact.ttlEpochSeconds > nowEpoch);
    if (!active || !contact?.phoneE164) {
      return respond(400, {
        error: 'SMS alerts are not enabled for this trip. Save your phone number first.',
      });
    }

    const trip = loaded.trip;
    const message = `TransferIQ test alert: SMS alerts are working for ${trip.origin} -> ${trip.interchange} -> ${trip.destination}. You will get a message here if your connection is at risk.`;
    try {
      const result = await ctx.sendTestSms({
        tripId,
        phoneE164: contact.phoneE164,
        message,
      });
      return respond(200, {
        ok: true,
        smsSent: result.smsSent ?? true,
        smsMessageId: result.messageId ?? null,
        maskedPhone: maskPhoneNumber(contact.phoneE164),
      });
    } catch (error) {
      console.error(
        '[transferiq-api] test SMS failed:',
        error instanceof Error ? error.message : error
      );
      return respond(502, {
        error: `Failed to send test SMS: ${error instanceof Error ? error.message : 'SMS provider error'}`,
      });
    }
  }

  if (normalizedRouteKey === 'DELETE /trips/{tripId}/notifications/sms') {
    const tripId = event.pathParameters?.tripId;
    if (!tripId) return respond(400, { error: 'Missing tripId' });
    if (ctx.contactsTable) {
      await ctx.ddb.send(
        new DeleteCommand({ TableName: ctx.contactsTable, Key: { pk: `TRIP#${tripId}` } })
      );
    }
    if (ctx.tripsTable) {
      await ctx.ddb
        .send(
          new UpdateCommand({
            TableName: ctx.tripsTable,
            Key: { pk: `TRIP#${tripId}`, sk: 'META' },
            UpdateExpression: 'SET smsAlertsEnabled = :enabled, updatedAt = :now',
            ConditionExpression: 'attribute_exists(pk)',
            ExpressionAttributeValues: { ':enabled': false, ':now': ctx.nowIso },
          })
        )
        .catch(() => undefined);
    }
    return respond(200, {
      ok: true,
      notificationState: { enabled: false, maskedPhone: null, consentAtIso: null },
    });
  }

  if (normalizedRouteKey === 'POST /trips/{tripId}/complete') {
    const tripId = event.pathParameters?.tripId;
    if (!tripId) return respond(400, { error: 'Missing tripId' });
    let existing: { Item?: unknown } = {};
    if (ctx.tripsTable) {
      existing = await ctx.ddb.send(
        new GetCommand({ TableName: ctx.tripsTable, Key: { pk: `TRIP#${tripId}`, sk: 'META' } })
      );
    }
    await deleteTripScopedRecords(ctx, tripId);
    return respond(200, {
      ok: true,
      deleted: Boolean(existing.Item),
      idempotent: !existing.Item,
    });
  }

  if (normalizedRouteKey === 'POST /webhooks/sms/inbound') {
    return respond(501, {
      error: 'Inbound SMS not implemented yet',
      note: 'Reserved for provider-authenticated webhook (STOP/STATUS/START). See docs/adr-inbound-sms.md.',
    });
  }

  if (normalizedRouteKey === 'PATCH /trips/{tripId}') {
    const tripId = event.pathParameters?.tripId;
    if (!tripId) return respond(400, { error: 'Missing tripId' });

    const body = parseJsonBody<{
      minTransferMinutes?: number;
      alertThresholdMinutes?: number;
      deviceSyncVersion: number;
    }>(event.body);

    const result = await reconcileTripUpdate(ctx.tripsTable, tripId, body);
    return respond(result.applied ? 200 : 409, result);
  }

  return respond(404, { error: `Unsupported route: ${event.routeKey}` });
}
