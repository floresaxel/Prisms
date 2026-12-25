# @prisms/mobile

Prisms on an Android phone. It is the same platform as the web app, cut to what
you do with a phone in your hand: see what the day holds, time it, capture,
check off, and see why it matters. It works with no network and syncs with your
own computer whenever that can be reached.

## Put it on your phone

1. Start Prisms on the computer (`scripts/prisms-stack.ps1`, the desktop
   shortcut). Its last row, **Phone app**, opens <http://localhost:8787/phone>.
2. Join the same Wi-Fi with the phone, scan the code on that page, download the
   app and open the file. Android asks once whether the browser may install apps.
3. Open Prisms. It finds the computer by itself; sign in with your usual email
   and password.

To build the app again after changing it:

```powershell
pwsh apps/mobile/scripts/build-apk.ps1
```

It is signed with a key of your own, made on the first run and kept in
`~/.prisms/phone`. Keep that folder: Android only updates an app with one signed
by the same key.

**Away from home** the phone keeps working from its own database and syncs when
you are back. To sync from anywhere, put both devices on a private VPN such as
Tailscale, and type the computer's address there in *Settings → Your computer*.

## What is on it

| Tab | Holds |
|---|---|
| **Plan** | Visions, their roadmaps as a path from top to bottom (milestones, projects, outcomes, decisions), a project's tasks and hours, templates |
| **Tasks** | By project, status and date, the closed ones, and search as its own mode |
| **Today** | My Day (now, habits, what is due) and the Agenda: tap an hour to plan it, drag and stretch what is there |
| **Habits** | Check-offs, time goals and skills, streaks, the consistency map |
| **Journal** | A note a day with what the day held, tags, lock |

The round **+** captures from anywhere and reads what you type (`Call the plumber
tomorrow 2pm 30m #kitchen`). A running timer sits above the tabs and in the
notification shade, where it keeps counting with the app closed. Review,
Analytics, Automations and Settings are behind the avatar.

Left to the web on purpose, because they need a big screen or are done once:
drawing on the roadmap canvas and linking on it, the mind map, writing automation
rules, scoring decisions, ranking by priority, editing templates and task
defaults, importing and restoring, and making an account.

## How it works

- **Data.** `@prisms/ui` is shared with the web as it is: the same reactive hooks,
  the same named commands, the same overlay of changes not yet confirmed. Only
  the SQLite driver differs. Rules both apps need live in `packages/ui/src/model`
  (pure, imported as `@prisms/ui/model/<name>`), so the two never disagree about
  what "today", "late" or "level 3" means.
- **One address.** The app talks to `scripts/phone-gateway.mjs` on the computer
  (port 8787), which passes on to the API and PowerSync. It answers private
  networks only and does not open accounts. The traffic is plain http, so use it
  on networks you trust, or through a VPN. A server on the internet must be https;
  the app refuses anything else.
- **Finding the computer** (`src/session/server.ts`). A laptop's address changes with
  the network. The app calls out on the Wi-Fi, and a computer that answers has to
  prove it is the one this phone is paired with (it signs a challenge with a key
  it made once) before the sign-in moves to the new address.
- **Offline.** Screens only ever read the phone's own database. Changes queue on the
  phone and go out in order; what the server turns down is undone and explained in
  Review. If a sign-in ends (7 days without contact), the app says so and keeps
  working; nothing is lost.
- **Reminders** are set on the phone itself (`src/lib/reminders.tsx`), so they come
  without a network too.

Look and words come from the web as well: `src/theme.ts` repeats the web's colour
tokens, `scripts/build-icons.mjs` turns the web's icon sprite into
`src/ui/icon-data.ts` (a test fails when it is out of date), and texts go through
the same language profiles (`tr()`).

## Work on it

```powershell
pwsh apps/mobile/scripts/dev-android.ps1
```

builds in WSL, boots the emulator, installs, starts the gateway and Metro, and
opens the app. `-SkipBuild` reuses the last build: only changes to native code or
dependencies need a new one. `-Variant release` runs it the way it ships, without
Metro.

```powershell
pnpm --filter @prisms/mobile test
```

runs the unit tests: reading a typed task, the address and pairing rules, the
gateway end to end, reminders, hours per vision, habits, and the words for rules
and refusals.

```powershell
pnpm --filter @prisms/mobile test:device
```

uses the installed app on a connected emulator the way a person does, and checks
what it did at the server: finding the computer and signing in, work made on the
web showing up, capture, finishing, a timer that survives a restart, planning an
hour, habits, the journal, working offline and catching up both ways, a sign-in
that has ended, following the computer to a new address, and signing out. It makes
an account of its own.
Name steps to run only those (`test:device offline moved`). It clears the app's
data, so run it on an emulator rather than on your own phone.

Three things that look odd but are needed:

- **`patches/react-native-reanimated@3.17.5.patch`** (applied by pnpm). When a React
  update lands in the same moment as an animation frame, that version can pause its
  frames and never resume them; one sheet in five stopped halfway. The patch adds
  the missing check to its catch-up commit. Drop it when moving to a version with
  that fixed, and open the time log forty times to be sure.
- **`src/lib/tidy.ts`** tells the app's two JavaScript engines when to clear up.
  Neither knows how much layout its leftovers hold on to, so without it every sheet
  you close stays in memory, about a megabyte each.
- **`modules/prisms-native`** holds the few things no library offers: the notification
  with a clock Android ticks by itself, text shared from other apps, the launcher
  icon's shortcuts, and finding the computer.

## Building on Windows

The native build does not complete on Windows from this repo's location, and the
cause is path length, not configuration. CMake bakes each source file's full path
into its object's name, so any C++ target that pulls sources from outside its own
folder (React Native's codegen does this everywhere) pays the project path twice.
Two symptoms, one cause:

- `ninja: error: ... Filename longer than 260 characters`
- `ninja: error: manifest 'build.ninja' still dirty after 100 tries`

`LongPathsEnabled` does not help: the ninja that comes with CMake 3.22.1 is not
long-path aware. Even with a very short repo root the paths only fit with
`node-linker=hoisted`, because pnpm's `.pnpm` segment is about 75 characters and
appears twice.

So it is built in WSL, where the limit does not exist: SDK and NDK in
`/opt/android-sdk`, JDK 17, and a copy of the checkout in `~/dev/prisms-android`
(ext4). `scripts/wsl-android-build.sh` does that and the two scripts above call it.
It copies what is on disk, uncommitted edits included, and it keeps the number of
compilers in check: the database and PowerSync live in the same VM, and an
unbounded build takes them down with it.

CMake caches absolute paths. If the build folder ever moves, delete every `.cxx`
in it first.
