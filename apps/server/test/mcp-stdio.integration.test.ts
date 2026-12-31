/** scripts/prisms-mcp.mjs, run as Claude Desktop runs it: a child process, over stdin and stdout. */
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { serve } from '@hono/node-server';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { loadRootEnv } from '@prisms/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { TOOLS } from '../src/mcp/server';
import { McpHarness } from './helpers/mcp';

loadRootEnv();
const adminUrl = process.env.PRISMS_DB_TEST_URL;
const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../scripts/prisms-mcp.mjs');

describe.skipIf(!adminUrl)('the stdio bridge', () => {
  let h: McpHarness;
  let listener: ReturnType<typeof serve>;
  let url: string;
  let token: string;

  beforeAll(async () => {
    h = await McpHarness.start(adminUrl!, 'stdio');
    token = (await h.token(await h.account())).token;
    listener = serve({ fetch: h.server.app.fetch, port: 0, hostname: '127.0.0.1' });
    await new Promise<void>((done) => (listener.listening ? done() : listener.once('listening', done)));
    url = `http://127.0.0.1:${(listener.address() as AddressInfo).port}/api/mcp`;
  });
  afterAll(async () => {
    await new Promise((done) => listener?.close(done));
    await h?.stop();
  });

  const start = async (env: Record<string, string>, mode: 'legacy' | 'auto' = 'auto'): Promise<Client> => {
    const client = new Client({ name: 'test', version: '1' }, { versionNegotiation: { mode } });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [script], env, stderr: 'ignore' }));
    return client;
  };

  it.each(['legacy', 'auto'] as const)('carries a whole conversation (%s client)', async (mode) => {
    const client = await start({ PRISMS_URL: url, PRISMS_TOKEN: token }, mode);
    expect((await client.listTools()).tools).toHaveLength(TOOLS.length);
    // several at once: each answer finds its own question
    const answers = await Promise.all(['Un café', 'Zwei Äpfel', '三つ'].map((title) => client.callTool({ name: 'capture', arguments: { items: [{ title }] } })));
    expect(answers.map((a) => JSON.parse((a.content as { text: string }[])[0]!.text).captured[0].title)).toEqual(['Un café', 'Zwei Äpfel', '三つ']);
    await client.close();
  });

  it('says what is wrong: a token that was refused, and Prisms not running', async () => {
    await expect(start({ PRISMS_URL: url, PRISMS_TOKEN: 'prisms_mcp_no' })).rejects.toThrow('did not accept the connection token');
    await expect(start({ PRISMS_URL: 'http://127.0.0.1:9/api/mcp', PRISMS_TOKEN: token })).rejects.toThrow('not answering');
  });
});
