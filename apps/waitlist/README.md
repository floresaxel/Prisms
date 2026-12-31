# Prisms Pre-Launch Waitlist

Standalone pre-launch landing page, double opt-in waitlist API, and tiered Founding Member perk ledger built for **Cloudflare Pages + Hono + Neon Postgres + Resend + Cloudflare Turnstile**.

## Features

- Double opt-in email confirmation with SHA-256 hashed single-use tokens (24h expiry).
- Atomic Founding Member numbering (`#1` to `#500` receive `founding_500`, subsequent confirmed sign-ups receive `early_bird`).
- Canonical email deduplication (strips Gmail dots/`+tags` and provider `+tags` for perk slots and referral credit while delivering to the exact address submitted).
- Referral link system (`?ref=CODE`) that upgrades `early_bird` members to `founding_referral` after 3 confirmed friends.
- Anti-abuse protections: invisible Cloudflare Turnstile verification, honeypot field, rate limiting (KV in production, memory in dev), disposable domain denylist, and anti-enumeration responses.
- Deliverability basics: RFC 8058 `List-Unsubscribe` / `List-Unsubscribe-Post` one-click headers, one-click unsubscribe endpoint, and Svix HMAC-SHA256 verified Resend bounce/complaint webhooks.
- Atomic launch-day redemption SQL in [`sql/redeem-perk.sql`](sql/redeem-perk.sql) supporting both automatic verified-email matching and fallback single-use claim links.

## Local Development (Zero Keys Required)

```bash
pnpm --filter @prisms/waitlist dev
```

Vite serves the landing page on `http://localhost:5175` and automatically mounts the same Hono API (`src/api/app.ts`) at `/api/*` using an in-memory repository and dev email provider. After submitting an email, the UI shows a local preview confirmation link so you can test confirmation, member numbering, referral links, and platform preferences immediately without external credentials.

## Production Setup

### 1. Neon Postgres Migration

1. Create a Neon Postgres project and copy the connection URL (`DATABASE_URL`).
2. Run the schema migration:

```bash
DATABASE_URL="postgresql://..." pnpm --filter @prisms/waitlist db:migrate
```

This creates `waitlist_confirmed_seq` and `waitlist_signups` with uniqueness and check constraints.

### 2. Resend Domain Authentication & Webhook

1. Add a dedicated sending subdomain in Resend (for example `mail.prisms.app`) and publish the SPF, DKIM, and DMARC DNS records Resend provides.
2. Create an API key (`RESEND_API_KEY`) and optional Audience (`RESEND_AUDIENCE_ID`).
3. Create a webhook pointing to `https://<your-domain>/api/webhooks/resend` subscribed to `email.bounced` and `email.complained`. Save its signing secret as `RESEND_WEBHOOK_SECRET`.

### 3. Cloudflare Turnstile

Create a Turnstile widget (Invisible or Managed) for your landing domain. Store:
- Site key in build env: `VITE_TURNSTILE_SITE_KEY`
- Secret key in Functions secret: `TURNSTILE_SECRET_KEY`

### 4. Cloudflare Pages Deployment

Configure a Cloudflare Pages project pointing to the monorepo:
- **Root directory:** `apps/waitlist` (or run from repo root with filter)
- **Build command:** `pnpm --filter @prisms/waitlist build`
- **Build output directory:** `dist`
- **Environment variables (Build):** `VITE_TURNSTILE_SITE_KEY`
- **Environment variables / Secrets (Functions):** `DATABASE_URL`, `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, `RESEND_WEBHOOK_SECRET`, `RESEND_AUDIENCE_ID` (optional), `TURNSTILE_SECRET_KEY`, `PUBLIC_SITE_URL`, `FOUNDING_CAP=500`, `REFERRAL_GOAL=3`
- **Optional KV binding:** bind a KV namespace as `RATE_LIMIT_KV` for distributed edge rate limiting.

## Launch Day Workflow

1. Preview the first wave of confirmed recipients (dry-run by default):

```bash
DATABASE_URL="postgresql://..." pnpm --filter @prisms/waitlist launch:wave --limit 200 --dry-run
```

2. Dispatch the wave (generates single-use claim tokens, stores `claim_token_hash`, sends invite emails, sets `notified_at`):

```bash
DATABASE_URL="postgresql://..." \
RESEND_API_KEY="re_..." \
RESEND_FROM_EMAIL="Prisms <hello@mail.prisms.app>" \
PUBLIC_SITE_URL="https://prisms.app" \
PUBLIC_APP_CLAIM_URL="https://app.prisms.app/claim" \
pnpm --filter @prisms/waitlist launch:wave --limit 200 --send
```

3. Redeem perks inside the production app using the atomic SQL in [`sql/redeem-perk.sql`](sql/redeem-perk.sql):
   - **Path A (Primary):** automatically after a new user verifies their email address.
   - **Path B (Fallback):** when an authenticated user opens `/claim?token=<rawToken>`.
