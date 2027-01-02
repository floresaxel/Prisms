# @prisms/mobile

Prisms on a phone, Android or iPhone. It is the same platform as the web app, cut
to what you do with a phone in your hand: see what the day holds, time it, capture,
check off, and see why it matters. It works with no network and syncs with your
own computer whenever that can be reached.

Both phones run the same code. What an iPhone does its own way is under
[On an iPhone](#on-an-iphone).

## Put it on an Android phone

1. Start Prisms on the computer (`scripts/prisms-stack.ps1`, the desktop
   shortcut). Its last row, **Phone app**, opens <http://localhost:8787/phone>.
2. Join the same Wi-Fi with the phone, scan the code on that page, download the
   app and open the file. Android asks once whether the browser may install apps.
3. Open Prisms. It finds the computer by itself and shows a code of twelve
   characters. Compare it with the one on that page **on the computer's own screen**,
   say yes if they are the same, and sign in with your usual email and password.

The app and the computer have to be of the same age: since 2026-12-30 they only talk
over an encrypted connection, so an app from before has to be replaced by a new one.

To build the app again after changing it:

```powershell
pwsh apps/mobile/scripts/build-apk.ps1
```

It is signed with a key of your own, made on the first run and kept in
`~/.prisms/phone`. Keep that folder: Android only updates an app with one signed
by the same key.

## Put it on an iPhone

**The iPhone app has not been built or run yet.** Its Swift has never been through a
compiler, so the first build may well need repairs.

Apple lets no web page install an app, and only a Mac can build one. So:

- **With a Mac** (Xcode 16.4, or a 26; an app built from these versions with Xcode 27
  does not start on iOS 17 and older; and CocoaPods): connect the iPhone and run

  ```bash
  pnpm install
  cd apps/mobile
  rm -rf ios   # the project of an earlier time would be used as it is
  PRISMS_IOS_BUNDLE_ID=<an id of your own> npx expo run:ios --device --configuration Release
  ```

  Any Apple ID will do, but an app's id belongs to one Apple account in the world,
  so take one nobody has, such as `com.<your name>.prisms`. Signed with a free
  Apple ID the app opens for 7 days; run it again to renew. Your data stays.

- **From another computer**, with a file someone built on a Mac
  (`scripts/ios-build.sh device` makes `Prisms.ipa`): a sideloading tool signs it with
  your Apple ID and puts it on the iPhone, for the same 7 days with a free one. Such a
  tool may leave out the two extensions or their shared drawer. The app copes: it only
  has no Lock Screen timer or no "Share → Prisms" then.

- **TestFlight or the App Store** need a paid Apple account, and an app built with
  Xcode 26. This version of React Native is not made for that: move to Expo SDK 54
  or later first.

Then open Prisms and allow it to use the local network when iOS asks. It finds the
computer by itself; compare the code it shows with the one on the computer's phone page,
and sign in with your usual email and password.

## Away from home

The phone keeps working from its own database and syncs when you are back. To sync
from anywhere, put both devices on a private VPN such as Tailscale, and type the
computer's address there in *Settings → Your computer*.

## What is on it

| Tab | Holds |
|---|---|
| **Plan** | Visions, their roadmaps as a path from top to bottom (milestones, projects, outcomes, decisions), a project's tasks and hours, templates |
| **Tasks** | By project, status and date, the closed ones, and search as its own mode |
| **Today** | My Day (now, habits, what is due) and the Agenda: tap an hour to plan it, give up to five tasks one session of focus time, drag and stretch what is there |
| **Habits** | Check-offs, time goals and skills, streaks, the consistency map |
| **Journal** | A note a day with what the day held, and one a week, month and quarter with what was done in it; tags, lock |

The round **+** captures from anywhere and reads what you type (`Call the plumber
tomorrow 2pm 30m #kitchen`). A running timer sits above the tabs and outside the
app (the notification shade, or an iPhone's Lock Screen and Dynamic Island), where
it keeps counting with the app closed. Review,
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
  networks only and does not open accounts. The page to download the app from is plain
  http; everything else is TLS, also at home, and the app speaks nothing else.
- **Which computer.** At home there is nobody to vouch for a certificate, so the
  computer makes its own (`scripts/phone-tls.mjs`), once, and the phone goes by its key:
  you compare a code made from it the first time, and from then on every connection,
  the sync's and the requests', is refused unless it is made with that key
  (`ComputerTrust.kt`, `Pairing.swift`). The key is kept in `~/.prisms/phone`. Lose it
  and the phones have to be paired again. A server on the internet needs a certificate
  the phone trusts anyway.
- **Finding the computer** (`src/session/server.ts`). A laptop's address changes with
  the network. The app calls out on the Wi-Fi, and only a computer that makes the
  connection with the key this phone knows gets the sign-in. *Find it for me* and
  *Try again* also knock at every address of the network; by itself the app does not.
- **What is on the phone.** The pairing and the sign-in are in the phone's keystore. The
  database is a file of the app's own, which other apps can't read and which is left out
  of backups. It is not encrypted by Prisms: it is as safe as the phone, so set a
  screen lock.
- **Offline.** Screens only ever read the phone's own database. Changes queue on the
  phone and go out in order; what the server turns down is undone and explained in
  Review. If a sign-in ends (7 days without contact), the app says so and keeps
  working; nothing is lost.
- **Reminders** are set on the phone itself (`src/lib/reminders.tsx`), so they come
  without a network too.

### On an iPhone

- **The running timer** is a Live Activity (iOS 16.2 and later). iOS ends one after
  eight hours (it leaves the Dynamic Island at once, the Lock Screen some hours
  later) and lets an app start one only while it is on screen, so a longer timer is
  shown anew when you next open Prisms.
- **Finding the computer** goes by Bonjour: the gateway answers for `_prisms._tcp`
  (`scripts/phone-mdns.mjs`), since iOS lets no app shout on the network the way the
  Android one does.
- **Syncing** goes over streamed HTTP instead of a WebSocket: that is the connection the
  app can check the computer's key on.
- **Share → Prisms** opens the app with what was shared. iOS has no proper way for a
  share sheet to do that and has broken the usual one before; if it does again, the
  text is kept and Prisms asks about it the next time it is opened.
- **Dates** do not go through the iPhone's own formatter where a day or an hour is
  worked out: it knows only one of the names some time zones have, and follows the
  *24-Hour Time* switch even when asked not to (`src/boot/zones.ts`).
- **Backups.** The database, the preferences and the sign-in are marked to be left
  out of iCloud and computer backups, as on Android: the computer has everything,
  and two phones must not send the same changes.

Its native parts: `modules/prisms-native/ios` (Swift), the two extensions in
`targets`, and `plugins/with-ios-extensions.js`, which puts them into the Xcode
project. That project (`ios`) is generated: don't edit it. `scripts/ios-build.sh` makes
it anew every time, but `expo run:ios` uses the one that is there, so delete the folder
after changing `app.json`, the plugin, `targets` or the id.

### Look and words

They come from the web as well: `src/theme.ts` repeats the web's colour
tokens, `scripts/build-icons.mjs` turns the web's icon sprite into
`src/ui/icon-data.ts` (a test fails when it is out of date), and texts go through
the same language profiles (`tr()`).

## Work on the Android app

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
- **`modules/prisms-native`** holds the few things no library offers: the timer
  outside the app with a clock the phone ticks by itself, text shared from other
  apps, the icon's shortcuts, and finding the computer.

## Work on the iPhone app

Everything but the Swift can be written and tested anywhere. Windows can do all of
this in WSL, a Mac or Linux directly:

```bash
cd apps/mobile
npx expo prebuild --platform ios --clean --no-install      # makes the Xcode project
node scripts/check-ios-project.mjs                         # says what is wrong with it
npx expo export --platform ios --output-dir .expo-export   # bundles the JavaScript
```

(`expo prebuild` refuses iOS on Windows itself.) The Swift compiles only on a Mac, and
nothing in CI does that: a change to it is unproven until someone has built it. On a
Mac:

```bash
pnpm --filter @prisms/mobile ios        # the simulator, with Metro
bash apps/mobile/scripts/ios-build.sh simulator && pnpm --filter @prisms/mobile test:ios
```

The second line builds the app as it ships and runs it in the simulator, where
`e2e/ios.mjs` watches it from the computer's side: it starts, finds the computer, waits
to be told that it is the right one, and with that opens the database and begins to sync.

## Building the Android app on Windows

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
