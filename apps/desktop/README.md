# @prisms/desktop

Tauri v2 desktop shell (Windows + macOS). It loads the **identical `apps/web`
build** into a native WebView — no separate desktop UI. The Rust shell is in
`src-tauri/`.

## Architecture note — persistence (deviation from the build line)

The build plan says "SQLite via the Tauri SQL plugin behind the same PowerSync
interface." In practice PowerSync's local database is **not vanilla SQLite** —
it requires PowerSync's own SQLite build with the `powersync` extension loaded,
which the vanilla Tauri SQL plugin (sqlx, plain SQLite) cannot host. The
supported path is therefore the one used here: the WebView runs the existing
`@powersync/web` SDK (wa-sqlite / OPFS), which works in Tauri v2's WebView
(WebView2 / WKWebView both support OPFS). This keeps a single shared web bundle
and the *same PowerSync interface* literally — only the host (WebView vs.
browser tab) differs. OS notifications use the Tauri notification plugin via
`apps/web/src/desktop.ts` (`osNotify`, guarded by `isDesktop()`).

## Security — the app talks to its own server only (SEC-5/F8, V-26)

A script that got a foothold in the window could read your whole local database. What
it could do with it is up to the content security policy: `connect-src` lists where the
window may connect to. The policy in `src-tauri/tauri.conf.json` lists no server at all,
because the repo cannot know yours. `scripts/build.mjs`, which is what `pnpm build` runs,
adds the two addresses the bundle is built for and refuses to build without them:

```bash
VITE_API_URL=https://prisms.example.com \
VITE_POWERSYNC_URL=https://prisms.example.com/powersync \
  pnpm --filter @prisms/desktop build
```

(PowerShell: `$env:VITE_API_URL = '…'` first.) They have to be https, or on this computer.
`tauri dev` uses `devCsp`, which allows localhost and nothing else.

The local database is not encrypted by Prisms: it is as private as your account on the
computer. Turn on BitLocker or FileVault, and sign out on a computer you share, which
wipes it.

## Run / build (needs the Rust toolchain)

```bash
pnpm --filter @prisms/desktop dev      # tauri dev — builds web + opens the window
pnpm --filter @prisms/desktop build    # tauri build — packaged installers
pnpm --filter @prisms/desktop tauri icon ./icon.png   # generate src-tauri/icons/*
```

Prereqs: Rust (≥1.77), and the platform WebView/build tools (WebView2 +
MSVC on Windows; Xcode CLT on macOS).

> Note: this repo's build environment (Windows + WSL for the Docker server
> stack only) does **not** have the Rust toolchain, so the Tauri build and the
> `tauri-driver` e2e (`e2e/worklist-offline.e2e.ts`) are committed but
> **unrun**. The desktop package is gate-verified by
> `pnpm turbo lint typecheck test` (the TS side) and reuses the web app, which
> is itself fully Playwright-verified. Icons must be generated (`tauri icon`)
> before a real `tauri build`.

## DoD (tauri-driver)

`e2e/worklist-offline.e2e.ts` (WebdriverIO + `tauri-driver`) mirrors S16's
offline worklist loop in the packaged window and checks an OS notification —
run on a machine with the Tauri toolchain + a packaged debug build.
