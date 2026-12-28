/**
 * Plan › Roadmap › Flow › Structured, without a DOM: where every card stands and which way
 * every line runs. One row per outcome, one column per phase, over the roadmap `buildFlow`
 * worked out (roadmap-flow.ts):
 *
 *   folded      the phases that are finished fold into ticks and the outcomes that are true
 *               into thin rows, so the board goes to what is being worked on. Unfolded, they
 *               are cards and rows like the others.
 *   trays       cards of one outcome and phase that share every link stand together, with one
 *               line in and one line out.
 *   lines       run only between columns (each on its own track), along a row where nothing
 *               stands, or in the channel at a row's foot: never behind a card. Whatever leads
 *               to exactly the same things shares a track, so a merge never says more than the
 *               links do.
 *   implied     a link a longer way round already says ("A before C" when A is before B and B
 *               before C) is set apart: the board shows it only when asked.
 *
 * What is decided once (who stands where, which track) is the `plan`; where that puts everything
 * while a card is part-way open is worked out from it every frame, so nothing changes places
 * while it moves.
 */
import { CAP_INSET, chevronAt, curve, decisionLines, headAt, linkKey, S, type Box, type DecisionLine, type FlowCap, type FlowCard, type FlowDecision, type FlowDecor, type FlowLane, type FlowModel, type Point } from './roadmap-flow';
import type { RoadmapLink } from './roadmap-model';
import { isInternal, OPEN, rowParent, type FlowRow, type ItemLink, type OpenModel } from './roadmap-open';

/** The board's own measures; a card's, a cap's and the vision's are `S`. */
export const B = {
  /** A finished project, folded. */
  TICK: 16,
  /** A row's name, above its cards. */
  LABEL: 24,
  /** Between two cards in a column (and the channel lines run in at a row's foot). */
  GAP: S.ROW - S.H,
  /** A tray's inset, and the space between the cards on it; the same for ticks. */
  PAD: 9,
  CELL: 8,
  TICK_PAD: 5,
  TICK_CELL: 4,
  /** Above the ticks of an outcome that is true. */
  THIN: 9,
  /** Room the folded phases always take: the button that unfolds them stands over it. */
  FOLD_W: 186,
  /** A line's rounded corners. */
  R: 8,
  /** Between two lines in one channel. */
  LINE: 8,
  /** The widest a gutter spreads to fill a wide canvas. */
  SPREAD: 60,
} as const;

// --- what folds ------------------------------------------------------------------------------

export interface Fold {
  /** How many phases are finished, from the first: they fold (0 when only outcomes do). */
  readonly first: number;
  /** The outcomes that are true: their rows go thin. */
  readonly thin: ReadonlySet<string>;
  /** The finished projects that become ticks. */
  readonly ticks: ReadonlySet<string>;
}

/**
 * What can be folded away: the leading phases with nothing left to do, and the rows of outcomes
 * that are true. Null when there is nothing finished to fold, or nothing left but that.
 */
export function foldOf(flow: Pick<FlowModel, 'cards' | 'caps' | 'decisions' | 'maxStep'>): Fold | null {
  const left = flow.cards.filter((c) => c.state !== 'done');
  if (left.length === 0) return null;
  const first = Math.min(flow.maxStep, ...left.flatMap((c) => (c.step === null ? [] : [c.col])), ...flow.decisions.flatMap((d) => (d.model.chosen ? [] : [d.col])));
  const thin = new Set(flow.caps.filter((c) => c.met && c.count > 0).map((c) => c.outcome.id));
  const ticks = new Set(flow.cards.filter((c) => c.state === 'done' && (c.col < first || thin.has(c.lane))).map((c) => c.id));
  return ticks.size > 0 ? { first, thin, ticks } : null;
}

// --- implied links ----------------------------------------------------------------------------

/**
 * The links (`linkKey`) that a longer way round already says. Finish → start only follows from a
 * way that itself begins with finish → start; start together follows from any. Links are let go
 * one at a time, each only while another way is left, so nothing is ever cut off, loops included.
 */
export function impliedLinks(links: readonly Pick<RoadmapLink, 'from' | 'to' | 'kind'>[]): ReadonlySet<string> {
  const next = new Map<string, Map<string, RoadmapLink['kind']>>();
  for (const l of links) (next.get(l.from) ?? next.set(l.from, new Map()).get(l.from)!).set(l.to, l.kind);
  const implied = new Set<string>();
  for (const l of links) {
    const seen = new Set([l.from]);
    const queue = [...next.get(l.from)!].filter(([to, kind]) => to !== l.to && (l.kind === 'SS' || kind === 'FS')).map(([to]) => to);
    let found = false;
    while (queue.length && !found) {
      const id = queue.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      for (const to of next.get(id)?.keys() ?? []) {
        if (to === l.to) found = true;
        else queue.push(to);
      }
    }
    if (!found) continue;
    implied.add(linkKey(l));
    next.get(l.from)!.delete(l.to);
  }
  return implied;
}

// --- the board ------------------------------------------------------------------------------------

export interface BoardCard extends FlowCard {
  readonly w: number;
  /** Full height: the header, plus its rows while it is open. */
  readonly h: number;
  /** What it lists while it is open. */
  readonly rows: readonly FlowRow[];
  /** Finished and folded: a tick, not a card. */
  readonly tick: boolean;
  /** The tray it stands on, if any. */
  readonly tray: string | null;
}
export interface BoardDecision extends FlowDecision {
  readonly w: number;
  readonly tick: boolean;
}
export interface BoardLane extends FlowLane {
  readonly thin: boolean;
  /** Where its name stands: over the first column no line runs through it. */
  readonly nameX: number;
}
export interface BoardCap extends FlowCap {
  readonly x: number;
  readonly y: number;
  /** The height its line comes in at. */
  readonly cy: number;
  /** Of a thin row: a small pentagon with its name beside it. */
  readonly thin: boolean;
}
export interface BoardTray extends Box {
  readonly key: string;
  readonly ids: readonly string[];
  readonly tick: boolean;
}
export interface BoardLine {
  readonly key: string;
  /** The project link it is drawn for; several lines share one while cards are open. */
  readonly link: RoadmapLink;
  readonly item: ItemLink;
  /** How many dependencies are behind it. */
  readonly n: number;
  readonly d: string;
  /** Empty into a tick. */
  readonly head: string;
  /** A longer way round already says it: drawn only when asked for. */
  readonly implied: boolean;
}
export interface BoardColumn {
  readonly x: number;
  readonly w: number;
}

export interface Board {
  readonly cards: readonly BoardCard[];
  readonly byId: ReadonlyMap<string, BoardCard>;
  readonly lanes: readonly BoardLane[];
  readonly caps: readonly BoardCap[];
  readonly decisions: readonly BoardDecision[];
  readonly decisionById: ReadonlyMap<string, BoardDecision>;
  readonly trays: readonly BoardTray[];
  readonly lines: readonly BoardLine[];
  readonly decisionLines: readonly DecisionLine[];
  readonly columns: readonly BoardColumn[];
  /** The first column that isn't folded. */
  readonly first: number;
  /** Where a milestone's gate stands: after the `after`-th phase. */
  gateX(after: number): number;
  /**
   * Each finished row's line into its outcome and each outcome's arrow into the vision, with the
   * outcomes standing `dx` from where they are here (they are pinned to the canvas's edge). A line
   * whose card is under them is left out.
   */
  decor(dx: number): readonly FlowDecor[];
  readonly capX: number;
  readonly thX: number;
  readonly thTop: number;
  readonly thH: number;
  readonly boardW: number;
  readonly boardH: number;
}

