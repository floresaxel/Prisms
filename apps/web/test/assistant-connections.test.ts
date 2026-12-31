// @vitest-environment jsdom
/** Settings › AI assistants: make a connection, see its token once, copy the setup, revoke it. */
import { createElement } from 'react';

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AssistantConnections, lastUsed } from '../src/components/AssistantConnections';
import { endpointUrl, setupFor, type McpConnection } from '../src/mcp-connections';

const TOKEN = 'prisms_mcp_abcdefghijklmnop';
let rows: McpConnection[];
let calls: { method: string; url: string; body?: unknown }[];
let down = false;
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  rows = [];
  calls = [];
  down = false;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    if (down) throw new TypeError('Failed to fetch');
    const method = init.method ?? 'GET';
    calls.push({ method, url, body: init.body ? JSON.parse(String(init.body)) : undefined });
    expect(init.credentials).toBe('include');
    if (method === 'POST') {
      const { name, access } = JSON.parse(String(init.body)) as Pick<McpConnection, 'name' | 'access'>;
      const connection: McpConnection = { id: `c${rows.length + 1}`, name, access, hint: TOKEN.slice(-4), created_at: '2026-12-28T10:00:00.000Z', last_used_at: null };
      rows = [connection, ...rows];
      return reply(201, { token: TOKEN, connection });
    }
    if (method === 'DELETE') {
      rows = rows.filter((r) => !url.endsWith(`/${r.id}`));
      return reply(200, { ok: true });
    }
    return reply(200, { tokens: rows });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const open = async () => {
  await act(async () => void render(createElement(AssistantConnections)));
};
const click = async (id: string) => act(async () => void fireEvent.click(screen.getByTestId(id)));

describe('Settings › AI assistants', () => {
  it('makes a connection, shows its token once with the setup for each app, and copies it', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await open();
    expect(screen.getByText('Nothing is connected.')).toBeTruthy();
    fireEvent.change(screen.getByTestId('assistant-name'), { target: { value: '  Laptop ' } });
    await click('assistant-access-read');
    await click('assistant-connect');
    expect(calls.at(-1)).toMatchObject({ method: 'POST', url: '/api/mcp/tokens', body: { name: 'Laptop', access: 'read' } });

    const code = () => screen.getByTestId('assistant-code').textContent ?? '';
    expect(code()).toBe(`claude mcp add --transport http --scope user prisms ${endpointUrl()} --header "Authorization: Bearer ${TOKEN}"`);
    await click('assistant-copy');
    expect(writeText).toHaveBeenCalledWith(code());
    expect(screen.getByTestId('assistant-copy').textContent).toContain('Copied');
    await click('assistant-app-claude-desktop');
    expect(JSON.parse(code()).mcpServers.prisms.env).toEqual({ PRISMS_URL: endpointUrl(), PRISMS_TOKEN: TOKEN });
    expect(screen.getByTestId('assistant-copy').textContent).toBe('Copy');

    // once done with, it is nowhere on the page any more
    await click('assistant-done');
    expect(document.body.textContent).not.toContain(TOKEN);
    expect(screen.getByTestId('assistant-c1').textContent).toContain('Read only · Not used yet');
  });

  it('asks before revoking, and takes the setup away with it', async () => {
    await open();
    await click('assistant-connect'); // no name given: one is
    expect(calls.at(-1)!.body).toEqual({ name: 'My assistant', access: 'write' });
    await click('assistant-revoke');
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    await click('assistant-revoke-yes');
    expect(calls.at(-1)).toMatchObject({ method: 'DELETE', url: '/api/mcp/tokens/c1' });
    expect(screen.queryByTestId('assistant-c1')).toBeNull();
    expect(screen.queryByTestId('assistant-setup')).toBeNull();
  });

  it('says so when the server is not there', async () => {
    down = true;
    await open();
    expect(screen.getByTestId('assistant-error').textContent).toContain('not answering');
  });

  it('tells how long ago one was used', () => {
    const now = Date.parse('2026-12-28T12:00:00.000Z');
    expect(lastUsed(null, now)).toBe('Not used yet');
    expect(lastUsed('2026-12-28T11:59:30.000Z', now)).toBe('Used just now');
    expect(lastUsed('2026-12-28T11:20:00.000Z', now)).toBe('Used 40 minutes ago');
    expect(lastUsed('2026-12-28T10:30:00.000Z', now)).toBe('Used 1 hour ago');
    expect(setupFor('other', 'https://p.example/api/mcp', 'T').copy).toBe('https://p.example/api/mcp\nAuthorization: Bearer T');
  });
});
