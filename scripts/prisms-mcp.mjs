#!/usr/bin/env node
/**
 * Connects an assistant that can only start a local program (Claude Desktop's own
 * config, for one) to the Prisms MCP endpoint: JSON-RPC lines on stdin go to it over
 * HTTP, and its answers come back on stdout. Needs Node 20 or later and nothing else.
 *
 *   PRISMS_TOKEN  a connection token from Settings › AI assistants (required)
 *   PRISMS_URL    the endpoint; default http://localhost:3001/api/mcp
 *
 * An assistant that takes a URL (Claude Code does) needs none of this.
 */
import { createInterface } from 'node:readline';

const url = process.env.PRISMS_URL || 'http://localhost:3001/api/mcp';
const token = process.env.PRISMS_TOKEN;
if (!token) {
  console.error('prisms-mcp: set PRISMS_TOKEN to a connection token from Prisms, Settings › AI assistants.');
  process.exit(1);
}

/** Agreed in the handshake, and sent with everything after it. */
let version = null;

const say = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const fail = (id, code, message) => {
  if (id !== undefined && id !== null) say({ jsonrpc: '2.0', id, error: { code, message } });
  console.error(`prisms-mcp: ${message}`);
};

/** The messages in a reply: one JSON body, or the data of each event of a stream. */
function messagesIn(type, body) {
  if (body.trim() === '') return [];
  if (!type.includes('text/event-stream')) return [JSON.parse(body)].flat();
  return body
    .split(/\r?\n\r?\n/)
    .map((event) => event.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n'))
    .filter((data) => data !== '')
    .map((data) => JSON.parse(data));
}

async function forward(message) {
  const { id, method } = message;
  // the newer protocol wants headers worked out from each message; saying this method
  // is unknown makes a client that speaks it fall back to the handshake, which does not
  if (method === 'server/discover') return say({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(version ? { 'mcp-protocol-version': version } : {}) },
      body: JSON.stringify(message),
    });
  } catch {
    return fail(id, -32000, `Prisms is not answering at ${url}. Is it running?`);
  }
  const body = await res.text();
  if (res.status === 401) return fail(id, -32001, 'Prisms did not accept the connection token. It may have been revoked: make a new one in Settings › AI assistants.');
  if (res.status === 429) return fail(id, -32002, `Prisms is getting too many requests. Try again in ${res.headers.get('retry-after') ?? 'a few'} seconds.`);
  let answers;
  try {
    answers = messagesIn(res.headers.get('content-type') ?? '', body);
  } catch {
    return fail(id, -32000, `Prisms gave an answer that could not be read (HTTP ${res.status}). Is ${url} the right address?`);
  }
  if (!res.ok && !answers.some((a) => a?.jsonrpc)) return fail(id, -32000, `Prisms answered with HTTP ${res.status}. Is ${url} the right address?`);
  for (const answer of answers) {
    if (method === 'initialize' && answer.id === id && answer.result?.protocolVersion) version = answer.result.protocolVersion;
    say(answer);
  }
}

const pending = new Set();
/** The handshake has to be over before anything else goes out. */
let ready = Promise.resolve();
for await (const line of createInterface({ input: process.stdin })) {
  if (line.trim() === '') continue;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    say({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    continue;
  }
  const work = ready.then(() => forward(message));
  if (message.method === 'initialize') ready = work;
  pending.add(work);
  void work.finally(() => pending.delete(work));
}
await Promise.all(pending);
