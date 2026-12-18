# MolDock backend deployment requirements

**Do not deploy the existing backend as a production multi-user service.** This file is
separate from the Vercel frontend deployment guide. The current backend must not be presented
as operational docking infrastructure.

## Current blockers

1. Inputs and selected outputs now use the private `docking-files` Supabase Storage bucket.
   Authenticated downloads check ownership and fetch from Storage; failed uploads surface errors.
2. API instances no longer launch an in-process worker. The prepared Cloud Run Job runs
   `python -m backend.worker --once`; PostgreSQL RPCs claim work atomically with worker-bound
   expiring leases, heartbeats renew leases, and expired (including legacy NULL-lease) jobs are
   requeued. Apply migration
   `202612180002_durable_worker_leases.sql` before starting workers.
3. A worker killed mid-docking reruns the attempt from the beginning after lease expiration.
   Pipeline execution is not checkpointed; scratch space remains local and ephemeral.
4. Phase 1 adds a pinned Linux x86_64 AutoDock Vina 1.2.7 binary to the Docker image and
    verifies its checksum/version at build time. Linux Docker build and runtime verification
   must still be run on a machine with Docker before this blocker is considered cleared. Local
   Windows verification found Vina 1.2.5 and completed a real docking run; that does not verify
   Linux Vina 1.2.7.
5. Live Supabase, Cloud Run concurrency, operational limits, cleanup/retention, and monitoring
   remain unverified.
6. BLAST can fall back to a built-in demo sequence database when real local BLAST+ databases
   are absent in the legacy local UI. The backend API now refuses the request with HTTP 503
   instead of using demo hits. The local Windows host has real BLAST+ 2.17.0+ and SWISSPROT
   protein data; no nucleotide database was found. The Docker image does not provision BLAST+.

## Required work before exposing an API URL

- Apply the MOLDOCK migrations in order (`202612170001`, `202612180001`, then corrected
  `202612180002`) manually, after pausing legacy worker instances. The lease migration is not
  automatically applied by this repository.
- Run integration tests against the existing MolDock Supabase project and verify its already
  applied schema grants service-role access to required columns. Do not use SQLite in production.
- Provide a compatible Linux AutoDock Vina binary/package and verify its version and execution
  inside the final container image. Run real docking fixtures end to end.
- Apply the worker lease migration and verify live Storage, concurrent claims, lease renewal,
  expiry/recovery, and owner isolation.
- Define Cloud Run worker scaling, memory/CPU/time limits, retry/poison-job handling,
  cleanup/retention, backups, and operational monitoring.
- Configure real BLAST+ programs/databases or clearly disable/label demo fallback.
- Test CORS using only the exact Vercel production and approved MolDock preview origins.
- Run API tests for bearer-token validation, owner isolation, upload limits, job lifecycle,
  response schemas, result retrieval, and private downloads.

## Backend environment variables

Set these only in the independent backend hosting environment. Never put backend secrets in
Vercel frontend environment settings.

| Variable | Requirement |
| --- | --- |
| `SUPABASE_URL` | URL for the new MolDock Supabase project |
| `SUPABASE_SERVICE_ROLE_KEY` | Secret backend-only key; rotate immediately if exposed |
| `REQUIRE_AUTH` | `true` in production |
| `AUTH_OPTIONAL` | `false` in production |
| `ALLOWED_ORIGINS` | Exact comma-separated MolDock Vercel origin(s), no wildcard |
| `SUPABASE_STORAGE_BUCKET` | Private bucket configured by the MolDock migration, normally `docking-files` |
| `JOB_STORE` | `supabase` in production; SQLite is for local development only |
| `BACKEND_DATA_DIR` | Persistent location only if retained for non-authoritative local state |
| `PIPELINE_RUNS_DIR` | Persistent or replaced with durable artifact storage |
| `MAX_UPLOAD_BYTES` | Set to an operationally safe per-file limit |
| `WORKER_POLL_SECONDS` | Poll interval for continuous worker mode; not used by the one-shot Cloud Run Job |
| `MOLDOCKER_BLASTDB` | Optional directory of real BLAST+ databases; not currently populated by the Docker image |

