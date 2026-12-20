import type { TrainSchedule, TrainStop } from '../domain/index.ts';

export interface IrctcStationSummary {
  code: string;
  name: string;
  state: string | null;
}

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

/**
 * A corridor entry is only useful if the API returned usable times and
 * distinct endpoints. Trains without valid results are removed from lists.
 */
export function isUsableIrctcCorridorTrain(train: IrctcCorridorTrain): boolean {
  return Boolean(
    train.trainNumber &&
      train.fromStation &&
      train.toStation &&
      train.fromStation !== train.toStation &&
      train.departure !== null &&
      train.arrival !== null
  );
}

export function normalizeIrctcStations(rawPayload: unknown): IrctcStationSummary[] {
  const root = asRecord(rawPayload);
  const rawList = Array.isArray(rawPayload)
    ? rawPayload
    : Array.isArray(root?.data)
      ? root.data
      : Array.isArray(root?.stations)
        ? root.stations
        : [];
  const seen = new Set<string>();
  const stations: IrctcStationSummary[] = [];
  for (const item of rawList) {
    const rec = asRecord(item);
    if (!rec) continue;
    const rawCode = asNonEmptyString(rec.code ?? rec.stationCode ?? rec.station_code);
    const rawName = asNonEmptyString(rec.name ?? rec.stationName ?? rec.station_name);
    if (!rawCode || !rawName) continue;
    const code = rawCode.toUpperCase();
    if (seen.has(code)) continue;
    seen.add(code);
    stations.push({
      code,
      name: rawName,
      state: asNonEmptyString(rec.state),
    });
  }
  return stations;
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

  const toMinutes = (time: string | null): number | null => {
    if (!time) return null;
    const [hh, mm] = time.split(':').map((part) => Number.parseInt(part, 10));
    if (!Number.isFinite(hh) || !Number.isFinite(mm)) return null;
    return hh * 60 + mm;
  };

  const stops: TrainStop[] = [];
  let previousEventMinutes: number | null = null;
  let previousEventDay = 0;

  for (const { rec } of ordered) {
    const stationCode = normalizeStationCode(
      rec.code ?? rec.stationCode ?? rec.station_code ?? rec.station
    );
    if (!stationCode) continue;

    const scheduledArrival = cleanTime(rec.arrival ?? rec.scheduledArrival);
    const scheduledDeparture = cleanTime(rec.departure ?? rec.scheduledDeparture);
    if (scheduledArrival === null && scheduledDeparture === null) continue;

    const explicitArrivalDay = asNumber(rec.arrivalDayOffset);
    const explicitDepartureDay = asNumber(rec.departureDayOffset);
    const sharedDayRaw = asNumber(rec.dayOffset ?? rec.day);
    const arrivalMinutes = toMinutes(scheduledArrival);
    const departureMinutes = toMinutes(scheduledDeparture);

    // irctc.dev's train detail endpoint omits day offsets for most stops. Infer
    // them from the sequence of times so overnight legs stay on the next day.
    const inferNextDay = (minutes: number | null): number => {
      if (minutes === null) return previousEventDay;
      if (previousEventMinutes !== null && minutes < previousEventMinutes) {
        return previousEventDay + 1;
      }
      return previousEventDay;
    };

    let arrivalDay: number | null = null;
    if (explicitArrivalDay !== null) {
      arrivalDay = Math.max(0, Math.round(explicitArrivalDay));
    } else if (sharedDayRaw !== null) {
      arrivalDay = Math.max(0, Math.round(sharedDayRaw));
    } else if (arrivalMinutes !== null) {
      arrivalDay = inferNextDay(arrivalMinutes);
    }

    let departureDay: number | null = null;
    if (explicitDepartureDay !== null) {
      departureDay = Math.max(0, Math.round(explicitDepartureDay));
    } else if (sharedDayRaw !== null && arrivalDay === null) {
      departureDay = Math.max(0, Math.round(sharedDayRaw));
    } else if (departureMinutes !== null) {
      if (arrivalMinutes !== null && arrivalDay !== null) {
        departureDay =
          departureMinutes < arrivalMinutes && explicitDepartureDay === null
            ? arrivalDay + 1
            : arrivalDay;
      } else {
        departureDay = inferNextDay(departureMinutes);
      }
    }

    const dayOffset = Math.max(0, arrivalDay ?? departureDay ?? previousEventDay);

    if (arrivalMinutes !== null && arrivalDay !== null) {
      previousEventMinutes = arrivalMinutes;
      previousEventDay = arrivalDay;
    }
    if (departureMinutes !== null && departureDay !== null) {
      previousEventMinutes = departureMinutes;
      previousEventDay = departureDay;
    }

    const platformRaw = rec.platform ?? rec.pf ?? rec.platformNumber;
    const platform =
      typeof platformRaw === 'string' || typeof platformRaw === 'number'
        ? String(platformRaw).trim() || undefined
        : undefined;

    stops.push({
      stationCode,
      scheduledArrival,
      scheduledDeparture,
      dayOffset,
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
