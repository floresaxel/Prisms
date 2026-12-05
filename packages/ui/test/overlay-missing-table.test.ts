/**
 * A held write on a table this build does not have must not stop uploads.
 *
 * Real shape of the bug (2026-12-01): a branch build ran `timezone.change`,
 * whose overlay effect inserts into `timezone_changes`. The server applied it,
 * but the row never synced back, so the effect stayed held. The device then
 * reloaded into a build WITHOUT that table. `reconcileConfirmed` ran
 * `SELECT * FROM timezone_changes`, SQLite threw "no such table", and because
 * the uploader reconciles BEFORE it sends, every later write stayed on the
 * device behind a "syncing…" chip, with nothing in the console.
 *
 * Real SQLite, so the actual `createSqlOverlayStore` statements run and the
 * error is the one SQLite really raises.
 */
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSqlOverlayStore, uploadClientCommands, type OverlayStore, type SqlExecutor } from '../src/index';
import type { ClientCommand, OverlayEffect } from '@prisms/core';

let db: Database.Database;
let store: OverlayStore;

beforeEach(() => {
  db = new Database(':memory:');
  // Note: NO timezone_changes table — this build's schema does not have it.
  db.exec(`
    CREATE TABLE client_commands (id TEXT PRIMARY KEY, name TEXT, hlc TEXT, payload TEXT, status TEXT, created_at TEXT, reject_code TEXT, reject_reason TEXT, command_version INTEGER, schema_version INTEGER, client_version TEXT, depends_on TEXT);
    CREATE TABLE overlay_effects (id TEXT PRIMARY KEY, command_id TEXT, hlc TEXT, table_name TEXT, row_id TEXT, op TEXT, fields TEXT, seq INTEGER, created_at TEXT);
    CREATE TABLE nodes (id TEXT PRIMARY KEY, title TEXT, last_modified_by_command_id TEXT, deleted_at TEXT);
  `);
  const run = async (sql: string, params: unknown[] = []): Promise<void> => {
    db.prepare(sql).run(...(params as never[]));
  };
  const all = async <T,>(sql: string, params: unknown[] = []): Promise<T[]> => db.prepare(sql).all(...(params as never[])) as T[];
  const tx = { execute: run, getAll: all };
  const exec: SqlExecutor = { execute: run, getAll: all, writeTransaction: async (fn) => fn(tx) };
  store = createSqlOverlayStore(exec);
});
afterEach(() => {
  db.close();
  vi.restoreAllMocks();
});

const TZ_CMD = '01a00845-689d-70f2-8e93-ac371cfc7dbf';
const RENAME = '01a00845-68e3-7be3-a4b0-406f4c1ee1dc';
const OTHER = '01a00845-6900-7000-8000-000000000001';

const cmd = (id: string, name: string, hlc: string): ClientCommand => ({
  id, name, hlc, payload: { id }, status: 'pending', created_at: '2026-12-01T00:00:00.000Z',
});
const tzEffect: OverlayEffect = {
  command_id: TZ_CMD, hlc: 'hlc-1', table: 'timezone_changes', row_id: 'tz-1', op: 'insert', seq: 0,
  fields: { to_timezone: 'America/New_York' },
};
const nodeEffect = (commandId: string, hlc: string, rowId: string): OverlayEffect => ({
  command_id: commandId, hlc, table: 'nodes', row_id: rowId, op: 'update', seq: 0, fields: { title: 'Renamed' },
});
const statusOf = (id: string) => (db.prepare('SELECT status FROM client_commands WHERE id = ?').get(id) as { status: string } | undefined)?.status;

