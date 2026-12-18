# MOLDOCK Render backend deployment

The backend is configured as two Render services from the repository root: `moldock-api`
serves FastAPI, and `moldock-worker` runs the durable database-lease worker. Both use the
same Linux Docker image. Job state and uploaded/result artifacts are authoritative in the
independent MOLDOCK Supabase project; worker scratch data is disposable and is not shared.

## Repository-side checks completed

- Production startup rejects SQLite, missing Supabase configuration, optional authentication,
  and wildcard/non-HTTPS CORS origins.
- Authenticated API operations use Supabase Auth bearer-token validation and owner-scoped job
  and file queries. The service-role key is backend-only.
- Inputs are persisted to the private Supabase Storage bucket. Worker claims are gated until
  input metadata is persisted; incomplete submissions are failed by lease recovery after
  15 minutes.
- Result files are written to private Storage; result metadata/status are persisted to Postgres.
- Docker installs the pinned Linux x86_64 AutoDock Vina binary, verifies its SHA-256 and version,
  and has a health check. Its production image still requires a real build/run check.
- `render.yaml` defines the API and long-running worker; auto-deploy is disabled so deployment
  remains an explicit Render action.

## Separate Supabase project setup

Create a **new Supabase project dedicated to MOLDOCK**. Do not link this repository to the
course-website Supabase project. Review these migrations in order before applying them:

1. `supabase/migrations/202612170001_init_molecular_docking.sql`
2. `supabase/migrations/202612180001_harden_moldock_schema.sql`
3. `supabase/migrations/202612180002_durable_worker_leases.sql`
4. `supabase/migrations/202612180003_gate_worker_on_durable_inputs.sql`

After reviewing the SQL and confirming the Supabase CLI is linked to the **new MOLDOCK project**:

```powershell
supabase login
supabase link --project-ref <MOLDOCK_SUPABASE_PROJECT_REF>
supabase db push --dry-run
```

Review that the pending migrations are exactly the four files above. Then, only after approval:

```powershell
supabase db push
```

Verify the schema and policies in the Supabase SQL editor by running
`supabase/verify_moldock_deployment.sql`. Do not run the migration command against another
project, and do not paste credentials into source control or chat.

## Render environment

Create both services from `render.yaml` in the MOLDOCK repository. For **each** service, configure:

| Variable | Value |
| --- | --- |
| `APP_ENV` | `production` |
| `JOB_STORE` | `supabase` |
| `REQUIRE_AUTH` | `true` |
| `AUTH_OPTIONAL` | `false` |
| `SUPABASE_URL` | Project URL of the new MOLDOCK Supabase project |
| `SUPABASE_SERVICE_ROLE_KEY` | Secret service-role key for that project; Render secret only |
| `SUPABASE_STORAGE_BUCKET` | `docking-files` |
| `ALLOWED_ORIGINS` | Exact HTTPS origin(s) of the MOLDOCK Vercel frontend, comma-separated |

The known MOLDOCK frontend origin is `https://molecular-docking.vercel.app`. Include any custom
frontend domain only if it is actually configured for MOLDOCK. Never use `*`. Do not set backend
secrets in Vercel. Keep Render's auto-deploy disabled until the production checks below are ready.

The API health check is `/api/health`; API docs are `/docs` and OpenAPI is `/openapi.json`.
Render's API service URL is assigned by Render and is intentionally not guessed here. Do not
connect the frontend until the URL has been copied from the actual deployed MOLDOCK API service.

## Vercel frontend connection (manual, after API verification)

In the existing **MOLDOCK** Vercel project only, set:

- `NEXT_PUBLIC_API_URL` to the verified Render API HTTPS base URL, without a path suffix.
- `NEXT_PUBLIC_SUPABASE_URL` to the new, independent MOLDOCK Supabase project URL.
- `NEXT_PUBLIC_SUPABASE_ANON_KEY` to that project's public anon/publishable key.

Do not modify or reuse the course-website Vercel project or its Supabase credentials. Redeploy the
MOLDOCK frontend after changing these public environment values.

## Required release verification

Do not call deployment complete until checks pass against the actual Render and Supabase services:

1. `GET /api/health` returns HTTP 200 and reports Vina and Supabase ready.
2. `GET /docs` and `/openapi.json` load.
3. No bearer token is rejected; a valid MOLDOCK Supabase user token is accepted.
4. The independent Supabase schema verification query passes.
5. Upload receptor/ligand; verify private Storage objects and owner-scoped metadata.
6. Submit a docking job; verify the independent worker claims and completes it.
7. Fetch status, results, and artifacts as the owner; verify another user's token gets 404.
8. Verify frontend-to-API preflight/CORS and authenticated request from the deployed MOLDOCK origin.
9. Run a real docking fixture and inspect its output, not only the job state.

Mocked/unit tests are not substitutes for the live account, database, Storage, worker, Linux Docker,
or browser integration checks. The repository does not have access to Render/Supabase accounts or
the production credentials; those steps require the project owner.
