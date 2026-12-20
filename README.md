# TransferIQ (Fog Mode)

**Train-connection risk alerts with resilient, offline journey information** — built with a clean, human-readable folder structure, a single root `package.json`, an offline-first React PWA, and an AWS serverless backend.

---

## 1. Prerequisites (Install Before Running)

Make sure you have the following installed on your machine:

- **Node.js `>= 22.14`** (Node `24.x` recommended — required for running `.ts` tests/CDK natively via `--experimental-strip-types`)
  - Verify: `node -v`
- **npm `>= 10`** (comes with Node.js)
  - Verify: `npm -v`
- **Git**
- **AWS CLI v2** *(only needed if you are deploying to AWS; not needed to run locally)*

> **Note about `requirements.txt`:** This is a Node.js + TypeScript project, so all code dependencies live in [`package.json`](package.json) and [`package-lock.json`](package-lock.json) (not `pip`). See [`requirements.txt`](requirements.txt) for a full dependency checklist.

---

## 2. Clone & Run Locally (For Teammates Cloning from GitHub)

```bash
# 1. Clone the repository
git clone https://github.com/U9D3RTAK3R/TransferIQ.git
cd TransferIQ

# 2. Install ALL dependencies (React, Vite, AWS SDK v3, AWS CDK, TypeScript, @types/node)
#    This resolves all @aws-sdk/*, aws-cdk-lib, and `process` imports in your IDE.
npm install

# 3. Verify TypeScript types across backend, infra, tests, and frontend
npm run typecheck

# 4. Run all unit tests (15 tests)
npm test

# 5. Run the end-to-end fog delay & feed outage scenario simulator
npm run simulate

# 6. Start the offline-first React PWA locally (http://localhost:5173)
#    Works immediately out-of-the-box with Demo Simulator + full 8,967-station DataMeet CC0 catalog (no env required).
npm run dev
# (or: npm run dev:web)
```

### Optional: Connect a Live 3rd-Party Train Status API (e.g. `irctc.dev`)
The browser talks **only** to the TransferIQ backend; third-party API keys never go in the frontend.
```bash
cp backend/.env.template backend/.env   # backend secrets only
cp frontend/.env.example frontend/.env  # frontend only needs VITE_API_BASE_URL
```
- **Backend (`backend/.env`):** Fill `TRAIN_FEED_PROVIDER=live`, `LIVE_TRAIN_API_URL`, `LIVE_TRAIN_API_KEY`, `LIVE_TRAIN_AUTH_MODE=x-api-key`, `LIVE_TRAIN_PROVIDER_NAME=irctc_dev`, and `LIVE_TRAIN_DATE_PARAM=date`. `npm run dev:api` and `npm run dev` load this file automatically.
- **Frontend (`frontend/.env`):** Set only `VITE_API_BASE_URL=https://dl510xxa2m.execute-api.ap-southeast-2.amazonaws.com/` (no `VITE_LIVE_*` keys). Vite loads `frontend/.env` automatically.
- **No root `.env` is used.** Do not create one at the repository root.
- **Production AWS backend:** Export `backend/.env` before `npm run cdk:deploy` so the Lambda functions receive the live feed configuration.

---

## 3. Build & AWS Deployment Commands

```bash
# Bundle all 5 AWS Lambda functions (into dist/lambda/) + build the PWA (into dist/frontend/)
npm run build

# Synthesize the AWS CloudFormation template (into dist/cdk.out/) — no AWS account needed
npm run cdk:synth

# Deploy to your AWS account (first run `aws configure` and `npx cdk bootstrap` once)
npm run cdk:deploy
```

### Optional: Rebuild Static Indian Railways Shards
If you update the raw CC0 files in `data/static/datameet-railways/`:
```bash
npm run catalog:build
```

---

## 4. IDE Troubleshooting (VS Code / Cursor)

- **Red lines under `@aws-sdk/*`, `aws-cdk-lib`, or `process`:** Run `npm install` in the project root first, then reload the TypeScript server (`Ctrl+Shift+P` → `TypeScript: Restart TS Server`).
- **Warning inside `tsconfig.json` (`allowImportingTsExtensions` or schema):** Make sure your editor is using the workspace TypeScript `5.8.x` (`Ctrl+Shift+P` → `TypeScript: Select TypeScript Version` → `Use Workspace Version`).

---

## 5. Clean Project Structure

```text
TransferIQ/
├── package.json            # Single root package.json for all scripts & dependencies
├── package-lock.json       # Locked dependency tree for teammates
├── requirements.txt        # Human-readable prerequisites & dependency checklist
├── tsconfig.json           # TypeScript config for backend, infra & tests (includes Node types)
├── frontend/               # React + TypeScript offline-first PWA (Vite)
│   ├── public/             # Service worker, manifest, and sharded DataMeet timetables
│   └── src/
├── backend/                # Serverless domain & Lambda handlers
│   ├── domain/             # Canonical models, data states, arrival interval & slack math
│   ├── ingestion/          # Provider adapters (demo, authorized NTES, consent-gated)
│   ├── connection-engine/  # SQS evaluator, fallback search, static loader & HTTP API
│   └── notifications/      # Alert policy, quiet hours, deduplication & SNS dispatcher
├── infra/                  # AWS CDK stack (DynamoDB, EventBridge, SQS, Lambda, Step Functions, SNS, API Gateway, S3/CloudFront)
├── data/
│   ├── demo/               # Seeded corridor fixtures & fog/outage replay scenarios
│   └── static/             # DataMeet CC0 Indian Railways dataset + normalized shards
├── tests/                  # Unit tests (tests/unit/) & scenario simulation (tests/simulation/)
├── scripts/                # Static dataset normalizer script
└── docs/                   # Concept PDF, setup guide, workflow, and git cheat sheet
```

## 6. Documentation
- [01_Fog_Mode_Technical_Concept.pdf](docs/01_Fog_Mode_Technical_Concept.pdf) — Technical concept note & constraints
- [02_Project_Plan_Setup_and_Prerequisites.md](docs/02_Project_Plan_Setup_and_Prerequisites.md) — AWS setup responsibilities and external data prerequisites
- [03_Complete_Project_Workflow.md](docs/03_Complete_Project_Workflow.md) — End-to-end event-driven & offline-first workflow
- [04_Why_Fog_and_Outage_Steps.md](docs/04_Why_Fog_and_Outage_Steps.md) — Exact formulas, heuristic estimates, and 7-step scenario math
- [git-actions.md](docs/git-actions.md) — Git commands & team collaboration cheat sheet
