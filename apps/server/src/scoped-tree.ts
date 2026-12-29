/**
 * The nodes one command's checks look at, read by id instead of loading the whole
 * account. Every loader returns only live nodes of this user, as a TreeIndex would
 * hold them: a walk stops where the full tree's walk stops.
 */
import { buildTreeIndex, type Node as CoreNode, type TreeIndex } from '@prisms/core';
import { nodes } from '@prisms/db';
import { and, eq, isNull, sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';

export type Tx = Parameters<Parameters<PostgresJsDatabase['transaction']>[0]>[0];

/** Which part of the tree a command's checks read. */
export interface TreeScope {
  /** These nodes and everything above them. */
  up?: readonly (string | null | undefined)[];
  /** The live children of this node. */
  childrenOf?: string;
  /** This node and everything under it. */
  subtreeOf?: string;
  /** Every vision: the limit on them (I2) counts them all. */
  visions?: boolean;
}

const mine = (userId: string): SQL => and(eq(nodes.user_id, userId), isNull(nodes.deleted_at))!;

/** `column = ANY(ids)`: one query text (and one parameter) whatever the number of ids. */
export const anyId = (column: SQLWrapper, ids: readonly string[]): SQL => sql`${column} = ANY(${sql.param([...ids])}::uuid[])`;

/** These nodes and everything above them, nearest or not. UNION (not ALL) so a corrupt parent loop still ends. */
export async function loadUp(tx: Tx, userId: string, ids: readonly string[]): Promise<CoreNode[]> {
  if (ids.length === 0) return [];
  const start = sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `);
  return (await tx.select().from(nodes).where(sql`${nodes.id} IN (
    WITH RECURSIVE up AS (
      SELECT n.id, n.parent_id FROM nodes n WHERE n.id IN (${start}) AND n.user_id = ${userId} AND n.deleted_at IS NULL
      UNION
      SELECT p.id, p.parent_id FROM nodes p JOIN up ON p.id = up.parent_id WHERE p.user_id = ${userId} AND p.deleted_at IS NULL
    ) SELECT up.id FROM up)`)) as CoreNode[];
}

/** This node and everything under it. */
async function loadDown(tx: Tx, userId: string, rootId: string): Promise<CoreNode[]> {
  return (await tx.select().from(nodes).where(sql`${nodes.id} IN (
    WITH RECURSIVE down AS (
      SELECT n.id FROM nodes n WHERE n.id = ${rootId}::uuid AND n.user_id = ${userId} AND n.deleted_at IS NULL
      UNION
      SELECT k.id FROM nodes k JOIN down ON k.parent_id = down.id WHERE k.user_id = ${userId} AND k.deleted_at IS NULL
    ) SELECT down.id FROM down)`)) as CoreNode[];
}

/** The live nodes among `ids`. */
export async function loadLive(tx: Tx, userId: string, ids: readonly string[]): Promise<CoreNode[]> {
  if (ids.length === 0) return [];
  return (await tx.select().from(nodes).where(and(anyId(nodes.id, ids), mine(userId)))) as CoreNode[];
}

/**
 * The part of the tree `scope` names. One query per part, sent together: joined
 * with OR into one, the planner reads the whole table.
 */
export async function loadTreeScope(tx: Tx, userId: string, scope: TreeScope): Promise<TreeIndex> {
  const up = [...new Set((scope.up ?? []).filter((id): id is string => id != null))];
  const parts = await Promise.all([
    loadUp(tx, userId, up),
    scope.childrenOf === undefined ? [] : tx.select().from(nodes).where(and(eq(nodes.parent_id, scope.childrenOf), mine(userId))),
    scope.subtreeOf === undefined ? [] : loadDown(tx, userId, scope.subtreeOf),
    scope.visions ? tx.select().from(nodes).where(and(eq(nodes.node_type, 'vision'), mine(userId))) : [],
  ]);
  return buildTreeIndex(parts.flat() as CoreNode[]);
}
