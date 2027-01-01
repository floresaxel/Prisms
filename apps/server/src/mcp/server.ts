/**
 * The MCP endpoint: Prisms for AI assistants (Claude Code, Claude Desktop and any
 * other Model Context Protocol client).
 *
 * It lives in the API, not beside it, so that it writes through the one command
 * dispatcher and derives everything it reads with the same core functions the apps
 * use. It keeps no session: every request brings its token, gets a server of its
 * own for that account, and is answered on its own.
 */
import { createHash } from 'node:crypto';

import { createMcpHandler, McpServer, ResourceTemplate, type McpHttpHandler } from '@modelcontextprotocol/server';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { z } from 'zod';

import type { Dispatcher } from '../dispatcher';
import { GUIDE, INSTRUCTIONS } from './guide';
import type { McpPrincipal } from './tokens';
import type { ToolContext, ToolDef } from './tool';
import { agendaTools } from './tools/agenda';
import { decideTools } from './tools/decide';
import { habitTools } from './tools/habits';
import { getJournal, journalTools } from './tools/journal';
import { moreTools } from './tools/more';
import { getItem, getToday, overviewTools } from './tools/overview';
import { planTools } from './tools/plan';
import { ruleTools } from './tools/rules';
import { taskTools } from './tools/tasks';
import { timeTools } from './tools/time';
import { lean, ToolError } from './values';
import { World } from './world';
import { Writer } from './writer';

export const MCP_SERVER_VERSION = '1.0.0';

/** Every tool, in the order a client lists them. */
export const TOOLS: readonly ToolDef[] = [
  ...overviewTools,
  ...taskTools,
  ...agendaTools,
  ...timeTools,
  ...planTools,
  ...habitTools,
  ...journalTools,
  ...decideTools,
  ...ruleTools,
  ...moreTools,
];

export interface McpOptions {
  db: PostgresJsDatabase;
  /** A dispatcher with a rate limit of its own, so an assistant cannot use up the apps'. */
  dispatcher: Dispatcher;
  /** Tighter per-user budget for `suggest_schedule`. */
  suggestGate?: (userId: string) => { allowed: boolean; retryAfterSeconds: number };
  /** Log a tool's unexpected failure (never what the user wrote). */
  onError?: (tool: string, error: unknown) => void;
}

/** The device id an assistant writes as: the same one for as long as its token lives. */
export const deviceIdOf = (p: Pick<McpPrincipal, 'tokenId'>): string => `mcp-${createHash('sha256').update(p.tokenId).digest('hex').slice(0, 16)}`;

const GONE_WRONG = 'Something went wrong in Prisms and the call was not finished. Check what was done with get_changes before trying again.';

function contextFor(o: McpOptions, p: McpPrincipal): () => Promise<ToolContext> {
  return async () => {
    const write = new Writer({ db: o.db, dispatcher: o.dispatcher, userId: p.userId, deviceId: deviceIdOf(p), clientVersion: `mcp/${p.name}`.slice(0, 200) });
    // reading again is only needed once something was written
    let last: { at: number; world: World } = { at: 0, world: await World.load(o.db, p.userId) };
    return {
      db: o.db,
      userId: p.userId,
      write,
      world: last.world,
      fresh: async () => {
        if (write.applied.length !== last.at) last = { at: write.applied.length, world: await World.load(o.db, p.userId) };
        return last.world;
      },
      ...(o.suggestGate ? { suggestGate: () => o.suggestGate!(p.userId) } : {}),
    };
  };
}

