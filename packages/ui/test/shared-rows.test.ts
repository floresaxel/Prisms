/**
 * The provider's derivations (shared-rows.ts) against building everything anew, over random
 * histories of writes, syncs, re-reads and settling: the same nodes, order, edges, statuses,
 * timers and settings — and what did not change is the very same object it was.
 */
import { describe, expect, it } from 'vitest';

import { archivedSubtreeIds, buildFactContext, isArchivedRoadmap, mergeTable, taskStatus, type FactContext, type FactRows, type Instant, type OverlayEffect } from '@prisms/core';

import { toOverlayEffect } from '../src/index';
import { toBlockerRule, toEdge, toExternalFact, toMembership, toNode, toScheduleBlock, toSprint, toTimeEntry, toUserSettings } from '../src/powersync/rows';
import { archivedIds, edgeOf, maintain, mergeOnce, newEngine, NO_OVERLAY, sliceOverlay, timeEntryOf, type Merged, type SharedRows } from '../src/powersync/shared-rows';

import { seeded } from './powersync-tables';

type Row = Record<string, unknown>;
type Table = keyof SharedRows;

const NOW = Date.parse('2026-12-26T12:00:00Z') as Instant;
const TABLES: readonly Table[] = ['nodes', 'edges', 'time_entries', 'schedule_blocks', 'sprints', 'sprint_memberships', 'blocker_rules', 'external_facts', 'user_settings'];

/** The provider without React: the overlay sliced, each table merged, the archive, the index. */
function provider() {
  const engine = newEngine();
  let slices = NO_OVERLAY;
  let archived: ReadonlySet<string> = new Set();
  const merged: Partial<Record<Table, Merged>> = {};
  let last: SharedRows | null = null;
  return (replica: SharedRows, overlay: readonly Row[]) => {
    slices = sliceOverlay(slices, overlay, toOverlayEffect);
    const rows = {} as SharedRows;
    for (const t of TABLES) rows[t] = (merged[t] = mergeOnce(merged[t], replica[t], slices.byTable.get(t), t === 'user_settings')).rows;
    if (last === null || TABLES.some((t) => rows[t] !== last![t])) last = rows;
    archived = archivedIds(archived, last.nodes);
    return { rows: last, slices, archived, ctx: maintain(engine, last, archived) };
  };
}

/** The same from nothing: what the provider would hand out if it had just been mounted. */
function anew(replica: SharedRows, overlay: readonly Row[]) {
  const effects = overlay.map(toOverlayEffect);
  const rows = {} as SharedRows;
  for (const t of TABLES) rows[t] = mergeTable(replica[t], effects.filter((e: OverlayEffect) => e.table === t), { upsert: t === 'user_settings' }) as Row[];
  const nodes = rows.nodes.map(toNode);
  const archived = archivedSubtreeIds(nodes);
  for (const n of nodes) if (n.deleted_at === null && isArchivedRoadmap(n)) archived.add(n.id);
  const facts = {
    nodes: nodes.filter((n) => !archived.has(n.id)),
    edges: rows.edges.map(toEdge),
    time_entries: rows.time_entries.map(toTimeEntry),
    schedule_blocks: rows.schedule_blocks.map(toScheduleBlock),
    sprints: rows.sprints.map(toSprint),
    sprint_memberships: rows.sprint_memberships.map(toMembership),
    blocker_rules: rows.blocker_rules.map(toBlockerRule),
    external_facts: rows.external_facts.map(toExternalFact),
    user_settings: rows.user_settings[0] ? toUserSettings(rows.user_settings[0]) : null,
  };
  return { rows, archived, ctx: buildFactContext(facts as unknown as FactRows) };
}

/** Everything a screen can ask a context, as text. Lists that carry no order are sorted. */
function shown(ctx: FactContext): string {
  const ids = [...ctx.tree.byId.keys()].sort();
  const byText = (a: string, b: string) => (a < b ? -1 : 1);
  return JSON.stringify({
    // `updated_at` is left out: the index does not carry a node's (nothing reads it), nor did it before
    nodes: ids.map((id) => Object.entries({ ...ctx.tree.byId.get(id)!, updated_at: '' }).sort((a, b) => byText(a[0], b[0]))),
    children: [...ctx.tree.childrenByParent].filter(([, l]) => l.length > 0).map(([k, l]) => [String(k), l.map((n) => n.id)] as const).sort((a, b) => byText(a[0], b[0])),
    edges: [...ctx.edgeIndex.byId.values()].sort((a, b) => byText(a.id, b.id)),
    incoming: ids.map((id) => (ctx.edgeIndex.incoming.get(id) ?? []).map((e) => e.id).sort()),
    outgoing: ids.map((id) => (ctx.edgeIndex.outgoing.get(id) ?? []).map((e) => e.id).sort()),
    status: ids.map((id) => ctx.tree.byId.get(id)!).map((n) => (n.node_type === 'task' ? taskStatus(n, ctx, NOW) : '-')),
    open: ids.map((id) => ctx.openEntryFor(id) ?? null),
    started: ids.map((id) => [ctx.hasAnyEntry(id), ctx.earliestEntryStart(id) ?? null]),
    settings: [ctx.timezone, ctx.dayResetHour, ctx.today(NOW)],
  });
}

