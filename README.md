# TransferIQ (Fog Mode)

**Train-connection risk alerts with resilient, offline journey information** — built as an event-driven AWS serverless application and offline-first React + TypeScript PWA.

## Documentation
- [01_Fog_Mode_Technical_Concept.pdf](file:///home/rudraneel-mayur/Desktop/TransferIQ/docs/01_Fog_Mode_Technical_Concept.pdf) — Technical concept note & constraints
- [02_Project_Plan_Setup_and_Prerequisites.md](file:///home/rudraneel-mayur/Desktop/TransferIQ/docs/02_Project_Plan_Setup_and_Prerequisites.md) — Folder layout, AWS setup responsibilities, and external data prerequisites
- [03_Complete_Project_Workflow.md](file:///home/rudraneel-mayur/Desktop/TransferIQ/docs/03_Complete_Project_Workflow.md) — End-to-end event-driven & offline-first workflow
- [git-actions.md](file:///home/rudraneel-mayur/Desktop/TransferIQ/docs/git-actions.md) — Git commands & team collaboration cheat sheet

## Workspace Layout
- `packages/domain` — Canonical models (`TrainObservation`, `Trip`, `ConnectionEvaluation`), four strict data states (`live/verified`, `delayed/stale`, `predicted`, `unavailable`), arrival interval & conservative slack logic.
- `services/ingestion` — Provider adapter boundary (`DemoFeedAdapter`, `AuthorizedFeedAdapter`, consent-gated `CrowdsourcedAdapter`) + EventBridge & DynamoDB Lambda handler.
- `services/connection-engine` — SQS connection evaluator, Step Functions fallback timetable search, and HTTP API Gateway handlers.
- `services/notifications` — Alert policy, quiet-hours, DynamoDB deduplication, and Amazon SNS dispatcher.
- `infra/cdk` — AWS CDK v2 stack (DynamoDB, EventBridge, SQS + DLQ, Lambda, Step Functions, SNS, API Gateway, S3 + CloudFront, CloudWatch + X-Ray).
- `apps/web` — Offline-first React + TypeScript PWA with IndexedDB Offline Trip Packs, Scenario Replay Simulator, and opt-in experimental Journey Mode.
- `data/demo` — Clearly labelled seeded timetables, station metadata, and fog/outage replay scenarios.

## Quickstart

```bash
# 1. Install dependencies
npm install

# 2. Run unit tests & end-to-end scenario simulations
npm test
npm run simulate

# 3. Build all workspaces (packages, backend Lambdas, PWA)
npm run build

# 4. Run the offline-first PWA locally
npm run dev:web

# 5. Synthesize AWS CloudFormation template via CDK
npm run cdk:synth
```
