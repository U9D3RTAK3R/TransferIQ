import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');

const rawDir = path.join(repoRoot, 'data/static/datameet-railways');
const outDirs = [
  path.join(repoRoot, 'data/static/normalized'),
  path.join(repoRoot, 'frontend/public/data'),
];

function cleanTime(value) {
  if (!value || value === 'None') return null;
  // Convert HH:MM:SS -> HH:MM
  const parts = String(value).split(':');
  if (parts.length < 2) return null;
  return `${parts[0].padStart(2, '0')}:${parts[1].padStart(2, '0')}`;
}

function main() {
  console.log('Reading DataMeet raw JSON files...');
  const rawStations = JSON.parse(fs.readFileSync(path.join(rawDir, 'stations.json'), 'utf8'));
  const rawTrains = JSON.parse(fs.readFileSync(path.join(rawDir, 'trains.json'), 'utf8'));
  const rawSchedules = JSON.parse(fs.readFileSync(path.join(rawDir, 'schedules.json'), 'utf8'));

  // 1. Normalize stations
  const stationMap = new Map();
  for (const feat of rawStations.features ?? []) {
    const p = feat.properties ?? {};
    const code = String(p.code ?? '').trim();
    if (!code || code.startsWith('XX-') || code.startsWith('YY-')) continue;
    stationMap.set(code, {
      code,
      name: String(p.name ?? code).trim(),
      state: p.state ?? null,
      zone: p.zone ?? null,
      defaultMinTransferMinutes: 20,
      transferTimeSource: 'user_configurable_estimate',
      accessibilityBufferMinutes: 8,
      boardingCutoffMinutes: 5,
    });
  }
  const stations = Array.from(stationMap.values()).sort((a, b) => a.code.localeCompare(b.code));

  // 2. Normalize trains summary
  const trainMetaMap = new Map();
  for (const feat of rawTrains.features ?? []) {
    const p = feat.properties ?? {};
    const num = String(p.number ?? '').trim();
    if (!num) continue;
    trainMetaMap.set(num, {
      trainNumber: num,
      trainName: String(p.name ?? num).trim(),
      fromStationCode: p.from_station_code ?? null,
      toStationCode: p.to_station_code ?? null,
      departure: cleanTime(p.departure),
      arrival: cleanTime(p.arrival),
      distanceKm:
        typeof p.distance === 'number' && Number.isFinite(p.distance) && p.distance > 0
          ? Math.round(p.distance)
          : null,
      durationMinutes: (() => {
        const h = typeof p.duration_h === 'number' && Number.isFinite(p.duration_h) ? p.duration_h : 0;
        const m = typeof p.duration_m === 'number' && Number.isFinite(p.duration_m) ? p.duration_m : 0;
        const total = Math.round(h * 60 + m);
        return total > 0 ? total : null;
      })(),
      type: p.type ?? null,
      zone: p.zone ?? null,
    });
  }

  // 3. Group schedule stops by trainNumber (sorted by id / sequence)
  rawSchedules.sort((a, b) => (a.id ?? 0) - (b.id ?? 0));
  const schedulesByTrain = new Map();
  const stationTrains = new Map();

  for (const row of rawSchedules) {
    const trainNumber = String(row.train_number ?? '').trim();
    const stationCode = String(row.station_code ?? '').trim();
    if (!trainNumber || !stationCode) continue;

    if (!schedulesByTrain.has(trainNumber)) {
      const meta = trainMetaMap.get(trainNumber);
      schedulesByTrain.set(trainNumber, {
        trainNumber,
        trainName: String(row.train_name ?? meta?.trainName ?? trainNumber).trim(),
        stops: [],
      });
    }

    const scheduledArrival = cleanTime(row.arrival);
    const scheduledDeparture = cleanTime(row.departure);
    const dayNum = typeof row.day === 'number' && row.day >= 1 ? row.day - 1 : 0;
    schedulesByTrain.get(trainNumber).stops.push({
      stationCode,
      scheduledArrival,
      scheduledDeparture,
      dayOffset: dayNum,
    });

    // Only index stations where the train has a timed stop (skip pass-through cabins/goods yards)
    if (scheduledArrival !== null || scheduledDeparture !== null) {
      if (!stationTrains.has(stationCode)) {
        stationTrains.set(stationCode, new Set());
      }
      stationTrains.get(stationCode).add(trainNumber);
    }
  }

  const trains = Array.from(schedulesByTrain.values())
    .map((t) => {
      const meta = trainMetaMap.get(t.trainNumber);
      return {
        trainNumber: t.trainNumber,
        trainName: t.trainName,
        fromStationCode: meta?.fromStationCode ?? t.stops[0]?.stationCode ?? null,
        toStationCode: meta?.toStationCode ?? t.stops[t.stops.length - 1]?.stationCode ?? null,
        distanceKm: meta?.distanceKm ?? null,
        durationMinutes: meta?.durationMinutes ?? null,
        type: meta?.type ?? null,
        zone: meta?.zone ?? null,
      };
    })
    .sort((a, b) => a.trainNumber.localeCompare(b.trainNumber));

  // Shard schedules by 2-digit prefix so every shard stays small (~1-3 MB max)
  const shards = new Map();
  for (const [trainNumber, schedule] of schedulesByTrain.entries()) {
    const prefix = /^[0-9]{2}/.test(trainNumber) ? trainNumber.slice(0, 2) : 'other';
    if (!shards.has(prefix)) shards.set(prefix, {});
    shards.get(prefix)[trainNumber] = schedule;
  }

  const stationTrainsObj = {};
  for (const [st, set] of stationTrains.entries()) {
    stationTrainsObj[st] = Array.from(set);
  }

  const metadata = {
    source: 'datameet/railways (CC0 open community dataset)',
    note: 'Historical static Indian Railways timetable snapshot; always cross-check with authorized live feeds before travel.',
    generatedAt: new Date().toISOString(),
    counts: {
      stations: stations.length,
      trains: trains.length,
      scheduleStops: rawSchedules.length,
      shards: shards.size,
    },
  };

  for (const dir of outDirs) {
    const shardDir = path.join(dir, 'schedules');
    fs.rmSync(shardDir, { recursive: true, force: true });
    fs.mkdirSync(shardDir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'metadata.json'), JSON.stringify(metadata, null, 2));
    fs.writeFileSync(path.join(dir, 'stations.json'), JSON.stringify(stations));
    fs.writeFileSync(path.join(dir, 'trains.json'), JSON.stringify(trains));
    fs.writeFileSync(path.join(dir, 'station-trains.json'), JSON.stringify(stationTrainsObj));
    for (const [key, obj] of shards.entries()) {
      fs.writeFileSync(path.join(shardDir, `schedules-${key}.json`), JSON.stringify(obj));
    }
  }

  console.log('Static catalog built:', metadata.counts);
}

main();