function account(seed: number) {
  const { rnd, pick } = seeded(seed);
  const n = (from: number, to: number) => `n${from + Math.floor(rnd() * (to - from))}`;
  const stamps = { user_id: 'u', created_at: '2026-01-01T00:00:00Z', updated_at: 'x', deleted_at: null as string | null };
  const make: Record<Table, (i: number) => Row> = {
    nodes: (i) => ({ ...stamps, id: `n${i}`, parent_id: i === 0 ? null : n(0, Math.min(i, 7)), node_type: i === 0 ? 'vision' : i < 3 ? 'roadmap' : i < 7 ? 'project' : 'task', title: `t${Math.floor(rnd() * 9)}`, description: '', sort_order: pick(['a0', 'a1', 'a2']), start_date: null, due_date: null, estimate_minutes: null, completed_at: rnd() < 0.3 ? '2026-12-20T00:00:00Z' : null, completion_disposition: null, attributes: i > 0 && i < 7 && rnd() < 0.15 ? '{"archived_at":"2026-12-01T00:00:00Z"}' : '{}', source_kind: 'user', source_detail: '{}', deleted_at: rnd() < 0.1 ? 'd' : null }),
    edges: (i) => ({ ...stamps, id: `e${i}`, predecessor_id: n(7, 19), successor_id: n(7, 19), edge_type: pick(['FS', 'SS']), lag_minutes: 0 }),
    time_entries: (i) => ({ ...stamps, id: `t${i}`, task_id: n(7, 19), started_at: `2026-12-25T10:00:${String(10 + i)}Z`, ended_at: rnd() < 0.7 ? '2026-12-25T11:00:00Z' : null }),
    schedule_blocks: (i) => ({ ...stamps, id: `b${i}`, task_id: n(7, 19), starts_at: '2026-12-26T10:00:00Z', ends_at: pick(['2026-12-26T11:00:00Z', '2026-12-27T11:00:00Z']), status: pick(['committed', 'suggested']) }),
    sprints: (i) => ({ ...stamps, id: `s${i}`, title: 's', starts_on: '2026-12-20', ends_on: pick(['2026-12-24', '2026-12-31']) }),
    sprint_memberships: (i) => ({ ...stamps, id: `m${i}`, sprint_id: `s${Math.floor(rnd() * 2)}`, node_id: n(0, 19) }),
    blocker_rules: (i) => ({ ...stamps, id: `r${i}`, scope: '{}', predicate: '{"all":[{"fact":"node.title","op":"eq","value":"t5"}]}', label: 'L', enabled: 1 }),
    external_facts: (i) => ({ ...stamps, id: `f${i}`, kind: 'weather_forecast', key: `x/2026-12-2${i}`, payload: '{}', computed_at: 'x' }),
    user_settings: () => ({ id: 'u', day_reset_hour: pick([0, 4, 6]), timezone: pick(['UTC', 'America/New_York']) }),
  };
  const counts: Record<Table, number> = { nodes: 19, edges: 8, time_entries: 6, schedule_blocks: 6, sprints: 2, sprint_memberships: 3, blocker_rules: 1, external_facts: 2, user_settings: 1 };
  const replica = Object.fromEntries(TABLES.map((t) => [t, Array.from({ length: counts[t] }, (_, i) => make[t](i))])) as unknown as SharedRows;
  return { rnd, pick, make, replica };
}
const effectRow = (n: number, table: string, id: string, op: string, fields: Row): Row => ({ command_id: `c${n}`, hlc: `h${String(n).padStart(4, '0')}`, table_name: table, row_id: id, op, fields: JSON.stringify(fields), seq: 0 });