/** How far left of the pinned outcomes a card has to end for its line into them to show. */
export const PIN_CLEAR = 24;

/** What stands in a column as one thing: a card, a tray of them, or a decision. */
interface Unit {
  readonly id: string;
  readonly ids: readonly string[];
  readonly dec: boolean;
  readonly tick: boolean;
  readonly lane: number;
  readonly col: number;
  /** Cards side by side on a tray. */
  readonly n: number;
  row: number;
}
/** Where a line leaves or enters: a unit's own port, a row of an open card, or a decision's path. */
interface Port {
  readonly key: string;
  readonly unit: Unit;
  /** The open card's row it belongs to. */
  readonly row?: { readonly card: string; readonly id: string };
  readonly branch?: 'a' | 'b';
}
interface Wire {
  readonly key: string;
  readonly from: Port;
  readonly to: Port;
  /** Lines of different kinds never share a track. */
  readonly style: string;
  readonly item?: ItemLink;
  readonly dec?: Pick<DecisionLine, 'kind' | 'decisionId' | 'projectId'>;
}
/** The height a line keeps while it passes columns: its own, its target's, or a row's channel. */
type Level = { readonly k: 'own' } | { readonly k: 'far' } | { readonly k: 'chan'; readonly lane: number; readonly slot: number };
/** One way through the board: from a port into a gutter (`g`), and on to a port or a row's outcome. */
interface Route {
  readonly wire: Wire | null;
  readonly src: Port;
  /** Null for the way into the lane's outcome. */
  readonly dst: Port | null;
  readonly g: number;
  /** Both ends on the left of one column ("start together" within it). */
  readonly hook: boolean;
  level: Level;
}
interface Net {
  readonly key: string;
  readonly sources: Port[];
  readonly routes: Route[];
  /** The lane whose outcome it runs into. */
  readonly rail: number | null;
}

interface Plan {
  readonly units: readonly Unit[];
  readonly unitOf: ReadonlyMap<string, Unit>;
  readonly nets: readonly Net[];
  /** Per gutter (0: left of the first column … nCols: before the outcomes), its tracks from left to right. */
  readonly tracks: readonly (readonly Net[])[];
  /** Per gutter, how many tracks it is as wide as: those of the board with every card closed. */
  readonly room: readonly number[];
  /** `net.key>port.key` -> how far off the port's middle the net arrives. */
  readonly offsets: ReadonlyMap<string, number>;
  /** Per lane: how many lines its channel holds, and how far its outcome's line keeps from what it would lie on. */
  readonly slots: readonly number[];
  readonly aside: readonly number[];
  readonly loose: readonly Wire[];
  readonly nCols: number;
  readonly first: number;
  readonly implied: ReadonlySet<string>;
}

/** An open card's rows placed under its header, and the height they give it. */
function openCard(id: string, rows: readonly FlowRow[], t: ReadonlyMap<string, number> | undefined): { rows: readonly FlowRow[]; h: number } {
  if (rows.length === 0) return { rows, h: S.H };
  const own = t?.get(id) ?? 0;
  let y = S.H + (OPEN.PAD / 2) * own;
  const placed = rows.map((r) => {
    const vis = r.depth === 0 ? own : own * (t?.get(rowParent(r)) ?? 0);
    const row = { ...r, vis, y };
    y += OPEN.ROW_H * vis;
    return row;
  });
  return { rows: placed, h: y + (OPEN.PAD / 2) * own };
}

const cellOf = (u: Unit) => (u.tick ? { w: B.TICK, h: B.TICK, gap: B.TICK_CELL, pad: B.TICK_PAD } : { w: S.W, h: S.H, gap: B.CELL, pad: B.PAD });
const widthOf = (u: Unit): number => {
  const c = cellOf(u);
  return u.ids.length === 1 ? c.w : 2 * c.pad + u.n * c.w + (u.n - 1) * c.gap;
};

/** Everything's height: where each lane, unit and card stands, down the board. */
interface Heights {
  readonly lanes: readonly { readonly top: number; readonly h: number; readonly chan: number; readonly rail: number }[];
  /** A unit's box, and the height its own port is at. */
  readonly units: ReadonlyMap<string, { readonly y: number; readonly h: number; readonly cy: number }>;
  readonly cards: ReadonlyMap<string, { readonly y: number; readonly h: number; readonly rows: readonly FlowRow[] }>;
  readonly bottom: number;
}

export interface BoardOptions {
  /** What to fold (`foldOf`); null leaves every card a card. */
  readonly fold: Fold | null;
  /** What could be folded, whether or not it is: trays keep one shape either way. */
  readonly foldable?: Fold | null;
  /** The canvas's width at 100%: the board spreads to it, so the vision stands at its right edge. */
  readonly minW?: number;
  /**
   * The same board with every card closed. Opening one splits its links into more lines, which share
   * the room the closed board has between its columns: opening a card never moves anything sideways.
   */
  readonly base?: BoardPlan;
}

/**
 * The part that only changes with the roadmap, what is open and what is folded.
 * `placeBoard` turns it into a board for any moment of a card opening or closing.
 */
export interface BoardPlan {
  readonly flow: FlowModel;
  readonly open: OpenModel;
  readonly options: BoardOptions;
  /** @internal */
  readonly plan: Plan;
}

/** Room right of the last column: the outcomes, their arrows and the vision. */
const RIGHT = S.CAPW + 18 + S.THW + 14;

