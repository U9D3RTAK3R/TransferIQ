# TransferIQ (Fog Mode) — Project Plan, Folder Structure, AWS Responsibilities & Required References

> **Source Reference:** [`01_Fog_Mode_Technical_Concept.pdf`](01_Fog_Mode_Technical_Concept.pdf)
>
> **Scope:** Implementation approach, proposed repository structure, AWS services & user-side AWS setup, and external data/references you need to provide.

> **Note:** This planning document describes the proposed monorepo layout (`apps/web`, `packages/domain`, `services/*`). The current implementation lives in `frontend/`, `backend/`, `infra/`, `data/`, `tests/`, and `scripts/` — see the root [`README.md`](../README.md) for the actual layout.

## Contents

- [1. How We Will Approach the Problem](#1-how-we-will-approach-the-problem)
- [2. Proposed Project Folder Structure](#2-proposed-project-folder-structure)
- [3. AWS Services Selection](#3-aws-services-selection)
- [4. What Needs to Be Done in AWS by You](#4-what-needs-to-be-done-in-aws-by-you)
- [5. Sources & References You Need to Provide](#5-sources--references-you-need-to-provide)
- [6. Recommended Next Step](#6-recommended-next-step)

---

## 1. How We Will Approach the Problem

Fog Mode addresses a time-dependent rail transfer problem: helping a passenger taking a two-leg journey detect when a delayed first train threatens their connection at an interchange, estimate realistic transfer slack, receive explainable alerts, and view fallback trains—even across low-connectivity stretches.

Our engineering approach follows the core constraints in the technical concept note:

1. **Strict Evidence Separation & Data Provenance**
   - Every observation in the system is normalized into a canonical `TrainObservation` model with explicit `provider`, `observationTime`, `retrievalTime`, and one of four states: `live/verified`, `delayed/stale`, `predicted`, or `unavailable`.
   - Published timetables, official running status, and predicted arrival intervals are never conflated.
   - Cell-tower or crowdsourced estimates (if enabled) are stored and displayed separately from official railway feeds and never presented as official train positions.

2. **Conservative, Interval-Based Connection Risk Evaluation**
   - Transfer slack is computed as:

     $$\text{slack} = \text{second-train departure} - \text{first-train predicted arrival} - \text{minimum transfer time}$$

   - Arrival predictions produce a time **interval** (earliest–latest expected arrival with uncertainty margin) rather than a falsely precise timestamp.
   - Stale observations automatically widen the uncertainty margin or fall back to **timetable-only mode** with explicit UI disclosure.
   - Minimum transfer time is station-specific when verified data exists, and otherwise clearly marked as a **user-configurable estimate**.

3. **Adapter-First Ingestion (No Scraping)**
   - Live data ingestion sits behind a strict provider-adapter interface (`NTES / Authorized API Adapter`, `Timetable Adapter`, `Demo / Seeded Fixture Adapter`, and optional `Crowdsourced Adapter`).
   - We will **not** scrape public websites. Until an authorized API key or data-sharing agreement is supplied, the system runs end-to-end using a clearly labelled `demo` adapter backed by realistic seeded fixtures and simulated delay/outage scenarios.

4. **Event-Driven Serverless AWS Architecture + Offline-First PWA**
   - Backend processing uses an event-driven AWS pipeline (**EventBridge → SQS → Lambda → DynamoDB → Step Functions → SNS**).
   - The frontend (`apps/web`) is a local-first React + TypeScript Progressive Web App (PWA) that caches an **Offline Trip Pack** (timetables, station metadata, trip legs, last known observation) in IndexedDB and safely reconciles queued user updates without overwriting newer server observations.

---

## 2. Proposed Project Folder Structure

Aligned with Section 8 of the technical concept note, we will organize the TransferIQ repository as a modular monorepo:

```text
TransferIQ/
├── docs/
│   ├── 01_Fog_Mode_Technical_Concept.pdf       # Original concept specification
│   ├── 02_Project_Plan_Setup_and_Prerequisites.md
│   └── 03_Complete_Project_Workflow.md
│
├── apps/
│   └── web/                                    # React + TypeScript PWA (Vite)
│       ├── public/                             # Service worker, manifest, icons
│       └── src/
│           ├── components/                     # Two-leg trip builder, Risk panel, Fallback list
│           ├── offline/                        # IndexedDB Journey Pack cache & sync queue
│           ├── journey-mode/                   # Opt-in location/cell-context sampler (experimental)
│           └── api/                            # Typed API Gateway client
│
├── packages/
│   └── domain/                                 # Shared TypeScript/Python schemas & validators
│       ├── models/                             # TrainObservation, Trip, TripLeg, SlackResult, Alert
│       ├── constants/                          # DataState enums, freshness thresholds
│       └── slack/                              # Pure slack & uncertainty interval calculation logic
│
├── services/
│   ├── ingestion/                              # Provider adapters & normalization Lambdas
│   │   ├── adapters/
│   │   │   ├── authorized_feed_adapter.*       # Plug-in point for NTES / licensed API
│   │   │   ├── timetable_adapter.*             # Static schedule & station metadata loader
│   │   │   ├── demo_adapter.*                  # Seeded/historical & outage simulation adapter
│   │   │   └── crowdsourced_adapter.*          # Optional isolated cell/user observation handler
│   │   └── handlers/                           # Scheduled pollers & webhook/API ingestion handlers
│   │
│   ├── connection-engine/                      # Risk evaluation & Step Functions fallback search
│   │   ├── evaluator/                          # Consumes TrainObservation events -> computes slack
│   │   ├── freshness/                          # Staleness downgrade & timetable-only fallback logic
│   │   └── fallback-search/                    # Step Functions tasks to find later interchange trains
│   │
│   └── notifications/                          # Alert policy, deduplication & delivery
│       ├── policy/                             # Threshold check, quiet-hours, explainability text
│       ├── deduplication/                      # DynamoDB conditional-write / cooldown guard
│       └── dispatcher/                         # SNS / SES / Web Push formatting & publishing
│
├── infra/
│   └── cdk/                                    # AWS CDK (Infrastructure as Code)
│       ├── bin/                                # CDK app entrypoint
│       └── lib/
│           ├── data-stack.ts                   # DynamoDB tables + S3 static data bucket
│           ├── ingestion-stack.ts              # EventBridge Bus/Scheduler, SQS + DLQ, Ingestion Lambdas
│           ├── engine-stack.ts                 # Connection evaluator Lambda, Step Functions state machine
│           ├── notification-stack.ts           # SNS Topics, Notification Lambda, SES/Push config
│           ├── api-edge-stack.ts               # API Gateway, CloudFront distribution
│           └── observability-stack.ts          # CloudWatch dashboards, Alarms, X-Ray tracing
│
├── data/
│   └── demo/                                   # Seeded & simulated test fixtures (clearly labelled)
│       ├── timetables/                         # Sample Indian Railways corridor schedules
│       ├── stations/                           # Interchange metadata & configurable transfer times
│       └── scenarios/                          # Delay ramp-up, feed outage, missed-connection replays
│
└── tests/
    ├── unit/                                   # Domain slack math, freshness policy, deduplication
    ├── integration/                            # Local AWS emulation (LocalStack / Moto / SAM)
    └── simulation/                             # End-to-end historical journey & outage replay tests
```

---

## 3. AWS Services Selection

### Core Services Requested

| AWS Service | Role in TransferIQ |
| :--- | :--- |
| **Amazon EventBridge** | Central event bus (`TrainStatusUpdated`, `ConnectionRiskEvaluated`, `AlertTriggered`) + EventBridge Scheduler for periodic feed polling and staleness checks. |
| **AWS Lambda** | Serverless compute for API endpoints, provider adapter ingestion, connection slack evaluator, Step Functions tasks, and notification dispatcher. |
| **Amazon DynamoDB** | Low-latency NoSQL store for canonical `TrainObservations` (with TTL), `Trips` & `TripLegs`, `AlertDeduplication` state, and `OfflineSyncWatermarks`. |
| **Amazon SNS** | Asynchronous fan-out for risk alerts (SMS, Email, Mobile Push via platform endpoints, or webhook/Web Push dispatcher Lambda subscription). |

### Recommended Additional AWS Services (Aligned with Concept PDF)

| AWS Service | Why We Add It |
| :--- | :--- |
| **Amazon API Gateway (HTTP API)** | Exposes REST/JSON endpoints for the PWA (`POST /trips`, `GET /trips/{id}/pack`, `POST /observations/sync`). |
| **Amazon SQS (+ Dead-Letter Queues)** | Buffers bursts of train status events between EventBridge and the Connection Evaluator Lambda; ensures failed events are captured in a DLQ instead of silently dropped. |
| **AWS Step Functions** | Orchestrates the multi-step **Fallback Service Search** workflow (query static timetable → check live status if available → rank later interchange options → attach provenance → trigger alert). |
| **Amazon S3 + CloudFront** | Hosts versioned static timetable/station JSON packs (cacheable by the PWA for offline mode) and serves the React PWA frontend over HTTPS. |
| **CloudWatch + AWS X-Ray** | Tracks data freshness lag, provider adapter errors, Lambda latency, DLQ depth, and end-to-end trace IDs from ingestion to alert delivery. |
| **Secrets Manager / SSM Parameter Store** | Securely stores third-party railway API keys and Web Push VAPID private keys without hardcoding them in code or CDK. |
| **AWS CDK** | Defines all AWS resources reproducibly as code so you can deploy or tear down the entire hackathon stack with a single command. |

---

## 4. What Needs to Be Done in AWS by You

Because I do not have direct access to your AWS console, billing account, or IAM credentials, the following actions must be performed by your team in AWS.

### A. Account, IAM & CLI Environment Setup

1. **AWS Account & Region Selection:** Choose a primary deployment region (e.g., `ap-south-1` Mumbai for lowest latency to Indian rail users and Indian API endpoints).
2. **IAM User / SSO Role:** Create an IAM developer role or CLI profile (`aws configure` / `aws sso login`) with permissions to deploy CloudFormation/CDK stacks (Lambda, DynamoDB, EventBridge, SQS, Step Functions, SNS, S3, CloudFront, API Gateway, IAM, CloudWatch).
3. **AWS CDK Bootstrap:** Run `cdk bootstrap aws://<ACCOUNT_ID>/ap-south-1` once in your terminal before the first deployment.
4. **Billing / Budget Alert:** Set a monthly AWS Budget alarm (e.g., `$5–$20`) in the AWS Billing console to protect hackathon credits.

### B. Secrets & External Credentials Configuration

5. **Populate Secrets Manager / SSM:** After CDK creates the secret placeholders, paste your actual API credentials (if obtained) and Web Push VAPID keys into AWS Secrets Manager / SSM Parameter Store.

### C. Notification Channel Verification (SNS / SES)

6. **SNS Topic Subscriptions & Testing:** Confirm email/SMS test subscriptions in the SNS console (AWS requires clicking the confirmation link for email).
7. **SNS SMS Sandbox / Origination Identity (if using SMS):**
   - By default, new AWS accounts start in the **SNS SMS Sandbox**. You must register and verify your test phone numbers in the SNS Console (or request production SMS access / Indian DLT Sender ID registration if targeting general Indian mobile numbers).
   - **Hackathon tip:** For a demo without DLT hurdles, use **Web Push (PWA) + Email (SNS/SES)** as primary channels and verified-number SMS for demo devices only.
8. **SES Sandbox (if adding rich HTML emails via SES):** Verify sender and recipient email addresses in Amazon SES.

### D. Deployment & Monitoring Verification

9. **Run CDK Deploy & Smoke Test:** Execute `cdk deploy --all` from `infra/cdk` and verify API Gateway URLs and CloudFront domain.
10. **Review CloudWatch Dashboard & Alarms:** Confirm the ingestion heartbeat, DLQ alarm, and X-Ray service map show healthy traces after seeding demo data.

---

## 5. Sources & References You Need to Provide

Per the technical concept note's strict rules against unauthorized scraping and unverified claims, **I cannot obtain restricted API keys, proprietary datasets, or legal data agreements on my own**. Please provide or confirm the following:

| # | Missing Source / Reference | Why I Cannot Obtain It Myself | What You Should Provide (or Fallback Decision) |
| :-: | :--- | :--- | :--- |
| **1** | **Authorized Live Train Status Feed (NTES or Permitted Provider)** | Indian Railways NTES (`enquiry.indianrail.gov.in/ntes/`) and RTIS do not expose an unrestricted public API. Scraping public portals is prohibited by the design spec. | Provide either: **(a)** an authorized NTES / IRCTC / commercial railway API key & documentation (base URL, auth headers, rate limits, response JSON schema), **or (b)** confirm we should build against a **clearly labelled Demo / Seeded Adapter** for the hackathon prototype. |
| **2** | **Static Timetable & Station Reference Dataset** | Official machine-readable Indian Railways GTFS / timetable dumps and platform metadata are not included in this repository. | Provide a licensed/open CSV or JSON dataset of target trains, route stops, scheduled arrival/departure times, and station codes (or specify 2–3 key corridors/routes you want us to curate into `data/demo/`). |
| **3** | **Station Minimum Transfer Time / Layout Data** | Official platform-to-platform walking distances, foot-overbridge/accessibility times, and boarding cutoff policies vary by station and are not publicly standardized in a single API. | Provide any verified station transfer rules/data you have for your target interchange stations, **or** confirm we should mark them as **user-configurable estimates** with sensible defaults (e.g., 15–25 min). |
| **4** | **Validation Dataset for Offline Cell-Tower Estimation *(Optional)*** | The PDF states cell-tower estimation (like *Where's My Train*) must **only** be implemented if a route/tower association validation dataset exists, and proprietary algorithms are not public. | Provide a collected route-to-cell-tower (`MCC/MNC/LAC/CID` + station/km markers) dataset if you plan to include the experimental Journey Mode, **or** confirm we should keep Journey Mode as an opt-in mock/scaffolded UI toggle. |
| **5** | **Historical Delay & Outage Test Cases** | Real multi-day delay logs for specific trains help validate prediction uncertainty intervals and alert thresholds. | Share any historical delay logs or specific demo journeys (Origin → Interchange → Destination, Train #1 & Train #2) you want featured in the hackathon demo. |
| **6** | **Notification Channel Targets & Branding** | Push/Email/SMS endpoints require your team's accounts and keys. | Confirm preferred hackathon alert channels (Web Push / Email / verified test SMS) and provide VAPID keys or test email/phone targets when deploying to AWS. |

---

## 6. Recommended Next Step

Once you review this plan and confirm:

1. Which **target train corridor(s)** we should model first,
2. Whether you have an **authorized live API** or want to start with the **Demo/Seeded Adapter + pluggable NTES boundary**, and
3. Your preferred **implementation language** for the Lambda services (**TypeScript/Node.js** matching `apps/web` & `infra/cdk`, or **Python** for data/engine Lambdas),

I can immediately scaffold the repository folders, canonical `packages/domain` models, AWS CDK stacks, and a working demo replay pipeline.
