# Running the web e2e suite (Playwright) against the live stack

The specs in `apps/web/e2e/*.spec.ts` do **not** start anything themselves.
`apps/web/playwright.config.ts` assumes the whole stack is already up:

| Piece | Where | Port (this machine) | Port (CI / defaults) |
|---|---|---|---|
| Postgres (compose) | WSL Docker | **5434** | 5432 |
| PowerSync (compose) | WSL Docker | **8081** | 8080 |
| API (`@prisms/server`) | host, Node | 3001 | 3001 |
| Web (`vite preview`) | host, Node | 5173 | 5173 |

Ports 5434/8081 come from the gitignored repo-root `.env`
(`PRISMS_POSTGRES_PORT`, `PRISMS_POWERSYNC_PORT`). The compose `api` container is
only a `/health` stub parked on 3002 — the real API always runs on the host.

The commands below are PowerShell, run from the repo root
(`C:\dev\Prisms_alpha\prisms`).

---

## Quick path: use the launcher

`scripts/prisms-stack.ps1` (desktop shortcut `Prisms.lnk`) brings up WSL →
postgres → migrations → PowerSync → host API → web preview on :5173 with all the
overrides below already applied. If it shows everything green, skip to
[step 6](#6-run-the-specs).

Caveat: :5173 then serves the **launcher's last build** of whatever branch its
checkout is on — not your working tree. To test your own changes, either let the
launcher rebuild, or follow the manual steps.

---

## Manual path

### 1. Boot postgres and keep WSL awake

```powershell
wsl docker compose up -d postgres
```

WSL idles out and stops the containers after a while. Keep it alive for the
session in a separate terminal (leave it running):

```powershell
wsl sleep 10800
```

Wait until **Windows** can reach the port — `docker compose ps` reports
`healthy` before WSL's localhost forwarding is ready:

```powershell
while (-not (Test-NetConnection 127.0.0.1 -Port 5434 -InformationLevel Quiet)) { Start-Sleep 2 }
```

If `wsl -e true` itself hangs or fails with `HCS_E_CONNECTION_TIMEOUT` (common
after sleep/resume), run `wsl --shutdown`, wait, and start again.

### 2. Apply migrations, then start PowerSync

Order matters: PowerSync snapshots the schema at boot, so it must start **after**
the tables exist, or sync delivers nothing and every spec times out.

```powershell
pnpm --filter @prisms/db db:migrate
```

```powershell
wsl docker compose up -d powersync
```

If PowerSync was already running and the migration added tables, restart it:

```powershell
wsl docker compose restart powersync
```

### 3. Start the API on :3001 (dev JWT overrides)

The local `.env` holds **prod-ish** PowerSync JWT values that the host server
would otherwise load; tokens signed with them are rejected by the dev PowerSync.
Shell variables win over `.env`, so set the dev values in the terminal that runs
the server (keep this terminal open):

```powershell
$env:POWERSYNC_JWT_SECRET = 'prisms-dev-secret-change-me-32by'
$env:POWERSYNC_JWT_KID = 'powersync-dev'
$env:POWERSYNC_JWT_AUDIENCE = 'powersync-dev'
$env:PS_JWT_K_B64URL = 'cHJpc21zLWRldi1zZWNyZXQtY2hhbmdlLW1lLTMyYnk'
$env:PORT = '3001'
$env:BETTER_AUTH_URL = 'http://localhost:5173'
$env:BETTER_AUTH_TRUSTED_ORIGINS = 'http://localhost:5173'
$env:PRISMS_JOBS_ENABLED = 'true'
pnpm --filter @prisms/server start
```

Why each one matters:

- `PS_JWT_K_B64URL` must equal base64url(`POWERSYNC_JWT_SECRET`) or the server
  exits at boot.
- `PRISMS_JOBS_ENABLED=true` — the s20 automation backstop and auto clock-out
  specs need the job runner.

On these secrets the server knows it is being developed on (`apps/server/src/local-dev.ts`):
programs on this computer sign up as often as they like, changes have a much higher
ceiling, a page on any local port is trusted, and the API answers this computer only. To
try a limit out, set it: `AUTH_RATE_LIMIT=10` is then for everyone.

### 4. Build and serve the web app on :5173

The client defaults to PowerSync on :8080; this machine uses :8081, and Vite
inlines the URL at build time. In a new terminal:

```powershell
$env:VITE_POWERSYNC_URL = 'http://localhost:8081'
pnpm --filter @prisms/web build
pnpm --filter @prisms/web preview
```

Any build will do. Specs that read the local database ask for it themselves
(`exposeDb`, `e2e/util/db.ts`).

**Two branches side by side.** Give the second one ports of its own and leave the first
alone: `PORT=3101` for its API, `PRISMS_API_URL=http://localhost:3101` and
`vite preview --port 5273` for its pages, and `PRISMS_E2E_URL=http://localhost:5273` for
Playwright. Nothing else has to be told: any local port is a trusted origin.

### 5. Check the stack is healthy

```powershell
(Invoke-WebRequest http://localhost:3001/health).StatusCode            # 200
(Invoke-WebRequest http://localhost:5173/api/auth/get-session).StatusCode  # 200
```

A **502** through :5173 means the host API on :3001 is not running (Vite proxies
`/api` and `/sync` to it). `/api/health` returning 404 is normal.

Install Chromium for Playwright once per machine / Playwright upgrade:

```powershell
pnpm --filter @prisms/web exec playwright install chromium
```

### 6. Run the specs

Specs that seed server-side rows straight into postgres (`m9`, `m10`, `s17`,
`break`, `habit-review`) read `PRISMS_DB_TEST_URL`. Their fallback is already
`localhost:5434/prisms`, which matches this machine, so it is optional here:

```powershell
$env:PRISMS_DB_TEST_URL = 'postgresql://prisms:prisms_dev_password@localhost:5434/prisms'
```

The dev DB password is hardcoded in `docker-compose.yml` — never build this URL
from `.env`'s `POSTGRES_PASSWORD` (that one is prod-only).

Whole suite — run it **serially**, like CI. Parallel workers share one stack and
sync-down latency blows the visibility timeouts:

```powershell
pnpm --filter @prisms/web e2e -- --workers=1
```

One spec, or a few:

```powershell
pnpm --filter @prisms/web e2e -- e2e/agenda-list.spec.ts --workers=1
```

By test title:

```powershell
pnpm --filter @prisms/web e2e -- -g "clock in" --workers=1
```

Headed / step-through debugging:

```powershell
pnpm --filter @prisms/web e2e -- e2e/myday.spec.ts --workers=1 --headed
pnpm --filter @prisms/web e2e -- e2e/myday.spec.ts --workers=1 --debug
```

If `pnpm …` prints nothing and exits 0 (happens from some shells here), call
Playwright directly from `apps/web`:

```powershell
cd apps/web
node node_modules/@playwright/test/cli.js test e2e/myday.spec.ts --workers=1
```

### 7. Read failures

Traces are kept on failure under `apps/web/test-results/`. Open one with:

```powershell
pnpm --filter @prisms/web exec playwright show-trace test-results/<test-folder>/trace.zip
```

For a CI failure, download the `playwright-traces` artifact with
`gh run download <runId> -n playwright-traces -D <dir>` (not `gh api … > file`,
which corrupts the zip in PowerShell).

---

## Opt-in specs (skipped unless enabled)

| Spec | Enable with | Purpose |
|---|---|---|
| `shots.spec.ts` | `$env:SHOT_CAPTURE = '1'` | Regenerate README screenshots |
| `clocked-timeline.spec.ts` | `$env:CLOCKED_SHOTS = '<dir>'` | Extra screenshots |
| `dashboard-logged-time.spec.ts` | `$env:LOGGED_SHOTS = '<dir>'` | Extra screenshots |
| `capture-clock-in.spec.ts` | `$env:SHOT_DIR = '<dir>'` | Where its screenshot goes |

---

## Known traps

- **Wrong branch under test.** :5173 serves whatever was last built. Rebuild
  (step 4) after switching branches or editing code. If several sessions share
  this checkout, check `git branch --show-current` before trusting a result.
- **Clock window 00:00–04:00 New York.** A fresh account's day resets at 04:00
  and the browser is pinned to `America/New_York`, so day-based specs can go red
  in that window without any code change.
- **Windows clock skew.** If Windows' clock is far off, every PowerSync JWT is
  "expired" and rows never sync. Fix the clock (or start the API with
  `$env:POWERSYNC_JWT_TTL_SECONDS = '14400'`).
- **Flake vs regression.** A spec that fails in ~2 s instead of its usual run
  time, then passes on rerun, is usually a sync race. Rerun the failed specs
  together with `--workers=1` before concluding anything.
- **Built-in browser pane can't run the app** (workers never load there). Use
  Playwright for anything that needs the live app.

## Tear down

Stop the API and preview terminals with `Ctrl+C`, stop the `wsl sleep`, then:

```powershell
wsl docker compose stop
```

`wsl docker compose down -v` also deletes the dev database volume — only do that
if you want a fresh DB (then re-run migrations before PowerSync).