export function planBoard(flow: FlowModel, open: OpenModel, isOpen: ReadonlySet<string>, options: BoardOptions): BoardPlan {
  const { fold } = options;
  const first = fold?.first ?? 0;
  const implied = impliedLinks(flow.links);
  const needed = flow.links.filter((l) => !implied.has(linkKey(l)));
  const tick = (id: string) => fold?.ticks.has(id) ?? false;
  const laneAt = new Map(flow.lanes.map((l) => [l.id, l.index]));

  /** A project nothing links can happen any time: from the first phase still open on. */
  const colOf = (c: FlowCard) => (c.step === null && !tick(c.id) ? first : c.col);

  // Twins: same lane, column and links. They stand on one tray.
  const roles = new Map<string, string[]>();
  for (const d of flow.decisions)
    for (const [role, ids] of [['from', d.model.fromIds], ['a', d.model.a.ids], ['b', d.model.b.ids], ['back', d.model.backIds]] as const)
      for (const id of ids) (roles.get(id) ?? roles.set(id, []).get(id)!).push(`${role}:${d.id}`);
  const twinKey = (c: FlowCard) =>
    [
      c.lane,
      colOf(c),
      tick(c.id),
      ...needed.filter((l) => l.to === c.id).map((l) => `<${l.from}${l.kind}`).sort(),
      ...needed.filter((l) => l.from === c.id).map((l) => `>${l.to}${l.kind}`).sort(),
      ...(roles.get(c.id) ?? []),
    ].join(' ');
  const groups = new Map<string, FlowCard[]>();
  for (const c of flow.cards) (groups.get(twinKey(c)) ?? groups.set(twinKey(c), []).get(twinKey(c))!).push(c);

  const nCols = Math.max(3, flow.maxStep, ...flow.cards.map((c) => colOf(c) + 1));
  const across = trayColumns([...groups.values()], options, nCols);
  const units: Unit[] = [...groups.values()].map((cs) => ({
    id: cs.length > 1 ? `tray:${cs[0]!.id}` : cs[0]!.id,
    ids: cs.map((c) => c.id),
    dec: false,
    tick: tick(cs[0]!.id),
    lane: laneAt.get(cs[0]!.lane)!,
    col: colOf(cs[0]!),
    n: tick(cs[0]!.id) ? Math.ceil(Math.sqrt(cs.length)) : evenly(cs.length, across),
    row: 0,
  }));
  for (const d of flow.decisions) units.push({ id: d.id, ids: [d.id], dec: true, tick: !!d.model.chosen && d.col < first, lane: laneAt.get(d.lane)!, col: d.col, n: 1, row: 0 });
  const unitOf = new Map(units.flatMap((u) => u.ids.map((id) => [id, u])));

  // Every way on from a project, through links and through decisions.
  const ahead = new Map<string, Set<string>>();
  const add = (a: string, b: string) => (ahead.get(a) ?? ahead.set(a, new Set()).get(a)!).add(b);
  for (const l of flow.links) add(l.from, l.to);
  for (const d of flow.decisions) {
    for (const id of d.model.fromIds) add(id, d.id);
    for (const id of [...d.model.a.ids, ...d.model.b.ids]) add(d.id, id);
  }
  const card = flow.byId;
  /** Nothing after it delivers the same outcome: it is what the outcome waits for. */
  const isLast = (id: string) => {
    const lane = card.get(id)!.lane;
    const seen = new Set([id]);
    const stack = [id];
    while (stack.length)
      for (const n of ahead.get(stack.pop()!) ?? []) {
        if (seen.has(n)) continue;
        if (card.get(n)?.lane === lane) return false;
        seen.add(n);
        stack.push(n);
      }
    return true;
  };

  assignRows(units, unitOf, needed, flow, nCols, (u) => !u.dec && !!flow.lanes[u.lane]!.outcome && u.ids.some(isLast));

  // --- the lines, as ways from port to port ---
  const own = (u: Unit): Port => ({ key: u.id, unit: u });
  const portOf = (project: string, anchor: string): Port => {
    const u = unitOf.get(project)!;
    return anchor === project || u.tick ? own(u) : { key: anchor, unit: u, row: { card: project, id: anchor } };
  };
  const wires: Wire[] = [];
  const loose: Wire[] = [];
  for (const item of open.itemLinks) {
    if (isInternal(item) || !item.project || !unitOf.has(item.fromProject) || !unitOf.has(item.toProject)) continue;
    const headers = item.from === item.fromProject && item.to === item.toProject;
    if (headers && implied.has(linkKey(item.project))) continue; // drawn on its own (placeBoard)
    const from = portOf(item.fromProject, item.from);
    const to = portOf(item.toProject, item.to);
    const w: Wire = { key: item.key, from, to, style: item.kind, item };
    // a loop's way back runs against the phases: it keeps a line of its own
    if (to.unit.col > from.unit.col || (to.unit.col === from.unit.col && item.kind === 'SS' && from.unit !== to.unit)) wires.push(w);
    else loose.push(w);
  }
  for (const d of flow.decisions) {
    const u = unitOf.get(d.id)!;
    for (const id of d.model.fromIds) {
      const f = unitOf.get(id);
      if (f && f.col < u.col) wires.push({ key: `dec-${d.id}-from-${id}`, from: own(f), to: own(u), style: 'FS', dec: { kind: 'from', decisionId: d.id, projectId: id } });
    }
    for (const b of ['a', 'b'] as const) {
      if (d.model.chosen && d.model.chosen !== b) continue;
      for (const id of d.model[b].ids) {
        const t = unitOf.get(id);
        if (t && t.col > u.col) wires.push({ key: `dec-${d.id}-${b}-${id}`, from: { key: `${d.id}:${b}`, unit: u, branch: b }, to: own(t), style: `path ${d.id} ${b}`, dec: { kind: b, decisionId: d.id, projectId: id } });
      }
    }
  }

  // --- nets: whatever leads to exactly the same things ---
  const bySource = new Map<string, { port: Port; wires: Wire[]; rail: number | null; hook: boolean }>();
  const sourceOf = (port: Port, style: string, hook: boolean) => {
    const k = `${port.key}|${style}|${hook}`;
    return bySource.get(k) ?? bySource.set(k, { port, wires: [], rail: null, hook }).get(k)!;
  };
  for (const w of wires) sourceOf(w.from, w.style, w.to.unit.col === w.from.unit.col).wires.push(w);
  for (const u of units) if (!u.dec && flow.lanes[u.lane]!.outcome && u.ids.some(isLast)) sourceOf(own(u), 'FS', false).rail = u.lane;
  const nets = new Map<string, Net>();
  /** Right of everything in the lane: from here on its way to the outcome is clear. */
  const joinAt = flow.lanes.map((l) => 1 + Math.max(-1, ...units.filter((u) => u.lane === l.index).map((u) => u.col)));
  for (const [k, s] of bySource) {
    const style = k.split('|')[1]!;
    // each hook is on its own; the rest meet when they lead to the same things
    const key = s.hook ? k : `${[...new Set(s.wires.map((w) => w.to.key))].sort().join('+')}${s.rail === null ? '' : `=${s.rail}`}|${style}`;
    const net = nets.get(key) ?? nets.set(key, { key, sources: [], routes: [], rail: s.rail }).get(key)!;
    net.sources.push(s.port);
    for (const w of s.wires) net.routes.push({ wire: w, src: s.port, dst: w.to, g: w.to.unit.col, hook: s.hook, level: { k: 'own' } });
    if (s.rail !== null) net.routes.push({ wire: null, src: s.port, dst: null, g: joinAt[s.rail]!, hook: false, level: { k: 'own' } });
  }
  const list = [...nets.values()];

  // --- how high each long way runs, then the tracks ---
  const shown = new Map([...isOpen].map((id) => [id, 1]));
  const slots = flow.lanes.map(() => 0);
  const aside = flow.lanes.map(() => 0);
  const draft: Plan = { units, unitOf, nets: list, tracks: [], room: [], offsets: new Map(), slots, aside, loose, nCols, first, implied };
  const at = heights(flow, open, draft, fold, shown);
  chooseLevels(list, units, at, slots, aside);
  const settled = heights(flow, open, draft, fold, shown);
  const { tracks, offsets } = orderTracks(list, nCols, settled);
  return { flow, open, options, plan: { ...draft, tracks, offsets, room: options.base?.plan.room ?? tracks.map((ts) => ts.length) } };
}

/** `n` cards on a tray at most `most` across: as few rows as that takes, and as even as they come. */
function evenly(n: number, most: number): number {
  if (n < 2) return 1;
  const rows = Math.ceil(n / most);
  return Math.ceil(n / rows);
}

