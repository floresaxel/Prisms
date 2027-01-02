# Prisms

**A local-first goal-execution platform.** You state a long-term vision, shape
it into roadmaps and projects, schedule the work onto a calendar, and execute it
— offline, on any device, with everything syncing to a server you own.

Prisms decomposes ambition through six layers:

```text
Vision → Roadmap → Project → Milestone → Task → Schedule block
```

Habits, time goals, and skills run as a parallel track: they attach directly to
a vision and drive recurring practice, streaks, time quotas, levels, and mastery
progress.

![My Day](docs/screenshots/my-day.png)

---

## Why it's built this way

Most planners are either a calendar that forgot why you're busy, or a
goal-tracker that never touches your day. Prisms keeps the chain intact: every
scheduled block traces back to a vision, and every vision eventually shows up as
an hour in your week.

Three constraints shape the whole system:

- **Local-first.** Every read and write hits a local SQLite database first. The
  UI opens your remembered local replica before the network responds, never
  waits on a round trip, and converges automatically when you reconnect.
- **You own the server.** Vanilla PostgreSQL 19 is the source of truth; one
  `docker compose` command runs Postgres, PowerSync, the API, background jobs,
  and the web app on your own hardware. No Redis or managed cloud service is
  required anywhere in the architecture.
- **Commands, not row patches.** Clients never send arbitrary SQL or generic
  entity updates. They upload named, strictly validated command envelopes
  (`node.check_off`, `block.move`, `timer.clock_in`, `break.log`, … — 78 verbs
  in all), which makes offline conflicts resolvable and history explainable.

---

## Features

### Vision — direction before deadlines

Define up to **10 visions**, each with a unique colour from a 20-swatch palette,
a dateless horizon (`months`, `years`, or `decades`), and a dynamic nested
pentagon mark that reflects whether other visions feed its outcomes. Every
account also starts with a built-in, undeletable **Personal** vision (excluded
from the 10-vision cap) for personal and short-lived plans.

The **Shape** card renders the entire hierarchy under a vision as a drill-down
**Icicle** or pentagon **Sunburst**, sized by open tasks, time left, or all
tasks, with progressive clarity stages as you flesh out each layer. You can also
fork any roadmap into an **OR alternate roadmap** so competing strategies live
side by side while vision completion tracks the leading path.

![Vision](docs/screenshots/vision.png)

### Roadmaps — turn visions into executable flows

The edge-to-edge **Roadmaps** screen lets you architect how projects deliver
measurable outcomes toward a vision. Switch smoothly between two layouts of the
same **Flow** canvas — or inspect the roadmap in read-only **Order** (phase
columns) and **Mind map** views:

| Structured — dependency phases, outcomes & gates | Free flow — glass milestone groups & pentagon outcomes |
|---|---|
| ![Roadmap Structured](docs/screenshots/roadmap.png) | ![Roadmap Free flow](docs/screenshots/roadmap-free.png) |

- **Structured & Free flow.** Structured arranges projects into dependency
  phases and outcome lanes leading into a right-pinned Vision door, with cards
  that unfold inline to reveal tasks. Free flow lets you position projects,
  stretchable frosted-glass **milestone groups** (which absorb projects and
  decisions inside them), beveled glass **outcome pentagons**, and **decision
  diamonds** on a snapped grid, with marquee multi-select, inline rename,
  minimap, and one-click **Tidy up**.
- **Outcomes & vision-driven outcomes.** Outcomes can be satisfied by delivering
  projects, or wired to wait until *another vision* is achieved (with cycle
  protection).
- **Milestones & A/B Decisions.** Roadmap milestones act as blocking phase gates
  or non-blocking checkpoints. **Decisions** create A/B forks on the canvas:
  choosing a branch automatically archives projects exclusive to the path not
  taken, and reopening the decision restores them intact.
- **Critical path & temporary roadmaps.** Flag items as critical to illuminate
  their full upstream chain alongside automatic longest-chain detection and
  hover trace readouts. Mark short-lived roadmaps as **temporary** to
  auto-archive after a target date, or switch between current, alternate, and
  archived roadmaps at any time.

