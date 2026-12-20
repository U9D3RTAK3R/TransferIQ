# TransferIQ (Fog Mode) — Complete End-to-End Project Workflow

> **Source Reference:** [`01_Fog_Mode_Technical_Concept.pdf`](01_Fog_Mode_Technical_Concept.pdf)
>
> **Related Setup Guide:** [`02_Project_Plan_Setup_and_Prerequisites.md`](02_Project_Plan_Setup_and_Prerequisites.md)

This document describes the complete operational workflow of **TransferIQ (Fog Mode)** across the PWA frontend, AWS serverless backend, offline synchronization layer, and monitoring pipeline.

## Contents

- [1. High-Level System Architecture](#1-high-level-system-architecture)
- [2. Canonical Data & Provenance Model](#2-canonical-data--provenance-model)
- [3. End-to-End Operational Workflows](#3-end-to-end-operational-workflows)
  - [Workflow 1 — Trip Creation & Offline Journey Pack Generation](#workflow-1--trip-creation--offline-journey-pack-generation)
  - [Workflow 2 — Event-Driven Train Status Ingestion](#workflow-2--event-driven-train-status-ingestion)
  - [Workflow 3 — Freshness Check, Arrival Interval & Slack Evaluation](#workflow-3--freshness-check-arrival-interval--slack-evaluation)
  - [Workflow 4 — Step Functions Fallback Search & Resilient Alerting](#workflow-4--step-functions-fallback-search--resilient-alerting)
  - [Workflow 5 — Offline-First Journey Mode & Local Reconciliation](#workflow-5--offline-first-journey-mode--local-reconciliation)
  - [Workflow 6 — Observability, Failure Handling & Simulation Testing](#workflow-6--observability-failure-handling--simulation-testing)

---

## 1. High-Level System Architecture

```mermaid
flowchart TB
    subgraph Client["Web / Mobile PWA (apps/web)"]
        UI["Trip Builder & Risk Panel"]
        IDB["IndexedDB (Offline Trip Pack & Sync Queue)"]
        JM["Optional Journey Mode (Consented Cell/Location)"]
    end

    subgraph Edge["Static & API Edge"]
        CF["CloudFront + S3 (PWA & Versioned Timetables)"]
        APIGW["API Gateway (HTTP API)"]
    end

    subgraph Ingestion["Live Event Ingestion (services/ingestion)"]
        SCHED["EventBridge Scheduler"]
        INGLAM["Ingestion Lambda (Provider Adapters)"]
        EB["Amazon EventBridge Bus"]
        SQS["Amazon SQS + DLQ"]
    end

    subgraph Engine["Connection & Fallback Engine (services/connection-engine)"]
        EVAL["Connection Evaluator Lambda"]
        SFN["AWS Step Functions (Fallback & Alert Workflow)"]
        FBLAM["Fallback Timetable Search Lambda"]
    end

    subgraph Data["Operational Store (DynamoDB)"]
        DDB_OBS["TrainObservations Table"]
        DDB_TRIP["Trips & TripLegs Table"]
        DDB_DEDUP["AlertDeduplication Table"]
    end

    subgraph Notify["Asynchronous Notifications (services/notifications)"]
        NOTIFLAM["Alert Policy & Formatter Lambda"]
        SNS["Amazon SNS Topic"]
        CH["Web Push / Email / Verified SMS"]
    end

    subgraph Obs["Observability"]
        CW["CloudWatch Metrics, Logs & Alarms"]
        XRAY["AWS X-Ray Tracing"]
    end

    CF --> UI
    UI <--> IDB
    JM -. "Explicit consent only\n(never mixed with official feed)" .-> IDB
    UI <--> APIGW
    APIGW <--> DDB_TRIP
    APIGW --> INGLAM

    SCHED --> INGLAM
    INGLAM --> DDB_OBS
    INGLAM --> EB
    EB --> SQS
    SQS --> EVAL

    EVAL <--> DDB_OBS
    EVAL <--> DDB_TRIP
    EVAL --> SFN
    SFN --> FBLAM
    FBLAM <--> CF
    SFN --> NOTIFLAM

    NOTIFLAM <--> DDB_DEDUP
    NOTIFLAM --> SNS
    SNS --> CH

    INGLAM -.-> CW
    EVAL -.-> CW
    NOTIFLAM -.-> CW
    EB -.-> XRAY
```

---

## 2. Canonical Data & Provenance Model

Every piece of railway status data flows through a single canonical contract (`packages/domain`) so UI components, evaluators, and alerts always know **where data came from**, **when it was observed**, and **how trustworthy it is**.

### 2.1 Four Strict Data States

| State | Meaning | Evaluator & UI Behavior |
| :--- | :--- | :--- |
| `live/verified` | Received from an authorized railway feed within the freshness window. | Normal arrival interval margin; badge shows provider + observation age. |
| `delayed/stale` | Last verified observation exceeded the configured freshness threshold (e.g., > 15–20 min old). | Downgraded to stale; arrival uncertainty margin widens automatically; UI displays age warning. |
| `predicted` | Estimated arrival interval derived from latest delay + scheduled segment times (or clearly labelled experimental cell estimate). | Displayed as a time window (`[earliest, latest]`), never a single exact timestamp. |
| `unavailable` | No live feed accessible or active outage. | Switches to **Timetable-Only Mode**; alerts explicitly state they are schedule-based. |

### 2.2 Core Entities (DynamoDB Logical Design)

1. **`TrainObservations` Table**
   - **PK:** `TRAIN#<trainNumber>#DATE#<travelDate>`
   - **SK:** `SOURCE#<providerClass>#TS#<observationTimeIso>`
   - **Fields:** `provider`, `providerClass` (`official_feed | timetable | demo | crowdsourced_experimental`), `observationTime`, `retrievalTime`, `dataState`, `currentStationCode`, `delayMinutes`, `confidenceScore`, `ttl`
   - *Rule:* Shared train observations are stored **separately** from user trips.

2. **`Trips` Table**
   - **PK:** `TRIP#<tripId>`
   - **SK:** `META` or `LEG#<1|2>`
   - **Fields:** `origin`, `interchange`, `destination`, `leg1TrainId`, `leg2TrainId`, `travelDate`, `minTransferMinutes`, `transferTimeSource` (`verified_station_data | user_configurable_estimate`), `alertThresholdMinutes`, `quietHours`, `lastEvaluatedSlack`, `updatedAt`, `deviceSyncVersion`

3. **`AlertDeduplication` Table**
   - **PK:** `TRIP#<tripId>#ALERT#<alertType>`
   - **Fields:** `lastSentAt`, `lastRiskLevel`, `lastSlackMinutes`, `ttl` (auto-expires after journey date + 24h)

---

## 3. End-to-End Operational Workflows

### Workflow 1 — Trip Creation & Offline Journey Pack Generation

1. User enters a two-leg journey in `apps/web`: **Origin**, **Interchange Station**, **Destination**, **Train 1**, **Train 2**, **Travel Date**, and **Minimum Transfer Time** (pre-filled from station metadata if verified, or marked *User-Configurable Estimate*).
2. `POST /trips` (API Gateway → Lambda) validates the legs against versioned static timetable JSON in **S3** and persists the trip in **DynamoDB (`Trips`)**.
3. The API returns a self-contained **Offline Trip Pack** containing:
   - Leg 1 & Leg 2 scheduled stop timetables
   - Interchange station metadata & transfer allowance rule
   - Latest known `TrainObservation` (with provenance & timestamps)
   - Pack version & `generatedAt` timestamp
4. The PWA stores the Trip Pack in **IndexedDB** via Service Worker caching so all trip details remain viewable with zero connectivity.

---

### Workflow 2 — Event-Driven Train Status Ingestion

1. **Trigger:** **EventBridge Scheduler** invokes the **Ingestion Lambda** on a configurable cadence (e.g., every 2–5 minutes for active travel dates) or on-demand via manual/demo replay trigger.
2. **Provider Adapter Boundary:** The Ingestion Lambda invokes the active adapter:
   - `AuthorizedFeedAdapter` (NTES / licensed API when configured)
   - `DemoAdapter` (reads realistic progression & outage fixtures from `data/demo/scenarios/`)
   - `CrowdsourcedAdapter` (optional, strictly tagged `crowdsourced_experimental` and isolated)
3. **Normalization & Persistence:** Raw responses are normalized into `TrainObservation` and written to **DynamoDB (`TrainObservations`)** with `observationTime` and `retrievalTime`.
4. **Event Emission:** Ingestion publishes a `TrainStatusUpdated` event to the **Amazon EventBridge Bus**:

   ```json
   {
     "detail-type": "TrainStatusUpdated",
     "source": "transferiq.ingestion",
     "detail": {
       "trainNumber": "12301",
       "travelDate": "2026-12-18",
       "provider": "demo_ntes_fixture",
       "dataState": "live/verified",
       "delayMinutes": 42,
       "observationTime": "2026-12-18T10:15:00Z",
       "retrievalTime": "2026-12-18T10:15:04Z"
     }
   }
   ```

5. **Decoupling via SQS:** EventBridge routes `TrainStatusUpdated` events for trains with active user trips into an **SQS Queue** (backed by a **Dead-Letter Queue** for failed retries).

---

### Workflow 3 — Freshness Check, Arrival Interval & Slack Evaluation

```mermaid
sequenceDiagram
    participant EB as EventBridge / SQS
    participant Eval as Connection Evaluator Lambda
    participant DDB as DynamoDB (Trips & Observations)
    participant SFN as Step Functions (Fallback & Alert)

    EB->>Eval: Batch of TrainStatusUpdated events
    Eval->>DDB: Fetch active Trips matching Train 1 or Train 2
    Eval->>DDB: Fetch latest official TrainObservations for both legs

    Note over Eval: Step A: Freshness Check
    alt Observation age <= freshness window
        Eval->>Eval: Keep state = live/verified, base uncertainty margin
    else Observation age > freshness window
        Eval->>Eval: Downgrade state = delayed/stale, widen uncertainty margin
    else No live feed exists
        Eval->>Eval: Switch to timetable-only mode (state = unavailable)
    end

    Note over Eval: Step B: Arrival Interval & Transfer Slack
    Eval->>Eval: Predicted Arrival = [schedArr + delay - minMargin, schedArr + delay + maxMargin]
    Eval->>Eval: Slack = Leg2Departure - PredictedArrival(worstCase) - MinTransferTime

    Eval->>DDB: Update Trip risk snapshot & provenance
    alt Slack <= AlertThreshold OR Risk Level Escalated
        Eval->>SFN: StartExecution (ConnectionRiskDetected)
    else Safe Slack
        Eval->>Eval: Record safe status (no alert fired)
    end
```

#### Core Calculations Inside the Evaluator

- **Arrival Interval:**

  $$\text{Arrival}_{\text{earliest}} = \text{Scheduled Arrival} + \text{Observed Delay} - \text{Recovery Margin}$$

  $$\text{Arrival}_{\text{latest}} = \text{Scheduled Arrival} + \text{Observed Delay} + \text{Uncertainty Margin}$$

  *(When data becomes `delayed/stale`, the `Uncertainty Margin` grows proportionally with observation age.)*

- **Conservative Transfer Slack:**

  $$\text{slack}_{\text{conservative}} = \text{Second-Train Departure} - \text{Arrival}_{\text{latest}} - \text{Minimum Transfer Time}$$

- **Risk Classification:**
  - `SAFE`: $\text{slack}_{\text{conservative}} > \text{bufferThreshold}$ (e.g., > 15 min)
  - `AT_RISK`: $0 \le \text{slack}_{\text{conservative}} \le \text{bufferThreshold}$
  - `MISSED_LIKELY`: $\text{slack}_{\text{conservative}} < 0$

---

### Workflow 4 — Step Functions Fallback Search & Resilient Alerting

When `ConnectionRiskDetected` fires, **AWS Step Functions** executes a fault-tolerant multi-step workflow (with built-in `Retry` and `Catch` blocks per AWS Step Functions best practices):

```mermaid
flowchart LR
    Start(["Start: ConnectionRiskDetected"]) --> Choice{"Risk Level?"}
    Choice -- "AT_RISK or MISSED_LIKELY" --> Search["Task: Search Fallback Trains\n(S3/Timetable from Interchange)"]
    Choice -- "TIMETABLE_ONLY_WARNING" --> Policy["Task: Evaluate Alert Policy\n& Deduplication (DynamoDB)"]
    Search --> Enrich["Task: Check Live Status of\nFallback Trains (if available)"]
    Enrich --> Policy
    Policy --> ShouldSend{"Passes Threshold,\nNot Duplicate,\nNot Quiet Hours?"}
    ShouldSend -- "Yes" --> Dispatch["Task: Publish Explainable\nAlert to SNS Topic"]
    ShouldSend -- "No (Suppressed)" --> LogSuppressed["Record Suppression Reason\nin DynamoDB/CloudWatch"]
    Dispatch --> End(["End"])
    LogSuppressed --> End
```

#### Alert Policy & Explainability Rules

1. **Threshold Gate:** Only notify if risk crosses the user's configured threshold (or transitions from `SAFE` → `AT_RISK` → `MISSED_LIKELY`).
2. **Deduplication & Cooldown:** Conditional write in DynamoDB `AlertDeduplication` suppresses duplicate alerts for the same risk tier within a cooldown window (e.g., 20–30 minutes) unless delay worsens significantly (e.g., +15 min).
3. **Quiet-Period Rule:** Respect user-configured quiet hours unless severity escalates to `MISSED_LIKELY` (critical override configurable by user).
4. **Explainable Message Payload (SNS Fan-Out):** Every alert includes **why** it fired, provenance, and fallback options:
   - *Example:* `"Advisory Alert: Train 12301 is delayed +42 min (Source: Demo/NTES at 10:15 IST, state: live/verified). Predicted interchange arrival 14:22–14:37 vs Train 12951 departure 14:45 with 20 min estimated transfer time → conservative slack is -12 min (High Risk). Fallback: Train 12953 departs at 16:10 (timetable-verified; live status unavailable)."`
5. **Advisory Disclaimer:** Alerts explicitly remind the passenger that warnings are advisory and never guarantee a connection.

---

### Workflow 5 — Offline-First Journey Mode & Local Reconciliation

1. **Connectivity Loss (Tunnel / Rural Stretch):**
   - The PWA detects `navigator.onLine === false` or failed API fetch.
   - UI switches cleanly to **Offline Mode**, displaying cached schedules, station metadata, and the **last known live observation** with a prominent `"Last updated X min ago"` timestamp.
   - If the observation age passes the staleness threshold while offline, the PWA locally applies the staleness downgrade banner.
2. **Optional Journey Mode (User-Consented Experimental Feature):**
   - Disabled by default behind an explicit opt-in switch and privacy notice.
   - Only when consented (and if a validated route/tower association dataset is loaded), the client logs local cellular/location context to estimate progress along the cached route.
   - Displayed in a separate **"Experimental Local Estimate"** card—never merged into official railway status.
3. **Connectivity Returns (Conflict-Safe Reconciliation):**
   - Queued user edits (e.g., updated `minTransferMinutes` or alert preferences) are replayed to `PATCH /trips/{id}` with `deviceSyncVersion` / `clientTimestamp`.
   - Server fetches the latest `TrainObservations` and reconciles user preferences **without ever allowing an older cached device observation to overwrite a newer server observation**.
   - Updated Offline Trip Pack is refreshed in IndexedDB.

---

### Workflow 6 — Observability, Failure Handling & Simulation Testing

1. **CloudWatch Metrics & Alarms:**
   - `IngestionSuccessRate` & `ProviderLatencyMs` per adapter
   - `ObservationFreshnessLagSeconds` (triggers warning when feed goes stale globally)
   - `SQS DeadLetterQueue VisibleMessages > 0` (alerts engineering team to malformed payloads or unhandled errors)
   - `AlertSuppressionCount` vs `AlertDispatchedCount`
2. **AWS X-Ray:**
   - Propagates trace headers from Ingestion → EventBridge → SQS → Evaluator Lambda → Step Functions → SNS so any missed or delayed alert can be diagnosed end-to-end.
3. **Replay & Outage Simulation (`data/demo/scenarios/`):**
   - **Scenario A (Cascading Fog Delay):** Leg 1 delay ramps from 10 → 35 → 55 min; verifies slack crosses threshold once, deduplicates repeat polls, escalates on severe jump, and surfaces Step Functions fallback trains.
   - **Scenario B (Feed Outage / Stale Data):** Ingestion stops updating for >20 min; verifies `live/verified` → `delayed/stale` → `unavailable` (timetable-only mode) transitions and widened uncertainty intervals.
   - **Scenario C (Offline Reconciliation):** Client goes offline, edits `minTransferMinutes`, server ingests newer Leg 1 delay; reconnects and verifies server observation is preserved while user transfer preference syncs cleanly.
