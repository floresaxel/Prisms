# Working on Prisms: what is open to you, and what the tests hold on to

For whoever changes the platform next, a person or an assistant that tests all day. The
security rules are meant for strangers, not for you: on your own computer they stay out
of the way, and what is left of them is checked by tests that say what they want.

## On your own computer

Started without secrets of its own, the server uses the ones published in this repository
and knows from that that it is being developed on (`apps/server/src/local-dev.ts`). Then:

| | Locally | A real server |
|---|---|---|
| Signing up and in | as often as you like, for programs on this computer | 10 a minute per address |
| Changes of one kind | 5,000 a minute | 120 |
| Tokens, exports, imports | 1,000 a minute each | 30 |
| MCP calls | 5,000 a minute per connection | 240 |
| Pages that may talk to it | any port of this computer | the ones it is told |
| Scripts without an `Origin` | fine | refused at sign-in |
| Who can reach the API | this computer | everyone; put TLS in front |

Nothing has to be set for any of it. A phone, or anyone else on the network, gets the
right-hand column. To try a limit out, set it (`AUTH_RATE_LIMIT=10`).

**Beside someone else's running copy**, use ports of your own. Never take :3001, :5173 or
:8787 for a test: the launcher adopts whatever answers there, and shows it to its user.

```powershell
$env:PORT = '3101'; pnpm --filter @prisms/server start          # the API
$env:PRISMS_API_URL = 'http://localhost:3101'                   # the pages, in another terminal
pnpm --filter @prisms/web exec vite preview --port 5273 --strictPort
$env:PRISMS_E2E_URL = 'http://localhost:5273'                   # the browser tests, in a third
pnpm --filter @prisms/web e2e
```

A migration that is not on `main` yet wants a database of its own: `docs/E2E.md`.

## What a change has to bring along

- **A command**: an example in `apps/server/test/ownership.integration.test.ts` (TypeScript
  asks for it). The test then tries it against another account's rows by itself.
- **A table**: a place in the backup and restore, in the cleanup, or on the list of what is
  the server's own. The tests that miss it name the file. If it is private to the server,
  it must not be published to PowerSync.
- **Something kept in `localStorage`** that belongs to an account: if no id says so, its key
  goes into `packages/ui/src/model/account-state.ts`, so that it goes when they sign out.
- **A text pattern** (`matches`) runs on RE2, which has no look-around and no back-references.
- **An error for the log** goes through `errorSummary`: a failed query's own message is
  everything that was in it.
- **An editor update**: run the browser tests. Twice, only they noticed that it broke notes.

## CI

A pull request is stopped by its own tests, and by a serious hole in a package that it
brings in itself. One published overnight in something older shows on `main` and in the
weekly run, and waits there. Images are scanned there too, so a pull request is not kept
waiting for them. Actions and images are pinned; Dependabot moves them.