function buildServer(o: McpOptions, p: McpPrincipal): McpServer {
  const server = new McpServer({ name: 'prisms', title: 'Prisms', version: MCP_SERVER_VERSION }, { instructions: p.access === 'read' ? `${INSTRUCTIONS}\n\nThis connection can only read: it has no tools that change anything.` : INSTRUCTIONS });
  const context = contextFor(o, p);

  const call = async (tool: ToolDef, args: unknown): Promise<{ text: string; failed: boolean }> => {
    try {
      return { text: JSON.stringify(lean(await tool.run(args, await context()))), failed: false };
    } catch (e) {
      if (e instanceof ToolError) return { text: e.message, failed: true };
      o.onError?.(tool.name, e);
      return { text: GONE_WRONG, failed: true };
    }
  };

  for (const tool of TOOLS) {
    if (tool.access === 'write' && p.access !== 'write') continue;
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.input,
        annotations: {
          title: tool.title,
          readOnlyHint: tool.access === 'read',
          destructiveHint: tool.destructive ?? false,
          idempotentHint: tool.access === 'read' || (tool.idempotent ?? false),
          openWorldHint: false,
        },
      },
      async (args: unknown) => {
        const { text, failed } = await call(tool, args);
        return { content: [{ type: 'text' as const, text }], ...(failed ? { isError: true } : {}) };
      },
    );
  }

  // --- resources: what a client can attach without calling a tool ---------------------------
  const read = async (tool: ToolDef, args: Record<string, unknown>, uri: URL) => {
    const { text, failed } = await call(tool, tool.input.parse(args));
    if (failed) throw new Error(text);
    return { contents: [{ uri: uri.href, mimeType: 'application/json', text }] };
  };
  server.registerResource('guide', 'prisms://guide', { title: 'How Prisms works', description: 'What visions, roadmaps, projects, statuses, sessions and the rest are, and how they fit together.', mimeType: 'text/markdown' }, async (uri) => ({ contents: [{ uri: uri.href, mimeType: 'text/markdown', text: GUIDE }] }));
  server.registerResource('today', 'prisms://today', { title: 'Today', description: "Today's Agenda, what is due, running timers and habits.", mimeType: 'application/json' }, (uri) => read(getToday, {}, uri));
  server.registerResource('item', new ResourceTemplate('prisms://item/{id}', { list: undefined }), { title: 'An item', description: 'One vision, roadmap, project, task group, task or template, by its id.', mimeType: 'application/json' }, (uri, vars) => read(getItem, { item: String(vars['id']) }, uri));
  server.registerResource('journal', new ResourceTemplate('prisms://journal/{day}', { list: undefined }), { title: 'A day in the journal', description: "A day's note and its log, by date (YYYY-MM-DD).", mimeType: 'application/json' }, (uri, vars) => read(getJournal, { from: String(vars['day']) }, uri));

  // --- prompts: the things people ask for again and again ---------------------------------------
  const prompt = (name: string, title: string, description: string, text: string): void => {
    server.registerPrompt(name, { title, description }, () => ({ messages: [{ role: 'user', content: { type: 'text', text } }] }));
  };
  prompt(
    'plan_my_day',
    'Plan my day',
    'Look at today and propose a realistic plan for what is left of it.',
    'Help me plan the rest of today in Prisms. Start with get_today and find_free_time, and look at what is overdue, due soon and holding other work up (list_tasks, sorted by unblocks_most). Propose a short, realistic plan with times that fits the free time I have, says what will not fit, and leaves some slack. Wait for my OK before you put anything on the Agenda.',
  );
  prompt(
    'weekly_review',
    'Weekly review',
    'Go over the last week and set up the next one.',
    'Do a weekly review with me in Prisms. Use get_analytics for the last 7 days, get_plan, list_projects, list_reviews and list_habits. Tell me briefly: where the hours went and whether that matches my visions, what got finished, what is stuck and why, which projects are late or have gone quiet, and how the habits held up. Then suggest at most five things to focus on next week. Change nothing until we agree.',
  );
  prompt(
    'clear_inbox',
    'Clear the inbox',
    'Sort the unassigned captures into projects.',
    'Help me clear my Prisms inbox. List the unassigned captures (list_tasks with status unassigned) and the projects (get_plan). For each capture suggest a project or task group, an estimate and a due date if one is implied, or say if it looks done with or not worth keeping. Show me the whole list as a table, and only file them (assign_captures, update_tasks) once I agree.',
  );
  server.registerPrompt(
    'break_down_project',
    { title: 'Break a project down', description: 'Turn a project into concrete, estimated tasks in order.', argsSchema: z.object({ project: z.string().describe('The project: its title or id.') }) },
    ({ project }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `Break the Prisms project "${project}" down into tasks. Read it first with get_item: its description, what done means, its outcomes, dates, budget and the tasks it already has. Propose the missing tasks, each something one could start on, with an estimate, the ones it depends on, and task groups if there are clear stages. Ask me about anything that is unclear. When I agree, create them in one create_tasks call.`,
          },
        },
      ],
    }),
  );
  return server;
}

export function createMcp(o: McpOptions): McpHttpHandler {
  return createMcpHandler(
    ({ authInfo }) => {
      const principal = authInfo?.extra?.['principal'] as McpPrincipal | undefined;
      if (!principal) throw new Error('the MCP handler was called without a verified token');
      return buildServer(o, principal);
    },
    { maxRequestBodySize: 2 * 1024 * 1024, onerror: (e) => o.onError?.('(protocol)', e) },
  );
}
