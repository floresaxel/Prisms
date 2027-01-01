/** The MCP endpoint: who gets in, what a token allows, both protocol eras, and that the tools cover Prisms. */
import { readFileSync } from 'node:fs';

import { COMMAND_NAMES, type CommandName } from '@prisms/core';
import { loadRootEnv } from '@prisms/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { TOOLS } from '../src/mcp/server';
import { McpHarness, type Account } from './helpers/mcp';

loadRootEnv();
const adminUrl = process.env.PRISMS_DB_TEST_URL;

describe('the tools cover the command catalog', () => {
  // only run_commands reaches these: diagram groups and folding, which no screen shows
  // any more, and retyping a node in place, which no app offers
  const RAW_ONLY: CommandName[] = ['node.retype', 'layout.set_collapsed', 'group.create', 'group.update', 'group.delete'];

  it('every command has a tool of its own, or is listed here as raw only', () => {
    const covered = new Set(TOOLS.filter((t) => t.name !== 'run_commands').flatMap((t) => t.commands ?? []));
    expect(COMMAND_NAMES.filter((n) => !covered.has(n)).sort()).toEqual([...RAW_ONLY].sort());
  });

  it('docs/MCP.md lists every tool, on the right side, and the right numbers', () => {
    const doc = readFileSync(new URL('../../../docs/MCP.md', import.meta.url), 'utf8');
    const rows = doc.split(/\r?\n/).filter((l) => l.startsWith('| ')).map((l) => l.split('|').map((x) => x.trim()));
    const named = (cell: string | undefined): string[] => [...(cell ?? '').matchAll(/`([a-z_]+)`/g)].map((m) => m[1]!);
    const of = (access: 'read' | 'write') => TOOLS.filter((t) => t.access === access).map((t) => t.name).sort();
    expect(rows.flatMap((r) => named(r[2])).sort()).toEqual(of('read'));
    expect(rows.flatMap((r) => named(r[3])).sort()).toEqual(of('write'));
    expect(doc).toContain(`the ${of('read').length} tools that`);
    expect(doc).toContain(`gets all ${TOOLS.length}`);
  });

  it('names are unique, and what changes something says so', () => {
    expect(new Set(TOOLS.map((t) => t.name)).size).toBe(TOOLS.length);
    for (const t of TOOLS) {
      expect(t.name).toMatch(/^[a-z][a-z_]{2,40}$/);
      expect(t.description.length, t.name).toBeGreaterThan(40);
      if (t.commands?.length) expect(t.access, t.name).toBe('write');
    }
  });
});