/** How many cards stand side by side on a tray: as many (up to four) as let the folded board fit the canvas, else two. */
function trayColumns(groups: readonly (readonly FlowCard[])[], options: BoardOptions, nCols: number): number {
  const fold = options.fold ?? options.foldable ?? null;
  const minW = options.minW ?? 0;
  for (const most of [4, 3]) {
    let w = S.X0 + RIGHT;
    for (let c = 0; c < nCols; c++) {
      if (fold && c < fold.first) {
        w += B.TICK + 18;
        continue;
      }
      const here = groups.filter((g) => !fold?.ticks.has(g[0]!.id) && (g[0]!.step === null ? (fold?.first ?? 0) : g[0]!.col) === c);
      const n = Math.max(1, ...here.map((g) => evenly(g.length, most)));
      w += (n > 1 ? 2 * B.PAD + n * S.W + (n - 1) * B.CELL : S.W) + 38;
    }
    if (w <= minW) return most;
  }
  return 2;
}

/**
 * Which line of its lane each unit stands on. Phase by phase: beside what leads into it when that
 * is free, else on the first free line. A line that has to pass a phase on its way to a later card
 * of the same lane keeps that spot clear. Then whole lines of the lane change places, if that leaves
 * fewer crossings: what is fed from the rows above goes over what would be in the way, and so on.
 */
function assignRows(units: readonly Unit[], unitOf: ReadonlyMap<string, Unit>, needed: readonly RoadmapLink[], flow: FlowModel, nCols: number, last: (u: Unit) => boolean): void {
  const pairs: [Unit, Unit][] = needed.map((l) => [unitOf.get(l.from)!, unitOf.get(l.to)!]);
  for (const d of flow.decisions) {
    const u = unitOf.get(d.id)!;
    for (const id of d.model.fromIds) if (unitOf.has(id)) pairs.push([unitOf.get(id)!, u]);
    for (const id of [...d.model.a.ids, ...d.model.b.ids]) if (unitOf.has(id)) pairs.push([u, unitOf.get(id)!]);
  }
  for (const lane of flow.lanes) {
    const mine = units.filter((u) => u.lane === lane.index);
    const inLane = pairs.filter(([a, b]) => a.lane === lane.index && b.lane === lane.index && a.col < b.col);
    const taken = new Set<string>();
    const cols = [...new Set(mine.map((u) => u.col))].sort((a, b) => a - b);
    for (const col of cols) {
      const wants = mine
        .filter((u) => u.col === col)
        .map((u, i) => ({ u, i, rows: [...new Set(inLane.filter(([, b]) => b === u).map(([a]) => a.row))].sort((a, b) => a - b) }))
        .sort((a, b) => Number(a.rows.length === 0) - Number(b.rows.length === 0) || (a.rows[0] ?? 0) - (b.rows[0] ?? 0) || a.i - b.i);
      for (const { u, rows } of wants) {
        let row = rows.find((r) => !taken.has(`${r}:${col}`));
        if (row === undefined) for (row = 0; taken.has(`${row}:${col}`); row++);
        u.row = row;
        taken.add(`${row}:${col}`);
        const far = Math.max(col, ...inLane.filter(([a]) => a === u).map(([, b]) => b.col));
        for (let c = col + 1; c < far; c++) taken.add(`${row}:${c}`);
      }
    }
    // a line kept clear for a passing link may leave one with nobody on it
    const used = [...new Set(mine.map((u) => u.row))].sort((a, b) => a - b);
    for (const u of mine) u.row = used.indexOf(u.row);
    if (used.length < 2 || used.length > 6) continue;
    /** The gutters each line of the lane is run along in, and every way down or up a gutter from or into it. */
    const along = used.map(() => new Set<number>());
    const down: { g: number; from: number | 'over' | 'under'; to: number }[] = [];
    const run = (row: number, a: number, b: number) => {
      for (let g = a; g <= b; g++) along[row]!.add(g);
    };
    for (const u of mine) if (last(u)) run(u.row, u.col + 1, nCols);
    for (const [a, b] of pairs) {
      const [ina, inb] = [a.lane === lane.index, b.lane === lane.index];
      if (a.col >= b.col || (!ina && !inb)) continue;
      if (ina) run(a.row, a.col + 1, b.col);
      if (ina && inb) down.push({ g: b.col, from: a.row, to: b.row });
      else down.push({ g: b.col, from: (ina ? b.lane : a.lane) < lane.index ? 'over' : 'under', to: ina ? a.row : b.row });
    }
    const crossings = (order: readonly number[]) => {
      const place = order.map((_, r) => order.indexOf(r));
      let n = 0;
      for (const w of down) {
        const a = w.from === 'over' ? -1 : w.from === 'under' ? order.length : place[w.from]!;
        const b = place[w.to]!;
        for (let r = Math.min(a, b) + 1; r < Math.max(a, b); r++) if (along[order[r]!]!.has(w.g)) n++;
      }
      return n;
    };
    const order = bestOrder(used.map((_, r) => r), crossings, 5).order;
    for (const u of mine) u.row = order.indexOf(u.row);  }
}

/** Down the board: lanes, the lines of units in them, and each card, at openness `t`. */
function heights(flow: FlowModel, open: OpenModel, plan: Plan, fold: Fold | null, t: ReadonlyMap<string, number> | undefined): Heights {
  const units = new Map<string, { y: number; h: number; cy: number }>();
  const cards = new Map<string, { y: number; h: number; rows: readonly FlowRow[] }>();
  const lanes: { top: number; h: number; chan: number; rail: number }[] = [];
  let y: number = S.TOP;
  for (const lane of flow.lanes) {
    const mine = plan.units.filter((u) => u.lane === lane.index);
    const thin = fold?.thin.has(lane.id) ?? false;
    const top = y;
    let below = top + (thin ? B.THIN : B.LABEL);
    let foot = below;
    const rows = Math.max(0, ...mine.map((u) => u.row + 1));
    for (let r = 0; r < rows; r++) {
      const here = mine
        .filter((u) => u.row === r)
        .map((u) => {
          const c = cellOf(u);
          const cells = u.ids.map((id) => (u.tick || u.dec ? { rows: [], h: c.h } : openCard(id, open.rows.get(id) ?? [], t)));
          if (u.ids.length === 1) return { u, cells, bands: [cells[0]!.h], h: cells[0]!.h, port: c.h / 2 };
          const lines = Math.ceil(u.ids.length / u.n);
          const bands = Array.from({ length: lines }, (_, i) => Math.max(...cells.slice(i * u.n, (i + 1) * u.n).map((q) => q.h)));
          // a tray's lines meet it where its middle is while every card on it is closed: opening one only pushes down
          return { u, cells, bands, h: 2 * c.pad + bands.reduce((a, b) => a + b, 0) + (lines - 1) * c.gap, port: (2 * c.pad + lines * c.h + (lines - 1) * c.gap) / 2 };
        });
      const port = Math.max(...here.map((q) => q.port));
      let h = 0;
      for (const q of here) {
        const uy = below + port - q.port;
        const c = cellOf(q.u);
        units.set(q.u.id, { y: uy, h: q.h, cy: below + port });
        q.u.ids.forEach((id, i) => {
          const line = Math.floor(i / q.u.n);
          const cy = q.u.ids.length === 1 ? uy : uy + c.pad + q.bands.slice(0, line).reduce((a, b) => a + b + c.gap, 0);
          cards.set(id, { y: cy, ...q.cells[i]! });
        });
        h = Math.max(h, uy - below + q.h);
      }
      foot = below + h;
      below = foot + (here.every((q) => q.u.tick) ? B.GAP / 2 : B.GAP);
    }
    if (rows === 0) foot = below + S.H; // room for the first project
    below = foot + (thin ? B.THIN : B.GAP) + Math.max(0, plan.slots[lane.index]! - 1) * B.LINE;
    // the outcome stands level with what it waits for
    const ends = plan.nets.filter((n) => n.rail === lane.index).flatMap((n) => n.sources.map((p) => p.unit));
    const last = Math.max(...ends.map((u) => u.col));
    const ys = ends.filter((u) => u.col === last).map((u) => units.get(u.id)!.cy);
    const rail = ys.length ? (Math.min(...ys) + Math.max(...ys)) / 2 + plan.aside[lane.index]! : top + (thin ? B.THIN + B.TICK / 2 : B.LABEL + S.H / 2);
    lanes.push({ top, h: below - top, chan: foot + B.GAP / 2, rail });
    y = below;
  }
  return { lanes, units, cards, bottom: y };
}

