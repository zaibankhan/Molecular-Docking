# MOLDOCK Vercel deployment

This branch prepares a single Vercel project using Vercel Services for the Next.js frontend and FastAPI API, plus a Vercel Daemon for the durable docking worker.

## Routing

- `/` and all non-API paths route to the Next.js service in `frontend/`.
- `/api/*` routes to the FastAPI container built from the repository root with `Dockerfile.backend`.
- The worker container is built from the repository root with `Dockerfile.worker` and consumes durable jobs from the dedicated MOLDOCK Supabase project.
- The frontend defaults to same-origin `/api` calls. `NEXT_PUBLIC_API_URL` is only needed if the API is intentionally hosted on a separate origin.

## Vercel project settings

The Vercel project must point to this repository and use the repository root (`.`) as its Root Directory. Do not leave Root Directory set to `frontend`: the root `vercel.json` declares the frontend and backend services together. The frontend service itself has `root: frontend/`.

Do not connect this project to the Course Website repository or its Supabase project.

## Environment variables

Set these in the MOLDOCK Vercel project. Use the Production environment first; add Preview values only when preview deployment testing is intended.

Frontend (public):
- `NEXT_PUBLIC_SUPABASE_URL`: `https://onybjtbpxevncwdqjxsa.supabase.co`
- `NEXT_PUBLIC_SUPABASE_ANON_KEY`: the publishable/anon key for the dedicated MOLDOCK Supabase project.
- `NEXT_PUBLIC_API_URL`: leave unset for same-origin Vercel Services routing.

Backend service and worker (server-only):
- `APP_ENV=production`
- `SUPABASE_URL=https://onybjtbpxevncwdqjxsa.supabase.co`
- `SUPABASE_SERVICE_ROLE_KEY`: the secret service-role key for the dedicated MOLDOCK Supabase project. Never expose it to the browser or commit it.
- `JOB_STORE=supabase`
- `SUPABASE_STORAGE_BUCKET=docking-files`
- `REQUIRE_AUTH=true`
- `AUTH_OPTIONAL=false`
- `ALLOWED_ORIGINS=https://molecular-docking.vercel.app` (replace/add the exact production custom domain if the project uses one; do not use a wildcard)
- `MAX_UPLOAD_BYTES=104857600`
- `LOG_LEVEL=INFO`

Do not set the service-role key under any `NEXT_PUBLIC_*` variable.

## Worker

The worker is a Vercel Daemon configured in `vercel.json`. It claims jobs from Supabase, downloads private inputs, runs the docking pipeline with Linux AutoDock Vina 1.2.7, and writes results back to private Supabase Storage. The worker handles SIGTERM by stopping new claims and allowing the current job to finish, subject to the configured 120-second shutdown grace period.

Vercel Daemons are a public beta. They run only for Production deployments, use provisioned memory while idle, and have plan quotas. Check the current Daemon quota/cost before enabling a production instance. A 2 GiB instance consumes provisioned-memory quota continuously.

## Verification before production

1. Change the Vercel project's Root Directory to `.`.
2. Set the environment variables above in the MOLDOCK Vercel project only.
3. Deploy this branch to Preview first.
4. Confirm the frontend loads and `GET /api/health` returns `status: ok`.
5. Confirm Vercel builds and starts the worker daemon in Production only after reviewing its quota and instance settings.
6. Submit a small test docking job with test inputs. Verify job transitions `queued -> running -> completed`, then verify result metadata and artifact downloads in the dedicated MOLDOCK Supabase project.
7. Test authentication and cross-user access isolation, plus BLAST and MSA. The current backend returns HTTP 503 for real BLAST+ database searches when the BLAST+ executable or a matching local database is not installed; local FASTA-upload search remains a separate supported mode.

## Safety

- This configuration is on `moldock-vercel-connect`, not `main`.
- No Vercel deployment has been triggered by this change.
- No production secrets are stored in this repository.
- No Course Website project or Supabase credentials are used.
