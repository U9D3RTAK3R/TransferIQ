# TransferIQ Fog Mode — Implementation Roadmap (Trackable)

> Living checklist for the Fog Mode work. Keep this file updated as work progresses.
>
> **How to use:** mark items `[x]` when done, `[~]` when in progress, `[ ]` when not started. Add short notes/PR/commit refs under items.

## Contents

- [Status Snapshot](#status-snapshot)
- [Confirmed Decisions](#confirmed-decisions)
- [Grounded Gaps](#grounded-gaps-current-repo)
- [Target Architecture](#target-architecture-rules)
- [Phases 0–7](#phase-0--foundations--contracts-local-dev-p0)
- [Proposed API Contract](#proposed-api-contract-v1-draft)
- [Data Model / Storage Notes](#data-model--storage-notes)
- [Testing & Acceptance Checklist](#testing--acceptance-checklist)
- [Risks / Notes](#risks--notes)
- [Suggested Execution Order](#suggested-execution-order-mvp-slice)
- [Decision Log](#decision-log)
- [Progress Log](#progress-log)

## Status Snapshot

| Field | Value |
| :--- | :--- |
| **Last updated** | 2026-12-19 |
| **Current phase** | P0–P5 local MVP complete; P4/P6 AWS path wired in code/CDK (unverified against live AWS); P7.1 ADR documented. |
| **Mode** | Local development first; AWS wiring after basic functionality is stable |

## Confirmed Decisions
- [x] UI contains no business logic; backend computes; UI renders server-provided data (fully server-driven UI).
- [x] No `frontend -> backend/*` direct imports; frontend uses HTTP API + cached server DTOs.
- [x] Phone number stored ephemerally for the active trip only; deleted when trip ends.
- [x] "Remember number" is local-device only and reversible; re-submitted per trip opt-in.
- [x] SMS sent only when offline notifications are enabled for that trip AND alert policy triggers (not "network choppy").
- [x] Outbound SMS now; design interfaces/contracts to allow inbound SMS requests later.
- [x] Trip ends by both: explicit end-trip action AND auto-expiry with a safety buffer.
- [x] Local development first; AWS/SNS/Dynamo/EventBridge when basic functionality is set.

## Grounded Gaps (Current Repo)
- [x] Frontend imports backend code and computes logic (`frontend/src/App.tsx`, `frontend/src/utils/route-gauge.ts`, `frontend/src/notifications/dynamic-alert-engine.ts`, `frontend/src/api/client.ts`). (fixed in MVP refactor)
- [ ] Duplicate alert logic (backend `backend/notifications/policy.ts`/`dispatcher.ts` vs frontend dynamic alert engine/sender).
- [~] Backend API exists but is not the UI source of truth (`backend/connection-engine/api-handler.ts`). (local server-driven API added: `backend/server/dev-api.ts`; AWS handler still legacy)
- [x] **Evaluator handles leg 1 & leg 2 updates** (`leg1TrainKey` + `leg2TrainKey` GSIs; fixed leg-2 observation assignment bug in `backend/connection-engine/evaluator-handler.ts`).
- [x] **Step Functions fallback task loads catalog schedules** (`STATIC_CATALOG_DIR` support in `backend/connection-engine/fallback-task.ts`).
- [x] Leg1->Leg2 tracking bug: gauge marker was live-current-match only; no time-based handoff (`frontend/src/utils/route-gauge.ts`). (fixed in server `backend/domain/gauge.ts`)
- [~] No SMS/contact model, no opt-in endpoints, no per-user SMS send, no trip-complete/delete lifecycle. (local MVP added: opt-in/out/complete, ephemeral contact, mock SMS sender; AWS/SNS wiring pending)
- [x] No local backend HTTP dev server entrypoint. (`backend/server/dev-api.ts`, `npm run dev:api`)

## Target Architecture (Rules)
- [ ] Frontend is render-only (HTTP + cached DTOs). Zero domain/eval/alert/gauge logic.
- [ ] One server-side domain logic source of truth (risk/freshness/fallback/gauge/alert).
- [ ] Services depend on interfaces (`TripStore`, `ObservationStore`, `ContactStore`, `EventBus`, `Notifier`, `Clock`) for local/AWS swap.
- [ ] AWS CDK wires concrete adapters later; contracts unchanged.

---

## Phase 0 — Foundations / contracts (local dev) (P0)
- [~] **P0.1 Define API + DTO contract (server-driven view model)**
  - [ ] Define request/response schemas for: create trip, get pack/view model, patch preferences, SMS opt-in/out, complete trip, train status.
  - [ ] View model includes: evaluation, risk, explanation, fallbacks, gauge (stops/segments/markerPercent/phase/labels), dataFreshness, notificationState, tripState/expiry, serverTime.
  - [ ] Ensure frontend can render full screen from one pack response (no UI-computed business fields).
  - Notes:

- [x] **P0.2 Create local backend HTTP server (dev runner)**
  - [ ] Add `npm run dev:api` (Node/TS) exposing same routes as API handler.
  - [ ] Wire Vite proxy `/api` -> local backend.
  - [ ] Confirm no AWS creds required for local run.
  - Notes:

- [~] **P0.3 Add storage/bus/notifier interfaces + local adapters**
  - [ ] In-memory/local-file stores for trips/observations/contacts/dedup.
  - [ ] In-process event bus adapter.
  - [ ] Console/mock SMS sender + outbox for tests/dev.
  - [ ] System clock adapter.
  - Notes:

## Phase 1 — Fix tracking bug (server-computed) (P0)
- [x] **P1.1 Move gauge/phase logic to server domain and add time-based handoff**
  - [ ] Port gauge model to server-side module.
  - [ ] Rule: live-confirmed current marker wins.
  - [ ] Fallback: infer by `now` vs scheduled/predicted leg1 arrival, interchange window, leg2 departure/arrival.
  - [ ] Phases: `LEG_1` / `AT_INTERCHANGE` / `LEG_2` / `ARRIVED` / `UNKNOWN`.
  - [ ] Handle stale leg-1 "current" after interchange/leg2 departure.
  - [ ] Add deterministic unit tests (incl. leg1 completed + leg2 feed absent/stale).
  - Notes:

- [x] **P1.2 Expose gauge/phase in pack view model**
  - [ ] UI renders phase/marker from server response only.
  - Notes:

## Phase 2 — Frontend becomes render-only (P0)
- [x] **P2.1 Replace direct backend imports with API client**
  - [ ] Remove imports of `backend/domain`, `backend/connection-engine/*`, ingestion normalizer from `frontend/src/*`.
  - [ ] Keep frontend limited to form state, API calls, cache/render, local "remembered phone", service worker.
  - [ ] Verify: `rg "../../backend|backend/domain|fallback-search|payload-normalizer" frontend/src` returns nothing.
  - Notes:

- [~] **P2.2 Server endpoints for evaluation flow**
  - [ ] Trip selection/changes trigger API; API returns pack/view model.
  - [ ] Keep static catalog as read-only assets; all derived decisions come from API.
  - [ ] Poll/refresh uses API.
  - Notes:

- [x] **P2.3 Offline cache = last server snapshot only** (plus queued offline actions for SMS/end-trip)
  - [ ] Repurpose journey-pack-store for last server DTO cache + pending user actions queue.
  - [ ] Offline UI shows last server snapshot + stale/offline banner.
  - [ ] No client recompute when offline.
  - Notes:

## Phase 3 — Trip/contact/SMS data model & lifecycle (P1)
- [~] **P3.1 Extend domain model (server-side)**
  - [ ] `Trip`: add `status` (`ACTIVE|COMPLETED|EXPIRED|CANCELLED`), `createdAt`, `journeyStartIso`, `journeyEndIso`, `expiresAtIso`, `smsAlertsEnabled`, `smsOptInId?` (no phone).
  - [ ] New `TripContact` (separate record): `tripId`, `phoneE164` (protected), `consentAtIso`, `channel='sms'`, `status`, `ttlEpochSeconds`, `createdAtIso`.
  - [ ] No phone in Trip/Pack responses or logs.
  - Notes:

- [~] **P3.2 Expiry/deletion rule (safe buffer)**
  - [ ] `journeyMinutes = leg2.scheduledArrival - leg1.scheduledDeparture` (min 1).
  - [ ] `bufferMinutes = clamp(round(journeyMinutes * 0.30), 120, 720)` (30%, min 2h, max 12h).
  - [ ] `expiresAt = max(leg2.scheduledArrival, latestPredictedLeg2ArrivalIfKnown) + bufferMinutes`.
  - [ ] End triggers: explicit `POST /trips/{id}/complete` OR auto-expiry job/check.
  - [ ] Hard-delete trip + contact + alert dedup (+ SMS state) on end/expiry; TTL as backstop.
  - [ ] Do not delete shared train observations.
  - [ ] Unit tests for delay/same-day/overnight/early-end boundaries.
  - Notes:

- [x] **P3.3 SMS opt-in/out APIs (outbound)**
  - [ ] `POST /api/trips/{id}/notifications/sms` `{ phoneE164, consent: true }` validates E.164, stores ephemeral contact, enables flag, returns masked status.
  - [ ] `DELETE /api/trips/{id}/notifications/sms` deletes contact + disables (idempotent).
  - [ ] `POST /api/trips/{id}/complete` deletes trip/contact/dedup.
  - [ ] HTTPS-only in prod, no phone in logs/URLs/responses, rate limit, consent required.
  - Notes:

## Phase 4 — Notification pipeline (outbound SMS, AWS-ready) (P1)
- [x] **P4.1 Unify alert decision on server** (local server uses `backend/notifications/policy.ts`; AWS dispatcher still separate path)
  - [ ] Make `backend/notifications/policy.ts` the single server-side outbound alert decision source.
  - [ ] Fold/translate frontend dynamic-alert heuristics into server policy explicitly (or document drops).
  - [ ] Tests: threshold, escalation, dedup, quiet hours, timetable-only.
  - Notes:

- [~] **P4.2 Outbound SMS dispatcher (adapter-based)** (Mock + SNS adapter classes exist; local server can select SNS via env; AWS path/infra not fully wired/tested)
  - [ ] `Notifier` interface: `sendSms({to, body, tripId, idempotencyKey})`.
  - [ ] Local `MockSmsSender` (console + in-memory outbox).
  - [ ] AWS `SnsSmsSender` (SNS Publish to PhoneNumber, transient).
  - [ ] Trigger only when `smsAlertsEnabled == true` and policy says notify.
  - Notes:

- [x] **P4.3 Wire evaluation -> notification (local + AWS path)** (local pack refresh/opt-in triggers SMS on policy with dedup; AWS evaluator fixes leg2 bug, fallback-task loads `STATIC_CATALOG_DIR`, dispatcher supports per-trip `TripContactsTable` direct SNS SMS)
  - [ ] Local: in-process event after evaluation.
  - [ ] AWS: EventBridge/SQS -> evaluator -> Step Functions/dispatcher path.
  - [ ] Evaluator handles leg 2 updates (GSI/dual lookup/contract fix).
  - [ ] Fallback options available to notification (fix fallback-task empty schedules).
  - [ ] Message includes explanation + fallback + advisory.
  - Notes:

## Phase 5 — Frontend UX for offline SMS (render-only) (P1)
- [x] **P5.1 Offline notifications toggle + phone prompt**
  - [ ] Toggle "Offline SMS alerts (for this trip)".
  - [ ] Prompt for phone + consent when enabling and no number known.
  - [ ] "Remember on this device" stores number locally only; "Forget saved number" removes it.
  - [ ] Show consent/cost/advisory text.
  - Notes:

- [x] **P5.2 Trip lifecycle UI** (end trip, local completed copy, expiry shown)
  - [ ] "End trip" calls API complete; server deletes records.
  - [ ] UI keeps local read-only completed-trip copy.
  - [ ] Show SMS status (enabled/masked/disabled), expiry info, disclaimer.
  - Notes:

- [x] **P5.3 Offline behavior** (cached snapshot + queued SMS/end-trip sync)
  - [ ] Offline shows cached server pack + stale/offline banner.
  - [ ] Disable/queue server-required actions as appropriate.
  - [ ] Local-only settings remain available.
  - Notes:

## Phase 6 — AWS hardening (when local is stable) (P2)
- [x] **P6.1 CDK resources/IAM** (`TripContactsTable` w/ TTL, `TripsTable` TTL + Leg2 GSI, SMS opt-in/out/complete + inbound stub routes, SNS direct publish IAM policy; live AWS deploy/DLQ test pending)
  - [ ] Add Contacts table (TTL) + any SMS state storage needed.
  - [ ] Add API routes for sms opt-in/out/complete.
  - [ ] Lambda IAM for SNS Publish SMS + DynamoDB contact table.
  - [ ] Env/config for SMS provider settings.
  - Notes:

- [ ] **P6.2 Security/compliance ops**
  - [ ] Secrets/SSM for keys; no PII logs; contact protection.
  - [ ] Rate limits/WAF basics.
  - [ ] India DLT/sender-ID/sandbox/production registration checklist.
  - Notes:

- [ ] **P6.3 Observability**
  - [ ] Metrics/logs for SMS sent/suppressed/failed (no PII).
  - [ ] DLQ alarms and contact-delete audit count.
  - Notes:

## Phase 7 — Inbound SMS flexibility (planned, not built now) (P3)
- [x] **P7.1 Design only (now)** (`docs/adr-inbound-sms.md` + `POST /api/webhooks/sms/inbound` 501 stub)
  - [ ] Define inbound command grammar (`STATUS <tripCode>`, `STOP <tripCode>`, optional `START ...`).
  - [ ] Define idempotency, auth/anti-spoofing (signed trip code/one-time token), webhook adapter interface.
  - [ ] Data model note: add `tripCode`/channel metadata (no phone in URL).
  - [ ] Deliverable: interface + ADR note (no inbound infra required).
  - Notes:

- [ ] **P7.2 Build later (optional)**
  - [ ] Inbound webhook (Pinpoint/telco/provider) -> Lambda -> validate -> map to trip -> trigger evaluation/opt-out -> reply SMS.
  - Notes:

---

## Proposed API Contract (v1 draft)
- [ ] `POST /api/trips` — create trip, returns TripPackViewModel
- [ ] `GET /api/trips/{tripId}/pack` — server-computed pack (main UI render source)
- [ ] `PATCH /api/trips/{tripId}/preferences` — update thresholds/transfer prefs (conflict-safe)
- [ ] `POST /api/trips/{tripId}/notifications/sms` — enable offline SMS alerts (ephemeral contact)
- [ ] `DELETE /api/trips/{tripId}/notifications/sms` — disable/delete SMS contact (idempotent)
- [ ] `POST /api/trips/{tripId}/complete` — end trip now; delete trip+contact+dedup
- [ ] `GET /api/trains/status?trainNumber&travelDate` — server-normalized live status
- [ ] `(static) /data/*` — read-only timetable/catalog assets
- [ ] (Later) `POST /api/webhooks/sms/inbound` — provider-authenticated inbound SMS

## Data Model / Storage Notes
- [ ] `Trips`: +status, +expiresAtIso, +journeyStart/EndIso, +smsAlertsEnabled; no phone.
- [ ] `TripContacts` (new): `pk=TRIP#{tripId}`, protected `phoneE164`, consent, status, ttlEpochSeconds; hard-delete on complete/expiry.
- [ ] `AlertDeduplication`: keep; delete on trip end.
- [ ] `TrainObservations`: shared; retain by TTL; not trip-PII.
- [ ] Frontend local only: remembered phone (opt-in), cached last pack, completed-trip local copy.

## Testing & Acceptance Checklist
- [ ] Unit: evaluator freshness/slack/risk.
- [ ] Unit: gauge phase handoff (leg1 complete -> leg2), stale-current handling.
- [ ] Unit: expiry buffer calc (delay/same-day/overnight/early-end).
- [ ] Unit: E.164 validation.
- [ ] Unit: alert dedup/policy (threshold/escalation/dedup/quiet-hours/timetable-only).
- [ ] Integration (local): create trip -> pack -> opt-in SMS (mock) -> risk event -> SMS outbox; complete -> records deleted.
- [ ] Regression: `npm test`, `npm run simulate`, `npm run typecheck` pass.
- [ ] UI manual: no backend imports; offline shows cached pack only; toggle/remember/forget flows; end-trip deletes server records.
- [ ] Security: grep logs/responses for phone number leakage; confirm deletion on complete/expiry.

## Risks / Notes
- [ ] Offline + server-driven UI means no client recompute; mitigate with cached last pack + stale banner + SMS alerts.
- [ ] SMS compliance: India DLT/sender ID/sandbox constraints (see docs); mock sender first.
- [ ] DynamoDB TTL is eventual: explicit delete on complete/expiry; TTL is backstop.
- [ ] Shared observations are not trip-scoped; delete only trip-scoped records.
- [ ] Leg-2 trigger gap / fallback-task empty schedules must be fixed for reliable server alerts.

## Suggested Execution Order (MVP slice)
- [ ] 1. P0.1-P0.3 (contracts + local API server + adapters)
- [ ] 2. P1.1-P1.2 (leg handoff fix in server gauge model)
- [ ] 3. P2.1-P2.3 (render-only frontend, remove imports)
- [ ] 4. P3.1-P3.3 + P5 (trip/contact lifecycle + UI toggle/remember)
- [ ] 5. P4.1-P4.3 (unified alerting + mock SMS, then SNS adapter)
- [ ] 6. P6 (AWS/CDK/IAM/ops)
- [ ] 7. P7 (inbound design/build later)

## Decision Log
- 2026-12-19: Confirmed server-driven UI (no frontend business logic), ephemeral trip-scoped phone storage, outbound SMS on opt-in+policy trigger, inbound SMS deferred but designed for, trip end = explicit + auto-buffered expiry, local-first then AWS.


## Progress Log
- 2026-12-19: Shared phone/masking/expiry helpers (`backend/domain/trip-lifecycle.ts`), fixed leg-2 evaluation bug in `evaluator-handler.ts`, added `STATIC_CATALOG_DIR` fallback loading, wired AWS `TripContactsTable`/SMS routes/direct SNS SMS in `api-handler.ts`, `dispatcher.ts`, and `infra/transferiq-stack.ts`, added `docs/adr-inbound-sms.md`, verified `npm run build` + `npm test` (38 pass) + `npm run simulate` + zero frontend->backend imports. Commits: f8b9a78, c75d7d1, d0a4ee7.
- 2026-12-19: Added SMS policy-aligned local send path, dev observation endpoint, API integration tests, offline action queue, SNS adapter, leg2 GSI fix. Commits: f19f12c, 61720a5, d984660, 9dacf28, ed7b6bd, 7e55e56, 4faa6fb, 1dcc683, eaba184, f917971, d332746, 0089de6, 42bcb06.
- 2026-12-19: Implemented local MVP vertical slice.
  - Added server gauge model with time-based leg1->interchange->leg2 handoff (`backend/domain/gauge.ts`) + tests.
  - Added local server-driven API (`backend/server/dev-api.ts`) with in-memory store, mock SMS notifier, trip create/pack/sms opt-in/complete endpoints.
  - Refactored frontend to render-only server pack (`frontend/src/App.tsx`, `frontend/src/api/server-client.ts`, `frontend/src/contracts.ts`); removed old frontend business-logic modules.
  - Verified: `npm test` (24 pass), `npm run typecheck` pass, local API smoke (`POST /api/trips` returned server-computed pack).
  - Remaining: real live-feed provider config/end-to-end verify, AWS contacts table + per-user SMS delivery path, expiry scheduler/background cleanup, Playwright e2e (when stable), full inbound SMS design/build.