/** The height of a port (its row's, on an open card), and of the point a net arrives at. */
function portY(p: Port, at: Heights): number {
  const u = at.units.get(p.unit.id)!;
  if (p.row) {
    const c = at.cards.get(p.row.card)!;
    const row = c.rows.find((r) => r.id === p.row!.id);
    if (row) return c.y + row.y + (OPEN.ROW_H * row.vis) / 2;
    return c.y + S.H / 2;
  }
  if (p.branch && !p.unit.tick) return u.y + (u.h * (p.branch === 'a' ? 1 : 3)) / 4;
  return u.cy;
}

/** For each way that passes columns: along its own row if nothing stands there, else its target's, else a row's channel. */
function chooseLevels(nets: readonly Net[], units: readonly Unit[], at: Heights, slots: number[], aside: number[]): void {
  const taken: { y: number; a: number; b: number; net: Net }[] = [];
  const clear = (y: number, a: number, b: number, net: Net) =>
    !units.some((u) => u.col >= a && u.col <= b && y > at.units.get(u.id)!.y - 5 && y < at.units.get(u.id)!.y + at.units.get(u.id)!.h + 5) &&
    !taken.some((q) => q.net !== net && Math.abs(q.y - y) < 5 && q.a <= b && q.b >= a);
  const channel = slots.map(() => new Map<string, number>());
  const order = [...nets].sort((p, q) => p.sources[0]!.unit.col - q.sources[0]!.unit.col || portY(p.sources[0]!, at) - portY(q.sources[0]!, at));
  for (const net of order)
    for (const r of net.routes) {
      const a = r.src.unit.col + 1;
      const b = r.g - 1;
      if (r.hook || a > b) continue;
      const own = portY(r.src, at);
      const far = r.dst ? portY(r.dst, at) : at.lanes[net.rail!]!.rail;
      if (clear(own, a, b, net)) taken.push({ y: own, a, b, net });
      else if (clear(far, a, b, net)) {
        r.level = { k: 'far' };
        taken.push({ y: far, a, b, net });
      } else {
        const lane = Math.min(r.src.unit.lane, r.dst?.unit.lane ?? r.src.unit.lane);
        const key = r.dst ? net.key : 'outcome'; // everything bound for the lane's outcome runs together
        const slot = channel[lane]!.get(key) ?? channel[lane]!.size;
        channel[lane]!.set(key, slot);
        slots[lane] = channel[lane]!.size;
        r.level = { k: 'chan', lane, slot };
      }
    }
  // several projects meet on an outcome's line: it may not lie on one of their other ways, or all would seem to go there
  for (const net of nets)
    for (const r of net.routes) {
      if (r.dst || !nets.some((n) => n !== net && n.rail === net.rail)) continue;
      const y = at.lanes[net.rail!]!.rail;
      if (taken.some((q) => q.b >= r.g && Math.abs(q.y - y) < 5)) aside[net.rail!] = 12;
    }
}

const channelY = (l: Extract<Level, { k: 'chan' }>, at: Heights): number => at.lanes[l.lane]!.chan + l.slot * B.LINE;

/** What one net does in gutter `g`: the heights it comes in at, goes out at, and whether it turns there. */
interface Passing {
  readonly net: Net;
  readonly ins: readonly number[];
  readonly outs: readonly number[];
  readonly turns: boolean;
  readonly a: number;
  readonly b: number;
}
function passing(net: Net, g: number, nCols: number, at: Heights, offsets: ReadonlyMap<string, number>): Passing | null {
  const ins = new Set<number>();
  const outs = new Set<number>();
  const turned: number[] = [];
  const go = (i: number, o: number) => {
    ins.add(i);
    outs.add(o);
    if (Math.abs(i - o) > 0.5) turned.push(i, o);
  };
  for (const r of net.routes) {
    const a = r.src.unit.col + 1;
    const sy = portY(r.src, at);
    const ty = r.dst ? portY(r.dst, at) + (offsets.get(`${net.key}>${r.dst.key}`) ?? 0) : at.lanes[net.rail!]!.rail;
    if (r.hook) {
      if (g !== r.g) continue;
      const hy = hookY(r.src, at);
      outs.add(hy);
      outs.add(ty);
      turned.push(hy, ty);
      continue;
    }
    if (g < a || g > (r.dst ? r.g : nCols)) continue;
    if (g > r.g) go(ty, ty);
    else if (r.level.k === 'own') go(sy, g === r.g ? ty : sy);
    else if (r.level.k === 'far') go(g === a ? sy : ty, ty);
    else {
      const c = channelY(r.level, at);
      go(g === a ? sy : c, g === r.g ? ty : c);
    }
  }
  if (ins.size === 0 && outs.size === 0) return null;
  return { net, ins: [...ins], outs: [...outs], turns: turned.length > 0, a: Math.min(...turned), b: Math.max(...turned) };
}

/** How badly the tracks of one gutter tangle, laid out in this order: a point a crossing, more where two lines would run into one. */
function tangle(order: readonly Passing[], still: readonly Passing[]): number {
  let c = 0;
  const at = new Map(order.map((k, i) => [k, i]));
  order.forEach((v, k) => {
    for (const u of [...order, ...still]) {
      if (u === v) continue;
      const j = at.get(u);
      const over = (q: number) => (q > v.a - 4 && q < v.b + 4 ? (q > v.a + 4 && q < v.b - 4 ? 1 : 4) : 0);
      const comes = j === undefined || k < j;
      if (comes) for (const q of u.ins) c += over(q);
      if (j === undefined || k > j) for (const q of u.outs) if (!comes || !u.ins.includes(q)) c += over(q);
      if (j !== undefined && j > k) for (const q of u.ins) for (const w of v.outs) if (Math.abs(q - w) < 4) c += 5;
    }
  });
  return c;
}
const permutations = <T,>(xs: readonly T[]): T[][] => (xs.length < 2 ? [[...xs]] : xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((r) => [x, ...r])));
/** The best order of `xs`: every one tried for a few (`all`), moving one at a time for more. */
function bestOrder<T>(xs: readonly T[], cost: (order: readonly T[]) => number, all = 4): { order: T[]; cost: number } {
  let best = { order: [...xs], cost: cost(xs) };
  if (best.cost === 0 || xs.length < 2) return best;
  if (xs.length <= all) {
    for (const order of permutations(xs)) {
      const c = cost(order);
      if (c < best.cost) best = { order, cost: c };
    }
    return best;
  }
  for (let round = 0, moved = true; moved && round < 4; round++) {
    moved = false;
    for (const x of xs)
      for (let to = 0; to < xs.length; to++) {
        const rest = best.order.filter((y) => y !== x);
        const order = [...rest.slice(0, to), x, ...rest.slice(to)];
        const c = cost(order);
        if (c < best.cost) {
          best = { order, cost: c };
          moved = true;
        }
      }
  }
  return best;
}

