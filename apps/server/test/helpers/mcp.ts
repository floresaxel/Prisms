/**
 * An API on a throwaway database, with the official MCP client talking to it
 * in-process: what the client sends is what Claude would send.
 */
import { randomUUID } from 'node:crypto';

import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { runMigrations } from '@prisms/db';
import postgres from 'postgres';

import { createApp, type PrismsServer } from '../../src/app';
import { DEV_AUTH_SECRET, DEV_POWERSYNC_SECRET } from '../../src/env';

export interface Account {
  userId: string;
  cookie: string;
}
/** A tool's answer, parsed. Tests read into it freely. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Answer = any;

export interface Assistant {
  client: Client;
  /** Call a tool that has to work; its parsed answer. */
  call(name: string, args?: Record<string, unknown>): Promise<Answer>;
  /** Call a tool that has to be refused; what it said. */
  refused(name: string, args?: Record<string, unknown>): Promise<string>;
}

export class McpHarness {
  private constructor(
    readonly server: PrismsServer,
    readonly sql: postgres.Sql,
    private readonly adminUrl: string,
    private readonly dbName: string,
  ) {}

  static async start(adminUrl: string, name: string): Promise<McpHarness> {
    const dbName = `prisms_mcp_${name}_${Date.now().toString(36)}`;
    const admin = postgres(adminUrl, { max: 1, onnotice: () => undefined });
    await admin.unsafe(`CREATE DATABASE ${dbName}`);
    await admin.end();
    const url = new URL(`/${dbName}`, adminUrl).toString();
    await runMigrations(url);
    const server = createApp({
      databaseUrl: url,
      baseUrl: 'http://localhost',
      betterAuthSecret: DEV_AUTH_SECRET,
      powersync: { secret: DEV_POWERSYNC_SECRET, kid: 'powersync-dev', audience: 'powersync-dev', ttlSeconds: 300 },
      rateLimit: { limit: 10_000, windowMs: 60_000 },
      authRateLimit: { limit: 10_000, windowMs: 60_000 },
      quiet: true,
    });
    return new McpHarness(server, postgres(url, { max: 2, onnotice: () => undefined }), adminUrl, dbName);
  }

  async stop(): Promise<void> {
    await this.server.close();
    await this.sql.end();
    const admin = postgres(this.adminUrl, { max: 1, onnotice: () => undefined });
    await admin.unsafe(`DROP DATABASE IF EXISTS ${this.dbName} WITH (FORCE)`);
    await admin.end();
  }

  async account(): Promise<Account> {
    const res = await this.server.app.request('/api/auth/sign-up/email', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Test', email: `${randomUUID()}@prisms.test`, password: 'demo-password-123' }),
    });
    const { user } = (await res.json()) as { user: { id: string } };
    return { userId: user.id, cookie: res.headers.getSetCookie().map((x) => x.split(';')[0]!).join('; ') };
  }

  async token(who: Account, access: 'read' | 'write' = 'write', name = 'Test assistant'): Promise<{ token: string; id: string }> {
    const res = await this.server.app.request('/api/mcp/tokens', { method: 'POST', headers: { 'content-type': 'application/json', cookie: who.cookie }, body: JSON.stringify({ name, access }) });
    const body = (await res.json()) as { token: string; connection: { id: string } };
    return { token: body.token, id: body.connection.id };
  }

  /** What the apps upload, as a device of this user. */
  async upload(who: Account, commands: { name: string; payload: Record<string, unknown> }[], at = Date.now()): Promise<void> {
    const res = await this.server.app.request('/sync/upload', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: who.cookie },
      body: JSON.stringify({ device_id: 'web-test', commands: commands.map((c, i) => ({ id: randomUUID(), name: c.name, hlc: `${(at + i).toString(16).padStart(12, '0')}-0000-web-test`, payload: c.payload, schema_version: 1 })) }),
    });
    const body = (await res.json()) as { results: { result: string; reject_reason?: string }[] };
    const bad = body.results.find((r) => r.result !== 'applied');
    if (bad) throw new Error(`upload refused: ${bad.reject_reason}`);
  }

  async connect(token: string, mode: 'legacy' | 'auto' = 'auto'): Promise<Assistant> {
    const transport = new StreamableHTTPClientTransport(new URL('http://localhost/api/mcp'), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
      fetch: async (url, init) => this.server.app.request(url instanceof URL ? url.href : url, init as RequestInit),
    });
    const client = new Client({ name: 'test', version: '1' }, { versionNegotiation: { mode } });
    await client.connect(transport);
    const raw = async (name: string, args: Record<string, unknown>) => {
      const res = await client.callTool({ name, arguments: args });
      return { text: (res.content as { text: string }[])[0]!.text, failed: res.isError === true };
    };
    return {
      client,
      call: async (name, args = {}) => {
        const { text, failed } = await raw(name, args);
        if (failed) throw new Error(`${name} was refused: ${text}`);
        return JSON.parse(text) as Answer;
      },
      refused: async (name, args = {}) => {
        const { text, failed } = await raw(name, args);
        if (!failed) throw new Error(`${name} was meant to be refused, and answered ${text.slice(0, 300)}`);
        return text;
      },
    };
  }
}
