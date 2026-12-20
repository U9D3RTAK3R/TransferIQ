# Dev Handoff (TransferIQ / Fog Mode)

Short context so a developer or agent can pick up quickly. See also [`transferiq-roadmap.md`](transferiq-roadmap.md).

## Contents

- [Current State](#current-state-local-mvp-working)
- [Key Decisions](#key-decisions--why)
- [Important Files](#important-files)
- [Known Gaps / Next Steps](#known-gaps--next-steps)
- [Commands](#commands)
- [Notes](#notes)

## Current State (Local MVP, Working)

- **Server-driven UI:** frontend renders server pack DTOs only (no business logic/imports from `backend/*`). Main UI: `frontend/src/App.tsx`.
- **Local API server:** `backend/server/dev-api.ts` (`npm run dev:api`, port 8787). Vite proxies `/api` (`frontend/vite.config.ts`).
- **Core flow works locally:** create trip (selection-based) → server builds trip + evaluation + fallbacks + gauge pack → UI renders. SMS opt-in/out + end-trip work.
- **Tests passing:** `npm test` (38 pass, includes unit + API integration flows), `npm run build` (typecheck + lambda bundles + frontend), `npm run simulate` pass.

## Key Decisions / Why

- **Server-driven over client-eval:** user required no UI business logic. Frontend caches last server pack for offline display (no recompute). This keeps one source of truth and fits “server sends SMS when offline notifications enabled”.
- **Shared domain stays on server for now:** domain/evaluator/gauge logic lives in `backend/domain/*` and is used by server; frontend gets DTOs (`frontend/src/contracts.ts`).
- **Leg1 → Leg2 tracking bug (fixed):** root cause was frontend `route-gauge` placing marker only from live “current” stop match; when no confirmed current marker it fell to start/unconfirmed. Fix: server `backend/domain/gauge.ts` uses live-confirmed marker first, then **time-based fallback** (now vs leg1 arrival / interchange / leg2 departure / leg2 arrival) and marks stale leg1-current after leg2 start. Also returns `phase` label.
- **SMS model:** phone stored only in server contact record for active trip (masked in responses, never in trip/pack). “Remember number” is local-device only. On trip end server deletes trip + contact + dedup (idempotent); UI keeps local cached copy. Auto-expiry timestamp is computed (`30%` of journey, min 120m, max 720m) and lazy-cleaned on access.
- **SMS trigger:** only when trip SMS opt-in enabled and server alert decision triggers. Mock SMS sender (`backend/server/notifier.ts`) used in local dev; real SNS adapter later. No “network choppy” trigger.

## Important Files

| File | Responsibility |
| :--- | :--- |
| `backend/domain/gauge.ts` | Server gauge/phase model (time-based handoff fix). |
| `backend/server/service.ts` | Trip creation, pack build, live refresh hook, expiry cleanup, SMS opt-in/delete/complete. |
| `backend/server/dev-api.ts` | Local HTTP routes. |
| `backend/server/alerts.ts` + `notifier.ts` | SMS decision/dedup + mock sender. |
| `frontend/src/api/server-client.ts` | Only API client used by UI. |
| `docs/transferiq-roadmap.md` | Roadmap/checklist (update as you go). |

## Known Gaps / Next Steps

- **Live status:** server attempts provider fetch on `refresh=1` when `LIVE_TRAIN_API_URL` / `AUTHORIZED_FEED_*` is configured; otherwise stays timetable-only. Needs real provider config + better refresh policy/caching/throttling.
- **Alert policy:** simplified in server alerts (should align fully with `backend/notifications/policy.ts` semantics / quiet-hours escalation rules).
- **Expiry cleanup:** auto-expiry is lazy (on access); add scheduled/background cleanup for AWS path.
- **Testing:** no Playwright e2e yet; API integration test exists (`tests/integration/api-sms-flow.test.ts`). Add Playwright when UI stabilizes.
- **AWS path:** wired in code/CDK (`TripContactsTable`, SMS opt-in/out/complete routes, direct SNS SMS publish, leg-2 GSI + fixed evaluator bug, `STATIC_CATALOG_DIR` fallback task), but not deployed/tested against live AWS.
- **Inbound SMS:** [`adr-inbound-sms.md`](adr-inbound-sms.md) defines planned inbound SMS grammar/security/adapter interface; webhook remains `501`.
- **Remaining ops/testing:** live-feed provider config + throttling, scheduled background expiry sweep, India DLT/sender-ID checklist, `cdk synth` / live AWS deploy verification, Playwright e2e when UI stabilizes.
- **Frontend offline mutation queue:** implemented for SMS opt-in/out and end-trip (localStorage). Needs better UX/conflict handling + retry telemetry.

## Commands

```bash
npm run dev:api    # local backend API
npm run dev        # frontend (proxies /api)
npm test           # unit + integration tests
npm run typecheck  # TS checks
```

## Notes

- Local dev server supports `nowIso` query param for deterministic tests.
- Dev-only endpoints: `/api/debug/sms-outbox`, `/api/dev/observations` (simulate live feed).
- SMS adapters: mock by default; optional `SMS_PROVIDER=sns` uses SNS per-user phone publish (needs AWS creds/config).