/** Where a hook leaves the left of what starts first: below where lines arrive, so neither runs into the other. */
const hookY = (p: Port, at: Heights): number => portY(p, at) + (p.unit.tick ? 8 : 28);

/** How far apart `n` lines arrive at one port: closer together the more there are, never past its middle part. */
const portGap = (p: Port, n: number): number => {
  const [gap, most] = p.unit.dec ? [0, 0] : p.unit.tick ? [5, 10] : p.row ? [6, 18] : [12, 44];
  return Math.min(gap, most / Math.max(1, n - 1));
};

function orderTracks(nets: readonly Net[], nCols: number, at: Heights): { tracks: Net[][]; offsets: Map<string, number> } {
  const offsets = new Map<string, number>();
  const arriving = new Map<string, { port: Port; nets: Net[] }>();
  for (const net of nets)
    for (const r of net.routes) {
      if (!r.dst) continue;
      const q = arriving.get(r.dst.key) ?? arriving.set(r.dst.key, { port: r.dst, nets: [] }).get(r.dst.key)!;
      if (!q.nets.includes(net)) q.nets.push(net);
    }
  const spread = (port: Port, order: readonly Net[]) => order.forEach((n, i) => offsets.set(`${n.key}>${port.key}`, (i - (order.length - 1) / 2) * portGap(port, order.length)));
  for (const q of arriving.values()) spread(q.port, q.nets);

  const tracks: Net[][] = [];
  for (let g = 0; g <= nCols; g++) {
    const here = new Map<Net, Passing>();
    for (const n of nets) {
      const k = passing(n, g, nCols, at, offsets);
      if (k) here.set(n, k);
    }
    /** The best order now, `moved` having changed where they arrive; the others are as they were. */
    const settle = (moved: readonly Net[] = []) => {
      for (const n of moved) here.set(n, passing(n, g, nCols, at, offsets)!);
      const all = [...here.values()];
      const still = all.filter((k) => !k.turns);
      return bestOrder(all.filter((k) => k.turns), (o) => tangle(o, still));
    };
    let best = settle();
    // several lines into one card: the order they arrive in, the one that tangles least
    for (const q of arriving.values()) {
      if (q.port.unit.col !== g || q.nets.length < 2 || best.cost === 0) continue;
      const found = bestOrder(q.nets, (o) => {
        spread(q.port, o);
        return settle(q.nets).cost;
      });
      spread(q.port, found.order);
      best = settle(q.nets);
    }
    tracks.push(best.order.map((k) => k.net));
  }
  return { tracks, offsets };
}

// --- placing it -----------------------------------------------------------------------------------

const r1 = (v: number): number => Math.round(v * 10) / 10;

/**
 * A line through square corners, each rounded, with a small gap in a level stretch wherever another
 * line runs down through it (`gaps`: x's per stretch), so a crossing reads as one line over another.
 */
export function squareLine(points: readonly Point[], gaps: (y: number, x0: number, x1: number) => readonly number[] = () => []): string {
  const p = points.filter((q, i) => i === 0 || Math.abs(q.x - points[i - 1]!.x) > 0.5 || Math.abs(q.y - points[i - 1]!.y) > 0.5);
  if (p.length < 2) return p.length ? `M ${r1(p[0]!.x)} ${r1(p[0]!.y)}` : '';
  let d = `M ${r1(p[0]!.x)} ${r1(p[0]!.y)}`;
  let from = p[0]!;
  for (let i = 1; i < p.length; i++) {
    const a = p[i - 1]!;
    const q = p[i]!;
    const next = p[i + 1];
    const la = Math.hypot(q.x - a.x, q.y - a.y);
    const lb = next ? Math.hypot(next.x - q.x, next.y - q.y) : 0;
    const k = next ? Math.min(B.R, la / 2, lb / 2) : 0;
    const to = next ? { x: q.x + ((a.x - q.x) / la) * k, y: q.y + ((a.y - q.y) / la) * k } : q;
    if (Math.abs(a.y - q.y) < 0.5) {
      const dir = q.x > a.x ? 1 : -1;
      const lo = Math.min(from.x, to.x) + 6;
      const hi = Math.max(from.x, to.x) - 6;
      const xs = [...gaps(q.y, Math.min(a.x, q.x), Math.max(a.x, q.x))].filter((v) => v > lo && v < hi).sort((m, n) => (m - n) * dir);
      for (let j = 0; j < xs.length; j++) {
        const start = xs[j]!;
        while (j + 1 < xs.length && Math.abs(xs[j + 1]! - xs[j]!) < 18) j++; // several side by side: one gap, no crumbs between
        d += ` L ${r1(start - 4 * dir)} ${r1(q.y)} M ${r1(xs[j]! + 4 * dir)} ${r1(q.y)}`;
      }
    }
    d += ` L ${r1(to.x)} ${r1(to.y)}`;
    if (next) {
      const out = { x: q.x + ((next.x - q.x) / lb) * k, y: q.y + ((next.y - q.y) / lb) * k };
      d += ` Q ${r1(q.x)} ${r1(q.y)} ${r1(out.x)} ${r1(out.y)}`;
      from = out;
    }
  }
  return d;
}

/**
 * The board at one moment.
 * @param t how open each card and task group is, 0–1; only geometry depends on it
 * @param gates how many phases each milestone stands after
 */