### Projects — five views on the same portfolio

The **Projects** hub manages your full portfolio — filtered by standing, vision,
`#tag`, or search, and including archived roadmaps and decision paths — across
five views:

| Gallery — rich cards by vision or state | Timeline — project runway & milestones |
|---|---|
| ![Projects Gallery](docs/screenshots/projects-gallery.png) | ![Projects Timeline](docs/screenshots/projects-timeline.png) |

| Outline — vision → roadmap → outcome → projects | Decisions — what first, and what that does to the dates |
|---|---|
| ![Projects Outline](docs/screenshots/projects-outline.png) | ![Projects Decisions](docs/screenshots/projects-decisions.png) |

- **Gallery** — cards showing vision emblems, status notes, done-when criteria,
  logged vs. remaining hours, milestone beads, strict budget overrun alerts,
  links, `#tags`, and decision scores.
- **Timeline** — project-level calendar runway (3 months, 6 months, 1 year, or
  Fit all) showing explicit and inferred date spans, milestone pentagons, a
  vertical **Today** line, and an undated dock.
- **Outline & List** — hierarchical tree (`Vision → Roadmap → Outcome →
  Projects`) and tabular portfolio view; expand any project row inline to view
  its tasks, check status, save a task as a template, or instantiate from a
  template.
- **Decisions** — what to work on first. Open projects are scored on weighted
  criteria (`Σ weight × score / Σ weight`): some you give (`0–10`), some Prisms
  reads off the plan (deadline, what waits on it, hours left). At so many hours a
  week the order becomes end dates, with a line where the hours reach; a panel says
  what is worth a look, and compares two. **Use this order** puts it to use: Tasks ›
  Status, My Day › By priority and Analytics follow it. A project can be **set
  aside** until a day: its tasks leave your lists, and it stays on its roadmap.
- **Project details & Task templates** — a side-by-side details modal manages
  natural-language schedule dates, strict hours budgets, project dependencies
  (`FS`/`SS`), auto-completion + manual reopen, and **Task defaults** applied to
  every new task in that project. **Task templates** (`#T1`, `#T2`) stamp out
  reusable checklists into any project, while every task receives a monotonic
  account-unique ID (`#143`, or `#T3-144` when spawned from a template).

### My Day & time tracking — focus on what moves the needle

**My Day** gives what you are clocked in to a whole side of the page: **the door**,
which fills from the floor up as the task's time is used, with every step of it
there to check. Beside it stands the day's **itinerary**: its stops in order, the
free time between them, and how much is left before you stop. A free stretch,
pressed, lists what fits in it; a task whose time went by is offered the next one.

Two sides fold out of the way, and back with a key:

- **Agenda** (A) is today hour by hour. Drag a task onto it, a block to another
  time, by its foot to another length, or off it to take it off the day; press the
  free hours to make a task, **focus time** or blocked time there. Folded, its strip
  still shows the shape of the day. **Open Agenda** opens the Agenda itself. The
    card grows into its sheet, and what you are clocked in to travels with it; over
    there **Today** becomes **My Day** while today is picked, and leads back.
- **Could be added** (C) is what has no time yet, each task with the hour it would
  take: one press puts it there. It starts with what is **for today**; the other
  lists (**All available**, **Overdue**, **Blocked**, **Started**, **Bottlenecks**,
  **Done today**) are a menu away, and its bar reads durations ("Call the bank 15m").

