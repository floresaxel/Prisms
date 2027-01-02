# Self-hosting Prisms

Prisms is fully self-hostable with no vendor lock-in (R5): vanilla PostgreSQL is
the source of truth, PowerSync is the sync service, the API is a small Hono
server, and the web app is a static bundle. One `docker compose` command brings
up the whole stack.

## Stack (`docker-compose.prod.yml`)

| Service | Image / build | Role |
|---|---|---|
| `postgres` | `postgres:19` | Source of truth (logical replication on) |
| `powersync` | `journeyapps/powersync-service` | Sync Streams (edition-3, `packages/db/sync-streams.yaml`): `bootstrap`/`active` tiers auto-sync live rows, `history` (Tier 2, soft-deleted tombstones) + `journal_month` (day-notes, by month) lazily; every stream JWT-scoped by `user_id` — a subscription parameter (journal's `month`) may only NARROW within the user's own rows, never widen |
| `migrate` | `apps/server/Dockerfile` | Runs once per `up`, as the database's superuser: applies the migrations and makes the two roles the services below connect as |
| `api` | `apps/server/Dockerfile` | Hono + Better Auth + command dispatcher + pg-boss jobs; connects as `prisms_app` (rows, no tables) |
| `web` | `apps/web/Dockerfile` → nginx | Static SPA; reverse-proxies `/api`, `/sync` → api and `/powersync` → powersync (single-origin) |

The desktop app (Tauri) and mobile app (Expo) are **clients** of this same
stack — they are not part of the server deployment.

## Deploy (clean host)

Prerequisites: Docker + Docker Compose v2.

```sh
cp .env.example .env
# edit .env — see "Secrets" below
docker compose -f docker-compose.prod.yml up -d --build
```

The web app is then served on `http://127.0.0.1:${WEB_PORT:-8088}`. The `migrate`
service applies forward-only migrations before the others start, so a fresh database
is initialized automatically.

> **Terminate TLS in front.** The `web` container serves plain HTTP, and listens on this
> machine only. Put a TLS front on the same machine: `tailscale serve --bg 8088`, or a
> reverse proxy (nginx/Caddy/Traefik) that sets `X-Forwarded-Proto`. The security headers
> (`infra/nginx/headers.conf`), `Strict-Transport-Security` included, then need nothing
> from you. Auth cookies are `Secure`, so sign-in only works over HTTPS (or `localhost`).
> If the front runs on ANOTHER machine, set `WEB_BIND` to the address it reaches this one
> by, never `0.0.0.0`: passwords would cross that network in the clear.

## Secrets (`.env`)

Generate strong values (`openssl rand -base64 48`) for:

- `POSTGRES_PASSWORD` — database password. **Use a URL-safe value**
  (`openssl rand -hex 32`): it goes into the `postgresql://…` connection URIs,
  and a base64 value can contain `/`, which breaks URI parsing and stops the
  `api` and `powersync` services from connecting.
- `PRISMS_APP_DB_PASSWORD`, `PRISMS_REPL_DB_PASSWORD` — for the roles the API and the
  sync service connect as. URL-safe too (`openssl rand -hex 32`).
- `BETTER_AUTH_SECRET` — session/JWT signing for auth. At least 32 bytes.
- `PS_JWT_SECRET` — the API makes the key pair that signs sync tokens from this (§13).
  At least 32 bytes. Only the API has it: the sync service fetches the public key from
  `http://api:3001/.well-known/jwks.json`, inside the compose network. To rotate it,
  change it and run `up` again; devices fetch a new token within minutes.
- `PUBLIC_URL` — the public origin (feeds Better Auth + CSRF trusted origins).

Once your accounts exist, set `PRISMS_DISABLE_SIGNUP=1`.

## Accounts

Each person looks after their own under **Settings → Account**: change the password (which
signs out every other device), see and sign out devices, and turn on two-step sign-in, a
code from an authenticator app after the password. Turn it on if the server can be reached
from the internet.

Somebody who has lost both their authenticator app and their backup codes needs you to turn
it off for them. So does everyone who uses it once you change `BETTER_AUTH_SECRET`, which
the keys are encrypted with:

```sh
docker compose -f docker-compose.prod.yml exec postgres psql -U prisms -d prisms -c \
  "WITH u AS (UPDATE \"user\" SET two_factor_enabled = false WHERE email = 'them@example.com' RETURNING id) DELETE FROM two_factor WHERE user_id IN (SELECT id FROM u)"
```

There is no mail, so no "forgot password" either: keep passwords in a password manager.

### Upgrading a deployment from before the roles

Add `PRISMS_APP_DB_PASSWORD` and `PRISMS_REPL_DB_PASSWORD` to `.env`, remove
`PS_JWT_K_B64URL` and `PS_JWT_KID`, and run `up -d --build`. `migrate` makes the roles and
hands them what they need in the existing database; no data moves. Two things change:
the web port is no longer open to the network (see "Terminate TLS in front"), and
signed-in devices ask for a new sync token once.

> Local SQLite persistence on the desktop runs through the web SDK
> (wa-sqlite/OPFS) inside the Tauri WebView — PowerSync needs its own SQLite
> build (the `powersync` extension), which the Tauri SQL plugin can't host. See
> `apps/desktop/README.md`.

## Backup & restore

**Operator backup (whole database).** Postgres is the only durable state
(PowerSync storage and client SQLite are derived and rebuild from it):

```sh
./scripts/backup.sh ./backups            # pg_dump -Fc → ./backups/prisms-*.dump (readable by you alone)
./scripts/restore.sh ./backups/prisms-*.dump
docker compose -f docker-compose.prod.yml restart powersync   # re-replicate
```

A dump holds password hashes, live sessions and every private note. Before it leaves this
machine, encrypt it: `BACKUP_AGE_RECIPIENT=age1… ./scripts/backup.sh` (or
`BACKUP_GPG_RECIPIENT`); `restore.sh` reads both back.

**Per-user portable export/import (§13.1, in-app).** Each user can export their
own data from **Settings → Backup & restore** to a versioned `prisms-export`
file (facts, settings, command history, review items, provenance — never auth or
provider secrets), optionally passphrase-encrypted (AES-256-GCM with 600k-iteration
PBKDF2-SHA256; the default on desktop/mobile). Import **restores rows as data** — it never replays historical
commands — through the server `POST /sync/import` transaction (`?dry_run=1`
previews conflicts first) and advances the device HLC past the imported
high-water so later edits always order after the imported state (monotonicity).
No vendor lock-in: an export from one self-hosted instance restores into another.

## Upgrades

```sh
git pull
docker compose -f docker-compose.prod.yml up -d --build   # `migrate` runs first
```

Migrations are forward-only and sync rules are versioned alongside the schema
(§16); mutation payloads only ever gain optional fields, so older clients keep
working during a rolling upgrade.

**From Postgres 16 to 19.** A new major version cannot read the files of an older one, so this
upgrade goes through a backup. Postgres 19 does not start on the old volume, and leaves it as
it is. Take the backup *before* you pull, while 16 is still running:

```sh
./scripts/backup.sh ./backups
docker compose -f docker-compose.prod.yml down
# keep the old files aside until you have seen the new ones work
docker volume create prisms-prod_pgdata16
docker run --rm -v prisms-prod_pgdata:/from:ro -v prisms-prod_pgdata16:/to postgres:16 cp -a /from/. /to/
docker volume rm prisms-prod_pgdata

git pull
docker compose -f docker-compose.prod.yml up -d --build   # an empty database, with its roles
./scripts/restore.sh ./backups/prisms-*.dump              # name the file if there are several
docker compose -f docker-compose.prod.yml restart powersync
```

The development stack is the same with `COMPOSE='docker compose'` in front of both scripts and
`prisms_pgdata` for the volume. It has no `migrate` service: run
`pnpm --filter @prisms/db db:migrate` before the restore, and once more after it.
**Update clients before/with the server (D7).** The server rejects command
envelopes below its row-schema floor (`client_too_old`, with a Review-inbox
pointer). Envelope-version enforcement lands client-first: ship the updated
installed clients (they mint the version fields) before or with the server that
enforces the floor, so a rolling upgrade never locks out a not-yet-updated client.

**Scoped replication publication (R10/S6-F4).** The PowerSync publication covers
only the synced tables. The initdb script
(`infra/postgres/init/02-powersync-publication.sql`) creates the publication
*empty* — on a fresh database the app tables don't exist yet, so a table list
there would abort postgres' first boot — and migration
`packages/db/migrations/0009_powersync_publication.sql` scopes it to the synced
set once the tables exist. The same migration converts databases created under
the old `FOR ALL TABLES` publication (it drops and recreates the publication —
postgres rejects `SET TABLE` on `FOR ALL TABLES` publications), so upgrading is
just running migrations as usual. After upgrading a live deployment, restart
PowerSync so it reprocesses against the narrowed publication:

```sh
docker compose -f docker-compose.prod.yml restart powersync
```

**Journal day-notes (migration 0010).** The journal feature adds a `journal_entries`
table synced through a new lazy, month-bucketed `journal_month` stream. Its migration
(`packages/db/migrations/0010_journal.sql`) runs after 0009 and **also changes the
publication** — `ALTER PUBLICATION powersync ADD TABLE journal_entries` — because the
publication is scoped. So the same rule applies: after this upgrade lands on a live
deployment, **restart PowerSync** (the same `restart powersync` above) so it reprocesses
the new table. Omitting the restart leaves journals silently un-synced.

**Task checklist steps (migration 0011).** The substeps feature adds a `task_steps`
table (a per-task checklist) synced always-on through the `active` tier, its tombstones
in the lazy `history` tier. Its migration (`packages/db/migrations/0011_task_steps.sql`)
runs after 0010 and **also changes the publication** — `ALTER PUBLICATION powersync ADD
TABLE task_steps`. Same rule: after this upgrade lands on a live deployment, **restart
PowerSync** (the `restart powersync` above) so it reprocesses the new table. Omitting the
restart leaves checklist steps silently un-synced.

**Breaks (migration 0018).** Breaks taken from the clock-out review are recorded in a new`n`breaks` table (synced always-on through the `active` tier, tombstones in `history`) and shown in
the journal's day log. Its migration (`packages/db/migrations/0018_breaks.sql`) **also changes the
publication** — `ALTER PUBLICATION powersync ADD TABLE breaks` — so after this upgrade lands,
**restart PowerSync**, or breaks logged on one device never reach the others.

**Timezone changes (migration 0021).** Each change of the account's timezone — the device moved,
or the user picked a zone — is recorded in a new `timezone_changes` table (synced always-on through
the `active` tier, tombstones in `history`) and listed in the journal day log's *All logs*. Its
migration (`packages/db/migrations/0021_timezone_changes.sql`) **also changes the publication** —
`ALTER PUBLICATION powersync ADD TABLE timezone_changes` — so after this upgrade lands, **restart
PowerSync**, or a change made on one device never reaches the others' day logs. Migration 0022
adds `user_settings.timezone_follow_device` ("Use this device's timezone", default on) — a column on an
already-published table, so no publication change.

**Reserved hours (migration 0031).** Adds `user_settings.reserved_hours jsonb` (NULL = the
default, 20:00 → 08:00, which leaves the same 08:00–20:00 working day as before). No publication
change, but the bootstrap stream's explicit `user_settings` column list in
`packages/db/sync-streams.yaml` now names `reserved_hours`: **restart PowerSync** after this
upgrade lands so it picks up the new query, or the setting saves but never reaches other devices.

**Focus factor switch (migration 0044).** Adds `user_settings.focus_factor_enabled boolean NOT NULL
DEFAULT true` (Settings › Focus factor; off = every session counts in full, the stored factors are
kept). No publication change, but the explicit `user_settings` column list in
`packages/db/sync-streams.yaml` now names it: **restart PowerSync** after this upgrade lands, or the
setting saves but never reaches other devices.

**Agenda plans (migration 0033).** Saved plans for the Agenda (another arrangement of a week or a
day) live in a new `agenda_plans` table, synced always-on through the `active` tier, tombstones in
`history`. Its migration (`packages/db/migrations/0033_agenda_plans.sql`) **also changes the
publication** — `ALTER PUBLICATION powersync ADD TABLE agenda_plans` — so after this upgrade lands,
**restart PowerSync**, or a plan saved on one device never reaches the others.

**Week, month and quarter notes (migration 0043).** The Journal's notes about longer stretches
live in a new `period_notes` table, synced always-on through the `active` tier, tombstones in
`history`. Its migration (`packages/db/migrations/0043_period_notes.sql`) **also changes the
publication** — `ALTER PUBLICATION powersync ADD TABLE period_notes` — so after this upgrade lands,
**restart PowerSync**, or a note written on one device never reaches the others. The list of what
was completed under each note is worked out from the tasks and stored nowhere.

**Decisions (migration 0034).** Adds `decision_boards.plan jsonb NOT NULL DEFAULT '{}'` (hours a
week, the order in use) and `decision_criteria.source text` (what Prisms scores a criterion from;
NULL = by hand, as every criterion made before is). Two new columns on already-published tables
whose streams select every column, so there is no publication or `sync-streams.yaml` change.

**Journal day log (migration 0012).** The generated "Day log" footer adds **no
table**, so — unlike 0010 and 0011 — its migration
(`packages/db/migrations/0012_journal_day_log.sql`) makes **no publication
change**: it only adds `user_settings.journal_day_log boolean NOT NULL DEFAULT
true` (existing users get the feature ON; they can turn it off in Automations →
Built-in). The log itself is computed from tasks and agenda blocks at read time,
so there is nothing to replicate and no new job.

The bootstrap stream's `user_settings` **query** did change, though — it selects
an explicit column list and now names the new column — so after this upgrade
lands, **restart PowerSync** (the `restart powersync` above) so it picks up the
new `sync-streams.yaml`. Omitting the restart leaves clients without the flag, so
the toggle silently does nothing on every device. No new environment variables.

**History window (D4).** Soft-deleted rows and the `command_log` dedup history are
purged after **90 days** by the retention job — this is the v1 dedup/undo horizon,
not a user-facing archival guarantee. Longer retention is a post-v1 feature (the
history-compaction annex, A5).

## Verification status (this build environment)

The repo gate `pnpm turbo lint typecheck test` (21 tasks) is green, core
coverage is ≥ 90% (§16 floor), and the 100k-node load test meets the §15 budgets.
The incremental `StatusIndex` is **wired on both ends**: the client read layer
seeds it once per session and applies row-diffs (its per-command `apply` recomputes
only the affected node + neighbours, ~1 node / 0.02 ms on 100k), and the server
write path caches the per-batch context across a command batch rather than
rebuilding it per command. The two-device convergence harness
(`pnpm test:convergence`, 15 scenarios) and the server integration suites (incl.
the import/export round-trip and the two-user token-isolation check) pass against
local Postgres.

> **Not yet measured:** the 100k **cold-start sync-down** volume/time (bytes + wall
> clock a fresh device pulls from PowerSync). It needs a seeded-100k account against
> a booted stack; the topology now keeps soft-deleted tombstones out of the
> auto-subscribed tiers (Tier 2), but the number should be recorded on staging.

Not exercised in this environment (no toolchain/hardware): the clean-VM
one-command deploy was config-validated (`docker compose config`) but not run
end-to-end; the web Playwright suite (v1.0 behavioural flows + the v1.4 `m9`/
`m10`/`m13`/`v14` flows) needs the live browser stack; the phone's device
test (`apps/mobile/e2e`) needs an emulator; the desktop tauri-driver flow needs the Rust toolchain. CI
(`.github/workflows/ci.yml`) runs the unit + coverage + stack (DB/server/
convergence) + web-e2e jobs; mobile/desktop device e2e are wired for dedicated
runners.
