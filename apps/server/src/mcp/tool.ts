/** What an MCP tool is here: a name, a strict input, whether it may change anything, and what it does. */
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import type { z } from 'zod';

import type { Command, Writer } from './writer';
import type { World } from './world';

export interface ToolContext {
  readonly db: PostgresJsDatabase;
  readonly userId: string;
  readonly write: Writer;
  /** The account as it was when the tool started. */
  readonly world: World;
  /** The account as it is now: read again after a change, for the answer. */
  fresh(): Promise<World>;
  /** Tighter per-user rate limit for heavy scheduler runs (`suggest_schedule`). */
  suggestGate?(): { allowed: boolean; retryAfterSeconds: number };
}

export interface ToolDef {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly input: z.ZodObject;
  /** 'read' changes nothing, and is all a read-only token gets. */
  readonly access: 'read' | 'write';
  /** It takes something away. */
  readonly destructive?: boolean;
  /** Calling it twice with the same input does no more than calling it once. */
  readonly idempotent?: boolean;
  /** The catalog commands it sends: together the write tools cover the whole catalog (tested). */
  readonly commands?: readonly Command['name'][];
  run(args: unknown, c: ToolContext): Promise<unknown>;
}

const names = new Set<string>();
/** Is `name` a tool of its own (and not a command of the catalog)? */
export const isToolName = (name: string): boolean => names.has(name);

export function defineTool<S extends z.ZodObject>(
  def: Omit<ToolDef, 'input' | 'run'> & { input: S; run(args: z.output<S>, c: ToolContext): Promise<unknown> },
): ToolDef {
  names.add(def.name);
  return def as unknown as ToolDef;
}