**The weather** is part of the plan. Pick where you are in the top bar, and the page
says when rain and strong wind are due and shows both behind the hours. An event or
a task can have a place of its own, with that place's weather beside it, and one
with a place is offered a dry and calm hour first. The forecast comes from
Open-Meteo through your own server, which asks about a spot to the nearest
kilometre and never says for whom. Press the button and the browser offers to share
your location: the town's name then comes from [Photon](https://photon.komoot.io)
(© OpenStreetMap contributors), asked the same way, and the account's timezone is
set to match. Picking a town by name sets it too.
- **Split-focus timers.** Run up to **5 concurrent timers** (at most one per
  task — double clock-in on the same task is impossible by construction, even
  offline across devices). Overlapping sessions automatically split wall-clock
  time `1/N` at read time so logged totals never exceed elapsed reality. Active
  timers hang from a centered top-bar tab on every screen but My Day, which shows
  them itself.
- **Session review, breaks & editable time logs.** Clocking out opens a focus
  review (`×0.3`–`×1.0`, or `×0.0` in Review), a completion checkbox, **Review
  later**, and a built-in **Take a break** countdown (5–30 min) that logs synced
  breaks and prompts you to clock back in when time is almost up. Closed
  sessions can be trimmed or adjusted inline (wearing an edited `*` badge with
  one-click restore to original timestamps); runaway timers are flagged after 6
  hours and auto-clocked out at 12 hours.

### Agenda — plan your hours beside your day

**Agenda** pairs a collapsible left **day rail** with **Day**, **4 days**,
**Week**, and **Month** calendar views:

![Agenda](docs/screenshots/agenda.png)

- **Day rail & gap filling.** The rail shows a capacity-filling load pentagon,
  a live **Now / Next** card (with one-click **Start now** or **Done, clock
  out**), your day's itinerary with **Free gap → Fill** (highlighting tasks that
  fit the open window), a slide-up **To schedule** drawer, and an embedded day
  journal note with type-anywhere capture.
- **Direct manipulation.** Drag tasks onto the grid and free windows glow while
  reserved hours and blocked regions stripe. A snapped ghost preview shows exact
  placement and duration on your configured snap grid (`5m`–`1h`), with edge
  auto-scroll. The calendar advises rather than refuses: overlaps and drops
  inside reserved hours land with a caution mark beside what they clash with,
  while anchored/locked blocks refuse moves.
- **Focus time.** One session for up to **five tasks**: the header button drafts
  it in the first free hour and opens on a search for what to work through. The
  pooled tasks count as scheduled, the block lists them, and they are checked off
  from its card; one click makes the session as long as their estimates.
- **Rich timeblocks & live history.** Create **all-day** items, non-task
  **Block time** reservations (appointments, commute, lunch, focus buffers),
  per-task Agenda colours, and **confirmable yes/no event tags**. Past time
  entries render as a quiet history layer behind the plan, running timers grow
  live down to the red pentagon now-line, logged breaks appear on the grid, and
  server-proposed scheduling suggestions carry inline accept/reject controls.

### Tasks — capture anywhere, organize cleanly

The sticky capture bar accepts stray typing anywhere on the screen and drops
quick captures into **Unassigned** (Inbox) without forcing a parent — promote
them into a project later, assign & complete in one click, or complete directly
as an unfocused task.

- **All**, the view Tasks opens on, puts every open task on one sheet, in columns
  sized to fit the window: the bolder a title, the sooner it is due. *Late*, *Today*,
  *15m or less* and the rest dim the other tasks without moving any. *Done* (the last
  week; the tick reopens), *Deleted* (**Restore** for 30 days) and *Archived*
  (roadmaps, paths not taken, projects set aside) add closed tasks to the sheet, and
  the *Closed* line above them shows only those.
- **Project** has one line per task, the project names in the margin, under their
  visions; drag a task onto another project to move it.
- **Date** draws the next week beside every task: click a day to plan the task for
  it, drag its mark to move it, or pull the mark off the days to clear the date.
  Each day adds up what is planned on it, and shows alone when clicked.
- **Status** groups tasks into Available, Blocked, Unassigned, and Done today.
  *N late* and the vision/project filter narrow every view.
- Clicking a task opens it in place: its **Steps**, date, duration, project and
  timer. **Open details** opens the universal **Task Details** modal with a live
  Markdown WYSIWYG editor, `Waits on` / `Blocks` dependencies, editable time
  logs, and universal pinning.

