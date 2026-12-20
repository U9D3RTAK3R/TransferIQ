# API Contract (Local MVP, Server-Driven)

> **Base URL:** `/api` (Vite proxies to `localhost:8787` in dev). JSON only.

## Contents

- [Endpoints](#endpoints)
- [TripPackViewModel](#trippackviewmodel-ui-renders-this)
- [Rules / Invariants](#rules--invariants)

## Endpoints

| Method | Path | Purpose |
| :--- | :--- | :--- |
| `GET` | `/api/health` | Health check → `{ ok, serverTimeIso }` |
| `GET` | `/api/stations` | List stations → `{ stations: [{ code, name }] }` |
| `GET` | `/api/corridors?from=NDLS&to=CNB` | List corridor trains → `{ trains: [{ trainNumber, trainName, departure, arrival, fromDayOffset, toDayOffset }] }` |
| `POST` | `/api/trips` | Create a selection-based trip → `{ tripId, pack }` (`TripPackViewModel`) |
| `GET` | `/api/trips/{tripId}/pack?refresh=1` | Main UI render source (`TripPackViewModel`); `refresh=1` asks the server to refresh live observations when configured |
| `POST` | `/api/trips/{tripId}/notifications/sms` | Opt in to trip SMS alerts → `{ ok, notificationState }` |
| `DELETE` | `/api/trips/{tripId}/notifications/sms` | Disable SMS alerts + delete contact (idempotent) |
| `POST` | `/api/trips/{tripId}/complete` | End trip; deletes trip/contact/dedup server-side |
| `PATCH` | `/api/trips/{tripId}/preferences` | Update preferences → `{ ok, pack }` (server recomputes pack) |
| `POST` | `/api/webhooks/sms/inbound` | `501` placeholder (reserved for future provider-authenticated STOP/STATUS/START) |
| `GET` | `/api/debug/sms-outbox` | Dev only → masked mock SMS outbox |
| `POST` | `/api/dev/observations` | Dev only → inject a train observation into store (simulates live feed) |

### Request Details

**`POST /api/trips`**

```json
{
  "origin": "NDLS",
  "interchange": "CNB",
  "destination": "LKO",
  "travelDate": "2026-12-18",
  "leg1TrainNumber": "12004",
  "leg2TrainNumber": "12420",
  "minTransferMinutes": 20,
  "alertThresholdMinutes": 15
}
```

- `minTransferMinutes` and `alertThresholdMinutes` are optional.
- Returns `{ tripId, pack }` where `pack` is a server-computed `TripPackViewModel`.

**`POST /api/trips/{tripId}/notifications/sms`**

```json
{
  "phoneE164": "+91...",
  "consent": true
}
```

- E.164 format is required.
- Stores an ephemeral trip contact; never returns the raw phone number.

**Debug / Testing**

- `nowIso=<ISO>` query parameter is supported by the local dev server to make time deterministic in tests.

## TripPackViewModel (UI renders this)

Contains:

- `trip` — incl. `status`, `expiresAtIso`, `smsAlertsEnabled`
- `latestEvaluation` — risk, slack, explanation, states
- `fallbackOptions`
- `gauge` — `stops`, `segments`, `trainPercent`, `phase`, `phaseLabel`, `positionLabel`
- `notificationState` — `enabled`, `maskedPhone`
- `dataFreshnessNote`
- `serverTimeIso`

## Rules / Invariants

- Frontend renders server data; no client risk/gauge/alert computation.
- Phone number: accepted only for SMS opt-in, stored ephemerally for active trip, masked in responses/logs, deleted on complete/expiry.
- SMS sent only when trip SMS opt-in is enabled **AND** server policy (`backend/notifications/policy.ts`) triggers; dedup/cooldown applies.
- Expiry: `buffer = clamp(round(journeyMinutes * 0.30), 120, 720)` minutes after leg 2 scheduled arrival; lazy cleanup on access + explicit delete on complete.
- Inbound SMS is not implemented; webhook route is reserved for future.
