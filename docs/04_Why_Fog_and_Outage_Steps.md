# TransferIQ (Fog Mode) — Why 4 Fog Steps and 3 Outage Steps Are Used (Formulas & Logic)

> **Concept Spec:** [01_Fog_Mode_Technical_Concept.pdf](file:///home/rudraneel-mayur/Desktop/TransferIQ/docs/01_Fog_Mode_Technical_Concept.pdf) · **Scenario Fixtures:** [fog-delay-and-outages.json](file:///home/rudraneel-mayur/Desktop/TransferIQ/data/demo/scenarios/fog-delay-and-outages.json)  
> **Domain Math:** [evaluator.ts](file:///home/rudraneel-mayur/Desktop/TransferIQ/backend/domain/evaluator.ts) · **Constants:** [time.ts](file:///home/rudraneel-mayur/Desktop/TransferIQ/backend/domain/time.ts) · **Alert Policy:** [policy.ts](file:///home/rudraneel-mayur/Desktop/TransferIQ/backend/notifications/policy.ts) · **Simulation Runner:** [run-scenarios.ts](file:///home/rudraneel-mayur/Desktop/TransferIQ/tests/simulation/run-scenarios.ts)

The **Scenario Replay Simulator** inside the Demo Simulator drawer uses **7 steps** (4 Fog Steps + 3 Outage Steps) as the **minimum set of state transitions** required to prove every slack calculation, arrival-uncertainty widening, freshness downgrade, timetable-only fallback, and alert-deduplication rule defined in [01_Fog_Mode_Technical_Concept.pdf](file:///home/rudraneel-mayur/Desktop/TransferIQ/docs/01_Fog_Mode_Technical_Concept.pdf) without waiting hours in real time or triggering an actual railway outage.

TransferIQ does **not** use a black-box ML model or historical Indian Railways delay probabilities (since no verified historical delay dataset is assumed). Instead, every number is produced by **deterministic formulas** combined with **explicit, configurable engineering estimates**.

---

## 1. The Exact Formulas & Estimates Behind Every Step

All calculations live in [evaluator.ts](file:///home/rudraneel-mayur/Desktop/TransferIQ/backend/domain/evaluator.ts#L65-L192), [time.ts](file:///home/rudraneel-mayur/Desktop/TransferIQ/backend/domain/time.ts#L1-L4), and [policy.ts](file:///home/rudraneel-mayur/Desktop/TransferIQ/backend/notifications/policy.ts#L46-L136).

### A. Freshness Tier Classification (`assessObservationFreshness`)
Let $\text{age} = \max(0, \text{now} - \text{observationTime})$ in minutes:

| Condition | Effective `dataState` | Confidence Rule | Effect on Arrival Estimate |
| :--- | :--- | :--- | :--- |
| Feed missing (`null`) or $\text{age} > 45\text{m}$ (`DEFAULT_STALE_MAX_MINUTES`) | `unavailable` (**Timetable-Only Mode**) | Fixed `0.20` | Ignores expired/missing live delay (`delay = 0`), switches to scheduled arrival + `20m` fallback uncertainty. |
| $15\text{m} < \text{age} \le 45\text{m}$ (`DEFAULT_FRESHNESS_WINDOW_MINUTES = 15`) | `delayed/stale` | $\max(0.35,\; \text{round}(\text{score} \times 0.65, 2))$ | Keeps last reported delay, adds an age-based **staleness penalty** to latest arrival. |
| $\text{age} \le 15\text{m}$ (official/verified provider) | `live/verified` | Unchanged | Uses live delay with base arrival interval only (`stalenessPenalty = 0`). |
| `providerClass === 'crowdsourced_experimental'` | `predicted` | Unchanged | Kept separate from official verified feeds. |

### B. Arrival Interval & Staleness Penalty (`estimateArrivalInterval`)
Rather than showing one falsely precise minute during winter fog, TransferIQ computes an arrival window $[\text{earliest},\; \text{expected},\; \text{latest}]$ for Leg 1:

- **When `effectiveState !== 'unavailable'`:**
  $$\text{expected} = \text{scheduledArrival} + \text{leg1Delay}$$
  $$\text{earliest} = \text{expected} - \text{BASE\_RECOVERY\_MARGIN\_MINUTES} \quad (\text{where recovery} = 3\text{m})$$
  $$\text{stalenessPenalty} = \begin{cases} \min(25,\; \max(5,\; \text{round}(\text{age} \times 0.5))) & \text{if } \text{effectiveState} = \text{delayed/stale} \\ 0 & \text{otherwise} \end{cases}$$
  $$\text{uncertaintyMargin} = \text{BASE\_UNCERTAINTY\_MARGIN\_MINUTES} + \text{stalenessPenalty} \quad (\text{where base} = 8\text{m})$$
  $$\text{latest} = \text{expected} + \text{uncertaintyMargin}$$
- **When `effectiveState === 'unavailable'` (Timetable-Only Mode):**
  $$\text{earliest} = \text{expected} = \text{scheduledArrival}, \qquad \text{uncertaintyMargin} = 20\text{m}, \qquad \text{latest} = \text{scheduledArrival} + 20\text{m}$$

### C. Transfer Slack & Risk Level (`evaluateConnection`)
Leg 2 uses `scheduledDeparture + leg2Delay` **only** if Leg 2 is `live/verified` with `leg2Delay > 0`; otherwise it stays conservative and uses `scheduledDeparture`.

$$\text{requiredAllowance} = \text{minTransferMinutes} + \text{boardingCutoffMinutes}$$
$$\text{optimisticSlack} = (\text{leg2EffectiveDeparture} - \text{earliestLeg1Arrival}) - \text{requiredAllowance}$$
$$\text{conservativeSlack} = (\text{leg2EffectiveDeparture} - \text{latestLeg1Arrival}) - \text{requiredAllowance}$$

Risk classification always uses **`conservativeSlack`** (worst-case arrival within the uncertainty band):

- **If `timetableOnlyMode` (`leg1 === 'unavailable'`):**
  - `AT_RISK` if $\text{conservativeSlack} \le \text{alertThresholdMinutes}$, else `TIMETABLE_ONLY`.
- **Otherwise:**
  - `MISSED_LIKELY` if $\text{conservativeSlack} < 0$
  - `AT_RISK` if $0 \le \text{conservativeSlack} \le \text{alertThresholdMinutes}$
  - `SAFE` if $\text{conservativeSlack} > \text{alertThresholdMinutes}$

### D. Alert Policy & Deduplication (`evaluateAlertPolicy`)
Even when risk changes, an alert notification only fires if all gates pass:
1. **SAFE Gate:** Never notify when `riskLevel === 'SAFE'`.
2. **Quiet Hours Gate:** Suppress during configured local IST quiet hours unless `allowCriticalOverride` is enabled and `riskLevel === 'MISSED_LIKELY'`.
3. **Cooldown & Escalation Gate** (defaults: `cooldownMinutes = 25`, `escalationSlackDropMinutes = 15`):
   - **Suppress duplicate** if $\text{elapsedSinceLastAlert} < 25\text{m}$ **AND** severity rank (`SAFE=0 < TIMETABLE_ONLY=1 < AT_RISK=2 < MISSED_LIKELY=3`) did not increase **AND** $\text{lastSlack} - \text{currentSlack} < 15\text{m}$.
   - **Escalate (`RISK_ESCALATED`)** and bypass cooldown if severity rank increased **OR** slack dropped by $\ge 15\text{m}$.

### E. Configurable Engineering Estimates vs. Exact Spec Rules

| Parameter | Value Used | Formula vs. Estimate | Source & Rationale |
| :--- | :--- | :--- | :--- |
| Slack formula (`dep - arr - transfer`) | Exact subtraction | **Spec Formula** | Defined directly in [01_Fog_Mode_Technical_Concept.pdf](file:///home/rudraneel-mayur/Desktop/TransferIQ/docs/01_Fog_Mode_Technical_Concept.pdf). |
| `BASE_UNCERTAINTY_MARGIN_MINUTES` | `8m` | **Baseline Estimate** | [time.ts](file:///home/rudraneel-mayur/Desktop/TransferIQ/backend/domain/time.ts#L4); transparent starting buffer in place of historical delay variance. |
| `BASE_RECOVERY_MARGIN_MINUTES` | `3m` | **Baseline Estimate** | [time.ts](file:///home/rudraneel-mayur/Desktop/TransferIQ/backend/domain/time.ts#L3); accounts for minor timetable padding recovery before interchange. |
| `stalenessPenalty` (`round(age * 0.5)` clamped `[5, 25]`) | `5m–25m` | **Heuristic Estimate** | [evaluator.ts](file:///home/rudraneel-mayur/Desktop/TransferIQ/backend/domain/evaluator.ts#L123-L126); widens uncertainty linearly as observations go stale so stale feeds become more conservative, not falsely safe. |
| `fallbackMargin` (`unavailable`) | `20m` | **Baseline Estimate** | [evaluator.ts](file:///home/rudraneel-mayur/Desktop/TransferIQ/backend/domain/evaluator.ts#L114); conservative schedule cushion during upstream feed loss. |
| `DEFAULT_FRESHNESS_WINDOW_MINUTES` / `STALE_MAX` | `15m` / `45m` | **Policy Threshold** | [time.ts](file:///home/rudraneel-mayur/Desktop/TransferIQ/backend/domain/time.ts#L1-L2); separates `live/verified`, `delayed/stale`, and `unavailable` states. |
| `minTransferMinutes` & `boardingCutoffMinutes` | `20m` (`CNB`) / `22m` (`MAS`) + `5m` | **User-Configurable Estimate** | [stations.json](file:///home/rudraneel-mayur/Desktop/TransferIQ/data/demo/stations/stations.json#L17-L84); explicitly tagged `user_configurable_estimate` because verified platform-walk data is absent. |
| `alertThresholdMinutes` / `cooldown` / `escalationDrop` | `15m` / `25m` / `15m` | **Policy Threshold** | [fog-delay-and-outages.json](file:///home/rudraneel-mayur/Desktop/TransferIQ/data/demo/scenarios/fog-delay-and-outages.json) & [policy.ts](file:///home/rudraneel-mayur/Desktop/TransferIQ/backend/notifications/policy.ts#L54-L55); prevents alert fatigue while catching acute fog collapses. |

---

## 2. Why 4 Fog Steps? (`fog-delay-escalation`)

**Fixture Setup:** `NDLS → CNB → LKO` · Leg 1 `12004` scheduled arrival at `CNB`: **`11:20` IST** · Leg 2 `12420` scheduled departure from `CNB`: **`12:10` IST** (`50m` timetable gap)  
**Allowance:** `minTransferMinutes (20m) + boardingCutoffMinutes (5m)` = **`25m` required** · **Alert Threshold:** **`15m`** · **Base Uncertainty:** `+8m` (`age <= 15m` in all 4 steps, so `live/verified`)

| Step | Input Delay & Age | Arrival Window & Slack Math | Result & Alert Decision | Why This Step Exists |
| :--- | :--- | :--- | :--- | :--- |
| **Fog Step 1** | `+0m` delay, `2m` old | `expected`: `11:20`<br>`latest`: `11:20 + 8m = 11:28`<br>`slack = (12:10 - 11:28) - 25 = 42 - 25 = +17m` | **`SAFE`** (`+17m`)<br>Alert: **Suppressed** | Proves the **healthy baseline**: `17m > 15m` threshold stays `SAFE` and does not fire noise. |
| **Fog Step 2** | `+15m` delay, `3m` old | `expected`: `11:35`<br>`latest`: `11:35 + 8m = 11:43`<br>`slack = (12:10 - 11:43) - 25 = 27 - 25 = +2m` | **`AT_RISK`** (`+2m`)<br>Alert: **`RISK_THRESHOLD_CROSSED`** | Proves **threshold detection**: `+15m` fog delay crosses `<= 15m`, switching risk to `AT_RISK` and firing the first alert. |
| **Fog Step 3** | `+16m` delay, `4m` old | `expected`: `11:36`<br>`latest`: `11:36 + 8m = 11:44`<br>`slack = (12:10 - 11:44) - 25 = 26 - 25 = +1m` | **`AT_RISK`** (`+1m`)<br>Alert: **Suppressed (Cooldown)** | Proves **duplicate suppression**: slack dropped only `1m` (`2m -> 1m`, below the `15m` escalation drop) at the same `AT_RISK` severity inside the `25m` cooldown. |
| **Fog Step 4** | `+48m` delay, `2m` old | `expected`: `12:08`<br>`latest`: `12:08 + 8m = 12:16`<br>`slack = (12:10 - 12:16) - 25 = -6 - 25 = -31m` | **`MISSED_LIKELY`** (`-31m`)<br>Alert: **`RISK_ESCALATED`** | Proves **cooldown override & fallback search**: negative slack triggers `MISSED_LIKELY`, severity jumps (`2 -> 3`) and slack drops `33m >= 15m`, bypassing cooldown and surfacing fallback `12180` (`13:05` IST). |

> **Why not fewer than 4?** Removing Step 1 hides the `SAFE → AT_RISK` crossing; removing Step 3 leaves cooldown deduplication unproven; removing Step 4 leaves severity escalation and fallback train discovery unproven.

---

## 3. Why 3 Outage Steps? (`feed-outage-stale`)

**Fixture Setup:** `SBC → MAS → BZA` · Leg 1 `12608` scheduled arrival at `MAS`: **`12:15` IST** · Leg 2 `12712` scheduled departure from `MAS`: **`13:05` IST** (`50m` timetable gap)  
**Allowance:** `minTransferMinutes (22m) + boardingCutoffMinutes (5m)` = **`27m` required** · **Alert Threshold:** **`15m`** · **Freshness Limits:** `15m` live / `45m` max stale

| Step | Input State & Age | Uncertainty & Slack Math | Result & Provenance Decision | Why This Step Exists |
| :--- | :--- | :--- | :--- | :--- |
| **Outage Step 1** | `+18m` delay, `4m` old, `feedAvailable: true` | `4m <= 15m` -> `stalenessPenalty = 0`<br>`uncertainty = 8m`<br>`latest`: `12:15 + 18 + 8 = 12:41`<br>`slack = (13:05 - 12:41) - 27 = 24 - 27 = -3m` | **`live/verified`** · `MISSED_LIKELY` (`-3m`)<br>Alert: **`RISK_THRESHOLD_CROSSED`** | Establishes the **fresh live baseline** inside the `15m` window and records the initial `MISSED_LIKELY` alert (`-3m`). |
| **Outage Step 2** | `+18m` delay, `28m` old, `feedAvailable: true` | `28m > 15m` (and `<= 45m`) -> **`delayed/stale`**<br>`stalenessPenalty = round(28 * 0.5) = 14m`<br>`uncertainty = 8 + 14 = 22m`<br>`latest`: `12:15 + 18 + 22 = 12:55`<br>`slack = (13:05 - 12:55) - 27 = 10 - 27 = -17m` | **`delayed/stale`** · `MISSED_LIKELY` (`-17m`)<br>Alert: **Suppressed** (`14m < 15m` escalation drop inside `25m` cooldown) | Proves **staleness penalty**: even with the exact same `+18m` delay, aging past `15m` widens uncertainty from `+8m` to `+22m` (cutting slack by `14m`) and drops confidence via `max(0.35, score * 0.65)`. |
| **Outage Step 3** | `feedAvailable: false` (`null` observation) | Upstream unavailable -> **`unavailable`**<br>Live delay ignored; `fallbackMargin = 20m`<br>`latest`: `12:15 + 20 = 12:35`<br>`slack = (13:05 - 12:35) - 27 = 30 - 27 = +3m` | **`unavailable`** (**Timetable-Only Mode**) · `AT_RISK` (`+3m <= 15m` threshold) | Proves **graceful outage fallback**: with no live feed, the evaluator falls back to scheduled arrival + `20m` cushion (`+3m` slack), never disguising schedule data as live status. |

> **Why not fewer than 3?** Step 1 tests fresh tracking (`live/verified`), Step 2 tests partial feed degradation (`delayed/stale` + `14m` staleness penalty), and Step 3 tests total feed loss (`unavailable` + `Timetable-Only Mode`)—covering all non-experimental evidence states in [evaluator.ts](file:///home/rudraneel-mayur/Desktop/TransferIQ/backend/domain/evaluator.ts#L68-L101).

---

## 4. How They Are Used in Both Testing & Demo

1. **Automated CLI Regression (`npm run simulate`):** [run-scenarios.ts](file:///home/rudraneel-mayur/Desktop/TransferIQ/tests/simulation/run-scenarios.ts) replays all 7 steps sequentially at a fixed evaluation clock (`10:30` IST) to assert exact slack values, freshness state downgrades, cooldown suppression, escalation overrides, and fallback train availability (`12180` for Kanpur, `12842` for Chennai).
2. **Interactive UI Demo (`Demo simulator` drawer):** Lets users step through winter-fog delays and upstream outages on demand without waiting `28+` minutes for timestamps to expire or connecting a live railway feed.
