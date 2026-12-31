/**
 * How the MCP tools change anything: the same named commands every client uploads,
 * through the same dispatcher — so ownership, the §6.7 invariants, automations and
 * the command log apply exactly as they do to the apps, and an assistant can do
 * nothing the user could not.
 *
 * The clock: a field is won by the write with the latest HLC (§7.3). A tool reads
 * the rows as the server has them and means to change what it read, so each command
 * is stamped after the last write to the rows it names — even one from a device
 * whose clock runs ahead, which this server's own time might not beat.
 */
import {
  asEpochMillis,
  hlcEncode,
  hlcParse,
  hlcTick,
  mergeHlc,
  ROW_SCHEMA_VERSION,
  uuidV7,
  type CommandName,
  type CommandOutcome,
  type Hlc,
} from '@prisms/core';
import { tables } from '@prisms/db';
import { randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';

import type { Dispatcher } from '../dispatcher';
import { ToolError } from './values';

export interface Command {
  name: CommandName;
  payload: Record<string, unknown>;
}

export interface WriterOptions {
  db: PostgresJsDatabase;
  dispatcher: Dispatcher;
  userId: string;
  deviceId: string;
  /** Written on every command, so the history says which assistant did it. */
  clientVersion: string;
}

/** The upload contract's own ceiling (uploadRequestSchema). */
const MAX_BATCH = 100;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TABLE_NAMES = Object.keys(tables);

/** What a rejection code means for whoever is calling, beyond the server's own reason. */
const HINTS: Partial<Record<string, string>> = {
  E_BLOCKED_TASK: 'Something it waits on is not done. Clock in with force: true to start it anyway.',
  E_COMPLETION_BLOCKED: 'A dependency has to be finished first: see depends_on in get_item.',
  E_DONE_IMMUTABLE: 'The task is done. Reopen it first (complete_tasks with done: false).',
  E_ANCHORED_IMMUTABLE: 'The block is locked in place. Unlock it first (update_block with locked: false).',
  E_MAX_VISIONS: 'Delete or finish a vision first.',
  E_TIMER_LIMIT: 'Clock out of something first.',
  E_CYCLE: 'The two would wait on each other.',
};

export class Writer {
  private last: Hlc | null = null;
  /** Every command applied so far in this call. */
  readonly applied: string[] = [];

  constructor(private readonly o: WriterOptions) {}

  get deviceId(): string {
    return this.o.deviceId;
  }

  /** Time-ordered id for a new row. */
  newId(): string {
    return uuidV7({ now: () => asEpochMillis(Date.now()) }, { randomBytes: (n) => new Uint8Array(randomBytes(n)) });
  }

  /** Run commands that build on one another: the first that is refused stops the rest and throws. */
  async run(...commands: Command[]): Promise<void> {
    for (let i = 0; i < commands.length; i += MAX_BATCH) {
      const chunk = commands.slice(i, i + MAX_BATCH);
      const results = await this.upload(chunk, true);
      const bad = results.findIndex((r) => r.result === 'rejected');
      if (bad < 0) continue;
      const done = this.applied.length;
      throw new ToolError(`${describe(chunk[bad]!, results[bad]!)}${done > 0 ? ` Already done in this call: ${this.applied.join(', ')}.` : ''}`);
    }
  }

  /** Run commands that stand alone: each one's refusal, or null where it was applied. */
  async each(commands: readonly Command[]): Promise<(string | null)[]> {
    const out: (string | null)[] = [];
    for (let i = 0; i < commands.length; i += MAX_BATCH) {
      const chunk = commands.slice(i, i + MAX_BATCH);
      const results = await this.upload(chunk, false);
      results.forEach((r, k) => out.push(r.result === 'rejected' ? describe(chunk[k]!, r) : null));
    }
    return out;
  }

  private async upload(commands: readonly Command[], chained: boolean): Promise<CommandOutcome[]> {
    await this.observe(commands);
    const now = asEpochMillis(Date.now());
    let prev: string | null = null;
    const envelopes = commands.map((c) => {
      this.last = hlcTick(this.last, now, this.o.deviceId);
      const id = this.newId();
      const envelope = {
        id,
        name: c.name,
        hlc: hlcEncode(this.last),
        payload: c.payload,
        schema_version: ROW_SCHEMA_VERSION,
        client_version: this.o.clientVersion,
        ...(chained && prev !== null ? { depends_on: [prev] } : {}),
      };
      prev = id;
      return envelope;
    });
    const res = await this.o.dispatcher.handleUpload(this.o.userId, { device_id: this.o.deviceId, commands: envelopes });
    if (res.kind === 'rate_limited') {
      throw new ToolError(`Too many ${res.verb} changes in a minute. Try again in ${res.retryAfterSeconds} seconds.`);
    }
    if (res.kind === 'parse_error') throw new ToolError(`The change could not be read: ${JSON.stringify(res.issues).slice(0, 500)}`);
    res.results.forEach((r, i) => {
      if (r.result === 'applied') this.applied.push(commands[i]!.name);
    });
    return res.results;
  }

  /** Move this call's clock past the last write to every row the commands name. */
  private async observe(commands: readonly Command[]): Promise<void> {
    const ids = new Set<string>([this.o.userId]);
    for (const c of commands) for (const v of Object.values(c.payload)) if (typeof v === 'string' && UUID.test(v)) ids.add(v);
    const rows = (await this.o.db.execute(
      sql`SELECT max(hlc COLLATE "C") AS hlc FROM command_field_versions
          WHERE table_name IN (${sql.join(TABLE_NAMES.map((t) => sql`${t}`), sql`, `)})
            AND row_id IN (${sql.join([...ids].map((id) => sql`${id}::uuid`), sql`, `)})
            AND user_id = ${this.o.userId}`,
    )) as unknown as { hlc: string | null }[];
    const seen = rows[0]?.hlc ? hlcParse(rows[0].hlc) : null;
    if (seen?.ok) this.last = mergeHlc(this.last, seen.value, asEpochMillis(Date.now()), this.o.deviceId);
  }
}

function describe(c: Command, r: CommandOutcome): string {
  const code = r.reject_code ?? 'E_INTERNAL';
  // the reason names rows by id and cites the spec's section: neither helps the caller act
  const reason = (r.reject_reason ?? 'refused').replace(/\s*\((?:§[\d.a-z]+|I\d+)\)/g, '').replace(/\.$/, '');
  const hint = HINTS[code];
  return `Not done: ${reason} (${c.name}, ${code}).${hint ? ` ${hint}` : ''}`;
}
