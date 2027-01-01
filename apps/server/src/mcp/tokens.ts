/**
 * Access tokens for the MCP endpoint: what an AI assistant signs in with.
 *
 * A token is 32 random bytes behind a recognisable prefix. It is shown once, when
 * it is made; only its SHA-256 is stored (no salt or stretching: there is nothing
 * to guess in 256 random bits). It says whose account it opens and whether it may
 * change anything, and it works until it is revoked.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';

import { mcp_tokens } from '@prisms/db';
import { and, count, desc, eq, isNull, lt, or, sql } from 'drizzle-orm';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { z } from 'zod';

import { storable } from '../storable';

export const MCP_TOKEN_PREFIX = 'prisms_mcp_';
/** Live tokens one account may hold. */
export const MAX_MCP_TOKENS = 20;
/** `last_used_at` is written at most this often: an assistant makes many calls a minute. */
const TOUCH_EVERY_MS = 60_000;

export type McpAccess = 'read' | 'write';

export const createTokenSchema = z.strictObject({
  name: z.string().trim().min(1).max(80),
  access: z.enum(['read', 'write']).default('write'),
});

export interface McpTokenView {
  id: string;
  name: string;
  hint: string;
  access: McpAccess;
  created_at: string;
  last_used_at: string | null;
}

export interface McpPrincipal {
  tokenId: string;
  userId: string;
  name: string;
  access: McpAccess;
}

const hashOf = (token: string): string => createHash('sha256').update(token).digest('hex');
const iso = (v: string): string => new Date(v).toISOString();

export async function listTokens(db: PostgresJsDatabase, userId: string): Promise<McpTokenView[]> {
  const rows = await db
    .select()
    .from(mcp_tokens)
    .where(and(eq(mcp_tokens.user_id, userId), isNull(mcp_tokens.revoked_at)))
    .orderBy(desc(mcp_tokens.created_at));
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    hint: r.hint,
    access: r.access,
    created_at: iso(r.created_at),
    last_used_at: r.last_used_at === null ? null : iso(r.last_used_at),
  }));
}

/** Make a token; the only time it can be read. Null when the account holds as many as it may. */
export async function createToken(
  db: PostgresJsDatabase,
  userId: string,
  input: { name: string; access: McpAccess },
): Promise<{ token: string; view: McpTokenView } | null> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`mcp_tokens:${userId}`}))`);
    const [counted] = await tx
      .select({ n: count() })
      .from(mcp_tokens)
      .where(and(eq(mcp_tokens.user_id, userId), isNull(mcp_tokens.revoked_at)));
    if (Number(counted?.n ?? 0) >= MAX_MCP_TOKENS) return null;
    const token = `${MCP_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
    const view: McpTokenView = {
      id: randomUUID(),
      name: storable(input.name),
      hint: token.slice(-4),
      access: input.access,
      created_at: new Date().toISOString(),
      last_used_at: null,
    };
    await tx.insert(mcp_tokens).values({ ...view, user_id: userId, token_hash: hashOf(token) });
    return { token, view };
  });
}

/** Revoke all live MCP tokens belonging to `userId` (e.g., on password change or reset). */
export async function revokeAllTokens(db: PostgresJsDatabase, userId: string): Promise<number> {
  const rows = await db
    .update(mcp_tokens)
    .set({ revoked_at: new Date().toISOString() })
    .where(and(eq(mcp_tokens.user_id, userId), isNull(mcp_tokens.revoked_at)))
    .returning({ id: mcp_tokens.id });
  return rows.length;
}

/** Revoke one of the user's own tokens. False when it is not theirs, or gone already. */
export async function revokeToken(db: PostgresJsDatabase, userId: string, id: string): Promise<boolean> {
  const rows = await db
    .update(mcp_tokens)
    .set({ revoked_at: new Date().toISOString() })
    .where(and(eq(mcp_tokens.id, id), eq(mcp_tokens.user_id, userId), isNull(mcp_tokens.revoked_at)))
    .returning({ id: mcp_tokens.id });
  return rows.length > 0;
}

/** Whose token the `Authorization` header carries, or null. */
export async function verifyBearer(db: PostgresJsDatabase, header: string | undefined): Promise<McpPrincipal | null> {
  const token = /^Bearer\s+(\S+)$/i.exec(header ?? '')?.[1];
  if (!token?.startsWith(MCP_TOKEN_PREFIX)) return null;
  const row = (
    await db
      .select()
      .from(mcp_tokens)
      .where(and(eq(mcp_tokens.token_hash, hashOf(token)), isNull(mcp_tokens.revoked_at)))
      .limit(1)
  )[0];
  if (!row) return null;
  const now = Date.now();
  if (row.last_used_at === null || now - new Date(row.last_used_at).getTime() > TOUCH_EVERY_MS) {
    const at = new Date(now).toISOString();
    await db
      .update(mcp_tokens)
      .set({ last_used_at: at })
      .where(and(eq(mcp_tokens.id, row.id), or(isNull(mcp_tokens.last_used_at), lt(mcp_tokens.last_used_at, at))));
  }
  return { tokenId: row.id, userId: row.user_id, name: row.name, access: row.access };
}
