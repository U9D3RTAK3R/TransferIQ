# ADR: Inbound SMS Command Interface (Planned / Not Yet Built)

| Field | Value |
| :--- | :--- |
| **Status** | Proposed (P7.1 design only; `POST /api/webhooks/sms/inbound` returns `501`) |
| **Date** | 2026-12-19 |

## Context

Outbound trip-scoped offline SMS alerts are implemented locally (mock sender) and wired in the AWS path (ephemeral `TripContactsTable` + direct SNS SMS publish). Travelers in low-connectivity fog zones may later need to request updates or opt out over SMS without opening the web app.

## Command Grammar (v1 draft)

Case-insensitive, trimmed, whitespace-collapsed:

- `STATUS <tripCode>` — trigger server evaluation and reply with current risk, slack, phase, and top fallback.
- `STOP <tripCode>` — idempotently delete the active contact record and disable SMS alerts for that trip.
- `STOP` (no code) — opt out all active trip contacts matching the verified sender phone (compliance requirement).
- `START <tripCode>` — reserved for future explicit re-opt-in only when backed by a signed one-time token (never unauthenticated).
- Anything else — reply with short help text; rate-limit unknown messages.

## Adapter Interface (provider-agnostic)

```ts
export interface InboundSmsEvent {
  provider: string;            // e.g. 'pinpoint' | 'twilio' | 'mock'
  providerMessageId: string;   // idempotency key
  fromE164: string;            // verified by provider webhook signature
  body: string;
  receivedAtIso: string;
}

export interface InboundSmsResult {
  action: 'STATUS' | 'STOP' | 'START' | 'HELP' | 'REJECTED';
  replyBody?: string;
}
```

## Security & Anti-Spoofing Rules

- **Webhook authentication required:** verify provider HMAC/signature headers before parsing commands.
- **Sender + code binding:** `STATUS <tripCode>` must match both the authenticated `fromE164` and the active `TripContacts` record for that trip. Never leak trip details across mismatched phone numbers.
- **No phone in URLs or logs:** log masked phone (`maskPhoneNumber`) and `tripId` only.
- **Idempotency:** deduplicate by `(provider, providerMessageId)` with a short TTL (e.g., 24h) so webhook retries do not double-reply.
- **Rate limiting:** per-sender cooldown (e.g., max 1 `STATUS` reply per 5 minutes per trip) to prevent SMS cost abuse.

## Data Model Note

- Add optional short `tripCode` (random non-guessable 6–8 char base32 token) on `Trip` when inbound SMS is built.
- Do not reuse sequential or station/train-derived IDs in inbound commands.
- Keep `TripContacts` deletion semantics identical to `DELETE /trips/{tripId}/notifications/sms`.
