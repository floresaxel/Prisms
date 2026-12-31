/**
 * Fast API registration + optional pre-navigation seeding for Playwright e2e specs.
 * Avoids driving the full Login/Register UI form on every test (dod.spec.ts and
 * s16.spec.ts still cover the interactive Register screen).
 */
import { expect, type Page } from '@playwright/test';

export interface FastRegisterOptions {
  name?: string;
  email?: string;
  password?: string;
  /** Optional commands uploaded via `/sync/upload` BEFORE navigating so PowerSync delivers them on initial sync. */
  commands?: unknown[];
  /** Route to open after auth (defaults to `'/'`). */
  route?: string;
  /** Timeout for `sync-state` visibility (defaults to 30_000ms). */
  syncTimeoutMs?: number;
}

export interface FastRegisterResult {
  email: string;
  password: string;
  user: { id: string; email: string; name: string };
}

export async function registerFast(
  page: Page,
  tag: string,
  opts: FastRegisterOptions = {},
): Promise<FastRegisterResult> {
  const baseURL = process.env.PRISMS_E2E_URL ?? 'http://localhost:5173';
  const origin = new URL(baseURL).origin;
  const email = opts.email ?? `e2e-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@prisms.test`;
  const password = opts.password ?? 'e2e-password-123';
  const name = opts.name ?? `${tag} User`;

  const res = await page.request.post(`${origin}/api/auth/sign-up/email`, {
    headers: { origin, 'content-type': 'application/json' },
    data: { name, email, password },
  });
  expect(res.ok(), `sign-up failed (${res.status()}): ${await res.text()}`).toBeTruthy();
  const body = (await res.json()) as { user: { id: string; email: string; name: string } };

  if (opts.commands && opts.commands.length > 0) {
    const seed = await page.request.post(`${origin}/sync/upload`, {
      headers: { origin, 'content-type': 'application/json' },
      data: { device_id: 'e2e-seed', commands: opts.commands },
    });
    expect(seed.ok(), `seed upload failed (${seed.status()}): ${await seed.text()}`).toBeTruthy();
    // an upload with refused commands in it still answers 200
    const { results } = (await seed.json()) as { results: { result: string }[] };
    expect(results.filter((r) => r.result === 'rejected'), 'seed commands were rejected').toEqual([]);
  }

  await page.goto(opts.route ?? '/');
  await expect(page.getByTestId('sync-state')).toBeVisible({ timeout: opts.syncTimeoutMs ?? 30_000 });
  return { email, password, user: body.user };
}