![Tasks](docs/screenshots/tasks.png)

### Habits, time goals & skills

A dedicated **Scoreboard** tracks three kinds of recurring practice tied to your
visions — **Habits**, **Time goals**, and **Skills** — with live KPI tiles
(Today's ring, completion rate + sparkline, top streaks, and time put in), an
auto-fitting gold **Consistency heatmap** (filterable per habit, with hover
tooltips and past-day backfill), and a **Worth a look** card that spots
struggling targets and offers one-click adjustments.

- **Habits** support six streak modes (`daily`, `weekly`, `monthly`,
  `quarterly`, `yearly`, and strict `perfect_planned`), optional daily minute
  targets, 7-period interactive pentagons, and a late asterisk (`*`) on days
  checked off retroactively.
- **Time goals** set a recurring time quota on a vision or project and complete
  automatically as soon as your clocked work meets the target.
- **Skills** accumulate clocked practice hours across custom level thresholds
  with pace-based ETAs to the next level and long-term mastery progress.

![Habits & Skills](docs/screenshots/habits.png)

### Journal — one markdown note per day, half written for you

One CommonMark note per day in a TipTap WYSIWYG editor with working checkboxes,
editable titles, `#tag` chips, and a synced read-only edit lock. A month calendar
(written days in bold, a bar for the hours clocked) opens any day; the list reads
**By date** (with week headers and a pinned Today row) or **By tag**, and one
filter narrows it by tag, vision and project. Turn a line of the note into a task
with **Make a task**, and export individual `.md` notes or a complete server-side
`.zip` archive.

Each day carries a live-derived **Day log** — computed at render time and never
stored in note text — showing the day's habits, scheduled tasks to tick, collapsed
**Clocked** totals beside a 24-hour timeline bar (**All logs** lists every session,
with its focus, edited `*` restores and timezone changes), breaks, and completed
tasks. Months load
lazily via a parameterized sync stream, so years of journaling never weigh down
cold starts.

![Journal](docs/screenshots/journal.png)

### Analytics — know where time goes and when work lands

Every chart on **Analytics** computes offline from local facts and updates live
as you work:

| Time & effort — vision/project hours & daily breakdown | Progress & forecast — completion landscape, burndown & priority |
|---|---|
| ![Analytics Time & Effort](docs/screenshots/analytics.png) | ![Analytics Progress & Forecast](docs/screenshots/analytics-landscape.png) |

- **Hours by vision & project** — cumulative logged hours by vision and project,
  with clickable vision filters and a toggleable **Overlay estimated hours**
  layer highlighting over-budget projects.
- **Daily logged time** — 7-day split-focus-accurate stacked breakdown by vision
  and project.
- **Project completion (List & Landscape)** — switch between a grouped vision
  list and an interactive **Landscape** scatter plot (`% done` vs. time left or
  time logged) with a shaded **Close out next** zone (`≥50%` done and `≤2h`
  left).
- **Burndown & projection + Priority ranking** — remaining work against
  scheduled blocks with burn rate and projected finish date, paired with your
  live decision-board priority order.

### Automations & Review

- **Rules** spawn templated follow-up tasks when a matching task is created or
  completed, supporting `{trigger.title}` interpolation, trigger-relative due
  dates, cascade depth limits, and client-side self-trigger validation.
- **Blockers** evaluate declarative predicates locally — unfinished
  dependencies, project phase, title pattern, or live Open-Meteo weather rain
  probability — so tasks flip to blocked immediately and offline.
- **Built-in** controls system automations such as the Journal day log footer.
- **Review inbox** collects server rejections, dependency rejections, HLC edit
  conflicts, stale suggestions, automation backstops/drift, schema-version
  blocks, long sessions (`>6h` / `12h` auto clock-out), and deferred **Review
  later** clock-out sessions into durable, severity-filterable items with
  one-click resolution or **Clear all**.
- **Review timeline** lays a day's clocked sessions out like a video editor: tasks
  down the left, time along the top, a bar per session. Drag a bar to move it or an
  end to trim it, with snapping, zoom and Undo; click one to type its times, delete
  it, or restore what was recorded.

![Automations](docs/screenshots/automations.png)

### Also in the box

- **Language profiles** — switch terminology across the entire UI on the fly
  between **Simple** (Calendar, Events, plain everyday wording), **Savvy**
  *(default project-management terms)*, and **Scrum** (Product vision, Release
  plan, Epic, Sprint goal, Story, Capacity).
- **Timezones, reserved hours & regional presets** — automatic **"Use this
  device's timezone"** with a live top-bar timezone clock (recording changes in
  the Journal Day Log), configurable **Reserved hours** (stretches of the day —
  including overnight — kept free of scheduled work across Agenda drag stripes,
  day-rail free gaps, and scheduler suggestions), day-reset hour, Agenda snap
  grid, 12/24-hour clock, and one-click Country/Region date and week format
  bundles.
