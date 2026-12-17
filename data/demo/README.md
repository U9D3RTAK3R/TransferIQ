# Demo & Seeded Fixtures (`data/demo`)

> **Disclaimer:** All train schedules, delays, and station transfer times in this folder are **seeded hackathon fixtures** (`providerClass: "demo"`). They are clearly labelled and do **not** represent live Indian Railways NTES or RTIS feeds.

- `stations/stations.json`: Station codes, names, and minimum transfer times (clearly marked when `user_configurable_estimate` vs demo-verified).
- `timetables/corridors.json`: Versioned static schedules for two multi-leg corridors (including later fallback trains from each interchange).
- `scenarios/fog-delay-and-outages.json`: Replay timelines for normal operations, cascading fog delay, feed outage / staleness downgrade, and offline reconciliation.
