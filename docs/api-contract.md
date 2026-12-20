# API Contract (Local MVP, server-driven)

Base: `/api` (Vite proxies to `localhost:8787` in dev). JSON only.

## Endpoints
- `GET /api/health` -> `{ ok, serverTimeIso }`
- `GET /api/stations` -> `{ stations: [{code,name}] }`
- `GET /api/corridors?from=NDLS&to=CNB` -> `{ trains: [{trainNumber,trainName,departure,arrival,fromDayOffset,toDayOffset}] }`
- `POST /api/trips` (selection-based)
  - body: `{ origin, interchange, destination, travelDate, leg1TrainNumber, leg2TrainNumber, minTransferMinutes?, alertThresholdMinutes? }`
  - returns: `{ tripId, pack }` (server-computed `TripPackViewModel`)
- `GET /api/trips/{tripId}/pack?refresh=1` -> `TripPackViewModel` (main UI render source; `refresh=1` asks server to refresh live observations when configured)
- `POST /api/trips/{tripId}/notifications/sms` -> `{ ok, notificationState }`
  - body: `{ phoneE164: "+91...", consent: true }` (E.164 required)
  - stores ephemeral trip contact; never returns raw phone number
- `DELETE /api/trips/{tripId}/notifications/sms` -> disables + deletes contact (idempotent)
- `POST /api/trips/{tripId}/complete` -> deletes trip/contact/dedup server-side
- `PATCH /api/trips/{tripId}/preferences` -> `{ ok, pack }` (server recomputes pack)
- `POST /api/webhooks/sms/inbound` -> `501` placeholder (reserved for future provider-authenticated STOP/STATUS/START)
- `GET /api/debug/sms-outbox` (dev only) -> masked mock SMS outbox
- `POST /api/dev/observations` (dev only) -> inject a train observation into store (simulates live feed)

Debug/testing: `nowIso=<ISO>` query param is supported by local dev server to make time deterministic in tests.

## TripPackViewModel (UI renders this)
Contains: `trip` (incl. status/expiresAtIso/smsAlertsEnabled), `latestEvaluation` (risk/slack/explanation/states), `fallbackOptions`, `gauge` (stops/segments/trainPercent/phase/phaseLabel/positionLabel), `notificationState` (enabled/maskedPhone), `dataFreshnessNote`, `serverTimeIso`.

## Rules / invariants
- Frontend renders server data; no client risk/gauge/alert computation.
- Phone number: accepted only for SMS opt-in, stored ephemerally for active trip, masked in responses/logs, deleted on complete/expiry.
- SMS sent only when trip SMS opt-in enabled AND server policy (`backend/notifications/policy.ts`) triggers; dedup/cooldown applies.
- Expiry: `buffer = clamp(round(journeyMinutes*0.30), 120, 720)` minutes after leg2 scheduled arrival; lazy cleanup on access + explicit delete on complete.
- Inbound SMS is not implemented; webhook route reserved for future.