- **Scheduling assistance** — a client-side greedy earliest-fit scheduler plus a
  deterministic seeded local-search optimizer (nightly or on demand) that
  proposes superseding block batches you accept or reject.
- **AI assistants (MCP)** — connect Claude Code, Claude Desktop or any Model
  Context Protocol client from **Settings › AI assistants**, read-only or with
  changes. Its 69 tools cover the plan, tasks, Agenda, time, habits, journal,
  decisions and rules, through the same checks as every other client
  ([docs/MCP.md](docs/MCP.md)).
- **Backup & portability** — versioned `prisms-export` rows-as-data JSON
  backup/restore with dry-run validation (`?dry_run=1`), HLC high-water
  preservation, and **AES-256-GCM + PBKDF2-SHA256** passphrase encryption
  (opt-in on web; required by default on desktop and mobile). Import writes rows
  as data without replaying command history.

---

## Platforms

| Client | Stack | Surface |
|---|---|---|
| **Web** | Vite 8 + React 19, PowerSync on wa-sqlite/OPFS, installable code-split PWA | Full 12-screen surface (Vision, Roadmaps, Projects, Tasks, My Day, Agenda, Journal, Habits & Skills, Analytics, Review, Automations, Settings) |
| **Desktop** | Tauri v2 shell around the web build (Windows NSIS/MSI, macOS app/DMG) | Full web feature set + native OS notifications + encrypted-by-default backups |
| **Android** | Expo 53 / React Native, PowerSync on `react-native-quick-sqlite` | Plan (visions, roadmaps as a path, projects), Tasks, Today (My Day + Agenda), Habits & Skills and Journal, capture that reads what you type, timers that keep counting in the notification shade, reminders, Review, Analytics, Automations, Settings and encrypted backups. Canvas work stays on the web ([apps/mobile/README.md](apps/mobile/README.md)) |
| **iPhone** | The Android app's code, with Swift for what iOS does its own way | The same, with the running timer on the Lock Screen and in the Dynamic Island. Not built or run yet, which takes a Mac ([apps/mobile/README.md](apps/mobile/README.md#on-an-iphone)) |

All clients share `@prisms/core` and `@prisms/ui`, run offline against
their own local SQLite replica, and converge against the same server.

---

## Getting started

**Requirements:** Node 26+, pnpm, and Docker (with Compose v2). Rust 1.77.2+ is
only needed to build the Desktop shell.

```bash
pnpm install
```

Bring up Postgres and PowerSync:

```bash
docker compose up -d
```

Apply migrations and (optionally) load the deterministic demo dataset:

```bash
pnpm --filter @prisms/db db:migrate
```

```bash
pnpm --filter @prisms/db db:seed
```

Then run the API and the web app in two terminals:

```bash
pnpm --filter @prisms/server dev
```

```bash
pnpm --filter @prisms/web dev
```

The app is at **http://localhost:5173** — register an account and you're in. In
development, Vite reverse-proxies `/api` and `/sync` to the API on `:3001`, so
the browser stays same-origin.

