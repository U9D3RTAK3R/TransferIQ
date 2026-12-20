import http from 'node:http';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { StaticCatalogLoader } from '../connection-engine/static-catalog-loader.ts';
import { buildTripPack, completeTrip, createTrip, createTripFromSelection, getTrip, listCorridorTrains, listStations, recordObservation, removeSmsOptIn, startExpiryCleanupScheduler, updateTripPreferences, upsertSmsOptIn } from './service.ts';
import { AugmentedCatalogSource } from './augmented-catalog.ts';
import { createStore } from './store.ts';
import { MockSmsSender } from './notifier.ts';
import { SnsSmsSender } from './sns-notifier.ts';
import {
  fetchIrctcCorridorTrains,
  fetchIrctcStations,
  fetchIrctcTrainSchedule,
  isIrctcCatalogConfigured,
} from './irctc-catalog.ts';
import { fetchLiveObservation } from './live.ts';
import type { Trip, TrainObservation } from '../domain/index.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '../..');
const defaultCatalog = new StaticCatalogLoader(path.join(repoRoot, 'data/static/normalized'));

function json(res: http.ServerResponse, status: number, body: unknown) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
  res.end(payload);
}

async function readBody(req: http.IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  if (chunks.length === 0) return {};
  const raw = Buffer.concat(chunks).toString('utf8');
  try { return JSON.parse(raw); } catch { return {}; }
}

function notFound(res: http.ServerResponse) { json(res, 404, { error: 'Not found' }); }

