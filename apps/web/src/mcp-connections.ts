/**
 * The AI assistants connected to the account (Settings › AI assistants): the tokens
 * they sign in to the server's MCP endpoint with, and what to paste where. Server
 * data, not synced: it needs the server to answer, as signing in does.
 */
import { config } from './config';

export type McpAccess = 'read' | 'write';

export interface McpConnection {
  id: string;
  name: string;
  /** The token's last four characters. */
  hint: string;
  access: McpAccess;
  created_at: string;
  last_used_at: string | null;
}

const at = (path = ''): string => `${config.apiBaseUrl}/api/mcp/tokens${path}`;

async function answer<T>(res: Response, what: string): Promise<T> {
  if (res.ok) return (await res.json()) as T;
  if (res.status === 409) throw new Error('This account has as many connections as it can. Revoke one first.');
  if (res.status === 429) throw new Error('Too many tries in a minute. Wait a little and try again.');
  throw new Error(res.status === 401 ? 'Sign in again to manage connections.' : `Could not ${what} (${res.status}).`);
}

export async function listConnections(): Promise<McpConnection[]> {
  const res = await fetch(at(), { credentials: 'include' });
  return (await answer<{ tokens: McpConnection[] }>(res, 'load the connections')).tokens;
}

/** Make a connection. The token is in this answer only: the server keeps no copy. */
export async function createConnection(input: { name: string; access: McpAccess }): Promise<{ token: string; connection: McpConnection }> {
  const res = await fetch(at(), { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) });
  return answer(res, 'make the connection');
}

export async function revokeConnection(id: string): Promise<void> {
  const res = await fetch(at(`/${id}`), { method: 'DELETE', credentials: 'include' });
  if (res.status !== 404) await answer(res, 'revoke the connection'); // 404: it was gone already
}

/** Where an assistant connects, as seen from this browser. */
export const endpointUrl = (origin: string = window.location.origin): string => new URL('/api/mcp', config.apiBaseUrl || origin).href;

export type AssistantApp = 'claude-code' | 'claude-desktop' | 'other';
export const ASSISTANT_APPS: readonly { value: AssistantApp; label: string }[] = [
  { value: 'claude-code', label: 'Claude Code' },
  { value: 'claude-desktop', label: 'Claude Desktop' },
  { value: 'other', label: 'Other' },
];

/** What to do with a new token in `app`, and the text to copy for it. */
export function setupFor(app: AssistantApp, url: string, token: string): { how: string; copy: string } {
  switch (app) {
    case 'claude-code':
      return { how: 'Run this in a terminal, then start Claude Code.', copy: `claude mcp add --transport http --scope user prisms ${url} --header "Authorization: Bearer ${token}"` };
    case 'claude-desktop':
      return {
        how: 'In Claude Desktop, open Settings › Developer › Edit Config and add this. Change the path to where Prisms is on this computer, then restart Claude. It needs Node 20 or later.',
        copy: JSON.stringify({ mcpServers: { prisms: { command: 'node', args: ['C:/path/to/prisms/scripts/prisms-mcp.mjs'], env: { PRISMS_URL: url, PRISMS_TOKEN: token } } } }, null, 2),
      };
    case 'other':
      return { how: 'For any assistant that connects to an MCP server by its address (Streamable HTTP): give it this address and header.', copy: `${url}\nAuthorization: Bearer ${token}` };
  }
}