> The `api` service in `docker-compose.yml` is a placeholder that only answers
> `/health`. The real API runs on the host via the command above; the
> one-command deployment is `docker-compose.prod.yml`.

### On your phone (Android)

With the stack running, open <http://localhost:8787/phone> on the computer (the
**Phone app** row in the launcher window does that), scan the code with the phone
and install the app. On the same Wi-Fi it finds the computer by itself; without a
network it keeps working and catches up later. After changing the app, build it
again with:

```powershell
pwsh apps/mobile/scripts/build-apk.ps1
```

What is on it, how it reaches the computer, how to work on it, and how to put it on
an iPhone instead is in [apps/mobile/README.md](apps/mobile/README.md).

### Desktop

```bash
pnpm --filter @prisms/desktop dev
```

### If the default ports are taken

Host ports are overridable from a gitignored `.env` at the repo root — e.g.
`PRISMS_POSTGRES_PORT=5434`, `PRISMS_POWERSYNC_PORT=8081`. If you remap the
PowerSync port, point the web client at it too via `VITE_POWERSYNC_URL` in
`apps/web/.env.local`.

### Windows without Docker Desktop

Docker Engine inside WSL2 works fine — prefix the compose commands:

```powershell
wsl docker compose up -d
```

WSL shuts down when idle; re-running any `wsl docker …` command boots it again
and the containers restart automatically.

### One click on Windows

`scripts/prisms-stack.ps1` runs the whole local stack in order — WSL (with
automatic recovery if sleep-wedged), Windows-reserved port pre-flight checks,
Postgres, migrations, PowerSync, the API, the web app, and the gateway the phone
app syncs through — with a status window
displaying the newest merged PR, active branches, last commit, and boot time.
Create the desktop shortcut once:

```powershell
pwsh scripts/prisms-stack.ps1 -InstallShortcut
```

Then double-click **Prisms** on the desktop. Closing the window asks whether to
stop the stack or leave it running; `-Stop` stops it from a terminal, `-Update`
fast-forwards `main` and restarts changed services, and `-NoGui` reports in the
console instead of a window.

By default, the launcher runs from a separate integration worktree beside the
repo (`prisms-preview`): `origin/main` with every local branch that has unmerged
work from the last 3 days (`-ActiveDays`) merged on top (skipping `wip/*` and
branches whose GitHub PR was already closed or merged). Branches merge newest
first, test/doc-only conflicts are ignored, and new commits in any worktree are
picked up automatically without touching your active checkouts. Pass
`-CheckoutOnly` to serve the script's own checkout as-is.

The launcher serves a production Vite build (`vite build` + `vite preview`) so
page loads stay fast and auto-reload when rebuilt. While actively developing,
pass `-Dev` for the Vite dev server with hot reload:

```powershell
pwsh scripts/prisms-stack.ps1 -Dev
```

---

## Self-hosting

One command on a clean host brings up Postgres 19, PowerSync, the API (including
automatic migrations and `pg-boss` jobs), and the nginx-served web bundle
(reverse-proxying `/api`, `/sync`, and `/powersync` on one origin):

```bash
cp .env.example .env
```

```bash
docker compose -f docker-compose.prod.yml up -d --build
```

See **[docs/SELF_HOSTING.md](docs/SELF_HOSTING.md)** for generating URL-safe
secrets, deriving PowerSync JWT keys, locking down sign-ups
(`PRISMS_DISABLE_SIGNUP=1`), whole-database backup/restore (`scripts/backup.sh`
and `scripts/restore.sh`), and upgrade notes.

The `web` container serves plain HTTP — terminate TLS in front of it (e.g.
Caddy, nginx, or Tailscale Serve). Auth cookies are `Secure`, so sign-in only
works over HTTPS (or `localhost`).

---

## Repository layout

