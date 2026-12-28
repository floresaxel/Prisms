/**
 * Roadmaps written down in a line per project, for the Structured board (roadmap-board): who
 * delivers what, how far along each is, and what leads to what. Ids are the short names.
 */
import { buildTreeIndex, SYNC_ROW_DEFAULTS, withRoadmapDecisions, type Edge, type Node, type RoadmapDecision } from '@prisms/core';

import { foldOf, placeBoard, planBoard, type Board, type Fold } from '../../src/roadmap-board';
import { buildFlow, readOutcomes, type FlowOutcome } from '../../src/roadmap-flow';
import { buildRoadmapModel, type LinkKind } from '../../src/roadmap-model';
import { buildOpen } from '../../src/roadmap-open';

const T0 = '2026-01-01T00:00:00Z';
const row = (o: Partial<Node> & Pick<Node, 'id' | 'node_type'>): Node =>
  ({
    user_id: 'u',
    parent_id: null,
    title: o.id,
    description: '',
    sort_order: 'a0',
    start_date: null,
    due_date: null,
    estimate_minutes: null,
    completed_at: null,
    completion_disposition: null,
    completed_in_block_id: null,
    ref_number: null,
    template_id: null,
    template_number: null,
    habit_id: null,
    attributes: {},
    created_at: T0,
    updated_at: T0,
    deleted_at: null,
    ...SYNC_ROW_DEFAULTS,
    ...o,
  }) as Node;

export interface Sketch {
  /** id, outcome ('' for none), 'done' | 'now' | 'todo' */
  readonly projects: readonly (readonly [string, string, 'done' | 'now' | 'todo'])[];
  /** 'a>b' finish → start, 'a~b' start together */
  readonly links: readonly string[];
  readonly decisions?: readonly RoadmapDecision[];
}

export function sketch(s: Sketch) {
  const names = [...new Set(s.projects.map(([, o]) => o).filter(Boolean))].sort();
  const outcomes: FlowOutcome[] = names.map((n) => ({ id: n, name: `Outcome ${n}`, statement: '', measure: '' }));
  const pad = (i: number) => `a${String(i).padStart(4, '0')}`;
  const nodes: Node[] = [
    row({ id: 'v', node_type: 'vision' }),
    row({ id: 'r', node_type: 'roadmap', parent_id: 'v', attributes: withRoadmapDecisions({ outcomes }, [...(s.decisions ?? [])]) }),
  ];
  s.projects.forEach(([id, o, state], i) => {
    nodes.push(row({ id, node_type: 'project', parent_id: 'r', sort_order: pad(i), attributes: o ? { outcome_id: o } : {} }));
    const done = { completed_at: T0, completion_disposition: 'completed' as const };
    nodes.push(row({ id: `${id}.1`, node_type: 'task', parent_id: id, sort_order: 'a0', ...(state === 'todo' ? {} : done) }));
    nodes.push(row({ id: `${id}.2`, node_type: 'task', parent_id: id, sort_order: 'a1', ...(state === 'done' ? done : {}) }));
  });
  const edges = s.links.map((l): Edge => {
    const [from, to] = l.split(/[>~]/) as [string, string];
    const kind: LinkKind = l.includes('~') ? 'SS' : 'FS';
    return { id: l, user_id: 'u', predecessor_id: from, successor_id: to, edge_type: kind, lag_minutes: 0, created_at: T0, updated_at: T0, deleted_at: null, ...SYNC_ROW_DEFAULTS } as unknown as Edge;
  });
  const tree = buildTreeIndex(nodes);
  const model = buildRoadmapModel(tree, edges, 'r')!;
  const flow = buildFlow(model, readOutcomes(tree.byId.get('r')!.attributes));
  /** The board: folded unless told not to be, with `open` open as far as `t`. */
  const board = (o: { folded?: boolean; open?: readonly string[]; t?: number; minW?: number; gates?: readonly number[] } = {}): Board => {
    const could = foldOf(flow);
    const fold: Fold | null = o.folded === false ? null : could;
    const set = new Set(o.open ?? []);
    const asked = new Set([...set].filter((id) => !fold?.ticks.has(id)));
    const none = new Set<string>();
    const options = { fold, foldable: could, minW: o.minW ?? 0 };
    const base = planBoard(flow, buildOpen(model, none, none, none), none, options);
    const plan = asked.size === 0 ? base : planBoard(flow, buildOpen(model, asked, asked, none), asked, { ...options, base });
    return placeBoard(plan, new Map([...asked].map((id) => [id, o.t ?? 1])), new Set(o.gates ?? []));
  };
  return { model, flow, board, fold: foldOf(flow) };
}

const TABS = ['roadmaps', 'tasks', 'projects', 'agenda', 'clockin', 'myday', 'habits', 'journalt'];
/** The roadmap the layout was drawn for: seven finished phases, twelve projects under way, four to come. */
export const LAUNCH: Sketch = {
  projects: [
    ['concept', 'A', 'done'], ['brand', 'A', 'done'],
    ['arch', 'B', 'done'], ['core', 'B', 'done'], ['v14', 'B', 'done'],
    ['web', 'C', 'done'], ['journal', 'C', 'done'], ['early', 'C', 'done'],
    ...TABS.map((t) => [t, 'D', 'now'] as const),
    ['android', 'E', 'done'], ['ios', 'E', 'now'], ['watch', 'E', 'now'],
    ['accounts', 'F', 'now'], ['landing', 'F', 'now'], ['closed', 'F', 'todo'], ['security', 'F', 'todo'], ['public', 'F', 'todo'], ['launch', 'F', 'todo'],
  ],
  links: [
    'concept>brand', 'concept>arch', 'brand>journal', 'arch>core', 'arch>ios', 'core>web', 'core>android',
    'web>v14', 'web>journal', 'web>projects', 'web>android', 'web>ios', 'web>clockin', 'v14>journal', 'v14>android', 'v14>ios',
    'journal>early', 'journal>android', 'journal>tasks', 'journal>journalt', 'journal>habits',
    ...TABS.map((t) => `early>${t}`), 'early>accounts', 'early>landing', 'android>ios', 'android>watch',
    ...TABS.map((t) => `${t}>closed`), 'ios>closed', 'watch>closed',
    'accounts>security', 'closed>public', 'security>public', 'landing>public', 'public>launch',
  ],
};

export interface Seg {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}
/** The straight stretches of a line made of M, L and Q (its corners left out). */
export function stretches(d: string): Seg[] {
  const out: Seg[] = [];
  let x = 0;
  let y = 0;
  for (const m of d.matchAll(/([MLQ]) ([^MLQ]+)/g)) {
    const n = m[2]!.trim().split(/\s+/).map(Number);
    if (m[1] === 'L') out.push({ x0: x, y0: y, x1: n[0]!, y1: n[1]! });
    [x, y] = m[1] === 'Q' ? [n[2]!, n[3]!] : [n[0]!, n[1]!];
  }
  return out;
}
/** Whether a stretch runs through the inside of a box. */
export const through = (s: Seg, b: { x: number; y: number; w: number; h: number }): boolean =>
  Math.min(s.x0, s.x1) < b.x + b.w - 1 && Math.max(s.x0, s.x1) > b.x + 1 && Math.min(s.y0, s.y1) < b.y + b.h - 1 && Math.max(s.y0, s.y1) > b.y + 1;
