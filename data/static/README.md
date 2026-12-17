# Static Indian Railways Dataset (`data/static`)

- **`datameet-railways/`**: Unmodified CC0 open-data files downloaded from [datameet/railways](https://github.com/datameet/railways):
  - `stations.json` (1.8 MB)
  - `trains.json` (15 MB)
  - `schedules.json` (79 MB)
  - `README.md`
- **`normalized/`** (also copied to `frontend/public/data/` for PWA & S3/CloudFront serving):
  - Built via `node scripts/build-static-catalog.mjs`
  - **8,967** stations, **5,208** trains, **417,080** schedule stops across **55** 2-digit schedule shards.
  - Station `transferTimeSource` remains `user_configurable_estimate` because DataMeet does not include station platform transfer times.
  - Note: DataMeet is a historical community snapshot (~2016) under CC0; always verify critical journeys against official NTES/IRCTC schedules.