export function createApiServer(opts?: { store?: ReturnType<typeof createStore>; notifier?: MockSmsSender | SnsSmsSender; catalog?: StaticCatalogLoader }) {
  const catalog = new AugmentedCatalogSource(opts?.catalog ?? defaultCatalog);
  const store = opts?.store ?? createStore();
  const notifier = opts?.notifier ?? (process.env.SMS_PROVIDER === 'sns' ? new SnsSmsSender() : new MockSmsSender());
  return http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
  const method = req.method ?? 'GET';
  if (method === 'OPTIONS') { json(res, 204, {}); return; }

  try {
    const nowIso = url.searchParams.get('nowIso') ?? new Date().toISOString();
    if (method === 'GET' && url.pathname === '/api/health') return json(res, 200, { ok: true, serverTimeIso: nowIso });
    if (method === 'GET' && url.pathname === '/api/debug/sms-outbox') return json(res, 200, { messages: notifier.listOutbox().map(m => ({ ...m, to: m.to ? m.to.replace(/\d(?=\d{2}$)/g, '*') : null })) });

    // Dev-only: inject a train observation (simulates live feed) so local SMS/evaluation flow can be verified.
    if (method === 'POST' && url.pathname === '/api/dev/observations') {
      const body = await readBody(req) as any;
      if (!body?.trainNumber || !body?.travelDate || !body?.provenance) return json(res, 400, { error: 'Invalid observation payload' });
      recordObservation(store, body);
      return json(res, 200, { ok: true });
    }
    if (method === 'GET' && url.pathname === '/api/stations') return json(res, 200, { stations: listStations(catalog) });
    if (method === 'GET' && url.pathname === '/api/corridors') {
      const from = url.searchParams.get('from') ?? '';
      const to = url.searchParams.get('to') ?? '';
      return json(res, 200, { trains: listCorridorTrains(catalog, from, to) });
    }
    if (method === 'GET' && url.pathname === '/api/catalog/stations') {
      const query = (url.searchParams.get('q') ?? '').trim();
      if (!query || !isIrctcCatalogConfigured()) {
        return json(res, 200, { source: 'irctc', available: false, stations: [] });
      }
      try {
        const stations = await fetchIrctcStations(query);
        return json(res, 200, { source: 'irctc', available: true, stations });
      } catch (error) {
        return json(res, 200, {
          source: 'irctc',
          available: false,
          stations: [],
          error: error instanceof Error ? error.message : 'irctc.dev stations unavailable',
        });
      }
    }
    if (method === 'GET' && url.pathname === '/api/catalog/corridor') {
      const from = (url.searchParams.get('from') ?? '').trim();
      const to = (url.searchParams.get('to') ?? '').trim();
      if (!from || !to) return json(res, 400, { error: 'Missing from or to station code' });
      if (!isIrctcCatalogConfigured()) {
        return json(res, 200, { source: 'irctc', available: false, trains: [] });
      }
      try {
        const trains = await fetchIrctcCorridorTrains(from, to, {
          date: url.searchParams.get('date') ?? undefined,
        });
        return json(res, 200, { source: 'irctc', available: true, trains });
      } catch (error) {
        return json(res, 200, {
          source: 'irctc',
          available: false,
          trains: [],
          error: error instanceof Error ? error.message : 'irctc.dev catalog unavailable',
        });
      }
    }
    const catalogTrainMatch = url.pathname.match(/^\/api\/catalog\/trains\/([^/]+)$/);
    if (method === 'GET' && catalogTrainMatch) {
      const trainNumber = decodeURIComponent(catalogTrainMatch[1]).trim();
      if (!trainNumber) return json(res, 400, { error: 'Missing train number' });
      if (!isIrctcCatalogConfigured()) {
        return json(res, 200, { source: 'irctc', available: false, schedule: null });
      }
      try {
        const schedule = await fetchIrctcTrainSchedule(trainNumber);
        return json(res, 200, { source: 'irctc', available: true, schedule });
      } catch (error) {
        return json(res, 200, {
          source: 'irctc',
          available: false,
          schedule: null,
          error: error instanceof Error ? error.message : 'irctc.dev catalog unavailable',
        });
      }
    }

    if (method === 'POST' && url.pathname === '/api/trips') {
      const body = await readBody(req) as any;
      // Selection-based create (server computes trip). Also accepts full Trip for compatibility.
      if (body?.origin && body?.interchange && body?.destination && body?.leg1TrainNumber && body?.leg2TrainNumber) {
        await catalog.prepareForTripSelection({
          origin: body.origin,
          interchange: body.interchange,
          destination: body.destination,
          leg1TrainNumber: body.leg1TrainNumber,
          leg2TrainNumber: body.leg2TrainNumber,
        });
        const result = createTripFromSelection(store, catalog, {
          origin: body.origin,
          interchange: body.interchange,
          destination: body.destination,
          travelDate: body.travelDate,
          leg1TrainNumber: body.leg1TrainNumber,
          leg2TrainNumber: body.leg2TrainNumber,
          leg1DepartureIso: body.leg1DepartureIso,
          leg1ArrivalIso: body.leg1ArrivalIso,
          leg2DepartureIso: body.leg2DepartureIso,
          leg2ArrivalIso: body.leg2ArrivalIso,
          minTransferMinutes: body.minTransferMinutes,
          alertThresholdMinutes: body.alertThresholdMinutes,
        }, nowIso);
        if (!result.ok) return json(res, 400, { error: result.error });
        const pack = await buildTripPack(store, catalog, result.trip.tripId, nowIso, { refreshLive: true, notifier });
        return json(res, 201, { tripId: result.trip.tripId, pack });
      }
      if (!body?.tripId || !body?.leg1?.trainNumber || !body?.leg2?.trainNumber) return json(res, 400, { error: 'Invalid trip payload' });
      await catalog.prepareForTripRecord(body as Trip);
      createTrip(store, body as Trip, nowIso);
      const pack = await buildTripPack(store, catalog, body.tripId, nowIso, { refreshLive: true, notifier });
      return json(res, 201, { tripId: body.tripId, pack });
    }

    const prefsMatch = url.pathname.match(/^\/api\/trips\/([^/]+)\/preferences$/);
    if (method === 'PATCH' && prefsMatch) {
      const body = await readBody(req) as any;
      const updated = updateTripPreferences(store, decodeURIComponent(prefsMatch[1]), {
        minTransferMinutes: body?.minTransferMinutes,
        alertThresholdMinutes: body?.alertThresholdMinutes,
      }, nowIso);
      if (!updated) return json(res, 404, { error: 'Trip not found' });
      await catalog.prepareForTripRecord(updated);
      const pack = await buildTripPack(store, catalog, updated.tripId, nowIso, { refreshLive: false, notifier });
      return json(res, 200, { ok: true, pack });
    }

    const packMatch = url.pathname.match(/^\/api\/trips\/([^/]+)\/pack$/);
    if (method === 'GET' && packMatch) {
      const refresh = url.searchParams.get('refresh') === '1' || url.searchParams.get('refresh') === 'true';
      const tripId = decodeURIComponent(packMatch[1]);
      const existingTrip = getTrip(store, tripId, nowIso);
      if (existingTrip) await catalog.prepareForTripRecord(existingTrip);
      const pack = await buildTripPack(store, catalog, tripId, nowIso, { refreshLive: refresh, notifier });
      if (!pack) return json(res, 404, { error: 'Trip not found' });
      return json(res, 200, pack);
    }

    const smsMatch = url.pathname.match(/^\/api\/trips\/([^/]+)\/notifications\/sms$/);
    if (smsMatch && method === 'POST') {
      const body = await readBody(req) as { phoneE164?: string; consent?: boolean };
      const tripId = decodeURIComponent(smsMatch[1]);
      const existingTrip = getTrip(store, tripId, nowIso);
      if (existingTrip) await catalog.prepareForTripRecord(existingTrip);
      const result = upsertSmsOptIn(store, tripId, body.phoneE164 ?? '', Boolean(body.consent), nowIso);
      if (!result.ok) return json(res, 400, { error: result.error });
      // Build pack (no forced live refresh) so server can immediately evaluate/send SMS if already at risk.
      const pack = await buildTripPack(store, catalog, tripId, nowIso, { refreshLive: false, notifier });
      return json(res, 200, {
        ok: true,
        notificationState: {
          enabled: true,
          maskedPhone: result.maskedPhone,
          consentAtIso: pack?.notificationState.consentAtIso ?? nowIso,
        },
        pack,
      });
    }
    if (smsMatch && method === 'DELETE') {
      removeSmsOptIn(store, decodeURIComponent(smsMatch[1]));
      // Idempotent: also succeeds if the trip already expired or was completed.
      return json(res, 200, {
        ok: true,
        notificationState: { enabled: false, maskedPhone: null, consentAtIso: null },
      });
    }

    const smsTestMatch = url.pathname.match(/^\/api\/trips\/([^/]+)\/notifications\/sms\/test$/);
    if (smsTestMatch && method === 'POST') {
      const tripId = decodeURIComponent(smsTestMatch[1]);
      const trip = getTrip(store, tripId, nowIso);
      if (!trip) return json(res, 404, { error: 'Trip not found' });
      const contact = store.contacts.get(tripId);
      if (!contact || contact.status !== 'ACTIVE') {
        return json(res, 400, { error: 'SMS alerts are not enabled for this trip. Save your phone number first.' });
      }
      const message = `TransferIQ test alert: SMS alerts are working for ${trip.origin} -> ${trip.interchange} -> ${trip.destination}. You will get a message here if your connection is at risk.`;
      try {
        await notifier.sendSms({
          to: contact.phoneE164,
          body: message,
          tripId,
          idempotencyKey: `${tripId}:test:${Date.now()}`,
        });
        const masked = contact.phoneE164.replace(/\d(?=\d{2}$)/g, '*');
        return json(res, 200, { ok: true, smsSent: true, maskedPhone: masked });
      } catch (error) {
        return json(res, 502, { error: `Failed to send test SMS: ${error instanceof Error ? error.message : 'SMS provider error'}` });
      }
    }

    const completeMatch = url.pathname.match(/^\/api\/trips\/([^/]+)\/complete$/);
    if (completeMatch && method === 'POST') {
      const result = completeTrip(store, decodeURIComponent(completeMatch[1]), nowIso);
      return json(res, 200, { ok: result.ok, deleted: result.deleted, idempotent: !result.deleted });
    }

    const statusMatch = url.pathname === '/api/trains/status';
    // Inbound SMS webhook placeholder (future). Keeps contract flexible; no inbound processing yet.
    if (method === 'POST' && url.pathname === '/api/webhooks/sms/inbound') {
      return json(res, 501, { error: 'Inbound SMS not implemented yet', note: 'Reserved for provider-authenticated webhook (STOP/STATUS/START). See docs/transferiq-roadmap.md P7.' });
    }

    if (method === 'GET' && statusMatch) {
      const trainNumber = url.searchParams.get('trainNumber') ?? '';
      const travelDate = url.searchParams.get('travelDate') ?? '';
      if (!trainNumber || !travelDate) return json(res, 400, { error: 'Missing trainNumber or travelDate' });

      let liveObs: TrainObservation | null = null;
      try {
        liveObs = await fetchLiveObservation(trainNumber, travelDate);
      } catch (error) {
        console.error('[transferiq-api] live status fetch failed:', error instanceof Error ? error.message : error);
      }
      if (liveObs && liveObs.provenance.dataState !== 'unavailable') {
        recordObservation(store, liveObs);
        return json(res, 200, liveObs);
      }

      const cachedObs = store.observations.get(`${trainNumber}#${travelDate}`);
      if (cachedObs) return json(res, 200, cachedObs);

      return json(res, 200, {
        trainNumber, travelDate, delayMinutes: 0,
        provenance: { provider: 'local_dev', providerClass: 'demo', observationTime: null, retrievalTime: new Date().toISOString(), dataState: 'unavailable', confidenceScore: 0, note: 'Live feed unavailable or not configured; showing timetable-based status.' }
      });
    }

    return notFound(res);
  } catch (err) {
    console.error(err);
    return json(res, 500, { error: err instanceof Error ? err.message : 'Internal error' });
  }
});
}

export function startApiServer(port = Number(process.env.PORT ?? 8787)) {
  const store = createStore();
  const scheduler = startExpiryCleanupScheduler(store, {
    onCleanup: (ids) => console.log(`[transferiq-api] cleaned up ${ids.length} expired trip(s)`),
  });
  const server = createApiServer({ store });
  server.on('close', () => scheduler.stop());
  server.listen(port, () => {
    console.log(`[transferiq-api] listening on http://localhost:${port}`);
  });
  return server;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  const proc = process as NodeJS.Process & { loadEnvFile?: (filePath?: string) => void };
  // Only backend/.env is loaded — backend secrets never live at the repository root.
  try {
    proc.loadEnvFile?.(path.join(repoRoot, 'backend', '.env'));
  } catch {
    // backend/.env is optional; environment variables may also be supplied by the shell.
  }
  startApiServer();
}
