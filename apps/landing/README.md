# Prisms promotional site

Static, zero-dependency marketing site for Prisms — plain HTML + CSS + a small
scene engine (`site.js`) that plays looping product "recordings" (fake cursor,
task check-off, timer, agenda commit, kanban drag, two-device sync, automation
firing) when a scene scrolls into view. No build step, no package.json —
invisible to pnpm/turbo/CI.

Pages:

- `index.html` — hero with an animated My Day app-window playback, product-tour
  teasers, "why Prisms" grid, closing CTA.
- `features.html` — the full tour: structure (tree + Gantt), kanban by date,
  agenda, habits + journal, automations. Anchors: `#plan` `#board` `#agenda`
  `#habits` `#automations`.
- `platforms.html` — two-device offline→sync convergence playback, web/desktop/
  mobile cards, sync guarantees.
- `self-host.html` — 3-step quickstart, compose snippet, stack chips, hardware
  callout, trust/portability lists, FAQ.

Notes:

- Design tokens are copied from `packages/ui/src/theme.css` so the mockups
  match the real app; keep them in sync if the app re-themes.
- Logos follow `docs/brand/README.md`: the nav, footer and app-window mockups
  use the **simple, three-door** mark (the `#m-simple` symbol in each page's
  sprite); the **full, four-door** mark is drawn inline, large, in the hero
  only (it is for 32 px and up). `favicon.svg` is generated.
- `prefers-reduced-motion` renders every scene as its static final state.
- Preview locally: the `landing` entry in `.claude/launch.json`
  (`npx http-server apps/landing -p 4174`).
- Deploy: copy the folder to any static host (nginx/Caddy/Pages). Self-contained:
  the two fonts are in `fonts/`, and a visit asks nobody else for anything.
- No inline scripts and nothing from elsewhere, so the pages carry a strict
  content security policy (a `<meta>` in each). A page cannot say all of it about
  itself: where the host lets you set headers, send these too.

  ```nginx
  add_header Content-Security-Policy "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" always;
  add_header X-Content-Type-Options "nosniff" always;
  add_header X-Frame-Options "DENY" always;
  add_header Referrer-Policy "strict-origin-when-cross-origin" always;
  add_header Permissions-Policy "camera=(), microphone=(), geolocation=()" always;
  add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always; # over https only
  ```