describe('the provider, step by step', () => {
  it('always says what a fresh one would', () => {
    let kept = 0;
    let steps = 0;
    for (let history = 0; history < 120; history += 1) {
      const { rnd, pick, make, replica } = account(history * 7 + 1);
      const step = provider();
      let overlay: Row[] = [];
      let writes = 0;
      let before: { ctx: FactContext; text: string } | null = null;
      for (let k = 0; k < 12; k += 1) {
        const act = pick(['write', 'write', 'other', 'sync', 'settle', 'none']);
        if (act === 'write') {
          const t = pick(['nodes', 'nodes', 'time_entries', 'edges'] as const);
          const full = make[t](t === 'nodes' ? 7 + Math.floor(rnd() * 16) : Math.floor(rnd() * 12));
          const live = anew(replica, overlay).rows[t].some((r) => r['id'] === full['id'] && r['deleted_at'] == null);
          const op = live ? pick(['update', 'update', 'delete']) : 'insert';
          const patch = t === 'nodes' ? pick<Row>([{ title: 'edited' }, { completed_at: null }, { completed_at: '2026-12-26T01:00:00Z', completion_disposition: 'completed' }, { parent_id: 'n4' }]) : t === 'time_entries' ? { ended_at: '2026-12-26T02:00:00Z' } : { lag_minutes: 5 };
          writes += 1;
          overlay = [...overlay, effectRow(writes, t, String(full['id']), op, op === 'insert' ? { ...full, deleted_at: null } : op === 'update' ? patch : {})];
        } else if (act === 'other') {
          writes += 1;
          overlay = [...overlay, effectRow(writes, 'journal_entries', 'j', 'insert', { content: 'x' })];
        } else if (act === 'settle') {
          const gone = new Set(overlay.filter(() => rnd() < 0.5).map((e) => `${String(e['table_name'])}${String(e['row_id'])}`));
          overlay = overlay.filter((e) => !gone.has(`${String(e['table_name'])}${String(e['row_id'])}`));
        } else if (act === 'sync') {
          const t = pick(TABLES);
          replica[t] = replica[t].map((r) => (rnd() < 0.2 ? { ...make[t](Number(String(r['id']).slice(1)) || 0), id: r['id'] } : r));
          // (an account's settings row never goes away)
          if (rnd() < 0.3 && t !== 'user_settings') replica[t] = replica[t].slice(1);
        }
        // the overlay is always read as new objects; what it says decides
        const now = step(replica, overlay.map((r) => ({ ...r })));
        const fresh = anew(replica, overlay);
        const text = shown(now.ctx);
        // a completed node with no disposition says 'completed' once the index has seen it change; nothing tells the two apart
        const plain = (s: string) => s.replaceAll('["completion_disposition","completed"]', '["completion_disposition",null]');
        expect(plain(text), `history ${history}, step ${k}: ${act}`).toBe(plain(shown(fresh.ctx)));
        expect(now.rows).toEqual(fresh.rows);
        expect(new Set(now.archived)).toEqual(new Set(fresh.archived));
        if (before && now.ctx === before.ctx) {
          kept += 1;
          expect(text).toBe(before.text);
        }
        before = { ctx: now.ctx, text };
        steps += 1;
      }
    }
    expect(kept).toBeGreaterThan(steps / 4);
  }, 30_000);

  it('a write to another table leaves the rows, their effects and the context alone', () => {
    const { replica } = account(4);
    const step = provider();
    const pending = effectRow(1, 'nodes', 'n9', 'update', { title: 'pending' });
    const before = step(replica, [pending]);
    const after = step(replica, [{ ...pending }, effectRow(2, 'journal_entries', 'j', 'insert', { content: 'typing' })]);
    expect(after.slices.byTable.get('nodes')).toBe(before.slices.byTable.get('nodes'));
    expect(after.rows).toBe(before.rows);
    expect(after.ctx).toBe(before.ctx);
    expect(after.slices.byTable.get('journal_entries')).toHaveLength(1);
    // the same overlay read again is the same slices altogether
    const again = step(replica, [{ ...pending }, effectRow(2, 'journal_entries', 'j', 'insert', { content: 'typing' })]);
    expect(again.slices.byTable).toBe(after.slices.byTable);
  });

  it('one changed row touches that row only', () => {
    const { replica } = account(6);
    const step = provider();
    const before = step(replica, []);
    const edges = before.rows.edges.map(edgeOf);
    const nodes = [...replica.nodes];
    const at = nodes.findIndex((r) => r['node_type'] === 'task' && r['deleted_at'] === null);
    nodes[at] = { ...nodes[at]!, title: 'renamed on another device' };
    const after = step({ ...replica, nodes }, []);
    expect(after.ctx).not.toBe(before.ctx);
    expect(after.ctx.node(String(nodes[at]!['id']))?.title).toBe('renamed on another device');
    expect(after.rows.edges).toBe(before.rows.edges);
    expect(after.rows.edges.map(edgeOf).every((e, i) => e === edges[i])).toBe(true);
    expect(after.rows.time_entries.map(timeEntryOf)[0]).toBe(before.rows.time_entries.map(timeEntryOf)[0]);
  });

  it('merging again with one more pending write keeps every other pending row the object it was', () => {
    const { replica } = account(8);
    const first = [effectRow(1, 'nodes', 'n9', 'update', { title: 'one' })];
    const a = mergeOnce(undefined, replica.nodes, first.map(toOverlayEffect));
    const b = mergeOnce(a, replica.nodes, [...first, effectRow(2, 'nodes', 'n10', 'update', { title: 'two' })].map(toOverlayEffect));
    const of = (m: Merged, id: string) => m.rows.find((r) => r['id'] === id);
    expect(of(b, 'n9')).toBe(of(a, 'n9'));
    expect(of(b, 'n10')?.['title']).toBe('two');
    expect(mergeOnce(b, replica.nodes, b.effects)).toBe(b);
  });

  it('a first load is built once, not applied row by row', () => {
    const none = Object.fromEntries(TABLES.map((t) => [t, []])) as unknown as SharedRows;
    const step = provider();
    step(none, []);
    const { make } = account(1);
    const nodes = Array.from({ length: 1200 }, (_, i) => ({ ...make.nodes(i), deleted_at: null, attributes: '{}' }));
    const { ctx } = step({ ...none, nodes }, []);
    expect(ctx.tree.byId.size).toBe(1200);
    expect(shown(ctx)).toBe(shown(anew({ ...none, nodes }, []).ctx));
  });
});