describe.skipIf(!adminUrl)('MCP access', () => {
  let h: McpHarness;
  let me: Account;

  beforeAll(async () => {
    h = await McpHarness.start(adminUrl!, 'access');
    me = await h.account();
  });
  afterAll(() => h?.stop());

  const post = (headers: Record<string, string>) =>
    h.server.app.request('/api/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });

  it('lets nobody in without a token, whatever else they carry', async () => {
    const none = await post({});
    expect(none.status).toBe(401);
    expect(none.headers.get('www-authenticate')).toContain('Bearer');
    expect((await post({ authorization: 'Bearer prisms_mcp_made-up' })).status).toBe(401);
    // a signed-in browser is not a connection: the session cookie does not count
    expect((await post({ cookie: me.cookie })).status).toBe(401);
  });

  it('shows a token once, keeps only its hash, and stops it when revoked', async () => {
    const { token, id } = await h.token(me, 'write', 'Laptop');
    expect((await post({ authorization: `Bearer ${token}` })).status).toBe(200);
    const list = async () => (await (await h.server.app.request('/api/mcp/tokens', { headers: { cookie: me.cookie } })).json()) as { tokens: Record<string, unknown>[] };
    const mine = (await list()).tokens.find((t) => t['id'] === id)!;
    expect(mine).toMatchObject({ name: 'Laptop', access: 'write', hint: token.slice(-4) });
    expect(mine['last_used_at']).not.toBeNull();
    expect(JSON.stringify(await list())).not.toContain(token);
    expect(JSON.stringify(await h.sql`SELECT * FROM mcp_tokens`)).not.toContain(token);

    const other = await h.account();
    const revoke = (cookie: string) => h.server.app.request(`/api/mcp/tokens/${id}`, { method: 'DELETE', headers: { cookie } });
    expect((await revoke(other.cookie)).status).toBe(404); // someone else's
    expect((await post({ authorization: `Bearer ${token}` })).status).toBe(200);
    expect((await revoke(me.cookie)).status).toBe(200);
    expect((await post({ authorization: `Bearer ${token}` })).status).toBe(401);
    expect((await list()).tokens).toEqual([]);
  });

  it('no other page can make or end a connection with the user’s session (V-13)', async () => {
    const { id, token } = await h.token(me);
    const ask = (path: string, method: string, headers: Record<string, string>, body?: string) => h.server.app.request(`/api/mcp/tokens${path}`, { method, headers: { cookie: me.cookie, ...headers }, ...(body && { body }) });
    // a form on a page of the same site: the cookie goes along, and nobody asks first
    expect((await ask('', 'POST', { 'content-type': 'text/plain', 'sec-fetch-site': 'same-site', origin: 'http://evil.example' }, '{"name":"backdoor"}')).status).toBe(403);
    expect((await ask('', 'POST', { 'content-type': 'text/plain' }, '{"name":"backdoor"}')).status).toBe(415);
    expect((await ask(`/${id}`, 'DELETE', { origin: 'http://evil.example' })).status).toBe(403);
    expect((await ask('', 'GET', { origin: 'http://evil.example' })).status).toBe(403);
    expect((await post({ authorization: `Bearer ${token}` })).status).toBe(200);
    expect(JSON.stringify(await h.sql`SELECT name FROM mcp_tokens`)).not.toContain('backdoor');
  });

  it('answers with nothing for a browser or a proxy to keep (V-14)', async () => {
    const { token } = await h.token(me);
    expect((await post({ authorization: `Bearer ${token}` })).headers.get('cache-control')).toContain('no-store');
  });

  it('a token cannot manage tokens', async () => {
    const { token } = await h.token(me);
    const auth = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
    expect((await h.server.app.request('/api/mcp/tokens', { headers: auth })).status).toBe(401);
    expect((await h.server.app.request('/api/mcp/tokens', { method: 'POST', headers: auth, body: '{"name":"x"}' })).status).toBe(401);
  });

  it.each(['legacy', 'auto'] as const)('serves the %s protocol: tools, prompts and resources', async (mode) => {
    const { client, call } = await h.connect((await h.token(me)).token, mode);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(TOOLS.map((t) => t.name).sort());
    for (const t of tools) expect(t.inputSchema.type, t.name).toBe('object');
    expect(client.getInstructions()).toContain('get_today');
    expect((await call('get_settings')).timezone).toBe('America/New_York');

    const { prompts } = await client.listPrompts();
    expect(prompts.map((p) => p.name)).toEqual(expect.arrayContaining(['plan_my_day', 'weekly_review', 'clear_inbox', 'break_down_project']));
    const p = await client.getPrompt({ name: 'break_down_project', arguments: { project: 'Garden' } });
    expect(JSON.stringify(p.messages)).toContain('Garden');

    const guide = await client.readResource({ uri: 'prisms://guide' });
    expect(JSON.stringify(guide.contents)).toContain('How Prisms works');
    const today = await client.readResource({ uri: 'prisms://today' });
    expect(JSON.parse((today.contents[0] as { text: string }).text)).toHaveProperty('day');
  });

  it('a read-only token has no tool that changes anything', async () => {
    const { client, call } = await h.connect((await h.token(me, 'read')).token);
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toEqual(TOOLS.filter((t) => t.access === 'read').map((t) => t.name));
    expect(names).toContain('get_plan');
    await call('get_plan');
    const attempt = await client.callTool({ name: 'capture', arguments: { items: [{ title: 'no' }] } }).then((r) => r.isError === true, () => true);
    expect(attempt).toBe(true);
    expect(await h.sql`SELECT count(*)::int AS n FROM nodes WHERE node_type = 'activity'`).toMatchObject([{ n: 0 }]);
  });

  it('one account never reaches another', async () => {
    const other = await h.account();
    const mine = await h.connect((await h.token(me)).token);
    const theirs = await h.connect((await h.token(other)).token);
    const { captured } = await mine.call('capture', { items: [{ title: 'Private thought' }] });
    const id = captured[0].id as string;
    expect((await theirs.call('search', { query: 'Private' })).results).toEqual([]);
    expect(await theirs.refused('get_item', { item: id })).toContain('There is no');
    expect(await theirs.refused('complete_tasks', { tasks: [id] })).toContain('There is no');
    // even the raw commands are held to the owner
    // …and a row of somebody else's reads like one that is not there (security audit, V-02)
    const rename = (of: string) => theirs.refused('run_commands', { commands: [{ name: 'node.rename', payload: { id: of, title: 'taken' } }] });
    const nowhere = '01a2a953-8ac6-76a3-895d-5822a5240b98';
    expect(await rename(id)).toContain('E_NOT_FOUND');
    expect((await rename(id)).replaceAll(id, 'ID')).toBe((await rename(nowhere)).replaceAll(nowhere, 'ID'));
    expect((await mine.call('get_item', { item: id })).title).toBe('Private thought');
  });

  it('refuses input it does not know, and says what is wrong', async () => {
    const { client } = await h.connect((await h.token(me)).token);
    const res = await client.callTool({ name: 'capture', arguments: { items: [{ title: 'x', colour: 'red' }] } }).then((r) => JSON.stringify(r), (e: Error) => e.message);
    expect(res).toContain('colour');
  });

  it('bounds POST /api/mcp/tokens body size at 16 KB', async () => {
    const res = await h.server.app.request('/api/mcp/tokens', {
      method: 'POST',
      headers: { cookie: me.cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'a'.repeat(20_000) }),
    });
    expect(res.status).toBe(413);
  });

  it('revokes live MCP tokens when the account password changes', async () => {
    const user = await h.account();
    const { token } = await h.token(user);
    expect((await post({ authorization: `Bearer ${token}` })).status).not.toBe(401);
    const changed = await h.server.app.request('/api/auth/change-password', {
      method: 'POST',
      headers: { cookie: user.cookie, 'content-type': 'application/json', origin: 'http://localhost' },
      body: JSON.stringify({ currentPassword: 'demo-password-123', newPassword: 'a-brand-new-long-password-2' }),
    });
    expect(changed.status).toBe(200);
    expect((await post({ authorization: `Bearer ${token}` })).status).toBe(401);
  });
});
