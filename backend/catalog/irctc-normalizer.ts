import type { TrainSchedule, TrainStop } from '../domain/index.ts';

export interface IrctcCorridorTrain {
  trainNumber: string;
  trainName: string;
  fromStation: string;
  toStation: string;
  departure: string | null;
  arrival: string | null;
  fromDayOffset: number;
  toDayOffset: number;
  distanceKm: number | null;
  durationMinutes: number | null;
  trainType: string | null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function asNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function asInt(value: unknown, fallback: number): number {
  const num = asNumber(value);
  return num === null ? fallback : Math.round(num);
}

function cleanTime(value: unknown): string | null {
  const raw = asNonEmptyString(value);
  if (!raw || raw.toLowerCase() === 'none' || raw.toLowerCase() === 'null') return null;
  const match = raw.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
  if (!match) return null;
  return `${match[1].padStart(2, '0')}:${match[2]}`;
}

function normalizeStationCode(value: unknown): string | null {
  const raw = asNonEmptyString(value);
  if (!raw) return null;
  return raw.toUpperCase();
}

export function normalizeIrctcCorridorTrains(
  rawPayload: unknown,
  fallbackFrom: string,
  fallbackTo: string
): IrctcCorridorTrain[] {
  const root = asRecord(rawPayload);
  const rawList = Array.isArray(rawPayload)
    ? rawPayload
    : Array.isArray(root?.data)
      ? root.data
      : Array.isArray(root?.trains)
        ? root.trains
        : [];
  const fromFallback = fallbackFrom.trim().toUpperCase();
  const toFallback = fallbackTo.trim().toUpperCase();

  const trains: IrctcCorridorTrain[] = [];
  for (const item of rawList) {
    const rec = asRecord(item);
    if (!rec) continue;
    const trainNumber = asNonEmptyString(rec.trainNo ?? rec.trainNumber ?? rec.number);
    const fromStation = normalizeStationCode(
      rec.fromStation ?? rec.fromStationCode ?? rec.from_station ?? rec.from ?? fromFallback
    );
    const toStation = normalizeStationCode(
      rec.toStation ?? rec.toStationCode ?? rec.to_station ?? rec.to ?? toFallback
    );
    if (!trainNumber || !fromStation || !toStation || fromStation === toStation) continue;

    trains.push({
      trainNumber,
      trainName: asNonEmptyString(rec.trainName ?? rec.train_name ?? rec.name) ?? trainNumber,
      fromStation,
      toStation,
      departure: cleanTime(rec.departure ?? rec.departureTime),
      arrival: cleanTime(rec.arrival ?? rec.arrivalTime),
      fromDayOffset: Math.max(
        0,
        asInt(rec.fromStationDayOffset ?? rec.fromDayOffset ?? rec.departureDayOffset, 0)
      ),
      toDayOffset: Math.max(
        0,
        asInt(rec.toStationDayOffset ?? rec.toDayOffset ?? rec.arrivalDayOffset, 0)
      ),
      distanceKm: (() => {
        const dist = asNumber(rec.distanceKm ?? rec.distance);
        return dist !== null && dist >= 0 ? Math.round(dist) : null;
      })(),
      durationMinutes: (() => {
        const duration = asNumber(rec.durationMin ?? rec.durationMinutes ?? rec.duration);
        return duration !== null && duration > 0 ? Math.round(duration) : null;
      })(),
      trainType: asNonEmptyString(rec.trainType ?? rec.type),
    });
  }

  return trains;
}

export function irctcCorridorTrainToSchedule(train: IrctcCorridorTrain): TrainSchedule {
  const stops: TrainStop[] = [
    {
      stationCode: train.fromStation,
      scheduledArrival: null,
      scheduledDeparture: train.departure,
      dayOffset: train.fromDayOffset,
    },
    {
      stationCode: train.toStation,
      scheduledArrival: train.arrival,
      scheduledDeparture: null,
      dayOffset: train.toDayOffset,
    },
  ];
  return {
    trainNumber: train.trainNumber,
    trainName: train.trainName,
    stops,
  };
}

export function normalizeIrctcTrainSchedule(
  rawPayload: unknown,
  fallbackTrainNumber: string
): TrainSchedule | null {
  if (!rawPayload || typeof rawPayload !== 'object') return null;
  const root = asRecord(rawPayload);
  if (!root) return null;

  const wrappedSchedule = asRecord(root.schedule);
  const data = wrappedSchedule ?? asRecord(root.data) ?? asRecord(root.body) ?? root;
  if (!data) return null;

  const trainNumber =
    asNonEmptyString(data.trainNo ?? data.trainNumber ?? root.trainNo ?? root.trainNumber) ??
    fallbackTrainNumber.trim();
  if (!trainNumber) return null;

  const rawStops = Array.isArray(data.stations)
    ? data.stations
    : Array.isArray(data.stops)
      ? data.stops
      : [];

  const ordered = rawStops
    .map((item, index) => ({ rec: asRecord(item), index }))
    .filter((entry): entry is { rec: Record<string, unknown>; index: number } => entry.rec !== null)
    .sort((a, b) => {
      const seqA = asNumber(a.rec.seq ?? a.rec.sequence);
      const seqB = asNumber(b.rec.seq ?? b.rec.sequence);
      if (seqA !== null && seqB !== null && seqA !== seqB) return seqA - seqB;
      return a.index - b.index;
    });

  const stops: TrainStop[] = [];
  for (const { rec } of ordered) {
    const stationCode = normalizeStationCode(
      rec.code ?? rec.stationCode ?? rec.station_code ?? rec.station
    );
    if (!stationCode) continue;

    const scheduledArrival = cleanTime(rec.arrival ?? rec.scheduledArrival);
    const scheduledDeparture = cleanTime(rec.departure ?? rec.scheduledDeparture);
    if (scheduledArrival === null && scheduledDeparture === null) continue;

    const arrivalDayOffset = asNumber(rec.arrivalDayOffset);
    const dayOffset = asInt(
      arrivalDayOffset ?? rec.dayOffset ?? rec.day ?? rec.departureDayOffset,
      0
    );
    const platformRaw = rec.platform ?? rec.pf ?? rec.platformNumber;
    const platform =
      typeof platformRaw === 'string' || typeof platformRaw === 'number'
        ? String(platformRaw).trim() || undefined
        : undefined;

    stops.push({
      stationCode,
      scheduledArrival,
      scheduledDeparture,
      dayOffset: Math.max(0, dayOffset),
      platform,
    });
  }

  if (stops.length === 0) return null;

  return {
    trainNumber,
    trainName:
      asNonEmptyString(data.trainName ?? data.train_name ?? root.trainName) ?? trainNumber,
    stops,
  };
}