`deploy/cloudrun-api.yaml` and `deploy/cloudrun-worker-job.yaml` are un-applied templates using
placeholders and Secret Manager references. The API uses Cloud Run's injected `PORT`; the worker
Job processes at most one queued job and exits. Automatic processing needs a separately configured
trigger (for example, Cloud Scheduler invoking the Job). Cloud Scheduler and active Cloud Run
tasks can incur charges; do not create them without approval. Until a trigger is configured,
queued jobs remain durable but require a manual Job execution.

The current SQL migration creates user-scoped RLS policies and a private storage bucket, but
the API's service-role writes bypass RLS. Enforce ownership in the API and test every access
path before production use.

Only after the blockers are resolved, configure Vercel's `NEXT_PUBLIC_API_URL` to the backend's
public HTTPS base URL and redeploy the frontend. Until then the public frontend can be shown as
   a UI preview, but docking, BLAST, MSA, history, and results are not live services.

## Phase 2: authoritative Supabase job state

The backend now uses only the existing MOLDOCK tables: `profiles`, `docking_jobs`,
`docking_results`, `uploaded_files`, and `user_activity`. When Supabase credentials are present,
`JOB_STORE` defaults to `supabase`; set it explicitly to `supabase` on the production host. Startup
performs a read probe against `docking_jobs` and fails rather than silently switching to SQLite if
the selected Supabase store is unavailable. Without Supabase configured, local development keeps
the SQLite adapter. Never set `JOB_STORE=sqlite` in production.

Job reads and updates include the authenticated user's ID. The service-role key remains backend
only; no frontend setting should contain it. New jobs, status transitions, results, and uploaded
file metadata are persisted to PostgreSQL. Activity writes remain best-effort audit entries.
The API does not execute jobs. Separate workers claim work through database leases; expired
leases requeue abandoned jobs without changing another live worker's job state.

Run the mocked PostgREST persistence, lease, Storage boundary, and API tests:

```sh
python -m pytest tests/test_supabase_database.py tests/test_supabase_storage.py tests/test_backend_api.py tests/test_backend_serve.py -q
```

These tests do not contact Supabase. Before production use, run staging integration tests against
the existing MOLDOCK project using backend-only secrets; verify permissions, foreign keys,
Storage paths, concurrent claims, and lease expiry/recovery. Queued input bytes and selected
outputs use durable Storage keys; worker scratch remains ephemeral and failed attempts restart.
The backend API refuses BLAST with HTTP 503 if a real BLAST+ executable/database is unavailable;
it does not substitute the built-in demo database.

## Phase 1: Linux Vina container verification

The backend image downloads the official AutoDock Vina 1.2.7 Linux x86_64 release executable,
verifies its pinned SHA-256, and checks the reported version during the image build. The image
sets `VINA_PATH=/usr/local/bin/vina`. On Windows local development, discovery still checks
`bin/vina.exe` and common Windows install locations; `VINA_PATH` can override discovery on either
platform.

Run from the repository root (Docker Desktop must be running):

```powershell
docker build --pull --no-cache -t moldock-backend:vina-phase1 .
docker run --rm --entrypoint vina moldock-backend:vina-phase1 --version
docker run --rm --entrypoint python moldock-backend:vina-phase1 -c "from pipeline.deps import detect; e=detect(); assert e.vina_ok and 'v1.2.7' in e.vina_version; print(e.vina_version)"
```

Expected Vina output includes `AutoDock Vina v1.2.7`. The build itself validates the release
checksum and exact version; the runtime commands validate the executable inside the built Linux
image.

Equivalent commands on Linux or macOS:

```sh
docker build --pull --no-cache -t moldock-backend:vina-phase1 .
docker run --rm --entrypoint vina moldock-backend:vina-phase1 --version
docker run --rm --entrypoint python moldock-backend:vina-phase1 -c "from pipeline.deps import detect; e=detect(); assert e.vina_ok and 'v1.2.7' in e.vina_version; print(e.vina_version)"
```

The API listens on the `PORT` environment variable (defaults to 8080), which matches Cloud Run's
container port. The worker Job does not expose an HTTP port.