describe('reconcileConfirmed with an effect on a table this build does not have', () => {
  it('does not throw, and drops the stranded overlay (the server already has it)', async () => {
    await store.enqueue(cmd(TZ_CMD, 'timezone.change', 'hlc-1'), [tzEffect]);
    await store.markApplied(TZ_CMD);

    const { cleared } = await store.reconcileConfirmed();
    expect(cleared).toEqual([TZ_CMD]);
    expect(statusOf(TZ_CMD)).toBeUndefined();
    expect(db.prepare('SELECT count(*) AS n FROM overlay_effects').get()).toEqual({ n: 0 });
  });

  it("still waits on the command's OTHER effects that have not arrived", async () => {
    // timezone.change also updates a table this build does have; that part is
    // checked as usual, and the missing table does not wave it through.
    await store.enqueue(cmd(TZ_CMD, 'timezone.change', 'hlc-1'), [tzEffect, { ...nodeEffect(TZ_CMD, 'hlc-1', 'n-1'), seq: 1 }]);
    await store.markApplied(TZ_CMD);

    expect((await store.reconcileConfirmed()).cleared).toEqual([]);
    expect(statusOf(TZ_CMD)).toBe('applied');

    db.prepare('INSERT INTO nodes (id, title, last_modified_by_command_id) VALUES (?,?,?)').run('n-1', 'Renamed', TZ_CMD);
    expect((await store.reconcileConfirmed()).cleared).toEqual([TZ_CMD]);
  });

  it('still reconciles the other applied commands in the same pass', async () => {
    await store.enqueue(cmd(TZ_CMD, 'timezone.change', 'hlc-1'), [tzEffect]);
    await store.enqueue(cmd(OTHER, 'node.rename', 'hlc-2'), [nodeEffect(OTHER, 'hlc-2', 'n-2')]);
    await store.markApplied(TZ_CMD);
    await store.markApplied(OTHER);
    db.prepare('INSERT INTO nodes (id, title, last_modified_by_command_id) VALUES (?,?,?)').run('n-2', 'Renamed', OTHER);

    expect((await store.reconcileConfirmed()).cleared.sort()).toEqual([OTHER, TZ_CMD].sort());
  });
});

describe('uploadClientCommands behind a stranded overlay', () => {
  it('uploads the pending queue (the device-stuck case)', async () => {
    await store.enqueue(cmd(TZ_CMD, 'timezone.change', 'hlc-1'), [tzEffect]);
    await store.markApplied(TZ_CMD);
    await store.enqueue(cmd(RENAME, 'node.rename', 'hlc-2'), [nodeEffect(RENAME, 'hlc-2', 'n-1')]);

    const fetch = vi.fn(async (_url: string, init: RequestInit) => {
      const sent = JSON.parse(init.body as string) as { commands: { id: string }[] };
      return new Response(JSON.stringify({ results: sent.commands.map((c) => ({ id: c.id, result: 'applied' })) }), { status: 200 });
    });
    const summary = await uploadClientCommands({ store, apiBaseUrl: 'http://api.test', deviceId: 'web-1', fetch: fetch as never });

    expect(fetch).toHaveBeenCalledTimes(1);
    expect((JSON.parse(fetch.mock.calls[0]![1].body as string) as { commands: { id: string }[] }).commands.map((c) => c.id)).toEqual([RENAME]);
    expect(summary.applied).toBe(1);
    expect(statusOf(RENAME)).toBe('applied');
  });

  it('uploads even when reconciliation itself fails', async () => {
    await store.enqueue(cmd(RENAME, 'node.rename', 'hlc-2'), [nodeEffect(RENAME, 'hlc-2', 'n-1')]);
    const broken: OverlayStore = { ...store, reconcileConfirmed: async () => { throw new Error('disk I/O error'); } };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const fetch = vi.fn(async (_url: string, init: RequestInit) => {
      const sent = JSON.parse(init.body as string) as { commands: { id: string }[] };
      return new Response(JSON.stringify({ results: sent.commands.map((c) => ({ id: c.id, result: 'applied' })) }), { status: 200 });
    });
    await uploadClientCommands({ store: broken, apiBaseUrl: 'http://api.test', deviceId: 'web-1', fetch: fetch as never });

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not reconcile'), expect.any(Error));
  });
});