| Path | Package | Purpose |
|---|---|---|
| `packages/core` | `@prisms/core` | Pure deterministic domain logic — status, scheduler, DAG, streaks, decisions, automations, HLC/LWW merges (no IO, wall clock, or randomness; lint-enforced) |
| `packages/db` | `@prisms/db` | Drizzle schema (28 domain tables), forward-only SQL migrations, PowerSync Sync Streams (`sync-streams.yaml`) |
| `packages/ui` | `@prisms/ui` | Shared platform-neutral React hooks, incremental `StatusIndex`, PowerSync replica + local overlay, encrypted portability |
| `apps/web` | `@prisms/web` | Vite 8 + React 19 SPA / offline PWA |
| `apps/mobile` | `@prisms/mobile` | Android and iPhone app (Expo 53 / React Native) |
| `apps/desktop` | `@prisms/desktop` | Tauri v2 desktop shell |
| `apps/server` | `@prisms/server` | Hono API, Better Auth, 78-verb command dispatcher, MCP endpoint, 10 `pg-boss` background jobs |
| `docs/brand` | — | Unified **Threshold** brand marks, lockups, and wallpapers ([docs/brand/README.md](docs/brand/README.md)) |

`packages/core` holds every scheduling, status, completion, aggregate, and merge
decision as deterministic pure functions, so the server, browser, desktop app,
and phone always compute the exact same answer. Package boundaries and core
purity are enforced by ESLint (`eslint.config.mjs`) and regression-tested.

### How a write travels

1. The client mints a UUIDv7 command ID and a hybrid logical clock (HLC),
   applies an optimistic effect to a local overlay table, and renders
   immediately.
2. The overlay sits on top of a read-only SQLite replica populated by four
   JWT-scoped PowerSync Sync Streams (`bootstrap`, `active`, lazy `history` for
   soft-deleted records, and lazy `journal_month` per calendar month). The UI
   reads the merged view; rolling back is simply dropping the overlay entry.
3. The command envelope uploads when connected. The server owns every trust and
   provenance field — ownership, timestamps, task reference numbers, source
   metadata — and re-verifies all domain invariants.
4. Canonical rows sync back down. Conflicts resolve via per-field
   last-write-wins on the HLC, with domain-specific merges where LWW isn't right
   (same-task time entries union, split-focus timers derive `1/N` share at read
   time, and fractional sort orders renormalize deterministically).
5. Anything the server refuses — or flags from background jobs — becomes a
   durable item in your **Review** inbox.

---

## Tests

```bash
pnpm ci
```

(`pnpm ci` runs `pnpm turbo lint typecheck test` across all packages.)

Beyond the main gate:

| Command | What it covers |
|---|---|
| `pnpm --filter @prisms/core test:coverage` | Core coverage floor (≥90% lines/functions/statements) |
| `pnpm test:integration` | `@prisms/db` and `@prisms/server` integration suites against Postgres + PowerSync |
| `pnpm test:convergence` | 17 two-device offline convergence scenarios |
| `pnpm test:perf` | 100k-node load & view-model performance budgets |
| `pnpm test:e2e` | 55 Playwright end-to-end specs against a live stack (see [docs/E2E.md](docs/E2E.md)) |
| `pnpm --filter @prisms/mobile test:device` | The Android app on an emulator or phone, from first launch to sign-out, checked against a live stack |
| `pnpm --filter @prisms/mobile test:ios` | On a Mac: the iPhone app in the simulator, watched from the computer's side |

Changing the platform? [docs/DEVELOPING.md](docs/DEVELOPING.md) says what is easier on your
own computer, and what a new command, table or package has to bring along.

The e2e suite needs the full stack running and the API started with
`BETTER_AUTH_URL=http://localhost:5173`,
`BETTER_AUTH_TRUSTED_ORIGINS=http://localhost:5173` and
`PRISMS_JOBS_ENABLED=true`. Cookie-authenticated POSTs require a trusted `Origin`:
the API's own, those that variable lists, and, on the development secrets, any port of
this computer. To regenerate README
screenshots against a prepared demo account, run
`SHOT_CAPTURE=1 pnpm --filter @prisms/web exec playwright test shots`.