export function placeBoard(planned: BoardPlan, t: ReadonlyMap<string, number> | undefined, gates: ReadonlySet<number> = new Set()): Board {
  const { flow, open, plan } = planned;
  const { fold, minW = 0 } = planned.options;
  const { nCols, first, tracks, unitOf } = plan;
  const at = heights(flow, open, plan, fold, t);

  // --- across: columns, and gutters as wide as the tracks in them need ---
  const small = (g: number) => g < first; // a gutter in front of a folded phase
  const lead = (g: number) => (small(g) ? 5 : 10) + (gates.has(g) ? (small(g) ? 8 : 12) : 0);
  const step = (g: number) => (small(g) ? 5 : 10);
  const tail = (g: number) => (small(g) ? 7 : 18);
  const need = plan.room.map((n, g) => (g === 0 && n === 0 ? 0 : lead(g) + Math.max(0, n - 1) * step(g) + tail(g)));
  const wide = Array.from({ length: nCols }, (_, c) => {
    const here = plan.units.filter((u) => u.col === c).map(widthOf);
    return here.length ? Math.max(...here) : c < first ? B.TICK : S.W;
  });
  if (first > 0) {
    const past = S.X0 + need.slice(0, first + 1).reduce((a, b) => a + b, 0) + wide.slice(0, first).reduce((a, b) => a + b, 0);
    need[first]! += Math.max(0, B.FOLD_W - past);
  }
  const natural = S.X0 + need.reduce((a, b) => a + b, 0) + wide.reduce((a, b) => a + b, 0) + RIGHT;
  const from = Math.max(1, first + (first > 0 ? 1 : 0));
  const spread = Math.min(B.SPREAD, Math.max(0, minW - natural) / Math.max(1, nCols + 1 - from));
  const extra = (g: number) => (g >= from ? spread : 0);
  const colX: number[] = [];
  const trackX: Map<Net, number>[] = [];
  let x: number = S.X0;
  for (let g = 0; g <= nCols; g++) {
    const n = tracks[g]!.length;
    let at0 = lead(g) + extra(g) / 2;
    let by: number = step(g);
    if (n > plan.room[g]!) {
      // more lines than it was made for: closer together, in all of its width (and only wider past what can be told apart)
      const from = gates.has(g) ? lead(g) : small(g) ? 3 : 6;
      const over = from + (small(g) ? 5 : 12);
      by = Math.min(by, (need[g]! + extra(g) - over) / Math.max(1, n - 1));
      if (by < 3.5) {
        by = 3.5;
        need[g] = Math.max(need[g]!, over + (n - 1) * by - extra(g));
      }
      at0 = from + (need[g]! + extra(g) - over - (n - 1) * by) / 2;
    }
    trackX.push(new Map(tracks[g]!.map((net, i) => [net, x + at0 + i * by])));
    x += need[g]! + extra(g);
    if (g < nCols) {
      colX.push(x);
      x += wide[g]!;
    }
  }
  const capX = Math.max(x, minW - RIGHT);
  const columns = colX.map((cx, c) => ({ x: cx, w: wide[c]! }));
  const rightOf = (g: number) => (g === 0 ? S.X0 : colX[g - 1]! + wide[g - 1]!);
  const gateX = (after: number) => {
    const g = Math.min(after, nCols);
    return rightOf(g) + (small(g) ? 5 : 8) + extra(g) / 4;
  };

  // --- the cards ---
  const cards: BoardCard[] = flow.cards.map((c) => {
    const u = unitOf.get(c.id)!;
    const cell = cellOf(u);
    const i = u.ids.indexOf(c.id);
    const q = at.cards.get(c.id)!;
    const tray = u.ids.length > 1;
    return { ...c, col: u.col, row: u.row, x: colX[u.col]! + (tray ? cell.pad + (i % u.n) * (cell.w + cell.gap) : 0), y: q.y, cy: q.y + cell.h / 2, w: cell.w, h: q.h, rows: q.rows, tick: u.tick, tray: tray ? u.id : null };
  });
  const byId = new Map(cards.map((c) => [c.id, c]));
  const decisions: BoardDecision[] = flow.decisions.map((d) => {
    const u = unitOf.get(d.id)!;
    const q = at.units.get(d.id)!;
    return { ...d, col: u.col, row: u.row, x: colX[u.col]!, y: q.y, cy: q.cy, w: widthOf(u), h: q.h, tick: u.tick };
  });
  const decisionById = new Map(decisions.map((d) => [d.id, d]));
  const trays: BoardTray[] = plan.units.filter((u) => u.ids.length > 1).map((u) => ({ key: u.id, ids: u.ids, tick: u.tick, x: colX[u.col]!, y: at.units.get(u.id)!.y, w: widthOf(u), h: at.units.get(u.id)!.h }));

  // --- the lines ---
  const outX = (p: Port) => {
    if (p.row) return byId.get(p.row.card)!.x + S.W;
    if (p.branch && !p.unit.tick) return colX[p.unit.col]! + (S.W * 3) / 4;
    return colX[p.unit.col]! + widthOf(p.unit);
  };
  const inX = (p: Port) => (p.row ? byId.get(p.row.card)!.x : colX[p.unit.col]!);
  const railEnd = (lane: number, dx: number) => capX + dx + (fold?.thin.has(flow.lanes[lane]!.id) ? S.CAPW / 2 - B.TICK / 2 - 4 : CAP_INSET);
  /** A way's corners, and the x its line stops at (7 short of a card, for the arrowhead). */
  const cornersOf = (net: Net, r: Route, dx = 0): Point[] => {
    const sy = portY(r.src, at);
    const ty = r.dst ? portY(r.dst, at) + (plan.offsets.get(`${net.key}>${r.dst.key}`) ?? 0) : at.lanes[net.rail!]!.rail;
    const quiet = r.dst ? r.dst.unit.tick : (fold?.thin.has(flow.lanes[net.rail!]!.id) ?? false);
    const end = (r.dst ? inX(r.dst) : railEnd(net.rail!, dx)) - (quiet ? 0 : 7);
    if (r.hook) {
      const k = trackX[r.g]!.get(net)!;
      const hy = hookY(r.src, at);
      return [{ x: inX(r.src), y: hy }, { x: k, y: hy }, { x: k, y: ty }, { x: end, y: ty }];
    }
    const sx = outX(r.src);
    const a = trackX[r.src.unit.col + 1]!.get(net);
    const b = trackX[r.g]!.get(net);
    if (r.level.k === 'own') return b === undefined || Math.abs(sy - ty) < 0.5 ? [{ x: sx, y: sy }, { x: end, y: ty }] : [{ x: sx, y: sy }, { x: b, y: sy }, { x: b, y: ty }, { x: end, y: ty }];
    if (r.level.k === 'far') return a === undefined ? [{ x: sx, y: sy }, { x: end, y: ty }] : [{ x: sx, y: sy }, { x: a, y: sy }, { x: a, y: ty }, { x: end, y: ty }];
    const c = channelY(r.level, at);
    return [{ x: sx, y: sy }, { x: a ?? sx, y: sy }, { x: a ?? sx, y: c }, { x: b ?? end, y: c }, { x: b ?? end, y: ty }, { x: end, y: ty }];
  };
  /** Every stretch that runs down a gutter, so the level ones can make way for it. */
  const falls: { net: Net; x: number; a: number; b: number }[] = [];
  for (const net of plan.nets)
    for (const r of net.routes) {
      const p = cornersOf(net, r);
      for (let i = 1; i < p.length; i++) if (Math.abs(p[i]!.x - p[i - 1]!.x) < 0.5 && Math.abs(p[i]!.y - p[i - 1]!.y) > 1) falls.push({ net, x: p[i]!.x, a: Math.min(p[i]!.y, p[i - 1]!.y), b: Math.max(p[i]!.y, p[i - 1]!.y) });
    }
  const gapsFor = (net: Net) => (y: number, x0: number, x1: number) => [...new Set(falls.filter((f) => f.net !== net && f.x > x0 && f.x < x1 && y > f.a + 1 && y < f.b - 1).map((f) => f.x))];

  const drawn = new Map<string, { d: string; head: string }>();
  for (const net of plan.nets)
    for (const r of net.routes) {
      if (!r.wire || !r.dst) continue;
      const p = cornersOf(net, r);
      const end = p[p.length - 1]!;
      drawn.set(r.wire.key, { d: squareLine(p, gapsFor(net)), head: r.dst.unit.tick ? '' : headAt(end.x + 7, end.y) });
    }
  // against the phases: round the left of both cards, as such a link always was
  for (const w of plan.loose) {
    const sx = inX(w.from);
    const tx = inX(w.to);
    const bx = Math.min(sx, tx) - 34;
    const [sy, ty] = [portY(w.from, at), portY(w.to, at)];
    drawn.set(w.key, { d: `M ${r1(sx)} ${r1(sy)} C ${r1(bx)} ${r1(sy)}, ${r1(bx)} ${r1(ty)}, ${r1(tx - 8)} ${r1(ty)}`, head: headAt(tx, ty) });
  }
  const lines: BoardLine[] = open.itemLinks.flatMap((item): BoardLine[] => {
    if (isInternal(item) || !item.project) return [];
    const base = { key: item.key, link: item.project, item, n: item.edges.length };
    const own = drawn.get(item.key);
    if (own) return [{ ...base, ...own, implied: false }];
    const a = byId.get(item.fromProject);
    const b = byId.get(item.toProject);
    if (!a || !b) return [];
    const k = curve(a.x + a.w, a.cy, b.x, b.cy);
    return [{ ...base, d: k.d, head: k.head, implied: true }];
  });

  const box = (id: string): Box | undefined => {
    const c = byId.get(id);
    return c && { x: c.x, y: c.y, w: c.w, h: c.tick ? c.h : S.H };
  };
  const diamond = (id: string): Box | undefined => {
    const d = decisionById.get(id);
    return d && { x: d.x, y: d.y, w: d.w, h: d.h };
  };
  // (what points back to a decision loops round underneath; so does an origin that comes after it)
  const decLines: DecisionLine[] = decisionLines(flow.decisions.map((d) => d.model), box, diamond).map((l) => {
    const own = drawn.get(l.key);
    return own ? { ...l, ...own } : l;
  });

  // --- the lanes' names, clear of the lines that run through them ---
  const lanes: BoardLane[] = flow.lanes.map((l) => {
    const q = at.lanes[l.index]!;
    const thin = fold?.thin.has(l.id) ?? false;
    const w = (l.outcome?.name.length ?? 24) * 7.2 + 24;
    const nameX = colX.slice(Math.min(first, nCols - 1)).find((cx) => !falls.some((f) => f.x > cx - 6 && f.x < cx + w && f.a < q.top + B.LABEL && f.b > q.top)) ?? colX[Math.min(first, nCols - 1)]!;
    return { ...l, members: l.members.map((c) => byId.get(c.id)!), top: q.top, h: q.h, rows: Math.max(1, ...plan.units.filter((u) => u.lane === l.index).map((u) => u.row + 1)), thin, nameX };
  });

  // --- outcomes and the vision ---
  const thX = capX + S.CAPW + 18;
  const caps: BoardCap[] = flow.caps.map((c) => {
    const l = lanes.find((q) => q.id === c.outcome.id)!;
    const rail = at.lanes[l.index]!.rail;
    return { ...c, x: capX, y: rail - S.H / 2, cy: rail, thin: l.thin };
  });
  const decor = (dx: number): FlowDecor[] => {
    const out: FlowDecor[] = [];
    for (const cap of caps) {
      const lane = lanes.find((q) => q.id === cap.outcome.id)!;
      const marked = new Set<string>();
      for (const net of plan.nets) {
        if (net.rail !== lane.index) continue;
        for (const r of net.routes) {
          if (r.dst) continue;
          const p = cornersOf(net, r, dx);
          const end = p[p.length - 1]!;
          // under the pinned outcomes there is no line to show
          if (Math.max(outX(r.src), ...p.slice(0, -1).map((q) => q.x)) > capX + dx - (dx < 0 ? PIN_CLEAR : 0)) continue;
          const chev: string[] = [];
          for (let c = Math.max(first, r.src.unit.col + 1); c < nCols; c++) {
            const cx = colX[c]! + wide[c]! / 2;
            const y = p.find((q, i) => i > 0 && Math.abs(q.y - p[i - 1]!.y) < 0.5 && cx > p[i - 1]!.x + 10 && cx < q.x - (i === p.length - 1 ? 24 : 10))?.y;
            if (y === undefined || marked.has(`${c}:${r1(y)}`)) continue;
            marked.add(`${c}:${r1(y)}`);
            chev.push(chevronAt(cx, y));
          }
          const d = squareLine(p, gapsFor(net));
          const corner = p.length > 2 && net.routes.length > 1 && r.level.k === 'own' ? p.slice(1) : null;
          const rest = corner ? squareLine([{ x: corner[0]!.x, y: corner[0]!.y + Math.sign(corner[1]!.y - corner[0]!.y) * Math.min(B.R, Math.abs(corner[1]!.y - corner[0]!.y)) }, ...corner.slice(1)], gapsFor(net)) : undefined;
          r.src.unit.ids.forEach((id, i) => out.push({ key: `lane-${cap.outcome.id}-${id}`, d, ...(rest ? { rest } : {}), ...(cap.thin ? {} : { head: headAt(end.x + 7, end.y) }), chev: i === 0 ? chev.join(' ') : '', capId: cap.outcome.id, from: id }));
        }
      }
      const from = capX + dx + (cap.thin ? S.CAPW / 2 + B.TICK / 2 + 4 : S.CAPW - CAP_INSET);
      out.push({ key: `cap-${cap.outcome.id}`, d: `M ${r1(from)} ${cap.cy} L ${r1(thX + dx - 7)} ${cap.cy}`, head: headAt(r1(thX + dx), cap.cy), capId: cap.outcome.id });
    }
    return out;
  };
  const outcomeLanes = lanes.filter((l) => l.outcome);
  const thTop = outcomeLanes.length ? outcomeLanes[0]!.top + (outcomeLanes[0]!.thin ? 4 : B.LABEL) : S.TOP + B.LABEL;
  const foot = outcomeLanes[outcomeLanes.length - 1];
  const thBottom = foot ? foot.top + Math.min(foot.h, B.LABEL + S.H) : thTop + 200;
  return {
    cards, byId, lanes, caps, decisions, decisionById, trays, lines, decisionLines: decLines, columns, first, gateX, decor,
    capX, thX, thTop,
    thH: Math.max(thBottom - thTop, 120),
    boardW: thX + S.THW + 14,
    boardH: Math.max(at.bottom + 12, 320),
  };
}

// --- remembered per roadmap, on this device ------------------------------------------------------

const unfoldedKey = (roadmapId: string): string => `prisms.roadmap.unfolded.${roadmapId}`;
export function readFolded(roadmapId: string): boolean {
  try {
    return localStorage.getItem(unfoldedKey(roadmapId)) !== '1';
  } catch {
    return true;
  }
}
export function writeFolded(roadmapId: string, folded: boolean): void {
  try {
    if (folded) localStorage.removeItem(unfoldedKey(roadmapId));
    else localStorage.setItem(unfoldedKey(roadmapId), '1');
  } catch {
    /* best-effort */
  }
}
