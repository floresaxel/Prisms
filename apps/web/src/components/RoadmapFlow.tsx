/**
 * Plan › Roadmap › Flow: build and edit everything that has to happen — and in
 * what order — for the roadmap's outcomes, and so its vision, to come true.
 *
 * Two layouts over the same roadmap (see roadmap-flow.ts), switched in place:
 *
 *   Structured  one row per outcome, one column per phase, with what is finished folded
 *               away until it is asked for (roadmap-board.ts). Drag a card up or
 *               down to change its outcome, or drag its dot onto an outcome; drag
 *               a card's dot onto another card to say which comes first.
 *               Columns follow from the links. A card
 *               opens in place into its task groups and tasks (roadmap-open.ts),
 *               pushing what is under it down; its links then leave from the
 *               row they belong to. Pointing at anything lights its whole chain.
 *   Free flow   move anything. A group IS an outcome: drop a card into one to
 *               deliver it. Double-click to add, click a dot to add the next
 *               project, drag a dot to link (onto a group's name to deliver that
 *               outcome, or onto empty space for a new project), drag a box to
 *               select several. "Tidy up" lines it all up again.
 *
 * Dragging a dot never opens the details sheet; dragging anything near the canvas's
 * edge pans the board that way.
 *
 * Free flow's links are smooth S-curves, Structured's run square between the columns, never
 * behind a card. Switching between them glides: each card eases from where it was to where the
 * other layout puts it (340ms, ease-out cubic), its links redrawn from it every frame. Folding
 * and unfolding glide the same way.
 *
 * It lays out the whole roadmap screen as a canvas (mockup A): the board runs
 * edge to edge, and small islands float over it — which roadmap and how far
 * along (the `switcher` and the ⋯ `menu`, top left), whether it reaches its
 * vision (outcome rings, counts, warnings, the display menu, top right), how you
 * look at it and what you add (the dock: views, layout, + Project / Outcome /
 * Milestone, the link tool), and where you are (zoom and the minimap, bottom
 * right). Milestones stand on the board as gates after the phase their projects
 * end on. Keys: P, O, M add; L links; F fits; 0, + and − zoom.
 *
 * The details sheet slides in over the right edge for whatever is selected: a
 * project (what it delivers, done-when, size, its links), an outcome, a link, a
 * milestone, several projects, or the roadmap itself; with nothing selected it
 * is shut, and the board pans so a picked card stays clear of it. The read-only
 * views (Order, Mind map) render through `renderView` and pick into the same sheet.
 *
 * Presentational: everything it writes goes through `actions`, so it renders in
 * tests without a sync runtime (Roadmap.tsx wires the real commands).
 */
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from 'react';
import { flushSync } from 'react-dom';

import {
  decisionLosers,
  decisionPathIds,
  isImplicitDefaultRoadmap,
  isPersonalVision,
  newDecision,
  otherBranch,
  readRoadmapDecisions,
  readRoadmapMilestones,
  withoutDecisionRef,
  withRoadmapDecisions,
  withRoadmapMilestones,
  type DecisionBranch,
  type Edge,
  type Node,
  type RoadmapDecision,
  type MilestoneGrow,
  type RoadmapMilestone,
} from '@prisms/core';
import { Ic, type IconName } from '@prisms/ui';

import { prefersReducedMotion } from '../agenda-motion';
import { loggedText } from '../format';
import {
  ABSORB_SHARE,
  blankDecision,
  blankMilestone,
  blankOutcome,
  boardObstacles,
  clearNear,
  clearOf,
  coverShare,
  growBy,
  msGlass,
  slotNear,
  type GlassEdge,
  buildFlow,
  CAP_INSET,
  CAP_SHAPE,
  capFrac,
  outcomeGap,
  chevronsAlong,
  curve,
  decisionLines,
  decisionPorts,
  diamondPath,
  F,
  closeRoom,
  doorPush,
  freeLayout,
  inBox,
  O,
  OUT_IN,
  OUT_OUT,
  OUT_SHAPE,
  outcomeSdf,
  linkKey,
  NONE_LANE,
  PROJECT_SIZES,
  reaches,
  readFlowLayout,
  readFlowZoom,
  readOutcomes,
  S,
  snap,
  spotIn,
  withCritical,
  withExtras,
  withOutcomes,
  writeFlowLayout,
  writeFlowZoom,
  type Box,
  type DecisionLine,
  type DoorState,
  type FlowCard,
  type FlowDecor,
  type FlowLayout,
  type FlowModel,
  type FlowCap,
  type FlowOutcome,
  type FreeLayout,
  type OutcomeDriver,
  type Point,
  type ProjectSize,
} from '../roadmap-flow';
import { B, foldOf, impliedLinks, PIN_CLEAR, placeBoard, planBoard, readFolded, writeFolded, type BoardCard, type BoardDecision } from '../roadmap-board';
import { itemDone, projectFinder, readRoadmapView, writeRoadmapView, type LinkKind, type RoadmapDecisionModel, type RoadmapLink, type RoadmapMilestoneModel, type RoadmapModel, type RoadmapView } from '../roadmap-model';
import { buildOpen, litIds, OPEN, openableIds, traceFrom, traceReadout, weightOf, type FlowRow } from '../roadmap-open';

import { ORing } from './OutcomeRing';
import { Pinned, useViewRight } from './pinRight';
import { glassRef, glassShapeRef } from './glass';
import { GlassToast } from './GlassToast';
import { pentagonPath } from './ProjectDot';
import { RoadmapMinimap } from './RoadmapMinimap';
import { SearchPick, type SearchPickOption } from './SearchPick';
import { skipMotion } from './pageSwap';
import { useTabSwap } from './tabSwap';
import { useOpenness } from './useOpenness';
import { useOpenSet } from './useOpenSet';
import { VisionMark } from './VisionMark';
import { clampZoom, edgePan, useZoomPan } from './zoomPan';
import { ZoomStage } from './ZoomStage';
import { tr } from '../terms';
import { Select } from './Select';

export type OtherView = Exclude<RoadmapView, 'flow'>;
/** The dock's view switch: the builder first, then the read-only views. (Outline and
    List moved to Plan › Projects, where they show every project.) */
const VIEW_TABS: readonly { value: RoadmapView; label: string; icon: 'flow' | 'order' | 'mindmap' }[] = [
  { value: 'flow', label: 'Flow', icon: 'flow' },
  { value: 'order', label: 'Order', icon: 'order' },
  { value: 'map', label: 'Mind map', icon: 'mindmap' },
];
/** The canvas's insets: what the islands cover along the top and the bottom, and the details sheet's width. */
const INSET = { T: 64, B: 76, SHEET: 400 } as const;
/** The band between the phase headers and the first row that milestone flags stand in; one more per stacked flag. */
const GATE_BAND = 34;
const GATE_STACK = 24;
const NOTHING: ReadonlySet<string> = new Set();
/** Structured <-> Free flow: how long the cards glide, as the canvas mockup has it. */
const GLIDE_MS = 340;
/** How long a drop glides to its spot, and a project taken in melts up through its group (theme.css px-rf-*--settle, px-rf-fcard--absorb). */
const SETTLE_MS = 720;
/** The outcome pentagons' glass, bent along their own outline (roadmap-flow outcomeSdf). */
const outGlassRef = glassShapeRef(outcomeSdf);
/**
 * What `read` makes of an attribute bag, kept for as long as the bag is: the glass asks for
 * every milestone's several times per frame of a drag. Safe because a bag is never changed
 * in place (every write makes a new one); the answers are read-only for the same reason.
 */
const memoRead = <T extends object>(read: (attributes: unknown) => T) => {
  const known = new WeakMap<object, T>();
  return (bag: object): T => {
    let v = known.get(bag);
    if (v === undefined) known.set(bag, (v = read(bag)));
    return v;
  };
};
const outcomesOf = memoRead<readonly FlowOutcome[]>(readOutcomes);
const milestonesOf = memoRead<readonly RoadmapMilestone[]>(readRoadmapMilestones);
const decisionsOf = memoRead<readonly RoadmapDecision[]>(readRoadmapDecisions);
type Pop = 'switch' | 'menu' | 'gaps' | 'display';

export interface SavedSpot {
  /** The diagram_layouts row id (for an in-place update). */
  readonly id: string;
  readonly x: number;
  readonly y: number;
}

export interface FlowActions {
  createProject(input: { title: string; attributes?: Record<string, unknown> }): Promise<string>;
  rename(id: string, title: string): Promise<void>;
  setAttributes(id: string, attributes: Record<string, unknown>): Promise<void>;
  createLink(from: string, to: string, kind: LinkKind): Promise<void>;
  deleteLink(edgeId: string): Promise<void>;
  setPosition(projectId: string, spot: Point, existingId?: string): Promise<void>;
  deleteProject(id: string): Promise<void>;
  /** Decide decision `decisionId`: go with `branch` and archive `losing`, the projects only the other path reaches. */
  decide(decisionId: string, branch: DecisionBranch, losing: readonly string[]): Promise<void>;
  /** Reopen it: both paths open again, and what deciding archived comes back. */
  reopenDecision(decisionId: string): Promise<void>;
  newId(): string;
  confirm(message: string): boolean;
}

/** What a click on a project does while a decision's details pick: lead into it, start path A or B, or point back to it. */
type DecRole = 'from' | DecisionBranch | 'back';
const branchName = (d: { a: { label: string }; b: { label: string } }, b: DecisionBranch) => d[b].label || `Path ${b.toUpperCase()}`;

/** `none`: nothing is selected and the details sheet is shut; `roadmap`: the roadmap's own details are open. */
type Sel =
  | { kind: 'none' }
  | { kind: 'roadmap' }
  | { kind: 'project'; id: string }
  | { kind: 'outcome'; id: string }
  | { kind: 'milestone'; id: string }
  | { kind: 'decision'; id: string }
  | { kind: 'link'; key: string }
  /** A project being made (`ProjectDraft`): its sheet asks for the title that creates it. */
  | { kind: 'newproject' };
/** A project not made yet: where it will go, and the title typed so far. */
type ProjectDraft = {
  opts: { outcomeId?: string | null; after?: string; before?: string; at?: Point; then?: (id: string) => Promise<void> };
  title: string;
};
type Editing = { id: string; kind: 'project' | 'outcome'; draft: string };
type Drag =
  | { kind: 'scard'; id: string; start: Point; off: Point; moved: boolean; shift: boolean; x?: number; y?: number; lane?: string | null }
  /** A dot being dragged out of card `id`: `over` the card it would link to, `outcome` the outcome it would deliver, or `dec` the decision it would join. */
  | { kind: 'slink' | 'flink'; id: string; side: 'l' | 'r'; start: Point; moved: boolean; x: number; y: number; over: string | null; outcome: string | null; dec: string | null }
  /** Path `branch` of decision `id` being dragged out of its diamond, `over` the project it would start. */
  | { kind: 'dlink'; id: string; branch: DecisionBranch; start: Point; moved: boolean; x: number; y: number; over: string | null }
  /** A decision's diamond being moved (Free flow), `over` the milestone whose glass it would join. */
  | { kind: 'fdec'; id: string; start: Point; dx: number; dy: number; moved: boolean; over: string | null }
  | { kind: 'fcards'; ids: string[]; start: Point; dx: number; dy: number; moved: boolean; clickId: string; over: string | null }
  /** A milestone being moved with its projects (`ids`) and decisions (`decs`). */
  | { kind: 'fms'; mid: string; ids: string[]; decs: string[]; start: Point; dx: number; dy: number; moved: boolean }
  /** A milestone's glass being stretched by edge `edge`, from stretch `base`. */
  | { kind: 'fmsz'; mid: string; edge: GlassEdge; base: MilestoneGrow | null; start: Point; dx: number; dy: number; moved: boolean }
  | { kind: 'fout'; id: string; start: Point; dx: number; dy: number; moved: boolean }
  | { kind: 'marquee'; x0: number; y0: number; x1: number; y1: number; base: string[]; start: Point; moved: boolean };
/** Free flow: the drags that carry something across the board (or stretch a glass over it), as opposed to drawing a line or a box. */
const isCarry = (d: Drag): d is Extract<Drag, { kind: 'fcards' | 'fdec' | 'fout' | 'fms' | 'fmsz' }> =>
  d.kind === 'fcards' || d.kind === 'fdec' || d.kind === 'fout' || d.kind === 'fms' || d.kind === 'fmsz';

const DOOR = '100,18 179.9,76 149.4,170 50.6,170 20.1,76';
/** The grips round a milestone's glass, sides first so the corners sit over them. */
const GLASS_EDGES: readonly GlassEdge[] = ['l', 'r', 't', 'b', 'tl', 'tr', 'bl', 'br'];
/** What an outcome on the board traces as, under the pointer (`data-trace`): never a node id. */
const OUTCOME_TRACE = 'outcome:';
const plural = (n: number, w: string) => tr(`${n} ${w}${n === 1 ? '' : 's'}`);
/** An outcome cap's second line: what delivers it, and how far along that is. */
function capMeta(c: Pick<FlowCap, 'count' | 'done' | 'driver'>): string {
  const projects = c.count ? `${c.done} of ${c.count} done` : '';
  if (!c.driver) return projects || 'Nothing delivers this';
  const head = c.driver.achieved ? `${c.driver.title} achieved` : `Waits on ${c.driver.title}`;
  return projects ? `${head} · ${projects}` : head;
}
const kindLabel = (k: LinkKind, side: 'after' | 'unlocks') => (k === 'SS' ? 'start together' : side === 'after' ? 'finish → start' : 'then starts');

/** Where `pentagonPath` (circumradius 1, centred) lands in the door's viewBox: over
    `DOOR` plus half its old 20-unit line, so the pentagon keeps its drawn size. */
const DOOR_FILL_AT = 'translate(100 102) scale(96.4)';

/**
 * A project's pentagon. Like the ones beside project names (`ProjectDot`), its
 * outline thickens with the project's completion, from a thin line at 0 % to solid
 * at 100 %; the state sets the colour. A waiting project with nothing done keeps
 * the dashed outline, and "done" is solid with its tick.
 */
function Door({ state, pct, size = 11 }: { state: DoorState; pct: number; size?: number }) {
  const filled = state === 'done' ? 100 : pct;
  return (
    <svg className={`px-rf-door px-rf-door--${state}`} width={size} height={size} viewBox="6 0 188 188" aria-hidden="true" data-completion={filled}>
      {state === 'wait' && filled <= 0 ? (
        <polygon points={DOOR} />
      ) : (
        <path className="px-rf-band" d={pentagonPath(filled)} transform={DOOR_FILL_AT} fillRule="evenodd" />
      )}
      <path className="px-rf-tick" d="M64 106 L90 132 L138 82" />
    </svg>
  );
}
function Warn({ size = 12 }: { size?: number }) {
  return (
    <svg className="px-rf-warn" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 3l10 18H2z" />
      <path d="M12 10v5" />
    </svg>
  );
}
/** Points right when closed (`t` 0) and down when open (1), turning with it. */
function Chevron({ t }: { t: number }) {
  return (
    <svg className="px-rf-chev" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" style={{ transform: `rotate(${90 * t}deg)` }}>
      <path d="M3.5 1.5 L7 5 L3.5 8.5" />
    </svg>
  );
}
/**
 * A link on the Structured board, fading in when it first appears (a bundle that
 * has just split). Once, from here: a CSS animation would run again every time the
 * links are re-stacked to bring the lit ones to the front.
 */
function Route({ id, kind, crit, implied, children }: { id: string; kind: LinkKind; crit?: boolean; implied?: boolean; children: ReactNode }) {
  const ref = useRef<SVGGElement | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && typeof el.animate === 'function' && !prefersReducedMotion()) el.animate({ opacity: [0, 1] }, OPEN.FADE_MS);
  }, []);
  return (
    <g ref={ref} className="px-rf-route" data-testid={`rf-link-${id}`} data-kind={kind} data-crit={crit || undefined} data-implied={implied || undefined}>
      {children}
    </g>
  );
}
/** "2 task groups and 3 tasks": what opening a project's card shows. */
function insideOf(c: FlowCard): string {
  const groups = c.project.shape.children.filter((x) => x.node.node_type !== 'task').length;
  const tasks = c.project.shape.children.length - groups;
  return [groups > 0 && plural(groups, tr('task group')), tasks > 0 && plural(tasks, 'task')].filter(Boolean).join(' and ');
}
function VisionDoor({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="6 0 188 188" aria-hidden="true" className="px-rf-mark">
      <polygon points={DOOR} className="px-rf-mark-frame" />
      <polygon points="100,97 138.4,124.9 123.7,170 76.3,170 61.6,124.9" className="px-rf-mark-door" />
    </svg>
  );
}

export function RoadmapFlow({
  model: synced,
  roadmap,
  vision,
  layouts,
  actions,
  onNavigate,
  onOpenProject,
  name,
  horizon,
  switcher,
  menu,
  titleSlot,
  footSlot,
  visionColor,
  renderView,
  logged,
  notice,
  drivers,
  loopIds,
  onOpenVision,
}: {
  model: RoadmapModel;
  roadmap: Node;
  vision?: Node;
  layouts: ReadonlyMap<string, SavedSpot>;
  actions: FlowActions;
  onNavigate: (href: string) => void;
  /** Opens a project's details card over the roadmap, in place (the screen owns the card). */
  onOpenProject: (id: string) => void;
  /** The roadmap's name as the top-left island shows it (a vision's direct projects have no name of their own). */
  name?: string;
  /** The owning vision's horizon ("12 months"), beside its name in the island. */
  horizon?: string;
  /** The island's roadmap switcher: every roadmap, grouped by vision. `close` shuts it. */
  switcher?: (close: () => void) => ReactNode;
  /** The roadmap's ⋯ menu. `close` shuts it; `details` opens the roadmap's details sheet. */
  menu?: (ctx: { close: () => void; details: () => void }) => ReactNode;
  /** The roadmap's name, editable in place, in its details sheet (the screen owns renaming). */
  titleSlot?: ReactNode;
  /** The foot of the roadmap's details sheet (Edit…, Delete roadmap). */
  footSlot?: ReactNode;
  /** The owning vision's colour: its name (for tests) and hex. */
  visionColor?: { name: string; hex: string };
  /** The other views' bodies (Outline, List, Order, Mind map). Without it, Flow is the only view. */
  renderView?: (view: OtherView, ctx: { selectedId: string | null; onPick: (id: string) => void }) => ReactNode;
  /** Minutes logged inside each project (project id → minutes), for the details column. */
  logged?: ReadonlyMap<string, number>;
  /** An island under the top-left one: where this roadmap stands (an alternate, archived), with what to do about it. */
  notice?: ReactNode;
  /** Every vision an outcome can wait on (vision-achieved: `visionDrivers`): its title and whether it is achieved. */
  drivers?: ReadonlyMap<string, OutcomeDriver>;
  /** Visions an outcome here can't wait on: this one, and those already waiting on it. */
  loopIds?: ReadonlySet<string>;
  /** Opens another vision's roadmap (the one a vision-driven outcome waits on). */
  onOpenVision?: (visionId: string) => void;
}) {
  // New outcomes and decisions are drafts, shown here only, until they are given a name or a
  // detail: one left blank is never written (see `blankOutcome` / `blankDecision`). A draft stays
  // on show after it is written, until the synced roadmap has it, so nothing flickers.
  const [oDraft, setODraft] = useState<FlowOutcome | null>(null);
  const [decDraft, setDecDraft] = useState<RoadmapDecision | null>(null);
  const outcomes = useMemo(() => {
    const base = readOutcomes(roadmap.attributes);
    return oDraft && !base.some((o) => o.id === oDraft.id) ? [...base, oDraft] : base;
  }, [roadmap.attributes, oDraft]);
  const model = useMemo((): RoadmapModel => {
    if (!decDraft || synced.decisionById.has(decDraft.id)) return synced;
    const live = (xs: readonly string[]) => xs.filter((x) => synced.byId.has(x));
    const d: RoadmapDecisionModel = {
      id: decDraft.id,
      decision: decDraft,
      question: decDraft.question,
      fromIds: live(decDraft.fromIds),
      a: { label: decDraft.a.label, ids: live(decDraft.a.ids) },
      b: { label: decDraft.b.label, ids: live(decDraft.b.ids) },
      backIds: live(decDraft.backIds),
      chosen: decDraft.chosen,
      step: 0,
    };
    return { ...synced, decisions: [...synced.decisions, d], decisionById: new Map([...synced.decisionById, [d.id, d]]) };
  }, [synced, decDraft]);
  const driverMap = useMemo(() => drivers ?? new Map<string, OutcomeDriver>(), [drivers]);
  /** Personal Projects (the Personal vision's built-in roadmap) draws no vision: no door, no arrows into it. */
  const noVision = isImplicitDefaultRoadmap(roadmap) && isPersonalVision(vision);
  const flow = useMemo(() => buildFlow(model, outcomes, 0, driverMap), [model, outcomes, driverMap]);

  // What is finished folds away in Structured (roadmap-board.ts) until it is unfolded: remembered per
  // roadmap on this device. Null when there is nothing to fold.
  const foldable = useMemo(() => foldOf(flow), [flow]);
  const [folded, setFoldedState] = useState(() => readFolded(roadmap.id));
  const fold = folded ? foldable : null;

  // Structured's cards open in place: which ones is remembered per roadmap on this device.
  const openable = useMemo(() => openableIds(model), [model]);
  const openSet = useOpenSet(`prisms.roadmap.open.${roadmap.id}`, openable);
  const allOpen = openable.every(openSet.isOpen);
  /** Parents whose "+N more" has been asked for; forgotten with the screen. */
  const [showAll, setShowAll] = useState<ReadonlySet<string>>(() => new Set());
  /** How open each one is right now, 0–1, easing toward `openSet`. */
  // (one folded into a tick shows nothing, and is open again when it unfolds)
  const openIds = useMemo((): ReadonlySet<string> => (fold ? new Set([...openSet.ids].filter((id) => !fold.ticks.has(id))) : openSet.ids), [fold, openSet.ids]);
  const openness = useOpenness(openIds);
  // What is closing keeps its rows until it has closed. The same set for every frame in between,
  // so only the geometry (sboard) is worked out per frame.
  const displayKey = [...new Set([...openIds, ...openness.keys()])].sort().join(' ');
  const displayed = useMemo(() => new Set(displayKey === '' ? [] : displayKey.split(' ')), [displayKey]);
  const openModel = useMemo(() => buildOpen(model, openIds, displayed, showAll), [model, openIds, displayed, showAll]);
  /** The board Structured draws. Free flow, the gaps and the panels read `flow`, where every card is closed. */
  // The canvas's room (its content box) and padding, measured below, so the board can fill it.
  const [room, setRoom] = useState({ w: 0, h: 0, pl: 0, pr: 0, pb: 0 });
  // Its width at 100% without the details sheet: Structured spreads to it, so the vision stands at
  // the right edge on a regular view and nothing re-lays out when the sheet opens or you zoom.
  const fullW = room.w + room.pr - Math.min(room.pr, 24);
  const shut = useMemo(() => planBoard(flow, buildOpen(model, NOTHING, NOTHING, NOTHING), NOTHING, { fold, foldable, minW: fullW }), [flow, model, fold, foldable, fullW]);
  const planned = useMemo(() => (displayed.size === 0 ? shut : planBoard(flow, openModel, openIds, { fold, foldable, minW: fullW, base: shut })), [shut, displayed, flow, openModel, openIds, fold, foldable, fullW]);
  /** How many phases each milestone stands after: a gate needs its own room between the columns. */
  const gateAfter = useMemo(() => {
    const m = new Map<string, number>();
    for (const ms of model.milestones) {
      const steps = ms.projectIds.map((id) => flow.byId.get(id)?.step).filter((s): s is number => typeof s === 'number');
      if (steps.length > 0) m.set(ms.id, Math.max(...steps));
    }
    return m;
  }, [model.milestones, flow]);
  const sboard = useMemo(() => placeBoard(planned, openness, new Set(gateAfter.values())), [planned, openness, gateAfter]);

  const [storedView, setViewState] = useState<RoadmapView>(() => readRoadmapView(true));
  const view: RoadmapView = renderView ? storedView : 'flow';
  const [layout, setLayoutState] = useState<FlowLayout>(readFlowLayout);
  // The board under the view / layout switches blurs out and back in (tabSwap.ts).
  const [stageRef, swapStage] = useTabSwap();
  const [sel, setSel] = useState<Sel>({ kind: 'none' });
  const [multi, setMulti] = useState<string[]>([]);
  const [chain, setChain] = useState(false);
  /** Structured: also draw the links a longer way round already says. */
  const [implied, setImplied] = useState(false);
  /** The link tool (L): pick the project that comes first, then the one that waits on it. */
  const [linkMode, setLinkModeState] = useState(false);
  const [linkFrom, setLinkFrom] = useState<string | null>(null);
  /**
   * A milestone being made, while its details are open (they show it from here). It is in the
   * roadmap exactly while it isn't blank (`saved`): closed with no name and no project, it is gone.
   */
  const [msDraft, setMsDraft] = useState<{ m: RoadmapMilestone; saved: boolean } | null>(null);
  /** The project being made, while its sheet is up (see `addProject`). */
  const [pDraft, setPDraft] = useState<ProjectDraft | null>(null);
  /**
   * While milestone `id`'s details are open: what a click on a project does. `in` puts it in
   * the milestone (or takes it out), `after` makes it wait on the milestone (or not). Every
   * project that can be picked glows.
   */
  const [msPick, setMsPick] = useState<{ id: string; mode: 'in' | 'after' } | null>(null);
  /**
   * While decision `id`'s details are open: what a click on a project does — lead into it,
   * start one of its paths, or point back to it (a second click takes it off again).
   */
  const [decPick, setDecPick] = useState<{ id: string; mode: DecRole } | null>(null);
  const [mmOn, setMmOn] = useState(false);
  /** The top-right island opened onto the roadmap's progress. */
  const [progOpen, setProgOpen] = useState(false);
  /** Which island's popover is open (only ever one). */
  const [pop, setPop] = useState<Pop | null>(null);
  /** Each view keeps its own zoom; Flow's Structured and Free flow layouts share one, remembered across sessions. */
  const [zooms, setZooms] = useState<Readonly<Record<string, number>>>(() => ({ flow: readFlowZoom(clampZoom) }));
  const zoomKey = view;
  const zoom = zooms[zoomKey] ?? 1;
  const [drag, setDrag] = useState<Drag | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  /** First placements have no optimistic row: hold them here until they sync back. */
  const [pending, setPending] = useState<ReadonlyMap<string, Point>>(new Map());
  /**
   * Free flow, just dropped: what glides from where it was let go to its spot on the grid
   * (theme.css px-rf-*--settle), the group that is still lifted over the rest while it does,
   * and the projects it took in, which melt up through its glass (px-rf-fcard--absorb).
   */
  const [settle, setSettle] = useState<{ gid: string | null; ids: readonly string[]; absorbed: readonly string[] } | null>(null);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** What was just let go in Free flow, and the right edge the vision door still keeps clear of for it. */
  const [landed, setLandedState] = useState<{ d: Drag; right: number } | null>(null);
  const landedHold = useRef(-Infinity);
  const setLanded = useCallback((next: { d: Drag; right: number } | null | ((l: { d: Drag; right: number } | null) => { d: Drag; right: number } | null)) => {
    if (next && typeof next !== 'function') landedHold.current = next.right;
    setLandedState(next);
  }, []);
  const settleFor = (s: { gid: string | null; ids: readonly string[]; absorbed: readonly string[] }) => {
    setSettle(s);
    if (settleTimer.current) clearTimeout(settleTimer.current);
    settleTimer.current = setTimeout(() => setSettle(null), SETTLE_MS);
  };
  useEffect(() => () => {
    if (settleTimer.current) clearTimeout(settleTimer.current);
  }, []);

  const boardRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  /** The other views' zoom box and the view scaled inside it (components/ZoomStage). */
  const otherVpRef = useRef<HTMLDivElement | null>(null);
  const otherBoardRef = useRef<HTMLDivElement | null>(null);
  /** The open popover's island wrapper (its trigger and its body): a press outside it shuts it. */
  const popRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const dragRafRef = useRef<number>(0);
  /** Where the pointer last was during a drag (client px), for panning at the edges. */
  const lastPtr = useRef<{ x: number; y: number } | null>(null);
  const editRef = useRef<Editing | null>(null);
  const lastDown = useRef<{ id: string; t: number; x: number; y: number } | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // While cards open and close on a board that has been scrolled, it stays as tall as it gets:
  // shrinking under the scroll would drag what you are looking at along with it.
  const settled = openness.size === openIds.size && [...openIds].every((id) => openness.get(id) === 1);
  const heldH = useRef(0);
  if (settled) heldH.current = 0;
  else if (heldH.current > 0 || (scrollRef.current?.scrollTop ?? 0) > 0) heldH.current = Math.max(heldH.current, sboard.boardH);
  const sBoardH = Math.max(sboard.boardH, heldH.current);

  // The canvas's room (its content box) and padding, so the board can fill it whatever the zoom.
  useEffect(() => {
    const vp = scrollRef.current;
    if (!vp || view !== 'flow') return;
    const read = () => {
      const cs = getComputedStyle(vp);
      const pl = parseFloat(cs.paddingLeft) || 0;
      const pr = parseFloat(cs.paddingRight) || 0;
      const pt = parseFloat(cs.paddingTop) || 0;
      const pb = parseFloat(cs.paddingBottom) || 0;
      const next = { w: Math.max(0, vp.clientWidth - pl - pr), h: Math.max(0, vp.clientHeight - pt - pb), pl, pr, pb };
      setRoom((p) => (p.w === next.w && p.h === next.h && p.pl === next.pl && p.pr === next.pr && p.pb === next.pb ? p : next));
    };
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(read);
    ro.observe(vp);
    return () => ro.disconnect();
  }, [view, layout]);

  // Zoom and pan (zoomPan.ts) on whichever board is showing. A plain drag pans only
  // where the board gives it no other job: Structured's empty lanes, never Free flow's
  // canvas (that drag selects); the read-only views pan from anywhere.
  // The board fills the canvas (theme.css `.px-cv .px-rf-scroll`), whatever the zoom:
  // zooming in scrolls instead of stretching anything, so the point under the pointer stays put.
  const zp = useZoomPan({
    viewport: view === 'flow' ? scrollRef : otherVpRef,
    board: view === 'flow' ? boardRef : otherBoardRef,
    zoom,
    setZoom: (z) => {
      if (zoomKey === 'flow') writeFlowZoom(z);
      setZooms((m) => (m[zoomKey] === z ? m : { ...m, [zoomKey]: z }));
    },
    canPanFrom: (t) =>
      view !== 'flow'
        ? true
        : layout === 'free'
          ? !t.closest('.px-rf-board')
          : !t.closest('button, a, .px-rf-card, .px-rf-chip, .px-rf-dec'),
  });
  // The vision (and Structured's outcomes) stand at the canvas's right edge whatever the scroll
  // and the zoom: where that edge is, read after zp has re-anchored a zoom's scroll.
  const viewRight = useViewRight(scrollRef, zoom);
  /** For the pinned column's clip path (useId's punctuation doesn't belong in a url(#…)). */
  const pinId = `rf-pin${useId().replace(/[^\w-]/g, '')}`;
  /** Structured: how far right of where placeBoard stood them the outcomes and the vision are, pinned to that edge. */
  const sPinDx = (right: number) => (Number.isFinite(right) ? right - sboard.boardW : 0);

  // A pending spot is dropped once the synced row agrees with it.
  useEffect(() => {
    if (pending.size === 0) return;
    let changed = false;
    const next = new Map(pending);
    for (const [id, p] of pending) {
      const s = layouts.get(id);
      if (!s || Math.abs(s.x - p.x) >= 1 || Math.abs(s.y - p.y) >= 1) continue;
      next.delete(id);
      changed = true;
    }
    if (changed) setPending(next);
  }, [layouts, pending]);
  useEffect(() => () => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    if (dragRafRef.current) cancelAnimationFrame(dragRafRef.current);
  }, []);
  useEffect(() => {
    if (flow.gaps.length === 0 && pop === 'gaps') setPop(null);
  }, [flow.gaps.length, pop]);
  // An island's popover shuts on a press outside it, or on Escape (focus goes back to its trigger).
  useEffect(() => {
    if (!pop) return;
    const onDown = (e: MouseEvent) => {
      if (!popRef.current?.contains(e.target as globalThis.Node)) setPop(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      const trigger = popRef.current?.querySelector<HTMLElement>('[aria-haspopup]');
      setPop(null);
      trigger?.focus();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [pop]);

  const saved = useMemo(() => {
    const m = new Map<string, Point>();
    for (const [id, s] of layouts) if (flow.byId.has(id)) m.set(id, { x: s.x, y: s.y });
    for (const [id, p] of pending) if (flow.byId.has(id)) m.set(id, p);
    return m;
  }, [layouts, pending, flow]);
  // Free flow's untouched cards sit near where Structured shows them, so its columns spread
  // with the canvas the same way; every card closed, as free flow draws them.
  const wideFlow = useMemo(() => buildFlow(model, outcomes, fullW, driverMap), [model, outcomes, fullW, driverMap]);
  /** Outcome pentagons just dropped in free flow: held here until the roadmap's synced attributes agree. */
  const [pendingOut, setPendingOut] = useState<ReadonlyMap<string, Point>>(new Map());
  useEffect(() => {
    if (pendingOut.size === 0) return;
    const next = new Map(pendingOut);
    for (const [id, p] of pendingOut) {
      const o = outcomes.find((x) => x.id === id);
      if (!o || (o.x === p.x && o.y === p.y)) next.delete(id);
    }
    if (next.size !== pendingOut.size) setPendingOut(next);
  }, [outcomes, pendingOut]);
  /** Decision diamonds just dropped in free flow: held here until the synced decision agrees, so none flashes back to where it was. */
  const [pendingDec, setPendingDec] = useState<ReadonlyMap<string, Point>>(new Map());
  useEffect(() => {
    if (pendingDec.size === 0) return;
    const next = new Map(pendingDec);
    for (const [id, p] of pendingDec) {
      const d = wideFlow.decisions.find((x) => x.id === id)?.model.decision;
      if (!d || (d.x === p.x && d.y === p.y)) next.delete(id);
    }
    if (next.size !== pendingDec.size) setPendingDec(next);
  }, [wideFlow, pendingDec]);
  const free = useMemo(() => {
    const f = freeLayout(wideFlow, saved);
    if (pendingOut.size === 0 && pendingDec.size === 0) return f;
    const out = new Map(f.out);
    for (const [id, p] of pendingOut) if (out.has(id)) out.set(id, p);
    const dec = new Map(f.dec);
    for (const [id, p] of pendingDec) if (dec.has(id)) dec.set(id, p);
    return { ...f, out, dec };
  }, [wideFlow, saved, pendingOut, pendingDec]);

  /**
   * `node.set_attributes` replaces the whole bag, so two quick edits (a name, then
   * a statement) must build on each other, not each on the props of the render
   * they came from. The last bag written per node is kept here until the synced
   * row agrees with it (or a few seconds pass — another device may have won).
   */
  const written = useRef(new Map<string, { attrs: Record<string, unknown>; at: number }>());
  /** …for reading: the bag itself, the same one until it is written again (see `outcomesOf`). */
  const bagOf = (id: string, fromProps: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> => {
    const w = written.current.get(id);
    return w && Date.now() - w.at < 8000 ? w.attrs : fromProps;
  };
  const attrsOf = (id: string, fromProps: Readonly<Record<string, unknown>>): Record<string, unknown> => {
    const w = written.current.get(id);
    return w && Date.now() - w.at < 8000 ? w.attrs : { ...fromProps };
  };
  const writeAttrs = (id: string, attrs: Record<string, unknown>) => {
    written.current.set(id, { attrs, at: Date.now() });
    return actions.setAttributes(id, attrs);
  };
  useEffect(() => {
    for (const [id, w] of written.current) {
      const now = id === roadmap.id ? roadmap.attributes : model.byId.get(id)?.node.attributes;
      if (!now || stableJson(now) === stableJson(w.attrs) || Date.now() - w.at >= 8000) written.current.delete(id);
    }
  }, [roadmap, model]);
  /** The outcomes as this view last wrote them (see `written`). */
  const outcomesNow = () => outcomesOf(bagOf(roadmap.id, roadmap.attributes));
  /** The roadmap milestones as this view last wrote them (see `written`). */
  const milestonesNow = () => milestonesOf(bagOf(roadmap.id, roadmap.attributes));

  const say = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 3400);
  }, []);
  /** Run a write; a rejection (a loop, a sync error) becomes a message, never a crash. */
  const safe = useCallback(
    async <T,>(what: string, fn: () => Promise<T>): Promise<T | undefined> => {
      try {
        return await fn();
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        say(/E_CYCLE/.test(msg) ? 'That would make a loop.' : `Couldn’t ${what}: ${msg}`);
        return undefined;
      }
    },
    [say],
  );

  const card = (id: string) => flow.byId.get(id);
  const title = (id: string) => card(id)?.title ?? '';
  const outcomeById = (id: string | null) => (id ? outcomes.find((o) => o.id === id) : undefined);
  const selP = sel.kind === 'project' ? card(sel.id) : undefined;
  const selO = sel.kind === 'outcome' ? outcomeById(sel.id) : undefined;
  /** A milestone as the details show it: the one being made as it stands here (see `msDraft`), else the synced one. */
  const milestoneOf = (id: string): RoadmapMilestoneModel | undefined => {
    if (msDraft?.m.id !== id) return model.milestoneById.get(id);
    const m = msDraft.m;
    const members = m.projectIds.filter((pid) => flow.byId.has(pid));
    const done = members.filter((pid) => flow.byId.get(pid)!.state === 'done').length;
    return {
      id: m.id,
      name: m.name,
      blocking: m.blocking,
      projectIds: members,
      afterIds: m.afterIds,
      completedCount: done,
      totalCount: members.length,
      satisfied: members.length > 0 && done === members.length,
      currentlyBlocking: false,
      downstreamProjectIds: [],
      milestone: m,
    };
  };
  const selM = sel.kind === 'milestone' ? milestoneOf(sel.id) : undefined;
  /** What a click on a project does right now, if a milestone's details are picking (see `msPick`). */
  const msMode = selM && msPick?.id === selM.id ? msPick.mode : null;
  // Making a milestone, and picking for one, end with its details: opened again later, it is an
  // ordinary milestone and "Add" is not pressed.
  const selMsId = sel.kind === 'milestone' ? sel.id : null;
  useEffect(() => {
    setMsPick((p) => (p && p.id !== selMsId ? null : p));
    setMsDraft((d) => (d && d.m.id !== selMsId ? null : d));
  }, [selMsId]);
  /** The roadmap decisions as this view last wrote them (see `written`). */
  const decisionsNow = () => decisionsOf(bagOf(roadmap.id, roadmap.attributes));
  /** A decision as the details show it: as synced, or — written a moment ago and not back yet — as written. */
  const decisionOf = (id: string): RoadmapDecisionModel | undefined => {
    const synced = model.decisionById.get(id);
    const own = written.current.has(roadmap.id) ? decisionsNow().find((d) => d.id === id) : decDraft?.id === id ? decDraft : undefined;
    if (!own) return synced;
    const live = (xs: readonly string[]) => xs.filter((x) => flow.byId.has(x));
    return {
      id,
      decision: own,
      question: own.question,
      fromIds: live(own.fromIds),
      a: { label: own.a.label, ids: live(own.a.ids) },
      b: { label: own.b.label, ids: live(own.b.ids) },
      backIds: live(own.backIds),
      chosen: own.chosen,
      step: synced?.step ?? 0,
    };
  };
  const selD = sel.kind === 'decision' ? decisionOf(sel.id) : undefined;
  /** What a click on a project does right now, if a decision's details are picking (see `decPick`). */
  const decMode = selD && decPick?.id === selD.id ? decPick.mode : null;
  const selDecId = sel.kind === 'decision' ? sel.id : null;
  useEffect(() => setDecPick((p) => (p && p.id !== selDecId ? null : p)), [selDecId]);
  // the project being made goes with its sheet: shut without a title, nothing is made
  const making = sel.kind === 'newproject';
  useEffect(() => {
    if (!making) setPDraft(null);
  }, [making]);
  // A draft left blank goes with its details; one written stays on show until the synced roadmap has it.
  const selOutId = sel.kind === 'outcome' ? sel.id : null;
  // (one a project is being made for stays while that project's sheet is up: the project gives it something)
  const makingFor = pDraft?.opts.outcomeId ?? null;
  useEffect(() => setODraft((o) => (o && o.id !== selOutId && o.id !== makingFor && blankOutcome(o) ? null : o)), [selOutId, makingFor]);
  useEffect(() => setDecDraft((d) => (d && d.id !== selDecId && blankDecision(d) ? null : d)), [selDecId]);
  useEffect(() => {
    if (oDraft && readOutcomes(roadmap.attributes).some((o) => o.id === oDraft.id)) setODraft(null);
  }, [roadmap.attributes, oDraft]);
  useEffect(() => {
    if (decDraft && synced.decisionById.has(decDraft.id)) setDecDraft(null);
  }, [synced, decDraft]);
  /** Picking for a milestone or a decision: a click on a project adds it there. */
  const picking = !!msMode || !!decMode;
  const selL = sel.kind === 'link' ? flow.links.find((l) => linkKey(l) === sel.key) : undefined;
  const multiOn = multi.length > 1;

  // Structured, with nothing selected: whatever the pointer is on lights its whole chain, up and
  // down. `hover` is that thing's id (or "more:<id>"); crossing the gap between two cards doesn't
  // clear it, only resting on empty board or leaving does.
  const [hover, setHover] = useState<string | null>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoverAt = (id: string | null, wait = 0) => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    hoverTimer.current = null;
    if (wait === 0) setHover(id);
    else hoverTimer.current = setTimeout(() => setHover(id), wait);
  };
  const onHover = (e: ReactPointerEvent) => {
    if (e.pointerType === 'touch') return; // a finger doesn't hover; selecting dims the rest instead
    const id = (e.target as Element).closest<HTMLElement>('[data-trace]')?.dataset['trace'];
    if (id) hoverAt(id);
    else hoverAt(null, OPEN.LEAVE_MS);
  };
  useEffect(() => () => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
  }, []);
  useEffect(() => setHover(null), [layout, view]); // the board it was on is gone
  /** Nothing on the board is selected (the roadmap's own details may be open). */
  const idle = sel.kind === 'none' || sel.kind === 'roadmap';
  const traceId = idle && !multiOn && !chain && !drag && !linkMode ? hover : null;
  const trace = useMemo(() => {
    if (traceId === null) return null;
    if (traceId.startsWith(OUTCOME_TRACE)) {
      // Pointing at an outcome: what delivers it and everything that leads there (never what
      // comes after), the lines into it, and its arrow to the vision.
      const oid = traceId.slice(OUTCOME_TRACE.length);
      const o = outcomes.find((x) => x.id === oid);
      if (!o) return null;
      const delivers = flow.cards.filter((c) => c.outcomeId === oid).map((c) => c.id);
      const before = new Set(delivers);
      const queue = [...delivers];
      while (queue.length) {
        const id = queue.pop()!;
        for (const l of model.links)
          if (l.to === id && !before.has(l.from)) {
            before.add(l.from);
            queue.push(l.from);
          }
      }
      const projectOf = projectFinder(model.tree, model.byId);
      const keep = (id: string) => {
        const p = projectOf(id);
        return p === null || before.has(p);
      };
      const all = traceFrom(model, delivers);
      const edges = new Set(model.edges.filter((e) => all.edges.has(e.id) && keep(e.predecessor_id) && keep(e.successor_id)).map((e) => e.id));
      const lit = new Set([...litIds(model, all)].filter(keep));
      const name = o.name || tr('Outcome');
      return {
        edges,
        lit,
        ahead: new Set(delivers),
        outcomes: new Set([oid]),
        text: delivers.length ? `${name} · delivered by ${plural(delivers.length, 'project')}${before.size > delivers.length ? `, ${before.size - delivers.length} more before them` : ''}` : `${name} · nothing delivers it yet`,
      };
    }
    const rest =[...openModel.rows.values()].flat().find((r) => r.kind === 'more' && r.id === traceId);
    const ids = rest?.kind === 'more' ? rest.hidden : [traceId];
    const node = model.tree.byId.get(rest?.kind === 'more' ? rest.parentId : traceId);
    if (!node) return null;
    const { nodes, edges } = traceFrom(model, ids);
    const lit = litIds(model, { nodes, edges });
    // The path to the right: the project it is in and every project after it on the chain,
    // then the outcomes they deliver (their lines in, the outcome, its arrow to the vision).
    const start = projectFinder(model.tree, model.byId)(node.id);
    const ahead = new Set<string>(start ? [start] : []);
    const queue = [...ahead];
    while (queue.length) {
      const id = queue.pop()!;
      for (const l of model.links)
        if (l.from === id && lit.has(l.to) && !ahead.has(l.to)) {
          ahead.add(l.to);
          queue.push(l.to);
        }
    }
    const reached = new Set(flow.cards.filter((c) => ahead.has(c.id) && c.outcomeId).map((c) => c.outcomeId!));
    return {
      edges,
      lit,
      ahead,
      outcomes: reached,
      text: traceReadout(model, ids, rest ? `${ids.length} more in ${node.title}` : node.title),
    };
  }, [traceId, model, openModel, flow.cards, outcomes]);
  // A new project, outcome or milestone is named in the details panel: once its panel is up,
  // its placeholder name is focused and selected, ready to type over.
  const [focusReq, setFocusReq] = useState<{ id: string; el: 'rf-p-title' | 'rf-o-name' | 'rf-m-name' | 'rf-d-question' } | null>(null);
  const shownId = selP?.id ?? selO?.id ?? selM?.id ?? selD?.id ?? null;
  useEffect(() => {
    if (!focusReq || focusReq.id !== shownId) return;
    const el = document.getElementById(focusReq.el) as HTMLInputElement | null;
    el?.focus();
    el?.select();
    setFocusReq(null);
  }, [focusReq, shownId]);
  const setView = (v: RoadmapView) => {
    commitEdit();
    if (v === view) return;
    swapStage(() => setViewState(v));
    writeRoadmapView(v);
  };
  const pick = (id: string) => {
    setSel({ kind: 'project', id });
    setMulti([id]);
  };
  const clearSel = () => {
    setSel({ kind: 'none' });
    setMulti([]);
  };
  /** Open (or, if open, shut) the roadmap's own details. */
  const toggleRoadmap = () => {
    setSel((s) => (s.kind === 'roadmap' ? { kind: 'none' } : { kind: 'roadmap' }));
    setMulti([]);
  };
  const openRoadmap = () => {
    setSel({ kind: 'roadmap' });
    setMulti([]);
  };
  const setLinkMode = (on: boolean) => {
    setLinkModeState(on);
    setLinkFrom(null);
  };

  // --- writes --------------------------------------------------------------------------
  const saveOutcomes = (next: readonly FlowOutcome[]) =>
    safe(tr('save the outcomes'), () => writeAttrs(roadmap.id, withOutcomes(attrsOf(roadmap.id, roadmap.attributes), next)));
  const saveMilestones = (next: readonly RoadmapMilestone[]) =>
    safe(tr('save the milestones'), () => writeAttrs(roadmap.id, withRoadmapMilestones(attrsOf(roadmap.id, roadmap.attributes), next)));
  /** A milestone as it stands: the one being made, or as last written. */
  const msNow = (id: string) => (msDraft?.m.id === id ? msDraft.m : milestonesNow().find((m) => m.id === id));
  /** Free flow: the projects in milestone `id` that stand on the board, as last written. */
  const msCards = (id: string) => (msNow(id)?.projectIds ?? model.milestoneById.get(id)?.projectIds ?? []).filter((x) => free.proj.has(x));
  /** Free flow: the decisions drawn inside milestone `id`'s glass, as last written. */
  const msDecs = (id: string) => (msNow(id)?.decisionIds ?? []).filter((x) => free.dec.has(x));
  /** Free flow: how far milestone `id`'s glass is stretched past its members. */
  const msGrow = (id: string) => msNow(id)?.grow ?? null;
  /**
   * A new milestone opens its details with "Add" pressed, so a click on a project puts it in.
   * It is written to the roadmap only once it isn't blank — named, or holding a project: grouping
   * projects writes it at once, a blank one waits (and is dropped if its details close first).
   */
  const addMilestone = async (members: readonly string[] = []) => {
    const m: RoadmapMilestone = {
      id: actions.newId(),
      name: '',
      blocking: true,
      projectIds: [...members],
      afterIds: [],
    };
    const saved = !blankMilestone(m);
    setMsDraft({ m, saved });
    setMulti([]);
    setSel({ kind: 'milestone', id: m.id });
    setMsPick({ id: m.id, mode: 'in' });
    setFocusReq({ id: m.id, el: 'rf-m-name' });
    if (saved) await saveMilestones([...milestonesNow(), m]);
  };
  /** Milestone `id` out of the roadmap, and out of every other milestone's "comes after". */
  const withoutMilestone = (id: string) =>
    milestonesNow()
      .filter((m) => m.id !== id)
      .map((m) => (m.afterIds.includes(id) ? { ...m, afterIds: m.afterIds.filter((a) => a !== id) } : m));
  const patchMilestone = async (id: string, patch: Partial<RoadmapMilestone>) => {
    const written = milestonesNow().find((m) => m.id === id);
    if (msDraft?.m.id === id) {
      // The one being made is in the roadmap exactly while it isn't blank: named, or holding a project (or a decision).
      const next = { ...(written ?? msDraft.m), ...patch };
      const keep = !blankMilestone(next);
      setMsDraft({ m: next, saved: keep });
      if (keep) return saveMilestones(written ? milestonesNow().map((m) => (m.id === id ? next : m)) : [...milestonesNow(), next]);
      return written ? saveMilestones(withoutMilestone(id)) : undefined;
    }
    return saveMilestones(milestonesNow().map((m) => (m.id === id ? { ...m, ...patch } : m)));
  };
  /** A click on project `pid` while milestone `id` is picking: in (or out of) it, or after (or not after) it. */
  const msPickProject = (id: string, mode: 'in' | 'after', pid: string) => {
    const cur = msNow(id);
    if (!cur) return;
    const name = `“${cur.name || tr('this milestone')}”`;
    if (mode === 'in') {
      if (cur.afterIds.includes(pid)) return say(`“${title(pid)}” comes after ${name}, so it can’t be in it too.`);
      const has = cur.projectIds.includes(pid);
      void patchMilestone(id, { projectIds: has ? cur.projectIds.filter((x) => x !== pid) : [...cur.projectIds, pid] });
    } else {
      if (cur.projectIds.includes(pid)) return say(`“${title(pid)}” is in ${name}, so it can’t wait on it too.`);
      const has = cur.afterIds.includes(pid);
      void patchMilestone(id, { afterIds: has ? cur.afterIds.filter((x) => x !== pid) : [...cur.afterIds, pid] });
    }
  };
  /** A click on decision `did`'s diamond while milestone `id` is picking what is in it: in (or out of) its glass. */
  const msPickDecision = (id: string, did: string) => {
    const cur = msNow(id);
    if (!cur) return;
    const has = (cur.decisionIds ?? []).includes(did);
    void patchMilestone(id, { decisionIds: has ? (cur.decisionIds ?? []).filter((x) => x !== did) : [...(cur.decisionIds ?? []), did] });
  };
  /** A click on a project on the board (or in a view): picks it — or, while a milestone or decision is picking, adds it there. */
  const boardPick = (id: string) => {
    if (selM && msMode) msPickProject(selM.id, msMode, id);
    else if (selD && decMode) void decPickProject(selD.id, decMode, id);
    else pick(id);
  };

  // --- decisions -------------------------------------------------------------------------
  /** Writes the decisions; false (having said why) when it couldn't. */
  const saveDecisions = async (next: readonly RoadmapDecision[]): Promise<boolean> =>
    (await safe('save the decision', async () => {
      await writeAttrs(roadmap.id, withRoadmapDecisions(attrsOf(roadmap.id, roadmap.attributes), next));
      return true;
    })) ?? false;
  /** A decision as this view last wrote it, or the draft being made. */
  const decNow = (id: string) => decisionsNow().find((d) => d.id === id) ?? (decDraft?.id === id ? decDraft : undefined);
  const patchDecision = async (id: string, patch: Partial<RoadmapDecision>): Promise<boolean> => {
    const now = decisionsNow();
    if (decDraft?.id === id) {
      const next = { ...decDraft, ...patch };
      setDecDraft(next);
      // a draft is written the moment it isn't blank; until then it lives only here
      if (!now.some((d) => d.id === id)) return blankDecision(next) ? true : saveDecisions([...now, next]);
    }
    return saveDecisions(now.map((d) => (d.id === id ? { ...d, ...patch } : d)));
  };
  const decName = (d: Pick<RoadmapDecision, 'question'> | undefined) => `“${d?.question || 'this decision'}”`;
  /** A new decision after `from` (what is selected): its details open picking what comes next. */
  const addDecision = async (from: readonly string[] = []) => {
    const d = newDecision(actions.newId(), from);
    // made from a selection it leads in from there and is written at once; from nothing it waits for a question or a project
    if (blankDecision(d)) setDecDraft(d);
    else await saveDecisions([...decisionsNow(), d]);
    setMulti([]);
    setSel({ kind: 'decision', id: d.id });
    setDecPick({ id: d.id, mode: from.length ? 'a' : 'from' });
    setFocusReq({ id: d.id, el: 'rf-d-question' });
  };
  const deleteDecision = async (id: string) => {
    if (decDraft?.id === id && !decisionsNow().some((d) => d.id === id)) {
      setDecDraft(null);
      return clearSel();
    }
    const cur = decisionsNow().find((d) => d.id === id);
    if (!cur) return;
    const back = cur.chosen ? cur.archivedIds.length : 0;
    const msg = back
      ? `Delete the decision ${decName(cur)}? The ${plural(back, 'project')}${tr(' it archived come back to the roadmap.')}`
      : `Delete the decision ${decName(cur)}${tr('? Its projects stay untouched.')}`;
    if (!actions.confirm(msg)) return;
    // (what it archived can only come back through it: if that fails, it stays)
    if (cur.chosen && !(await reopenDecision(id, true))) return;
    await saveDecisions(decisionsNow().filter((d) => d.id !== id));
    if (sel.kind === 'decision' && sel.id === id) clearSel();
  };
  /** Projects on path `b` of decision `d`, as the board's links have them now. */
  const pathOf = (d: RoadmapDecision, b: DecisionBranch) => decisionPathIds(d, b, flow.links, decisionsNow());
  /** Whether project `pid` has part `role` in decision `d`. */
  const hasRole = (d: Pick<RoadmapDecision, 'fromIds' | 'a' | 'b' | 'backIds'>, pid: string, role: DecRole): boolean =>
    role === 'from' ? d.fromIds.includes(pid) : role === 'back' ? d.backIds.includes(pid) : d[role].ids.includes(pid);
  /** Whether project `pid` has any part in decision `d`. */
  const inDecision = (d: Pick<RoadmapDecision, 'fromIds' | 'a' | 'b' | 'backIds'>, pid: string): boolean =>
    (['from', 'a', 'b', 'back'] as const).some((r) => hasRole(d, pid, r));
  /**
   * Give project `pid` part `role` in decision `id`, or take it away (`on` false). Leading in and
   * starting path A or B rule each other out; pointing back goes with starting a path (the end of
   * a short path returns to the question), not with leading in. False, having said why, when it can't.
   */
  const setDecisionRole = async (id: string, pid: string, role: DecRole, on = true): Promise<boolean> => {
    const cur = decNow(id);
    if (!cur) return false;
    const without = (xs: readonly string[]) => xs.filter((x) => x !== pid);
    if (!on) {
      if (role === 'from') return patchDecision(id, { fromIds: without(cur.fromIds) });
      if (role === 'back') return patchDecision(id, { backIds: without(cur.backIds) });
      return patchDecision(id, { [role]: { ...cur[role], ids: without(cur[role].ids) } });
    }
    const t = `“${title(pid)}”`;
    if (role === 'from' && (pathOf(cur, 'a').has(pid) || pathOf(cur, 'b').has(pid)))
      return (say(`${t} comes after ${decName(cur)}: it can point back to it, but not lead into it.`), false);
    if ((role === 'a' || role === 'b') && cur.fromIds.some((f) => f === pid || reaches(flow.links, pid, f)))
      return (say(`${t} comes before ${decName(cur)}, so it can’t start one of its paths.`), false);
    if (role === 'back') return patchDecision(id, { fromIds: without(cur.fromIds), backIds: [...without(cur.backIds), pid] });
    const next = withoutDecisionRef(cur, pid);
    if (role === 'from') return patchDecision(id, { ...next, fromIds: [...next.fromIds, pid] });
    return patchDecision(id, { ...next, backIds: cur.backIds, [role]: { ...next[role], ids: [...next[role].ids, pid] } });
  };
  /** A click on project `pid` while decision `id` is picking `mode`: on, or (if it is already) off. */
  const decPickProject = (id: string, mode: DecRole, pid: string) => {
    const cur = decNow(id);
    if (!cur) return;
    return setDecisionRole(id, pid, mode, !hasRole(cur, pid, mode));
  };
  /** A project's dot dropped on a diamond: from its right it leads in (or, from further on, points back); from its left it starts a path. */
  const joinDecision = async (id: string, pid: string, side: 'l' | 'r') => {
    const cur = decNow(id);
    if (!cur) return;
    const t = `“${title(pid)}”`;
    if (side === 'r') {
      const later = pathOf(cur, 'a').has(pid) || pathOf(cur, 'b').has(pid);
      if (!(await setDecisionRole(id, pid, later ? 'back' : 'from'))) return;
      return say(later ? `${t} now points back to ${decName(cur)}.` : `${t} now leads into ${decName(cur)}.`);
    }
    const b: DecisionBranch = cur.chosen ?? (cur.a.ids.length <= cur.b.ids.length ? 'a' : 'b');
    if (!(await setDecisionRole(id, pid, b))) return;
    say(`${t} now starts “${branchName(cur, b)}”.`);
  };
  /** A path's dot let go: on a project it starts the path; a click adds a new project there. */
  const startPath = async (id: string, b: DecisionBranch, pid: string | null, at?: Point) => {
    const cur = decNow(id);
    if (!cur) return;
    if (pid) {
      if (!(await setDecisionRole(id, pid, b))) return;
      return say(`“${title(pid)}” now starts “${branchName(cur, b)}”.`);
    }
    // a new project on the path: made once it is given a title, and only then put on the path
    const from = cur.fromIds.map((f) => card(f)).find((c) => c !== undefined);
    addProject({
      outcomeId: from?.outcomeId ?? null,
      ...(at ? { at } : {}),
      then: async (nid) => {
        const fresh = decNow(id) ?? cur;
        await patchDecision(id, { [b]: { ...fresh[b], ids: [...fresh[b].ids, nid] } });
      },
    });
  };
  /** Go with path `b`: what only the other path reaches is archived and leaves the roadmap. */
  const decide = async (id: string, b: DecisionBranch) => {
    const cur = decisionsNow().find((d) => d.id === id);
    if (!cur || cur.chosen) return;
    const losing = decisionLosers(cur, b, flow.links, decisionsNow());
    const names = losing.map(title).filter(Boolean);
    const other = branchName(cur, otherBranch(b));
    const msg = losing.length
      ? `Go with “${branchName(cur, b)}”? ${plural(losing.length, 'project')} only on “${other}” (${names.slice(0, 4).join(', ')}${names.length > 4 ? ', …' : ''}) will be archived with all ${losing.length === 1 ? 'its' : 'their'}${tr(' tasks and hidden from the roadmap. Reopening the decision brings ')}${losing.length === 1 ? 'it' : 'them'} back.`
      : `Go with “${branchName(cur, b)}”? Nothing is only on “${other}”, so nothing is archived.`;
    if (!actions.confirm(msg)) return;
    // the command writes the roadmap's attributes itself: what this view last wrote is stale now
    written.current.delete(roadmap.id);
    const ok = await safe('decide', async () => {
      await actions.decide(id, b, losing);
      return true;
    });
    written.current.delete(roadmap.id);
    if (!ok) return;
    setDecPick(null);
    say(`Going with “${branchName(cur, b)}”.${losing.length ? ` ${plural(losing.length, 'project')} archived.` : ''}`);
  };
  const reopenDecision = async (id: string, quiet = false): Promise<boolean> => {
    const cur = decisionsNow().find((d) => d.id === id);
    if (!cur?.chosen) return false;
    written.current.delete(roadmap.id);
    const ok = await safe('reopen the decision', async () => {
      await actions.reopenDecision(id);
      return true;
    });
    written.current.delete(roadmap.id);
    if (!ok) return false;
    if (!quiet) say(`${decName(cur)} is open again${cur.archivedIds.length ? `: ${plural(cur.archivedIds.length, 'project')}${tr(' back on the roadmap')}` : ''}.`);
    return true;
  };
  const pickDecision = (id: string) => {
    setSel({ kind: 'decision', id });
    setMulti([]);
  };
  const toggleMilestoneBlocking = async (id: string) => {
    const cur = msNow(id);
    if (!cur) return;
    const nextBlocking = !cur.blocking;
    await patchMilestone(id, { blocking: nextBlocking });
    say(
      nextBlocking
        ? `“${cur.name || tr('Milestone')}” now blocks downstream items until complete.`
        : `“${cur.name || tr('Milestone')}” is now a non-blocking checkpoint.`,
    );
  };
  const deleteMilestone = async (id: string) => {
    const cur = milestonesNow().find((m) => m.id === id);
    if (!cur) return;
    if (!actions.confirm(`${tr('Delete milestone “')}${cur.name || tr('Untitled milestone')}${tr('”? Its projects stay untouched.')}`)) return;
    await saveMilestones(withoutMilestone(id));
    if (sel.kind === 'milestone' && sel.id === id) clearSel();
  };
  const setExtras = (id: string, patch: Parameters<typeof withExtras>[1]) => {
    const c = card(id);
    if (!c) return Promise.resolve(undefined);
    return safe(tr('save the project'), () => writeAttrs(id, withExtras(attrsOf(id, c.project.node.attributes), patch)));
  };
  /** Flag a project as on the critical path (or not): it and all it waits on glow. */
  const setCritical = (id: string, on: boolean) => {
    const c = card(id);
    if (!c) return Promise.resolve(undefined);
    return safe(tr('flag the project'), () => writeAttrs(id, withCritical(attrsOf(id, c.project.node.attributes), on)));
  };
  /** A card to `spot`, on the grid — or `exact`, for what moves as one by a shift already on the grid. */
  const place = (id: string, spot: Point, exact = false) => {
    const p = exact ? { x: Math.max(8, spot.x), y: Math.max(8, spot.y) } : { x: Math.max(8, snap(spot.x)), y: Math.max(8, snap(spot.y)) };
    setPending((m) => new Map(m).set(id, p));
    return safe('move the card', () => actions.setPosition(id, p, layouts.get(id)?.id));
  };
  /** The first hand placement writes down every spot, so nothing else shifts. */
  const pinAll = async (except: readonly string[] = []) => {
    if (!free.pristine) return;
    const writes: Promise<unknown>[] = [];
    for (const c of flow.cards) if (!except.includes(c.id) && !saved.has(c.id)) writes.push(place(c.id, free.proj.get(c.id)!));
    const current = outcomesNow();
    if (current.some((o) => free.out.has(o.id) && o.x === undefined))
      writes.push(saveOutcomes(current.map((o) => (free.out.has(o.id) && o.x === undefined ? { ...o, ...free.out.get(o.id)! } : o))));
    await Promise.all(writes);
  };
  const setOutcome = async (id: string, outcomeId: string | null) => {
    // In free flow the card stays where it is: its line simply points at the new outcome's pentagon.
    await setExtras(id, { outcomeId });
  };
  /** A project's dot dropped on an outcome: the project now delivers it. */
  const deliverByLink = async (id: string, outcomeId: string) => {
    const name = `“${outcomeById(outcomeId)?.name || tr('that outcome')}”`;
    if ((card(id)?.outcomeId ?? null) === outcomeId) return say(`“${title(id)}” already delivers ${name}.`);
    await setOutcome(id, outcomeId);
    say(`“${title(id)}” now delivers ${name}.`);
  };
  const addLink = async (from: string, to: string, kind: LinkKind = 'FS') => {
    if (from === to) return false;
    if (flow.links.some((l) => l.from === from && l.to === to)) return (say('Those two are already linked.'), false);
    if (reaches(flow.links, to, from)) return (say(`That would make a loop: ${title(to)} already leads to ${title(from)}.`), false);
    const ok = await safe('link them', () => actions.createLink(from, to, kind));
    if (ok === undefined) return false;
    say(`${title(to)} now ${kind === 'SS' ? 'starts together with' : 'waits on'} ${title(from)}.`);
    return true;
  };
  const removeLink = async (l: RoadmapLink) => {
    if (!l.edge) return;
    await safe('remove the link', () => actions.deleteLink(l.edge!.id));
    if (sel.kind === 'link' && sel.key === linkKey(l)) clearSel();
    say(l.inner ? `Removed. ${title(l.to)} still waits on ${title(l.from)}${tr(' through their tasks.')}` : `${title(l.to)} no longer waits on ${title(l.from)}.`);
  };
  const setLinkKind = async (l: RoadmapLink, kind: LinkKind) => {
    if (!l.edge || l.edge.edge_type === kind) return;
    await safe('change the link', async () => {
      await actions.deleteLink(l.edge!.id);
      await actions.createLink(l.from, l.to, kind);
    });
  };
  const reverseLink = async (l: RoadmapLink) => {
    if (!l.edge) return;
    const rest = flow.links.filter((x) => linkKey(x) !== linkKey(l));
    if (l.inner || reaches(rest, l.from, l.to)) return say('Reversing it would make a loop.');
    await safe('reverse the link', async () => {
      await actions.deleteLink(l.edge!.id);
      await actions.createLink(l.to, l.from, l.kind);
    });
    setSel({ kind: 'link', key: `${l.to}>${l.from}` });
  };
  /**
   * A new project starts as a draft: its sheet asks for a title, and only a title makes it. Closed
   * (or left) with none, nothing was created. `then` runs once it exists (a decision path it starts).
   */
  const addProject = (opts: ProjectDraft['opts'] = {}) => {
    commitEdit();
    setPDraft({ opts, title: '' });
    setMulti([]);
    setSel({ kind: 'newproject' });
  };
  const createProject = async (draft: ProjectDraft, text: string) => {
    const { opts } = draft;
    const outcomeId = opts.outcomeId ?? null;
    // made for an outcome still being made: the project is what it was waiting for, so it is written first
    if (outcomeId && oDraft?.id === outcomeId && !outcomesNow().some((o) => o.id === outcomeId)) await saveOutcomes([...outcomesNow(), oDraft]);
    const id = await safe(tr('add the project'), () =>
      actions.createProject({ title: text, ...(outcomeId ? { attributes: withExtras({}, { outcomeId }) } : {}) }),
    );
    if (!id) return;
    if (opts.after) await safe('link it', () => actions.createLink(opts.after!, id, 'FS'));
    if (opts.before) await safe('link it', () => actions.createLink(id, opts.before!, 'FS'));
    if (opts.then) await opts.then(id);
    if (opts.at || layout === 'free' || !free.pristine) {
      await pinAll([id]);
      await place(id, opts.at ?? spotIn(flow, free, outcomeId, null));
    }
    setPDraft(null);
    pick(id);
  };
  /** The dock's + Project (P): into what is selected, else the first outcome; in Free flow, the next one after the selected card. */
  const addProjectFromDock = () =>
    void addProject({
      outcomeId: selP ? selP.outcomeId : selO ? selO.id : (outcomes[0]?.id ?? null),
      ...(selP && layout === 'free' && view === 'flow' ? { after: selP.id } : {}),
    });
  const deleteProjects = async (ids: readonly string[]) => {
    if (ids.length === 0) return;
    const what = ids.length === 1 ? `“${title(ids[0]!)}”` : `${ids.length}${tr(' projects')}`;
    if (!actions.confirm(`Delete ${what}? Everything inside ${ids.length === 1 ? 'it' : 'them'}${tr(' — task groups and tasks — goes too.')}`)) return;
    for (const id of ids) await safe(tr('delete the project'), () => actions.deleteProject(id));
    clearSel();
  };
  /** A new outcome: grouping projects writes it at once; one from nothing stays a draft until it is given a name or a detail. */
  const addOutcome = async (members: readonly string[] = []) => {
    const o: FlowOutcome = { id: actions.newId(), name: '', statement: '', measure: '' };
    if (members.length > 0) {
      await saveOutcomes([...outcomesNow(), o]);
      for (const id of members) await setExtras(id, { outcomeId: o.id });
    } else setODraft(o);
    setMulti([]);
    setSel({ kind: 'outcome', id: o.id });
    if (layout === 'free' && view === 'flow' && members.length > 0) startEdit({ id: o.id, kind: 'outcome', draft: '' });
    else setFocusReq({ id: o.id, el: 'rf-o-name' });
  };
  const patchOutcome = async (id: string, patch: Partial<FlowOutcome>) => {
    const now = outcomesNow();
    if (oDraft?.id === id) {
      const next = { ...oDraft, ...patch };
      setODraft(next);
      // a draft is written the moment it isn't blank; until then it lives only here
      if (!now.some((o) => o.id === id)) return blankOutcome(next) ? undefined : saveOutcomes([...now, next]);
    }
    return saveOutcomes(now.map((o) => (o.id === id ? { ...o, ...patch } : o)));
  };
  const moveOutcome = (id: string, dir: -1 | 1) => {
    const current = outcomesNow();
    const i = current.findIndex((o) => o.id === id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= current.length) return;
    const next = [...current];
    [next[i], next[j]] = [next[j]!, next[i]!];
    void saveOutcomes(next);
  };
  const deleteOutcome = async (id: string) => {
    if (oDraft?.id === id && !outcomesNow().some((x) => x.id === id)) {
      setODraft(null);
      return clearSel();
    }
    const o = outcomeById(id);
    const n = flow.cards.filter((c) => c.outcomeId === id).length;
    if (n > 0 && !actions.confirm(`${tr('Remove the outcome “')}${o?.name || tr('Outcome')}”? Its ${plural(n, 'project')}${tr(' stay, delivering no outcome.')}`)) return;
    await saveOutcomes(outcomesNow().filter((x) => x.id !== id));
    clearSel();
  };
  const chainProjects = async (ids: readonly string[]) => {
    const pos = (id: string) => (layout === 'free' ? free.proj.get(id)! : { x: card(id)!.x, y: card(id)!.y });
    const list = [...ids].sort((a, b) => pos(a).x - pos(b).x || pos(a).y - pos(b).y);
    let added = 0;
    let skipped = 0;
    const links: { from: string; to: string }[] = [...flow.links];
    for (let i = 1; i < list.length; i++) {
      const from = list[i - 1]!;
      const to = list[i]!;
      if (links.some((l) => l.from === from && l.to === to)) continue;
      if (reaches(links, to, from)) {
        skipped++;
        continue;
      }
      const ok = await safe('link them', () => actions.createLink(from, to, 'FS'));
      if (ok === undefined) continue;
      links.push({ from, to });
      added++;
    }
    say(`${plural(added, 'link')} added, left to right${skipped ? `; ${skipped} skipped because they would make a loop` : ''}.`);
  };
  const tidyUp = async () => {
    const writes: Promise<unknown>[] = [];
    for (const c of flow.cards) {
      const t = free.tidy.proj.get(c.id);
      const cur = saved.get(c.id);
      if (t && (!cur || cur.x !== t.x || cur.y !== t.y)) writes.push(place(c.id, t));
    }
    writes.push(
      saveOutcomes(
        outcomesNow().map((o) => {
          const t = free.tidy.out.get(o.id);
          const bare: FlowOutcome = { id: o.id, name: o.name, statement: o.statement, measure: o.measure };
          return t ? { ...bare, x: t.x, y: t.y } : bare;
        }),
      ),
    );
    await Promise.all(writes);
    // the diamonds too (after the outcomes: both are written into the roadmap's attributes)
    if (decisionsNow().length)
      await saveDecisions(
        decisionsNow().map((q) => {
          const t = free.tidy.dec.get(q.id);
          return t ? { ...q, x: t.x, y: t.y } : q;
        }),
      );
    say(tr('Lined up like Structured: one row per outcome, one column per phase.'));
  };

  // --- inline rename (free flow) ----------------------------------------------------------
  function startEdit(e: Editing) {
    editRef.current = e;
    setEditing(e);
  }
  const commitEdit = () => {
    const e = editRef.current;
    if (!e) return;
    editRef.current = null;
    setEditing(null);
    const text = e.draft.trim();
    if (e.kind === 'project') {
      if (text && text !== title(e.id)) void safe('rename it', () => actions.rename(e.id, text));
    } else {
      const o = outcomeById(e.id);
      if (o && text && text !== o.name) void patchOutcome(e.id, { name: text });
    }
  };
  const cancelEdit = () => {
    editRef.current = null;
    setEditing(null);
  };
  const setDraft = (draft: string) => {
    if (!editRef.current) return;
    editRef.current = { ...editRef.current, draft };
    setEditing(editRef.current);
  };

  const setLayout = (l: FlowLayout) => {
    if (l === layout) return;
    commitEdit();
    endGlide();
    if (view === 'flow' && !skipMotion()) {
      glideFrom.current = { rects: snapshot(), hy: layout === 'structured' ? S.H / 2 : F.H / 2 };
      setGliding('layout');
      setLayoutState(l);
      setDrag(null);
    } else
      swapStage(() => {
        setLayoutState(l);
        setDrag(null);
      });
    writeFlowLayout(l);
    dragRef.current = null;
    say(l === 'free' ? tr('Free flow: milestones are the glass groups, outcomes the pentagons. Move anything; the order still comes from the links.') : 'Structured: one row per outcome, one column per phase. Your free-flow spots are kept.');
  };

  /** Fold what is finished away, or back out: the cards glide, everything else makes room with them. */
  const setFolded = (on: boolean) => {
    if (on === folded) return;
    commitEdit();
    endGlide();
    if (view === 'flow' && layout === 'structured' && foldable && !skipMotion()) {
      glideFrom.current = { rects: snapshot(), hy: S.H / 2 };
      setGliding('fold');
    }
    setFoldedState(on);
    writeFolded(roadmap.id, on);
  };

  // --- milestones as gates (Structured) ------------------------------------------------------
  // A milestone stands between phases: after the last phase any of its projects is in. Its
  // flag waits in a band between the phase headers and the first row; the rows move down
  // to make room (`offY`), and flags at the same gate stack.
  const gates = useMemo(() => {
    /** `past`: among the folded phases (its flag is only a mark there), or at their edge. */
    const out: { m: RoadmapMilestoneModel; x: number; stack: number; past: 'in' | 'edge' | null }[] = [];
    const seen = new Map<number, number>();
    for (const m of model.milestones) {
      const after = gateAfter.get(m.id);
      if (after === undefined) continue;
      const x = sboard.gateX(after);
      const stack = seen.get(x) ?? 0;
      seen.set(x, stack + 1);
      out.push({ m, x, stack, past: after < sboard.first ? 'in' : after === sboard.first ? 'edge' : null });
    }
    return out;
  }, [model.milestones, gateAfter, sboard]);
  const offY = layout === 'structured' && gates.length > 0 ? GATE_BAND + GATE_STACK * (Math.max(...gates.map((g) => g.stack)) || 0) : 0;

  // --- the glide between layouts (the canvas mockup's) --------------------------------------
  // Switching Structured <-> Free flow moves every card from where it was to where the other
  // layout puts it, easing its size too (340ms, ease-out cubic), and redraws each link from the
  // moving cards every frame; the vision glides with them. What only one layout has (lanes and
  // outcome cards, or groups) is simply there. Both ends are measured on screen, so switching
  // layouts with different scroll positions never shows as a jump.
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const glideSvg = useRef<SVGSVGElement | null>(null);
  const glideFrom = useRef<{ rects: Map<string, DOMRect>; hy: number } | null>(null);
  const glideEnd = useRef<(() => void) | null>(null);
  const [gliding, setGliding] = useState<false | 'layout' | 'fold'>(false);
  /** Finish a glide now: everything to where it is going (a press on the board, another switch). */
  const endGlide = () => glideEnd.current?.();
  const snapshot = () => {
    const rects = new Map<string, DOMRect>();
    boardRef.current?.querySelectorAll<HTMLElement>('[data-glide]').forEach((el) => rects.set(el.dataset['glide']!, el.getBoundingClientRect()));
    return rects;
  };
  /** One frame's links, drawn from where the cards are right now (board units). */
  const glideLinks = (at: ReadonlyMap<string, Box>, hy: number): string => {
    let out = '';
    // folding, the lines wait for the cards and fade in where they end up
    if (gliding === 'fold') return out;
    const quiet = layout === 'structured' ? impliedLinks(flow.links) : null; // not drawn there, so not on the way there either
    for (const l of flow.links) {
      if (quiet?.has(linkKey(l))) continue;
      const a = at.get(l.from);
      const b = at.get(l.to);
      if (!a || !b) continue;
      const c = curve(a.x + a.w, a.y + Math.min(hy, a.h / 2), b.x, b.y + Math.min(hy, b.h / 2));
      const ink = flow.crit.links.has(linkKey(l)) ? 'var(--px-rf-crit)' : 'var(--px-rf-link)';
      out += `<path d="${c.d}" fill="none" stroke="${ink}" stroke-width="1.5" stroke-linecap="round"${l.kind === 'SS' ? ' stroke-dasharray="5 4"' : ''}/><path d="${c.head}" fill="${ink}"/>`;
    }
    if (layout === 'structured') {
      const capX = sboard.capX + sPinDx(viewRight.get());
      for (const r of sboard.decor(0)) {
        const a = r.from ? at.get(r.from) : undefined;
        const cap = r.from ? sboard.caps.find((c) => c.outcome.id === r.capId) : undefined;
        // (none from a card that lands under the pinned outcomes)
        if (!a || !cap || sboard.byId.get(r.from!)!.x + sboard.byId.get(r.from!)!.w > capX - PIN_CLEAR) continue;
        const ink = flow.crit.outcomes.has(cap.outcome.id) ? 'var(--px-rf-crit)' : 'var(--px-rf-deliver)';
        const k = curve(a.x + a.w, a.y + Math.min(hy, a.h / 2), capX + (cap.thin ? S.CAPW / 2 - 12 : CAP_INSET), cap.cy + offY);
        out += `<path d="${k.d}" fill="none" stroke="${ink}" stroke-width="1.5" stroke-linecap="round"/><path class="px-rf-chevrons" d="${chevronsAlong(k.pts)}" stroke="${ink}"/><path d="${k.head}" fill="${ink}"/>`;
      }
    }
    return out;
  };
  useLayoutEffect(() => {
    const from = glideFrom.current;
    glideFrom.current = null;
    const board = boardRef.current;
    if (!from) return;
    if (!board) {
      setGliding(false);
      return;
    }
    const k0 = zoomRef.current;
    const b0 = board.getBoundingClientRect();
    const hyTo = layout === 'structured' ? S.H / 2 : F.H / 2;
    const items: { el: HTMLElement; id: string; from: DOMRect; to: Box; style: [string, string, string] }[] = [];
    board.querySelectorAll<HTMLElement>('[data-glide]').forEach((el) => {
      const id = el.dataset['glide']!;
      const f = from.rects.get(id);
      if (!f) return;
      const r = el.getBoundingClientRect();
      items.push({ el, id, from: f, to: { x: (r.left - b0.left) / k0, y: (r.top - b0.top) / k0, w: r.width / k0, h: r.height / k0 }, style: [el.style.transform, el.style.width, el.style.height] });
    });
    const t0 = performance.now();
    let raf = 0;
    const done = () => {
      cancelAnimationFrame(raf);
      // (a card may have opened or closed on the way: its height is what the board says now, not what it was)
      for (const it of items) [it.el.style.transform, it.el.style.width, it.el.style.height] = [it.style[0], it.style[1], it.el.dataset['h'] ?? it.style[2]];
      glideEnd.current = null;
      setGliding(false);
    };
    // the clock is read here, not taken from the frame: a frame's timestamp can come from another origin
    const frame = () => {
      const p = Math.min(1, Math.max(0, (performance.now() - t0) / GLIDE_MS));
      const e = 1 - Math.pow(1 - p, 3);
      const k = zoomRef.current;
      const b = board.getBoundingClientRect();
      const at = new Map<string, Box>();
      for (const it of items) {
        const fx = (it.from.left - b.left) / k;
        const fy = (it.from.top - b.top) / k;
        const fw = it.from.width / k;
        const fh = it.from.height / k;
        const box = { x: fx + (it.to.x - fx) * e, y: fy + (it.to.y - fy) * e, w: fw + (it.to.w - fw) * e, h: fh + (it.to.h - fh) * e };
        it.el.style.transform = `translate(${box.x - it.to.x}px, ${box.y - it.to.y}px)`;
        it.el.style.width = `${box.w}px`;
        it.el.style.height = `${box.h}px`;
        at.set(it.id, box);
      }
      if (glideSvg.current) glideSvg.current.innerHTML = glideLinks(at, from.hy + (hyTo - from.hy) * e);
      if (p < 1) raf = requestAnimationFrame(frame);
      else done();
    };
    glideEnd.current = done;
    frame(); // the first frame before the browser paints: nothing flashes at its new spot
    // runs for the commit that switched layouts, or folded; the refs carry the rest
  }, [layout, folded]);
  useEffect(() => () => glideEnd.current?.(), []);
  /** The glide's own layer of links, where the layout's own links lie (over the rows and groups,
   *  under the cards) while those wait. `top` lifts it to the board's origin from inside
   *  Structured's layer, so it draws in the board's own units. */
  const glideLayer = (w: number, h: number, top = 0) =>
    gliding ? <svg ref={glideSvg} className="px-rf-edges px-rf-glide" style={{ top }} width={w} height={h} aria-hidden="true" /> : null;

  // --- pointer plumbing -------------------------------------------------------------------
  /** Free flow: each stretched milestone's glass (as it is being stretched, too), for the board to make room for. */
  const stretchedGlass = (): Box[] =>
    model.milestones.flatMap((m) => {
      const grow = drag && drag.kind === 'fmsz' && drag.moved && drag.mid === m.id ? growBy(drag.base, drag.edge, drag.dx, drag.dy) : msGrow(m.id);
      if (!grow) return [];
      const b = msGlass([...msCards(m.id).map((id) => free.proj.get(id)!), ...msDecs(m.id).map((id) => free.dec.get(id)!)], grow);
      return b ? [b] : [];
    });
  /**
   * Free flow: the outlines of what `d` carries: each card, diamond or pentagon, and the glass
   * of a milestone that moves, stretches or follows its last project along. With `landed`,
   * where they came to rest after it was let go (any glass they are now in included).
   */
  const carriedBoxes = (d: Drag | null, landed = false): Box[] => {
    if (!d || !d.moved || !isCarry(d)) return [];
    const ids = d.kind === 'fcards' || d.kind === 'fms' ? d.ids : [];
    const decs = d.kind === 'fms' ? d.decs : d.kind === 'fdec' ? [d.id] : [];
    const by = (q: Point, on: boolean): Point => (on && !landed && d.kind !== 'fmsz' ? { x: Math.max(8, q.x + d.dx), y: Math.max(8, q.y + d.dy) } : q);
    const boxes: Box[] = [];
    const add = (q: Point | undefined, w: number, h: number) => {
      if (q) boxes.push({ ...by(q, true), w, h });
    };
    for (const id of ids) add(free.proj.get(id), F.W, F.H);
    for (const id of decs) add(free.dec.get(id), F.W, F.H);
    if (d.kind === 'fout') add(free.out.get(d.id), O.W, O.H);
    for (const m of model.milestones) {
      const own = (d.kind === 'fms' || d.kind === 'fmsz') && d.mid === m.id;
      const cards = msCards(m.id);
      const mdecs = msDecs(m.id);
      const inIt = [...cards.map((id) => ids.includes(id)), ...mdecs.map((id) => decs.includes(id))];
      // while it is carried, a glass goes along only when nothing is left in it to stay round
      if (!own && !(landed ? inIt.some(Boolean) : inIt.length > 0 && inIt.every(Boolean))) continue;
      const grow = d.kind === 'fmsz' && !landed ? growBy(d.base, d.edge, d.dx, d.dy) : msGrow(m.id);
      const glass = msGlass([...cards.map((id) => by(free.proj.get(id)!, ids.includes(id))), ...mdecs.map((id) => by(free.dec.get(id)!, decs.includes(id)))], grow);
      if (glass) boxes.push(glass);
    }
    return boxes;
  };
  const rightOf = (boxes: readonly Box[]) => boxes.reduce((r, b) => Math.max(r, b.x + b.w), -Infinity);
  const carried = carriedBoxes(drag);
  /** What the roadmap itself takes (Fit goes by this)… */
  const needSize = layout === 'free' ? freeBoardSize(free, drag, [...stretchedGlass(), ...carried]) : { w: sboard.boardW, h: sBoardH + offY, vx: 0, vh: 0 };
  /**
   * …with the room a drag to the right has added. That room stays, through the rest of the drag
   * and after it, until something is pulled over to the left half of the canvas (closeRoom, in
   * the drag's frame loop below): the board never shrinks under a card on its way back.
   */
  const keptRoom = useRef({ id: roadmap.id, vx: 0 });
  if (keptRoom.current.id !== roadmap.id) keptRoom.current = { id: roadmap.id, vx: 0 };
  const needVx = useRef(0);
  needVx.current = needSize.vx;
  useLayoutEffect(() => {
    if (layout === 'free' && drag?.moved) keptRoom.current.vx = Math.max(keptRoom.current.vx, needSize.vx);
  });
  const contentSize = (() => {
    if (layout !== 'free') return needSize;
    const vx = Math.max(needSize.vx, keptRoom.current.vx);
    return { ...needSize, vx, w: vx + F.VW + 24 };
  })();
  /** …and the board, which never ends short of the canvas at any zoom: its lanes (or its dots)
   *  run to the window's edges and the vision runs down to its foot. */
  const boardSize = (() => {
    const w = Math.max(contentSize.w, room.w / zoom);
    const h = Math.max(contentSize.h, room.h / zoom);
    return { w, h, vx: contentSize.vx, vh: layout === 'free' ? h - 48 : 0 };
  })();
  /** The canvas's padding, in board units: lanes bleed through it so no strip of page shows. */
  const bleed = { l: room.pl / zoom, r: room.pr / zoom, b: room.pb / zoom };
  /** Free flow: where the vision door stands, at the board's right end. It scrolls and zooms with the board. */
  const fVx = boardSize.vx;
  const fVxRef = useRef(fVx);
  fVxRef.current = fVx;
  /** Where the door would stand at the canvas's visible right edge (the board's own end until that is known). */
  const edgeVx = (right: number) => (Number.isFinite(right) ? right - F.VW - 24 : boardSize.vx);
  /** The pointer in board units — Structured's below the gate band, where its rows are laid out. */
  const pt = (e: { clientX: number; clientY: number }): Point => {
    const el = boardRef.current;
    if (!el) return { x: 0, y: 0 };
    const r = el.getBoundingClientRect();
    const k = r.width / boardSize.w || 1;
    return { x: (e.clientX - r.left) / k, y: (e.clientY - r.top) / k - (layout === 'structured' ? offY : 0) };
  };
  /**
   * A click on empty board puts the selection down. "Empty" is decided where the press
   * started: the board captures the pointer, so the click itself lands on the board even
   * when it began on a card. A press that moved (a pan, a box select) is not a click.
   */
  const emptyDown = useRef<{ x: number; y: number } | null>(null);
  const onBoardDown = (e: ReactPointerEvent) => {
    endGlide();
    const t = e.target as Element;
    emptyDown.current = t.closest?.('button, a, input, textarea, select, .px-rf-card, .px-rf-fcard, .px-rf-chip, .px-rf-group, .px-rf-msrect, .px-rf-opent, .px-rf-dec') ? null : { x: e.clientX, y: e.clientY };
  };
  const onBoardClick = (e: { clientX: number; clientY: number }) => {
    const d = emptyDown.current;
    emptyDown.current = null;
    // (picking for the link tool or a milestone, a click that misses a card changes nothing)
    if (linkMode || picking || !d || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4) return;
    if (sel.kind !== 'none' || multi.length > 0) clearSel();
  };
  /** The link tool: the first card picked comes first, the second waits on it. */
  const linkPick = (id: string) => {
    if (!linkFrom) {
      setLinkFrom(id);
      return;
    }
    if (linkFrom === id) return setLinkFrom(null);
    void addLink(linkFrom, id).then((ok) => {
      if (ok) setLinkFrom(null);
    });
  };
  const capture = (e: ReactPointerEvent) => {
    try {
      boardRef.current?.setPointerCapture(e.pointerId);
    } catch {
      /* synthetic events have no pointer to capture */
    }
  };
  const begin = (d: Drag) => {
    dragRef.current = d;
    // the board holds its width from the moment something is picked up
    if (layout === 'free') keptRoom.current.vx = Math.max(keptRoom.current.vx, needVx.current);
    if (settle) setSettle(null);
  };
  const isDouble = (id: string, p: Point) => {
    const now = Date.now();
    const last = lastDown.current;
    lastDown.current = { id, t: now, x: p.x, y: p.y };
    if (last && last.id === id && now - last.t < 380 && Math.hypot(last.x - p.x, last.y - p.y) < 8) {
      lastDown.current = null;
      return true;
    }
    return false;
  };
  const sCardAt = (p: Point) => sboard.cards.find((c) => p.x >= c.x && p.x <= c.x + c.w && p.y >= c.y && p.y <= c.y + c.h);
  /** The decision whose diamond is under `p` (Structured, then Free flow). */
  const sDecAt = (p: Point) => sboard.decisions.find((d) => p.x >= d.x && p.x <= d.x + d.w && p.y >= d.y && p.y <= d.y + d.h)?.id ?? null;
  const fDecAt = (p: Point) => [...free.dec].find(([, q]) => p.x >= q.x && p.x <= q.x + F.W && p.y >= q.y && p.y <= q.y + F.H)?.[0] ?? null;
  /** A path's dot pressed on decision `id`'s diamond: dragged onto a project it starts the path; a click adds one. */
  const decPortDown = (e: ReactPointerEvent, id: string, branch: DecisionBranch) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    commitEdit();
    capture(e);
    const p = pt(e);
    begin({ kind: 'dlink', id, branch, start: p, moved: false, x: p.x, y: p.y, over: null });
  };
  /** Free flow: a press on a diamond takes hold of it (a click opens its details). */
  const fDecDown = (e: ReactPointerEvent, id: string) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    commitEdit();
    capture(e);
    begin({ kind: 'fdec', id, start: pt(e), dx: 0, dy: 0, moved: false, over: null });
  };
  const sLaneAt = (p: Point) => sboard.lanes.find((l) => p.y >= l.top && p.y < l.top + l.h && p.x <= sboard.capX + sPinDx(viewRight.get()) - 8);
  const fCardAt = (p: Point, except: string) =>
    [...free.proj].find(([id, q]) => id !== except && p.x >= q.x && p.x <= q.x + F.W && p.y >= q.y && p.y <= q.y + F.H)?.[0];
  /** Free flow: each milestone's glass round its projects and decisions (stretched as it was), leaving out what is being dragged. */
  const msBoxes = (dragIds: readonly string[]) =>
    model.milestones.map((m) => {
      const still = [
        ...msCards(m.id).filter((id) => !dragIds.includes(id)).map((id) => free.proj.get(id)!),
        ...msDecs(m.id).filter((id) => !dragIds.includes(id)).map((id) => free.dec.get(id)!),
      ];
      return { id: m.id, box: msGlass(still, msGrow(m.id)) };
    });
  /** Structured: the outcome whose cap (right of the rows) is under `p`. */
  const sCapAt = (p: Point) => {
    const dx = sPinDx(viewRight.get());
    // (one that is true is a thin row: its name, left of a small pentagon)
    return sboard.caps.find((c) => p.x >= c.x + dx - (c.thin ? S.CAPW : 0) && p.x <= c.x + dx + S.CAPW && Math.abs(p.y - c.cy) <= (c.thin ? 17 : S.H / 2))?.outcome.id ?? null;
  };
  /** Free flow: the outcome whose pentagon is under `p`. */
  const fOutAt = (p: Point) => {
    for (const [id, q] of free.out) if (outcomeSdf(p.x - q.x, p.y - q.y) <= 6) return id;
    return null;
  };
  /** Free flow: the smallest milestone box under `p` (with `margin`), its dragged projects left out. */
  const msAt = (p: Point, dragIds: readonly string[], margin = 0) => {
    let best: { id: string; box: Box } | null = null;
    for (const f of msBoxes(dragIds)) if (f.box && inBox(f.box, p, margin) && (!best || f.box.w * f.box.h < best.box.w * best.box.h)) best = { id: f.id, box: f.box };
    return best?.id ?? null;
  };
  // structured
  const sCardDown = (e: ReactPointerEvent, id: string) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    commitEdit();
    capture(e);
    const p = pt(e);
    const c = sboard.byId.get(id)!;
    // a tick is carried as the card it is, held by its middle
    begin({ kind: 'scard', id, start: p, off: c.tick ? { x: S.W / 2, y: S.H / 2 } : { x: p.x - c.x, y: p.y - c.y }, moved: false, shift: e.shiftKey });
  };
  const portDown = (e: ReactPointerEvent, id: string, side: 'l' | 'r', kind: 'slink' | 'flink') => {
    if (e.button !== 0) return;
    e.stopPropagation();
    commitEdit();
    capture(e);
    const p = pt(e);
    // Nothing is picked yet: a drag must not slide the details sheet in (and pan the board
    // away from where the link is going). A press that never moves picks it on release.
    begin({ kind, id, side, start: p, moved: false, x: p.x, y: p.y, over: null, outcome: null, dec: null });
  };

  // free flow
  const fBoardDown = (e: ReactPointerEvent) => {
    if (e.button !== 0 || picking) return; // a milestone picking: a press that misses a card changes nothing
    commitEdit();
    const p = pt(e);
    if (isDouble('bg', p)) {
      void addProject({ outcomeId: null, at: { x: p.x - F.W / 2, y: p.y - F.H / 2 } });
      return;
    }
    capture(e);
    begin({ kind: 'marquee', x0: p.x, y0: p.y, x1: p.x, y1: p.y, base: e.shiftKey ? multi : [], start: p, moved: false });
    if (!e.shiftKey) clearSel();
  };
  const fCardDown = (e: ReactPointerEvent, id: string) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    commitEdit();
    if (linkMode) return linkPick(id);
    const p = pt(e);
    // A milestone picking: the card is added on release (a drag still moves it).
    if (!picking && isDouble(id, p)) {
      dragRef.current = null;
      startEdit({ id, kind: 'project', draft: title(id) });
      return;
    }
    if (!picking && e.shiftKey) {
      const ids = multi.includes(id) ? multi.filter((x) => x !== id) : [...multi, id];
      setMulti(ids);
      if (ids.length === 1) setSel({ kind: 'project', id: ids[0]! });
      else if (ids.length === 0) setSel({ kind: 'none' });
      return;
    }
    const ids = !picking && multiOn && multi.includes(id) ? multi : [id];
    // Nothing is picked yet: dragging a card must not slide its details sheet in.
    // A press that never moves picks it on release.
    capture(e);
    begin({ kind: 'fcards', ids, start: p, dx: 0, dy: 0, moved: false, clickId: id, over: null });
  };
  /**
   * A press anywhere on a milestone's glass takes hold of it: dragging moves it with all its
   * projects. A press that never moves picks it on release (its details slide in then, not
   * while it is being moved).
   */
  const fMsDown = (e: ReactPointerEvent, mid: string) => {
    if (e.button !== 0 || picking) return;
    e.stopPropagation();
    commitEdit();
    const p = pt(e);
    capture(e);
    begin({ kind: 'fms', mid, ids: msCards(mid), decs: msDecs(mid), start: p, dx: 0, dy: 0, moved: false });
  };
  /** A press on one of a milestone's glass edges (or corners): dragging stretches its glass that way; a click picks it. */
  const fMsGripDown = (e: ReactPointerEvent, mid: string, edge: GlassEdge) => {
    if (e.button !== 0 || picking) return;
    e.stopPropagation();
    commitEdit();
    capture(e);
    begin({ kind: 'fmsz', mid, edge, base: msGrow(mid), start: pt(e), dx: 0, dy: 0, moved: false });
  };
  /** A press on an outcome's pentagon: drag to move it, click to pick it, double-click to rename it. */
  const fOutDown = (e: ReactPointerEvent, id: string) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    commitEdit();
    const p = pt(e);
    if (isDouble(`o${id}`, p)) {
      dragRef.current = null;
      startEdit({ id, kind: 'outcome', draft: outcomeById(id)?.name ?? '' });
      return;
    }
    capture(e);
    begin({ kind: 'fout', id, start: p, dx: 0, dy: 0, moved: false });
  };  const fEdgeDown = (e: ReactPointerEvent, key: string) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    commitEdit();
    setSel({ kind: 'link', key });
    setMulti([]);
  };

  const onMove = (e: ReactPointerEvent) => {
    if (!dragRef.current) return;
    lastPtr.current = { x: e.clientX, y: e.clientY };
    moveTo(e);
  };
  /** Moves the drag to the pointer at client point `c` (also after the board has auto-panned under
   *  a still pointer: `now`, so what is carried and the board move in the same frame). */
  const moveTo = (c: { clientX: number; clientY: number }, now = false) => {
    const d = dragRef.current;
    if (!d) return;
    const p = pt(c);
    if (!d.moved && Math.hypot(p.x - d.start.x, p.y - d.start.y) < 5) return;
    // the move that lifts it shows at once; later ones are drawn once per frame
    const lifting = !d.moved;
    d.moved = true;
    // Lifting a card, a milestone, an outcome or a diamond puts away whatever details sheet was open: no
    // menu stands over the board while something is carried. (A multi-selection carried as
    // one keeps its selection; picking for a milestone or a decision keeps its panel.)
    const carries = d.kind === 'fms' || d.kind === 'fout' || d.kind === 'fdec' || d.kind === 'scard' || (d.kind === 'fcards' && d.ids.length === 1);
    if (lifting && carries && !picking && !linkMode && (sel.kind !== 'none' || multi.length > 0)) clearSel();
    if (d.kind === 'scard') {
      const l = sLaneAt(p);
      d.x = p.x - d.off.x;
      d.y = p.y - d.off.y;
      d.lane = l ? l.id : null;
    } else if (d.kind === 'slink' || d.kind === 'flink') {
      d.x = p.x;
      d.y = p.y;
      d.over = (d.kind === 'slink' ? sCardAt(p)?.id : fCardAt(p, d.id)) ?? null;
      if (d.over === d.id) d.over = null;
      d.dec = d.over ? null : d.kind === 'slink' ? sDecAt(p) : fDecAt(p);
      d.outcome = d.over || d.dec ? null : d.kind === 'slink' ? sCapAt(p) : fOutAt(p);
    } else if (d.kind === 'dlink') {
      d.x = p.x;
      d.y = p.y;
      d.over = (layout === 'structured' ? sCardAt(p)?.id : fCardAt(p, '')) ?? null;
    } else if (d.kind === 'fdec') {
      d.dx = p.x - d.start.x;
      d.dy = p.y - d.start.y;
      d.over = msAt(p, [d.id], 28);
    } else if (d.kind === 'fmsz') {
      d.dx = p.x - d.start.x;
      d.dy = p.y - d.start.y;
    } else if (d.kind === 'fcards') {
      d.dx = p.x - d.start.x;
      d.dy = p.y - d.start.y;
      d.over = msAt(p, d.ids, 28);
    } else if (d.kind === 'fms' || d.kind === 'fout') {
      d.dx = p.x - d.start.x;
      d.dy = p.y - d.start.y;
    } else if (d.kind === 'marquee') {
      d.x1 = p.x;
      d.y1 = p.y;
    }
    if (lifting || now || typeof requestAnimationFrame !== 'function') {
      if (dragRafRef.current) {
        cancelAnimationFrame(dragRafRef.current);
        dragRafRef.current = 0;
      }
      if (now) flushSync(() => setDrag({ ...d } as Drag));
      else setDrag({ ...d } as Drag);
    } else if (!dragRafRef.current) {
      dragRafRef.current = requestAnimationFrame(() => {
        dragRafRef.current = 0;
        if (dragRef.current) setDrag({ ...dragRef.current } as Drag);
      });
    }
  };

  const onUp = (e: ReactPointerEvent) => {
    if (dragRafRef.current) {
      cancelAnimationFrame(dragRafRef.current);
      dragRafRef.current = 0;
    }
    const d = dragRef.current;
    dragRef.current = null;
    setDrag(null);
    if (!d) return;
    if (layout === 'free' && isCarry(d) && d.moved) {
      const right = rightOf(carriedBoxes(d));
      if (Number.isFinite(right)) setLanded({ d, right });
      // let go in the left half with room still to give back: what is out of sight goes, nothing on screen moves
      if (acrossCanvas(e.clientX) < 0.5) keptRoom.current.vx = Math.max(needVx.current, Math.min(keptRoom.current.vx, edgeVx(viewRight.get())));
    }
    const p = pt(e);
    if (d.kind === 'scard') {
      if (!d.moved) {
        if (linkMode) return linkPick(d.id);
        if (picking) return boardPick(d.id);
        if (d.shift) {
          const ids = multi.includes(d.id) ? multi.filter((x) => x !== d.id) : [...multi, d.id];
          setMulti(ids);
          if (ids.length === 1) setSel({ kind: 'project', id: ids[0]! });
          return;
        }
        pick(d.id);
        return;
      }
      const lane = sLaneAt(p);
      if (!lane) return;
      const target = lane.id === NONE_LANE ? null : lane.id;
      if ((card(d.id)?.outcomeId ?? null) === target) {
        say('Phases come from the links. Drag a card’s blue dot onto another card to change the order.');
        return;
      }
      void setOutcome(d.id, target).then(() =>
        say(target ? `“${title(d.id)}” now delivers “${outcomeById(target)?.name || tr('that outcome')}”.` : `“${title(d.id)}${tr('” no longer delivers an outcome.')}`),
      );
      return;
    }
    if ((d.kind === 'slink' || d.kind === 'flink') && d.moved && d.outcome) {
      void deliverByLink(d.id, d.outcome);
      return;
    }
    if ((d.kind === 'slink' || d.kind === 'flink') && d.moved && d.dec) {
      void joinDecision(d.dec, d.id, d.side);
      return;
    }
    if (d.kind === 'dlink') {
      if (d.moved && !d.over && layout === 'structured') return say(tr('Drop the path’s dot on the project it starts, or click it for a new one.'));
      // a click adds a new project on the path, beside the diamond (in Free flow, where it was let go)
      const q = free.dec.get(d.id);
      const at = d.moved ? { x: p.x - 12, y: p.y - F.H / 2 } : q && { x: q.x + F.COLP, y: q.y + (d.branch === 'a' ? -F.ROW / 2 : F.ROW / 2) };
      void startPath(d.id, d.branch, d.over, layout === 'free' ? at : undefined);
      return;
    }
    if (d.kind === 'fdec') {
      if (!d.moved) {
        // a milestone picking what is in it: a click on a diamond puts it in (or takes it out)
        if (selM && msMode === 'in') return msPickDecision(selM.id, d.id);
        return pickDecision(d.id);
      }
      const q = free.dec.get(d.id);
      if (!q) return;
      // it settles on the nearest spot clear of everything else on the board
      const at = clearNear({ x: q.x + d.dx, y: q.y + d.dy }, boardObstacles(free, [d.id]));
      // held until it syncs, so it glides from the pointer to its spot instead of flashing back first
      setPendingDec((m) => new Map(m).set(d.id, at));
      settleFor({ gid: d.id, ids: [], absorbed: [] });
      void (async () => {
        await patchDecision(d.id, at);
        // one still blank was never written, so no milestone can hold it
        if (!decisionsNow().some((x) => x.id === d.id)) return;
        const m = d.over ? msNow(d.over) : undefined;
        if (!m || (m.decisionIds ?? []).includes(d.id)) return;
        await patchMilestone(m.id, { decisionIds: [...(m.decisionIds ?? []), d.id] });
        say(`${decName(decisionsNow().find((x) => x.id === d.id) ?? { question: '' })} now in “${m.name || tr('the milestone')}”.`);
      })();
      return;
    }
    if (d.kind === 'fmsz') {
      if (!d.moved) {
        setSel({ kind: 'milestone', id: d.mid });
        setMulti([]);
        return;
      }
      void patchMilestone(d.mid, { grow: growBy(d.base, d.edge, d.dx, d.dy) });
      return;
    }
    if (d.kind === 'slink') {
      if (!d.moved) {
        if (linkMode) return linkPick(d.id);
        return boardPick(d.id);
      }
      const over = sCardAt(p);
      if (!over || over.id === d.id) return say(tr('Drop the dot on another project to link them, on a decision, or on an outcome for it to deliver.'));
      void (d.side === 'r' ? addLink(d.id, over.id) : addLink(over.id, d.id));
      return;
    }
    if (d.kind === 'marquee') {
      const x0 = Math.min(d.x0, d.x1), x1 = Math.max(d.x0, d.x1), y0 = Math.min(d.y0, d.y1), y1 = Math.max(d.y0, d.y1);
      if (x1 - x0 < 4 && y1 - y0 < 4) return;
      const hit = [...free.proj].filter(([, q]) => q.x < x1 && q.x + F.W > x0 && q.y < y1 && q.y + F.H > y0).map(([id]) => id);
      const ids = [...d.base, ...hit.filter((id) => !d.base.includes(id))];
      setMulti(ids);
      if (ids.length === 1) setSel({ kind: 'project', id: ids[0]! });
      return;
    }
    if (d.kind === 'fcards') {
      if (!d.moved) return boardPick(d.clickId);
      void dropCards(d);
      return;
    }
    if (d.kind === 'fms') {
      if (!d.moved) {
        setSel({ kind: 'milestone', id: d.mid });
        setMulti([]);
        return;
      }
      dropMilestone(d);
      return;
    }
    if (d.kind === 'fout') {
      if (!d.moved) {
        setSel({ kind: 'outcome', id: d.id });
        setMulti([]);
        return;
      }
      const q = free.out.get(d.id);
      if (!q) return;
      // on the nearest spot clear of everything else on the board
      const at = clearNear({ x: q.x + d.dx, y: q.y + d.dy }, boardObstacles(free, [d.id]), { w: O.W, h: O.H });
      // held until it syncs, so it glides from the pointer to its spot instead of jumping back first
      setPendingOut((m) => new Map(m).set(d.id, at));
      settleFor({ gid: d.id, ids: [], absorbed: [] });
      void (async () => {
        await pinAll();
        await patchOutcome(d.id, at);
      })();
      return;
    }

    // flink
    const src = card(d.id);
    const at = free.proj.get(d.id);
    if (!src || !at) return;
    if (!d.moved) {
      const x = Math.max(8, at.x + (d.side === 'r' ? F.COLP : -F.COLP));
      let y = at.y;
      const all = [...free.proj.values()];
      for (let i = 0; i < 12 && all.some((q) => Math.abs(q.x - x) < F.W + 8 && Math.abs(q.y - y) < F.H + 8); i++) y += F.ROW;
      void addProject({ outcomeId: src.outcomeId, at: { x, y }, ...(d.side === 'r' ? { after: d.id } : { before: d.id }) });
      return;
    }
    if (d.over) {
      void (d.side === 'r' ? addLink(d.id, d.over) : addLink(d.over, d.id));
      return;
    }
    void addProject({
      outcomeId: src.outcomeId,
      at: { x: d.side === 'r' ? p.x - 12 : p.x - F.W + 12, y: p.y - F.H / 2 },
      ...(d.side === 'r' ? { after: d.id } : { before: d.id }),
    });
  };
  const onCancel = () => {
    dragRef.current = null;
    setDrag(null);
  };

  // Dragging toward a border of the canvas (a dot, a card, a group, a selection box) pans the
  // board that way: slowly as the pointer nears the edge, faster the closer it gets, full speed
  // past it. The edges are where the board is visible: under the top and bottom islands, and
  // left of the details sheet while it is open.
  const moveRef = useRef(moveTo);
  moveRef.current = moveTo;
  const panEdges = useRef({ sheet: false });
  panEdges.current = { sheet: multi.length > 1 || sel.kind !== 'none' };
  const dragging = !!drag?.moved && view === 'flow';
  /** How far across the visible canvas client x is: 0 its left edge, 1 its right (the details sheet's left while open). */
  const acrossCanvas = (x: number) => {
    const r = scrollRef.current?.getBoundingClientRect();
    const w = r ? r.width - (panEdges.current.sheet ? INSET.SHEET : 0) : 0;
    return r && w > 0 ? (x - r.left) / w : 1;
  };
  /** The frame loop's share of closeRoom: gives back room while a carry is held in the left half. Returns the furthest the board can then scroll, or null when nothing changed. */
  const giveRoomBack = (x: number, dt: number): number | null => {
    const d = dragRef.current;
    const vp = scrollRef.current;
    if (layout !== 'free' || !d || !isCarry(d) || !vp) return null;
    const kept = keptRoom.current.vx;
    const next = closeRoom(kept, needVx.current, acrossCanvas(x), dt, zoom);
    if (next >= kept) return null;
    keptRoom.current.vx = next;
    const w = Math.max(next + F.VW + 24, room.w / zoom) * zoom;
    return Math.max(0, w + room.pl + room.pr - vp.clientWidth);
  };
  const giveRef = useRef(giveRoomBack);
  giveRef.current = giveRoomBack;
  useEffect(() => {
    if (!dragging) return;
    let raf = 0;
    let last = performance.now();
    const step = (t: number) => {
      raf = requestAnimationFrame(step);
      const dt = Math.min(50, Math.max(0, t - last));
      last = t;
      const vp = scrollRef.current;
      const at = lastPtr.current;
      if (!vp || !at || !dragRef.current) return;
      const r = vp.getBoundingClientRect();
      const v = edgePan(at, {
        left: r.left,
        right: r.right - (panEdges.current.sheet ? INSET.SHEET : 0),
        top: r.top + INSET.T,
        bottom: Math.min(r.bottom, window.innerHeight) - INSET.B,
      });
      const max = giveRef.current(at.x, dt);
      if (v.x === 0 && v.y === 0 && max === null) return;
      const l0 = vp.scrollLeft;
      const t0 = vp.scrollTop;
      vp.scrollLeft = Math.min(l0 + v.x, max ?? Infinity);
      vp.scrollTop = t0 + v.y;
      // the board slid (or narrowed) under a still pointer: what it is over has changed
      if (vp.scrollLeft !== l0 || vp.scrollTop !== t0 || max !== null) moveRef.current({ clientX: at.x, clientY: at.y }, true);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [dragging]);

  // Let go near the vision, or past where it stood: the door doesn't come back down on it. It
  // waits clear of it until its own place at the board's end is clear of it too. A press or a
  // wheel ends that at once.
  const landedRight = useRef(() => -Infinity);
  landedRight.current = () => rightOf(carriedBoxes(landed?.d ?? null, true));
  const landedDrag = landed?.d ?? null;
  useEffect(() => {
    const vp = scrollRef.current;
    if (!landedDrag || !vp || typeof requestAnimationFrame !== 'function') return;
    const still = prefersReducedMotion();
    const t0 = performance.now();
    let last = t0;
    let raf = 0;
    const end = () => {
      cancelAnimationFrame(raf);
      setLanded(null);
    };
    const step = (t: number) => {
      raf = requestAnimationFrame(step);
      const dt = Math.min(50, Math.max(0, t - last));
      last = t;
      const goal = landedRight.current();
      const vx = fVxRef.current;
      if (!Number.isFinite(goal)) return end();
      // it may still be gliding to its spot: the door holds for the further right of the two until it is there
      const gliding = !still && t - t0 < 440;
      const held = landedHold.current;
      const next = gliding ? Math.max(held, goal) : still || Math.abs(held - goal) < 0.5 ? goal : held + (goal - held) * (1 - Math.exp(-dt / 110));
      if (doorPush(vx, next) < 0.5 && doorPush(vx, goal) < 0.5) return end();
      if (next !== held) {
        landedHold.current = next;
        setLanded((l) => l && { ...l, right: next });
      } else if (!gliding) end();
    };
    raf = requestAnimationFrame(step);
    vp.addEventListener('wheel', end, { passive: true });
    vp.addEventListener('pointerdown', end, true);
    return () => {
      cancelAnimationFrame(raf);
      vp.removeEventListener('wheel', end);
      vp.removeEventListener('pointerdown', end, true);
    };
  }, [landedDrag]);

  const dropCards = async (d: Extract<Drag, { kind: 'fcards' }>) => {
    // Free while it was dragged; let go, it lands on the grid. A selection moves as one: the card
    // that was grabbed snaps, the rest keep their places around it. The spots are set before any
    // write is awaited, so the cards glide straight from the pointer to them.
    const a = free.proj.get(d.clickId) ?? free.proj.get(d.ids[0]!)!;
    const sdx = snap(a.x + d.dx) - a.x;
    const sdy = snap(a.y + d.dy) - a.y;
    const pinned = pinAll(d.ids);
    settleFor({ gid: null, ids: d.ids, absorbed: [] });
    // Nothing settles on top of anything else (a card, a diamond, a pentagon, in a milestone or
    // not): a card let go over one takes the nearest clear spot. The rest of a selection keep
    // their places around the grabbed one wherever they are clear.
    const others = boardObstacles(free, d.ids);
    const settled: Point[] = [];
    const placed = d.ids.map((id) => {
      const q = free.proj.get(id)!;
      const s = clearNear({ x: Math.max(8, q.x + sdx), y: Math.max(8, q.y + sdy) }, [...others, ...settled]);
      settled.push(s);
      return place(id, s, true);
    });
    await pinned;
    await Promise.all(placed);
    // Let go on a milestone's glass: they join it (taken out of one only from its details).
    const m = d.over ? milestonesNow().find((x) => x.id === d.over) : undefined;
    if (!m) return;
    const joining = d.ids.filter((id) => !m.projectIds.includes(id));
    if (!joining.length) return;
    await patchMilestone(m.id, { projectIds: [...m.projectIds, ...joining] });
    say(`${joining.length === 1 ? `“${title(joining[0]!)}”` : `${joining.length}${tr(' projects:')}`} now in “${m.name || tr('the milestone')}”.`);
  };
  /**
   * A milestone let go. It moves as one: a single shift on the grid, taken from its box's corner,
   * so its projects keep their places inside it. Any other project it now covers (at least
   * ABSORB_SHARE of the card) it takes in, each sliding to the nearest spot clear of its cards
   * (slotNear) as it melts up through the glass; any it only clips, it glides aside from
   * (clearOf). Every spot is set before a write is awaited.
   */
  const dropMilestone = (d: Extract<Drag, { kind: 'fms' }>) => {
    const at = (id: string) => free.proj.get(id)!;
    const atDec = (id: string) => free.dec.get(id)!;
    const grow = msGrow(d.mid);
    const from = msGlass([...d.ids.map(at), ...d.decs.map(atDec)], grow);
    if (!from) return;
    const sdx = snap(from.x + d.dx) - from.x;
    const sdy = snap(from.y + d.dy) - from.y;
    const moved = d.ids.map((id) => ({ id, x: at(id).x + sdx, y: at(id).y + sdy }));
    const movedDecs = d.decs.map((id) => ({ id, x: atDec(id).x + sdx, y: atDec(id).y + sdy }));
    const dropped = msGlass([...moved, ...movedDecs], grow)!;
    const others = flow.cards.filter((c) => !d.ids.includes(c.id) && free.proj.has(c.id));
    const absorbed = others.filter((c) => coverShare(dropped, at(c.id)) >= ABSORB_SHARE).map((c) => c.id);
    // each one taken in slides to the nearest spot clear of the milestone's cards (and the rest), as it melts in
    // the outcome pentagons and the diamonds outside it stand in the way too: nothing settles on one, and the glass moves off them
    const pents = [...free.out.values()].map((q) => ({ ...q, w: O.W, h: O.H }));
    const loose = [...free.dec].filter(([id]) => !d.decs.includes(id)).map(([, q]) => q);
    const rest = [...others.filter((c) => !absorbed.includes(c.id)).map((c) => at(c.id)), ...pents, ...loose];
    const held: { id: string; x: number; y: number }[] = [...moved];
    for (const id of absorbed) held.push({ id, ...slotNear(at(id), [...held, ...movedDecs, ...rest], moved) });
    const push = clearOf(msGlass([...held, ...movedDecs], grow)!, rest);

    const pinned = pinAll(d.ids);
    settleFor({ gid: d.mid, ids: [...held.map((h) => h.id), ...d.decs], absorbed });
    const writes: Promise<unknown>[] = [pinned];
    for (const h of held) writes.push(place(h.id, { x: h.x + push.x, y: h.y + push.y }, true));
    if (movedDecs.length) {
      const spots = new Map(movedDecs.map((h) => [h.id, { x: Math.max(8, h.x + push.x), y: Math.max(8, h.y + push.y) }]));
      setPendingDec((m) => new Map([...m, ...spots]));
      writes.push(saveDecisions(decisionsNow().map((x) => (spots.has(x.id) ? { ...x, ...spots.get(x.id)! } : x))));
    }
    if (!absorbed.length) return;
    void (async () => {
      await Promise.all(writes);
      const m = milestonesNow().find((x) => x.id === d.mid);
      if (!m) return;
      await patchMilestone(d.mid, { projectIds: [...m.projectIds, ...absorbed.filter((id) => !m.projectIds.includes(id))] });
      say(`${absorbed.length === 1 ? `“${title(absorbed[0]!)}”` : `${absorbed.length}${tr(' projects:')}`} now in “${m.name || tr('the milestone')}”.`);
    })();
  };

  // keyboard
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const tag = (t?.tagName ?? '').toLowerCase();
      if (editRef.current || tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (!t?.closest?.('[data-testid="rf"]') && t !== document.body) return;
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (!multiOn && !selL?.edge && !selP) return;
        e.preventDefault();
        if (multiOn) void deleteProjects(multi);
        else if (selL?.edge) void removeLink(selL);
        else if (selP) void deleteProjects([selP.id]);
        return;
      }
      if (e.key === 'Escape') {
        onCancel();
        if (linkMode) setLinkMode(false);
        else if (msMode) setMsPick(null);
        else if (decMode) setDecPick(null);
        else clearSel();
        return;
      }
      if (e.key === 'Enter' && layout === 'free' && selP && !multiOn && t?.classList.contains('px-rf-body')) {
        e.preventDefault();
        startEdit({ id: selP.id, kind: 'project', draft: selP.title });
        return;
      }
      // The canvas's keys: P project, O outcome, M milestone, D decision, L link, F fit, 0 back to 100%, + / − zoom.
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
      const k = e.key.toLowerCase();
      if (k === 'p') addProjectFromDock();
      else if (k === 'o') void addOutcome(multiOn ? multi : []);
      else if (k === 'm') void addMilestone(multiOn ? multi : []);
      else if (k === 'd') void addDecision(multiOn ? multi : selP ? [selP.id] : []);
      else if (k === 'l' && view === 'flow') setLinkMode(!linkMode);
      else if (k === 'f') zp.fit();
      else if (k === '0') zp.reset();
      else if (k === '=' || k === '+') zp.zoomBy(1);
      else if (k === '-') zp.zoomBy(-1);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // --- opening cards (structured) -------------------------------------------------------------
  const opens = (c: FlowCard) => c.project.shape.children.length > 0;
  const focusIn = (selector: string) => boardRef.current?.querySelector<HTMLElement>(selector)?.focus();
  /** → opens, ← closes. Says whether the key did anything. */
  const arrowKey = (e: ReactKeyboardEvent, id: string): boolean => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return false;
    if (e.key === 'ArrowRight' && !openSet.isOpen(id)) openSet.open(id);
    else if (e.key === 'ArrowLeft' && openSet.isOpen(id)) openSet.close(id);
    else return false;
    e.preventDefault();
    return true;
  };
  /** Focuses what `parentId`'s rows hang from: the card, or the task group's own row. */
  const focusParent = (parentId: string) => focusIn(flow.byId.has(parentId) ? `[data-testid="rf-card-${parentId}"] > .px-rf-body` : `[data-testid="rf-row-${parentId}"]`);
  const showRest = (parentId: string, byKeyboard: boolean) => {
    setShowAll((s) => new Set(s).add(parentId));
    if (byKeyboard) focusParent(parentId); // the row it was on goes away
  };
  const flowRow = (r: FlowRow, cardLit: boolean) => {
    // On a card that is off the chain altogether the whole card dims, rows and all.
    const lit = !trace || !cardLit || (r.kind === 'more' ? r.hidden.some((id) => trace.lit.has(id)) : trace.lit.has(r.id));
    const style: CSSProperties = {
      top: r.y - S.H,
      left: OPEN.INSET + r.depth * OPEN.INDENT,
      right: OPEN.INSET,
      height: OPEN.ROW_H * r.vis,
      opacity: r.vis,
    };
    if (r.kind === 'more')
      return (
        <button
          key={r.id}
          type="button"
          className={`px-rf-row px-rf-row--more${lit ? '' : ' px-rf-row--dim'}`}
          data-testid={`rf-more-${r.parentId}`}
          data-trace={r.id}
          style={style}
          onClick={(e) => showRest(r.parentId, e.detail === 0)}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowLeft' || r.depth === 0 || !arrowKey(e, r.parentId)) return;
            focusParent(r.parentId);
          }}
        >
          <span className="px-rf-row-in">
            <span className="px-rf-row-lead" />
            <span className="px-rf-row-t">+{r.hidden.length} more</span>
          </span>
        </button>
      );
    const task = r.item.node.node_type === 'task';
    const common = {
      className: ['px-rf-row', !task && 'px-rf-row--group', r.done && 'px-rf-row--done', !lit && 'px-rf-row--dim'].filter(Boolean).join(' '),
      'data-testid': `rf-row-${r.id}`,
      'data-trace': r.id,
      title: r.item.node.title,
      style,
    };
    const inner = (
      <span className="px-rf-row-in">
        <span className="px-rf-row-lead">
          {task ? <span className={`px-rf-dot${r.done ? ' px-rf-dot--done' : ''}`} /> : r.canOpen && <Chevron t={openness.get(r.id) ?? 0} />}
        </span>
        <span className="px-rf-row-t">{r.item.node.title}</span>
        {!task && (
          <span className="px-rf-row-n">
            {r.item.tasks - r.item.openTasks}/{r.item.tasks}
          </span>
        )}
      </span>
    );
    // Only a task group that holds something does anything: tasks are edited in Projects.
    return r.canOpen ? (
      <button key={r.id} type="button" {...common} aria-expanded={openSet.isOpen(r.id)} onClick={() => openSet.toggle(r.id)} onKeyDown={(e) => void arrowKey(e, r.id)}>
        {inner}
      </button>
    ) : (
      <div key={r.id} {...common}>
        {inner}
      </div>
    );
  };

  // --- shared look --------------------------------------------------------------------------
  const inMulti = (id: string) => multiOn && multi.includes(id);
  const dimCard = (c: FlowCard) => {
    if (chain) return !flow.onChain.has(c.id);
    if (multiOn) return !inMulti(c.id);
    if (selP) return !(c.id === selP.id || selP.project.waitsOn.includes(c.id) || selP.project.unblocks.includes(c.id));
    if (selO) return c.outcomeId !== selO.id;
    if (selL) return c.id !== selL.from && c.id !== selL.to;
    return false;
  };
  const linkStyle = (key: string, l: RoadmapLink): { stroke: string; w: number; z: number } => {
    if (sel.kind === 'link' && sel.key === key) return { stroke: 'var(--px-accent)', w: 2.5, z: 4 };
    if (chain) return flow.chainLinks.has(key) ? { stroke: 'var(--px-rf-ink)', w: 2.25, z: 3 } : { stroke: 'var(--px-border)', w: 1.5, z: 1 };
    if (selP && !multiOn) return l.from === selP.id || l.to === selP.id ? { stroke: 'var(--px-rf-ink)', w: 2, z: 3 } : { stroke: 'var(--px-border)', w: 1.5, z: 1 };
    if (flow.crit.links.has(key)) return { stroke: 'var(--px-rf-crit)', w: 2, z: 2.5 };
    return { stroke: 'var(--px-rf-link)', w: 1.5, z: 2 };
  };
  const hasOutcomes = outcomes.length > 0;
  const cardWarn = (c: FlowCard) => hasOutcomes && c.outcomeId === null;
  /** While a milestone is picking, project `id` is on its list, can go on it, or is held by its other list. */
  const msState = (id: string): 'on' | 'can' | 'held' | null => {
    // a decision picking: every project can take the part (a click moves it from another)
    if (decMode && selD) return hasRole(selD, id, decMode) ? 'on' : 'can';
    if (!msMode || !selM) return null;
    if ((msMode === 'in' ? selM.projectIds : selM.afterIds).includes(id)) return 'on';
    return (msMode === 'in' ? selM.afterIds : selM.projectIds).includes(id) ? 'held' : 'can';
  };
  /** Its classes: whatever can be picked glows (blue to go in, amber to wait), what is held dims. */
  const msLook = (id: string) => {
    const s = msState(id);
    if (!s) return false;
    if (s === 'held') return 'px-rf-card--dim';
    const tone = decMode ? (decMode === 'back' || decMode === 'from' ? 'after' : 'in') : msMode;
    return `px-rf-card--ms px-rf-card--ms-${tone}${s === 'on' ? ' px-rf-card--ms-on' : ''}`;
  };
  /** The tick on a card that is on the list being picked. */
  const msTickIcon = (id: string): TickIcon | null => (msState(id) === 'on' ? (msMode === 'after' && !decMode ? 'lock' : 'check') : null);
  /** What the cards call: this render's, through a ref, so a card is only drawn again when what it shows changes. */
  const actionsRef = useRef<BoardActions>(null as unknown as BoardActions);
  actionsRef.current = {
    pressStructured: sCardDown,
    pressFree: fCardDown,
    port: portDown,
    pick: (id) => (linkMode ? linkPick : boardPick)(id),
    arrow: arrowKey,
    toggleOpen: openSet.toggle,
  };


  // --- decisions on the board ------------------------------------------------------------------
  /**
   * A decision's diamond filling box `b`: the question inside, origin in at the left point, path A
   * out of the upper right side and B out of the lower one — each a dot to drag onto the project it
   * starts (a click adds a new one). Decided, only the path taken leaves it, ticked.
   */
  const diamondEl = (dec: RoadmapDecisionModel, b: Box, freeFlow: boolean) => {
    const port = decisionPorts({ x: 0, y: 0, w: b.w, h: b.h });
    const isSel = sel.kind === 'decision' && sel.id === dec.id;
    const d = drag;
    const target = d && (d.kind === 'slink' || d.kind === 'flink') && d.moved && d.dec === dec.id;
    const related = selP && !multiOn ? inDecision(dec, selP.id) : true;
    const ask = dec.question || 'Untitled decision';
    return (
      <div
        key={`dec-${dec.id}`}
        className={['px-rf-dec', isSel && 'px-rf-dec--sel', dec.chosen && 'px-rf-dec--decided', target && 'px-rf-dec--target', !related && 'px-rf-card--dim', d?.kind === 'fdec' && d.id === dec.id && d.moved && 'px-rf-dec--drag', (settle?.gid === dec.id || settle?.ids.includes(dec.id)) && 'px-rf-dec--settle', d?.kind === 'fms' && d.moved && d.decs.includes(dec.id) && 'px-rf-dec--drag'].filter(Boolean).join(' ')}
        data-testid={`rf-dec-${dec.id}`}
        data-chosen={dec.chosen ?? undefined}
        style={{ left: b.x, top: b.y, width: b.w, height: b.h }}
        onPointerDown={freeFlow ? (e) => fDecDown(e, dec.id) : (e) => e.stopPropagation()}
      >
        <svg className="px-rf-dec-shape" width={b.w} height={b.h} viewBox={`0 0 ${b.w} ${b.h}`} aria-hidden="true">
          <path className="px-rf-dec-halo" d={diamondPath(b.w, b.h)} />
          <path className="px-rf-dec-edge" d={diamondPath(b.w, b.h)} />
        </svg>
        <button
          type="button"
          className="px-rf-dec-body"
          aria-pressed={isSel}
          aria-label={`Decision: ${ask}${dec.chosen ? `, went with ${branchName(dec, dec.chosen)}` : ', open'}`}
          title={dec.chosen ? `${ask} → ${branchName(dec, dec.chosen)}` : `${ask}\nA: ${branchName(dec, 'a')}\nB: ${branchName(dec, 'b')}`}
          onClick={(e) => {
            // Free flow picks on release (a drag moves it); the keyboard clicks here
            if (!freeFlow || e.detail === 0) pickDecision(dec.id);
          }}
        >
          <span className="px-rf-dec-q">{ask}</span>
          {dec.chosen && <span className="px-rf-dec-took">→ {branchName(dec, dec.chosen)}</span>}
        </button>
        {(['a', 'b'] as const)
          .filter((br) => !dec.chosen || dec.chosen === br)
          .map((br) => (
            <button
              key={br}
              type="button"
              className={`px-rf-dec-port px-rf-dec-port--${br}${dec.chosen === br ? ' px-rf-dec-port--took' : ''}`}
              data-testid={`rf-dec-port-${br}-${dec.id}`}
              style={{ left: port[br].x, top: port[br].y }}
              aria-label={`${branchName(dec, br)}${tr(': drag onto the project it starts, or click to add one')}`}
              title={`${branchName(dec, br)}${tr(' — drag onto the project it starts, or click to add one')}`}
              onPointerDown={(e) => decPortDown(e, dec.id, br)}
            >
              {dec.chosen === br ? <Ic name="check" /> : br.toUpperCase()}
            </button>
          ))}
      </div>
    );
  };
  /** A decision made in a folded phase: a small mark, ticked, that opens its details. */
  const decisionTick = (q: BoardDecision) => {
    const isSel = sel.kind === 'decision' && sel.id === q.id;
    const name = `${q.model.question || 'Untitled decision'} → ${branchName(q.model, q.model.chosen!)}`;
    return (
      <button
        key={`dec-${q.id}`}
        type="button"
        className={`px-rf-dectick${isSel ? ' px-rf-dectick--sel' : ''}${selP && !multiOn && !inDecision(q.model, selP.id) ? ' px-rf-card--dim' : ''}`}
        data-testid={`rf-dec-${q.id}`}
        data-chosen={q.model.chosen ?? undefined}
        style={{ left: q.x, top: q.y }}
        aria-pressed={isSel}
        aria-label={`Decision: ${name}`}
        title={name}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={() => pickDecision(q.id)}
      >
        <Ic name="decision" />
      </button>
    );
  };
  /** Folds what is finished away, and back out: over the folded phases, or beside the first phase's name. */
  const foldButton = () => {
    const n = foldable!.ticks.size;
    const past = foldable!.first;
    const what = past === 0 ? 'what is finished' : past === 1 ? 'phase 1' : `phases 1 to ${past}`;
    const wide = !!fold && past > 0;
    return (
      <button
        type="button"
        className={`px-rf-fold${wide ? ' px-rf-fold--wide' : ''}`}
        data-testid="rf-fold"
        aria-expanded={!fold}
        aria-label={fold ? `Unfold ${what}, ${plural(n, 'project')} done` : `Fold ${what} away`}
        title={fold ? `Unfold ${what}` : `Fold ${what} away`}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={() => setFolded(!folded)}
      >
        {wide && (
          <>
            <b>{past === 1 ? 'Phase 1' : `Phases 1–${past}`}</b>
            <span>{n} done</span>
          </>
        )}
        <Chevron t={fold ? 0 : 2} />
      </button>
    );
  };
  /** Where a decision's lines are drawn and how: what leads in like a link, each path in its own ink, a point back dashed. */
  const decLineEls = (lines: readonly DecisionLine[]) =>
    lines.map((l) => {
      const hot = (sel.kind === 'decision' && sel.id === l.decisionId) || (selP && !multiOn && selP.id === l.projectId);
      const ink = l.kind === 'a' ? 'var(--px-rf-dec-a)' : l.kind === 'b' ? 'var(--px-rf-dec-b)' : hot ? 'var(--px-rf-ink)' : 'var(--px-rf-link)';
      return (
        <g key={l.key} className={`px-rf-decline px-rf-decline--${l.kind}`} data-testid={`rf-decline-${l.kind}-${l.decisionId}-${l.projectId}`}>
          <path d={l.d} fill="none" stroke={ink} strokeWidth={hot ? 2.25 : 1.5} strokeDasharray={l.kind === 'back' ? '5 4' : undefined} strokeLinecap="round" />
          <path d={l.head} fill={ink} />
        </g>
      );
    });
  /** The line a dot draws while it is dragged out of a diamond (or onto one). */
  const decPreview = (port: (id: string) => Box | undefined, cardBox: (id: string) => Box | undefined) => {
    const d = drag;
    if (!d || !d.moved) return null;
    if (d.kind === 'dlink') {
      const b = port(d.id);
      if (!b) return null;
      const from = decisionPorts(b)[d.branch];
      const to = d.over ? cardBox(d.over) : undefined;
      return curve(from.x, from.y, to ? to.x : d.x, to ? to.y + to.h / 2 : d.y);
    }
    if ((d.kind === 'slink' || d.kind === 'flink') && d.dec) {
      const b = port(d.dec);
      const a = cardBox(d.id);
      if (!b || !a) return null;
      const ports = decisionPorts(b);
      return d.side === 'r' ? curve(a.x + a.w, a.y + a.h / 2, ports.in.x, ports.in.y) : curve(ports.a.x, ports.a.y, a.x, a.y + a.h / 2);
    }
    return null;
  };

  // --- render: structured ---------------------------------------------------------------------
  const structured = () => {
    const d = drag;
    let preview: { d: string; head: string } | null = null;
    const toCap = d && d.kind === 'slink' && d.moved && d.outcome ? sboard.caps.find((c) => c.outcome.id === d.outcome) : undefined;
    if (d && d.kind === 'slink' && d.moved) {
      const a = sboard.byId.get(d.id)!;
      const b = d.over ? sboard.byId.get(d.over) : undefined;
      const ax = d.side === 'r' ? a.x + a.w : a.x;
      const bx = b ? (d.side === 'r' ? b.x : b.x + b.w) : d.x;
      const by = b ? b.cy : d.y;
      // into an outcome the arrow always runs from the card's right edge, whichever dot it left from
      preview = toCap ? curve(a.x + a.w, a.cy, toCap.x + sPinDx(viewRight.get()) + CAP_INSET, toCap.cy) : d.side === 'r' ? curve(ax, a.cy, bx, by) : curve(bx, by, ax, a.cy);
    }
    const sDecBox = (id: string): Box | undefined => {
      const q = sboard.decisionById.get(id);
      return q && { x: q.x, y: q.y, w: q.w, h: q.h };
    };
    const sCardBox = (id: string): Box | undefined => {
      const q = sboard.byId.get(id);
      return q && { x: q.x, y: q.y, w: q.w, h: q.tick ? q.h : S.H };
    };
    preview = decPreview(sDecBox, sCardBox) ?? preview;
    // A link is as thick as the dependencies behind it are many; what is selected or pointed at sets its colour.
    // One a longer way round already says is drawn, dashed, only when it is asked for: all of them (the
    // display menu), or those of the project you point at, pick, or whose link you picked.
    const about = selP && !multiOn ? selP.id : trace && traceId !== null && sboard.byId.has(traceId) ? traceId : null;
    const routed = sboard.lines
      .filter((r) => !r.implied || implied || r.link.from === about || r.link.to === about || (sel.kind === 'link' && sel.key === linkKey(r.link)))
      .map((r) => {
        const look = trace
          ? r.item.edges.some((e) => trace.edges.has(e.id))
            ? { stroke: 'var(--px-rf-ink)', w: 2, z: 3 }
            : { stroke: 'var(--px-border)', w: 1.5, z: 1 }
          : linkStyle(linkKey(r.link), r.link);
        if (r.implied) return { ...r, ...look, stroke: sel.kind === 'link' && sel.key === linkKey(r.link) ? look.stroke : 'var(--px-rf-implied)', w: 1.25, z: 1.5 };
        return { ...r, ...look, w: Math.max(look.w, weightOf(r.n)) };
      })
      .sort((a, b) => a.z - b.z);
    const lifted = d && d.kind === 'scard' && d.moved ? d : null;
    // The vision stands from its first outcome down to the board's foot, however short the roadmap.
    const thH = Math.max(sboard.thH, boardSize.h - offY - sboard.thTop - 18);
    /** A project → outcome line, or an outcome → vision arrow; `bare` for the copy drawn over the pinned column's glass (no test ids). */
    const decorEl = (r: FlowDecor, bare = false) => {
      const hot = r.capId !== undefined && ((sel.kind === 'outcome' && sel.id === r.capId) || idle);
      // a critical outcome: the arrows into it and its arrow into the vision glow
      const lit = r.capId !== undefined && flow.crit.outcomes.has(r.capId);
      // pointing at a project: the path to its right lights, out to the vision, and the rest steps back
      const traced = trace ? (r.from ? trace.ahead.has(r.from) : r.capId !== undefined && trace.outcomes.has(r.capId)) : undefined;
      const stroke = lit ? 'var(--px-rf-crit)' : traced ? 'var(--px-rf-ink)' : traced === false ? 'var(--px-border)' : r.chev !== undefined ? 'var(--px-rf-deliver)' : hot ? 'var(--px-rf-ink)' : 'var(--px-rf-link)';
      const line = lit || traced ? r.d : (r.rest ?? r.d); // its way out of the card is already drawn by the links it shares it with
      return (
        <g key={r.key} className="px-rf-decor" data-testid={bare ? undefined : r.from ? `rf-deliver-${r.from}` : `rf-tovision-${r.capId}`} data-crit={lit || undefined} data-trace-lit={traced || undefined}>
          {lit && <path className="px-rf-crit-glow" d={line} />}
          <path d={line} fill="none" stroke={stroke} strokeWidth={traced ? 2 : 1.5} strokeLinecap="round" />
          {r.chev && <path className="px-rf-chevrons" d={r.chev} stroke={stroke} />}
          {r.head && <path d={r.head} fill={stroke} />}
        </g>
      );
    };
    /** The outcomes, their arrows into the vision and the vision, pinned to the canvas's right edge. Scrolled
     *  so they stand over the rows, they sit on a strip of glass the rows pass under. */
    const pinnedFront = (right: number) => {
      const dx = sPinDx(right);
      const capX = sboard.capX + dx;
      const glassX = capX - PIN_CLEAR;
      const lines = sboard.decor(dx);
      return (
        <div className="px-rf-pin" data-testid="rf-pin" data-dx={Math.round(dx)}>
          {dx < 0 && (
            <>
              <div
                className="px-rf-pin-glass"
                style={{ left: glassX, top: -offY, width: boardSize.w + bleed.r - glassX, height: boardSize.h + bleed.b, opacity: Math.min(1, -dx / 32) }}
              />
              {/* the lines into the outcomes again, over the glass, where they run across it */}
              <svg className="px-rf-edges" width={boardSize.w} height={boardSize.h - offY} aria-hidden="true">
                <clipPath id={`${pinId}-clip`}>
                  <rect x={glassX} y={-offY} width={boardSize.w + bleed.r} height={boardSize.h + bleed.b} />
                </clipPath>
                <g clipPath={`url(#${pinId}-clip)`}>{lines.filter((r) => r.from && !gliding).map((r) => decorEl(r, true))}</g>
              </svg>
            </>
          )}
          <svg className="px-rf-edges" width={boardSize.w} height={boardSize.h - offY} aria-hidden="true">
            {noVision ? null : lines.filter((r) => !r.from).map((r) => decorEl(r))}
          </svg>
          {sboard.caps.length > 0 && (
            <div className="px-rf-step-h" style={{ left: capX, top: 14 - offY }}>
              {tr('Outcomes')}
              <span>
                {flow.caps.filter((c) => c.met).length} of {flow.caps.length} true
              </span>
            </div>
          )}
          {sboard.caps.map((c, i) => (
            <button
              key={`cap-${c.outcome.id}`}
              type="button"
              className={[
                'px-rf-cap',
                c.thin && 'px-rf-cap--thin',
                c.thin && i % 2 === 1 && 'px-rf-cap--alt',
                sel.kind === 'outcome' && sel.id === c.outcome.id && 'px-rf-cap--sel',
                outcomeGap(c) && 'px-rf-cap--warn',
                c.driver && 'px-rf-cap--driven',
                flow.crit.outcomes.has(c.outcome.id) && 'px-rf-cap--crit',
                toCap?.outcome.id === c.outcome.id && 'px-rf-cap--target',
                ((selP && !chain && !multiOn && selP.outcomeId !== c.outcome.id) || (selO && selO.id !== c.outcome.id) || (trace && !trace.outcomes.has(c.outcome.id))) && 'px-rf-cap--dim',
                trace?.outcomes.has(c.outcome.id) && 'px-rf-cap--trace',
              ]
                .filter(Boolean)
                .join(' ')}
              data-testid={`rf-cap-${c.outcome.id}`}
              data-crit={flow.crit.outcomes.has(c.outcome.id) || undefined}
              data-met={c.met || undefined}
              data-driven={c.driver?.visionId}
              data-trace={`${OUTCOME_TRACE}${c.outcome.id}`}
              style={c.thin ? { left: c.x + dx + S.CAPW / 2 + 10, top: c.cy - 13 } : { left: c.x + dx, top: c.y }}
              title={c.thin ? capMeta(c) : undefined}
              onClick={() => {
                setSel({ kind: 'outcome', id: c.outcome.id });
                setMulti([]);
              }}
            >
              {!c.thin && (
                <svg className="px-rf-cap-shape" width={S.CAPW} height={S.H} viewBox={`0 0 ${S.CAPW} ${S.H}`} aria-hidden="true">
                  <path className="px-rf-cap-halo" d={CAP_SHAPE} />
                  <path className="px-rf-cap-edge" d={CAP_SHAPE} />
                </svg>
              )}
              <span className="px-rf-cap-title">{c.outcome.statement || c.outcome.name || tr('Untitled outcome')}</span>
              {c.thin ? (
                <ORing frac={capFrac(c)} size={17} />
              ) : (
                <span className="px-rf-cap-meta">
                  {outcomeGap(c) && <Warn size={11} />}
                  {c.driver && <VisionDoor size={11} />}
                  <span className="px-rf-cap-metat" title={c.driver ? capMeta(c) : undefined}>
                    {capMeta(c)}
                  </span>
                </span>
              )}
            </button>
          ))}
          {!noVision && <button
            type="button"
            className={`px-rf-threshold${sel.kind === 'roadmap' && !multiOn ? ' px-rf-threshold--sel' : ''}`}
            data-testid="rf-vision"
            data-glide="vision"
            data-h={`${thH}px`}
            style={{ left: sboard.thX + dx, top: sboard.thTop, height: thH }}
            aria-label={`${tr('The vision: ')}${vision?.title ?? ''}`}
            onClick={openRoadmap}
          >
            <VisionDoor size={16} />
            <span className="px-rf-threshold-label">{tr('Vision')}</span>
            <span className="px-rf-threshold-floor" />
          </button>}
        </div>
      );
    };
    return (
      <>
        <div className="px-rf-scroll" ref={scrollRef} onPointerDownCapture={onBoardDown} onClick={onBoardClick}>
          <div className="px-rf-wrap" style={{ width: boardSize.w * zoom, height: boardSize.h * zoom }}>
            <div
              ref={boardRef}
              className={`px-rf-board${d?.moved ? ' px-rf-board--drag' : ''}${d && d.kind === 'slink' ? ' px-rf-board--linking' : ''}${linkMode ? ' px-rf-board--picking' : ''}${gliding === 'fold' ? ' px-rf-board--folding' : ''}`}
              data-testid="rf-board"
              data-folded={fold ? true : undefined}
              data-fit-w={contentSize.w}
              data-fit-h={contentSize.h}
              style={{ width: boardSize.w, height: boardSize.h, transform: `scale(${zoom})`, ['--px-cv-bl' as string]: `-${bleed.l}px`, ['--px-cv-br' as string]: `-${bleed.r}px` }}
              onPointerMove={onMove}
              onPointerUp={onUp}
              onPointerCancel={onCancel}
              onPointerOver={onHover}
              onPointerLeave={() => hoverAt(null)}
            >
              {foldable && foldButton()}
              {sboard.columns.slice(sboard.first).map((col, j) => {
                const i = sboard.first + j;
                // past the last phase there are only projects nothing links
                if (i >= flow.maxStep) return i === sboard.first && sboard.first > 0 ? <div key={`st${i}`} className="px-rf-step-h" style={{ left: col.x }}>Any time</div> : null;
                const n = sboard.cards.filter((c) => c.step !== null && c.col === i).length;
                const k = sboard.decisions.filter((q) => q.col === i).length;
                return (
                  <div key={`st${i}`} className="px-rf-step-h" style={{ left: i === 0 && foldable ? col.x + 28 : col.x }}>
                    Phase {i + 1}
                    <span>{n === 0 && k > 0 ? plural(k, 'decision') : plural(n, 'project')}</span>
                  </div>
                );
              })}
              {/* everything laid out in rows, below the band the milestone flags stand in */}
              <div className="px-rf-layer" style={{ top: offY, width: boardSize.w, height: boardSize.h - offY }}>
              {gates.map((g) => (
                <div key={`gate-${g.m.id}`} className="px-rf-gate" style={{ left: g.x, top: 28 - offY, height: boardSize.h - 28 }} />
              ))}
              {gates.map((g) => (
                <button
                  key={`flag-${g.m.id}`}
                  type="button"
                  className={`px-rf-gate-flag${g.past === 'in' ? ' px-rf-gate-flag--mark' : g.past === 'edge' && fold ? ' px-rf-gate-flag--edge' : ''}${sel.kind === 'milestone' && sel.id === g.m.id ? ' px-rf-gate-flag--sel' : ''}${g.m.currentlyBlocking ? ' px-rf-gate-flag--block' : ''}${g.m.satisfied ? ' px-rf-gate-flag--done' : ''}`}
                  data-testid={`rf-gate-${g.m.id}`}
                  style={{ left: g.x, top: 34 + g.stack * GATE_STACK - offY }}
                  title={`${g.m.name || tr('Untitled milestone')} · ${g.m.totalCount ? `${g.m.completedCount}/${g.m.totalCount} done` : tr('no projects')}${g.m.blocking ? ' · blocks what comes after' : ' · checkpoint'}`}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => {
                    setSel({ kind: 'milestone', id: g.m.id });
                    setMulti([]);
                  }}
                >
                  <Ic name="flag" />
                  <span className={g.past === 'in' ? 'px-sr-only' : undefined}>{g.m.name || tr('Untitled milestone')}</span>
                </button>
              ))}
              {sboard.lanes.map((l) => (
                <div
                  key={`lane-${l.id}`}
                  className={`px-rf-lane${l.index % 2 ? ' px-rf-lane--alt' : ''}${l.thin ? ' px-rf-lane--thin' : ''}${lifted?.lane === l.id ? ' px-rf-lane--drop' : ''}`}
                  data-testid={`rf-lane-${l.id}`}
                  style={{ top: l.top, height: l.index === sboard.lanes.length - 1 ? boardSize.h - offY - l.top + bleed.b : l.h }}
                >
                  {!l.thin && <span className={`px-rf-lane-label${!l.outcome && hasOutcomes ? ' px-rf-lane-label--warn' : ''}`} style={{ left: `calc(${l.nameX}px - var(--px-cv-bl, 0px))` }}>
                    {l.outcome ? (
                      <svg width="10" height="10" viewBox="6 0 188 188" aria-hidden="true" className="px-rf-outline-door">
                        <polygon points={DOOR} />
                      </svg>
                    ) : (
                      hasOutcomes && <Warn size={11} />
                    )}
                    {l.outcome ? l.outcome.name || tr('Outcome') : hasOutcomes ? tr('Not delivering an outcome') : tr('Projects')}
                  </span>}
                </div>
              ))}
              {/* cards that share every link stand on one tray, with one line in and one out */}
              {sboard.trays.map((q) => (
                // (it glides with its cards; the same key either way)
                <div key={q.key} className={`px-rf-tray${q.tick ? ' px-rf-tray--tick' : ''}`} data-testid={`rf-tray-${q.ids[0]}`} data-glide={q.key} data-h={`${q.h}px`} style={{ left: q.x, top: q.y, width: q.w, height: q.h }} />
              ))}
              {glideLayer(boardSize.w, boardSize.h, -offY)}
              <svg className="px-rf-edges" width={boardSize.w} height={boardSize.h - offY} aria-hidden="true">
                {/* each project the rows end on, into its outcome: redrawn as the outcomes stay pinned */}
                <Pinned at={viewRight}>{(right) => (gliding ? null : sboard.decor(sPinDx(right)).filter((r) => r.from).map((r) => decorEl(r)))}</Pinned>
                {!gliding && decLineEls(sboard.decisionLines)}
                {!gliding && routed.map((r) => (
                  <Route key={r.key} id={r.key} kind={r.item.kind} crit={!r.implied && flow.crit.links.has(linkKey(r.link))} implied={r.implied}>
                    {!r.implied && flow.crit.links.has(linkKey(r.link)) && <path className="px-rf-crit-glow" d={r.d} />}
                    <path d={r.d} fill="none" stroke={r.stroke} strokeWidth={r.w} strokeDasharray={r.implied ? '3 4' : r.item.kind === 'SS' ? '5 4' : undefined} strokeLinecap="round" strokeLinejoin="round" />
                    <path d={r.head} fill={r.stroke} />
                  </Route>
                ))}
                {preview && (
                  <g>
                    <path d={preview.d} fill="none" stroke="var(--px-accent)" strokeWidth={2} strokeDasharray="6 5" strokeLinecap="round" />
                    <path d={preview.head} fill="var(--px-accent)" />
                  </g>
                )}
              </svg>
              {sboard.caps
                .filter((c) => c.count === 0)
                .map((c) => (
                  <button
                    key={`ghost-${c.outcome.id}`}
                    type="button"
                    className={`px-rf-ghost${c.driver ? ' px-rf-ghost--quiet' : ''}`}
                    data-testid={`rf-ghost-${c.outcome.id}`}
                    style={{ left: sboard.columns[Math.min(sboard.first, sboard.columns.length - 1)]!.x, top: c.y, width: S.PITCH + S.W }}
                    onClick={() => void addProject({ outcomeId: c.outcome.id })}
                  >
                    <Ic name="plus" /> {c.driver ? tr('Add a project for this outcome too (optional)') : tr('Add the first project for this outcome')}
                  </button>
                ))}
              {sboard.cards.map((c) => (
                <StructuredCard
                  key={c.id}
                  c={c}
                  cls={[
                    'px-rf-card',
                    (selP?.id === c.id || inMulti(c.id)) && 'px-rf-card--sel',
                    (trace ? !trace.lit.has(c.id) : dimCard(c)) && 'px-rf-card--dim',
                    chain && flow.onChain.has(c.id) && 'px-rf-card--chain',
                    c.critical && 'px-rf-card--crit-flag',
                    c.state === 'done' && 'px-rf-card--done',
                    c.tick && 'px-rf-card--tick',
                    !c.tick && opens(c) && 'px-rf-card--opens',
                    d && d.kind === 'slink' && d.over === c.id && 'px-rf-card--target',
                    lifted?.id === c.id && 'px-rf-card--lifted',
                    (linkFrom === c.id || (d && d.kind === 'slink' && d.moved && d.id === c.id)) && 'px-rf-card--from',
                    msLook(c.id),
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  ms={msState(c.id)}
                  tick={msTickIcon(c.id)}
                  crit={flow.crit.cards.has(c.id)}
                  pressed={picking ? msState(c.id) === 'on' : selP?.id === c.id}
                  warn={cardWarn(c)}
                  open={!c.tick && opens(c) ? openSet.isOpen(c.id) : null}
                  openT={openness.get(c.id) ?? 0}
                  rows={c.rows.length > 0 ? c.rows.map((r) => flowRow(r, !trace || trace.lit.has(c.id))) : null}
                  board={actionsRef}
                />
              ))}
              {!gliding && sboard.decisions.map((q) => (q.tick ? decisionTick(q) : diamondEl(q.model, { x: q.x, y: q.y, w: q.w, h: q.h }, false)))}
              <Pinned at={viewRight}>{pinnedFront}</Pinned>
              {lifted && lifted.x !== undefined && (
                <div className={`px-rf-card px-rf-card--ghost${opens(card(lifted.id)!) ? ' px-rf-card--opens' : ''}`} style={{ left: lifted.x, top: lifted.y }}>
                  <span className="px-rf-body">
                    <CardFace c={card(lifted.id)!} warn={false} />
                  </span>
                </div>
              )}
              </div>
            </div>
          </div>
        </div>
      </>
    );
  };

  // --- render: free flow ------------------------------------------------------------------------
  const freeBoard = () => {
    const d = drag;
    const dragIds = d && (d.kind === 'fcards' || d.kind === 'fms') && d.moved ? d.ids : [];
    const live = new Map<string, Point>();
    for (const [id, q] of free.proj)
      live.set(id, dragIds.includes(id) && d && 'dx' in d ? { x: Math.max(8, q.x + d.dx), y: Math.max(8, q.y + d.dy) } : q);
    // every outcome's pentagon, the one being moved under the pointer
    const liveOut = new Map(free.out);
    if (d && d.kind === 'fout' && d.moved) {
      const q = free.out.get(d.id);
      if (q) liveOut.set(d.id, { x: Math.max(8, q.x + d.dx), y: Math.max(8, q.y + d.dy) });
    }
    const size = boardSize;
    const frozen = d && d.kind === 'fcards' && d.moved ? d : null;
    // a milestone being moved, or just let go, floats over every other project; its own float over it
    const liftG = d && d.kind === 'fms' && d.moved ? d.mid : settle?.gid ?? null;
    const liftIds = d && d.kind === 'fms' && d.moved ? d.ids : settle?.gid ? settle.ids.filter((id) => !settle.absorbed.includes(id)) : [];
    // decisions: each diamond where it was put (moving with its drag, or with its milestone's)
    const liveDec = new Map(free.dec);
    if (d && d.kind === 'fdec' && d.moved) {
      const q = free.dec.get(d.id);
      if (q) liveDec.set(d.id, { x: Math.max(8, q.x + d.dx), y: Math.max(8, q.y + d.dy) });
    } else if (d && d.kind === 'fms' && d.moved) {
      for (const id of d.decs) {
        const q = free.dec.get(id);
        if (q) liveDec.set(id, { x: Math.max(8, q.x + d.dx), y: Math.max(8, q.y + d.dy) });
      }
    }
    /** The diamond being carried (it doesn't stretch a glass it is in along with it). */
    const carriedDec = d && d.kind === 'fdec' && d.moved ? d.id : null;
    const msRects = model.milestones.flatMap((m) => {
      const members = msCards(m.id);
      const decs = msDecs(m.id);
      // a card or diamond being dragged out of it doesn't stretch it along; the box stays round the rest
      const still = frozen ? members.filter((id) => !frozen.ids.includes(id)) : members;
      const stillDecs = decs.filter((id) => id !== carriedDec);
      const spots = still.length + stillDecs.length ? [...still.map((id) => live.get(id)!), ...stillDecs.map((id) => liveDec.get(id)!)] : [...members.map((id) => live.get(id)!), ...decs.map((id) => liveDec.get(id)!)];
      const grow = d && d.kind === 'fmsz' && d.mid === m.id && d.moved ? growBy(d.base, d.edge, d.dx, d.dy) : msGrow(m.id);
      const box = msGlass(spots, grow);
      return box ? [{ m, box }] : [];
    });
    const outs = outcomes.flatMap((o) => {
      const q = liveOut.get(o.id);
      if (!q) return [];
      const members = flow.cards.filter((c) => c.outcomeId === o.id);
      const driver = flow.caps.find((c) => c.outcome.id === o.id)?.driver ?? null;
      return [{ o, q, count: members.length, done: members.filter((c) => c.state === 'done').length, driver }];
    });
    /** Each project's line into the pentagon of the outcome it delivers. */
    const delivers = flow.cards.flatMap((c) => {
      const a = live.get(c.id);
      const q = c.outcomeId ? liveOut.get(c.outcomeId) : undefined;
      if (!a || !q) return [];
      const k = curve(a.x + F.W, a.y + F.H / 2, q.x + OUT_IN.x, q.y + OUT_IN.y);
      return [{ key: `o-${c.id}`, d: k.d, head: k.head, crit: flow.crit.cards.has(c.id) && flow.crit.outcomes.has(c.outcomeId!) }];
    });    let chip: { x: number; y: number; link: RoadmapLink } | null = null;
    const links = flow.links
      .map((l) => {
        const a = live.get(l.from);
        const b = live.get(l.to);
        if (!a || !b) return null;
        const c = curve(a.x + F.W, a.y + F.H / 2, b.x, b.y + F.H / 2);
        const key = linkKey(l);
        if (sel.kind === 'link' && sel.key === key) chip = { x: Math.round(c.mx), y: Math.round(c.my), link: l };
        return { key, l, d: c.d, head: c.head, ...linkStyle(key, l) };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)
      .sort((a, b) => a.z - b.z);
    /** Each outcome's line from its pentagon into the vision door, standing at `vx`; none from one the door stands over. */
    const toVision = (vx: number) =>
      outs.flatMap((g) => {
        const sx = g.q.x + OUT_OUT.x;
        const sy = g.q.y + OUT_OUT.y;
        const y = Math.max(F.VY + 90, Math.min(F.VY + size.vh - 20, sy));
        if (sx > vx - 56) return [];
        // one continuous line with chevrons riding it, as Structured draws a project into its outcome
        const chev = chevronsAlong([sx, sy, sx + 40, sy, vx - 48, y, vx - 8, y]);
        return [{ key: `v-${g.o.id}`, chev, d: `M ${sx} ${sy} C ${sx + 40} ${sy}, ${vx - 48} ${y}, ${vx - 8} ${y}`, head: `M ${vx - 1} ${y} L ${vx - 8} ${y - 4.5} L ${vx - 8} ${y + 4.5} Z`, warn: outcomeGap(g), crit: flow.crit.outcomes.has(g.o.id) }];
      });
    let preview: { d: string; head: string } | null = null;
    const toGroup = d && d.kind === 'flink' && d.moved && d.outcome ? outs.find((g) => g.o.id === d.outcome) : undefined;
    if (d && d.kind === 'flink' && d.moved) {
      const a = live.get(d.id)!;
      let tx = d.x, ty = d.y;
      if (d.over) {
        const b = live.get(d.over)!;
        tx = d.side === 'r' ? b.x : b.x + F.W;
        ty = b.y + F.H / 2;
      }
      // onto an outcome: from the card's right edge into its pentagon's left point
      preview = toGroup
        ? curve(a.x + F.W, a.y + F.H / 2, toGroup.q.x + OUT_IN.x, toGroup.q.y + OUT_IN.y)
        : d.side === 'r'
          ? curve(a.x + F.W, a.y + F.H / 2, tx, ty)
          : curve(tx, ty, a.x, a.y + F.H / 2);
    }
    // decisions: their lines drawn from the live spots
    const fDecBox = (id: string): Box | undefined => {
      const q = liveDec.get(id);
      return q && { x: q.x, y: q.y, w: F.W, h: F.H };
    };
    const fCardBox = (id: string): Box | undefined => {
      const q = live.get(id);
      return q && { x: q.x, y: q.y, w: F.W, h: F.H };
    };
    // What is carried pushes the vision door aside: the door always stands DOOR_GAP clear of its
    // outline, however far right that goes (the board makes the room), and stays clear of it once
    // it is let go until the board's end has caught up (see `landed`).
    const dragRight = carried.length ? rightOf(carried) : landed ? landed.right : -Infinity;
    const vPush = (vx: number) => doorPush(vx, dragRight);
    /** Where the door stands once pushed. */
    const doorX = fVx + vPush(fVx);
    const decLines = decisionLines(model.decisions, fCardBox, fDecBox);
    preview = decPreview(fDecBox, fCardBox) ?? preview;
    const marquee = d && d.kind === 'marquee' && d.moved ? { left: Math.min(d.x0, d.x1), top: Math.min(d.y0, d.y1), width: Math.abs(d.x1 - d.x0), height: Math.abs(d.y1 - d.y0) } : null;
    const editInput = (id: string, kind: Editing['kind'], cls: string, label: string, placeholder: string) => (
      <input
        className={cls}
        autoFocus
        value={editing?.draft ?? ''}
        placeholder={placeholder}
        aria-label={label}
        data-testid={kind === 'project' ? `rf-edit-${id}` : `rf-edit-group-${id}`}
        onFocus={(e) => e.target.select()}
        onPointerDown={(e) => e.stopPropagation()}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' && e.key !== 'Escape') return;
          e.preventDefault();
          if (e.key === 'Enter') commitEdit();
          else cancelEdit();
        }}
        onBlur={commitEdit}
      />
    );
    const chipLink = chip as { x: number; y: number; link: RoadmapLink } | null;
    return (
      <>
        <div className="px-rf-scroll" ref={scrollRef} onPointerDownCapture={onBoardDown} onClick={onBoardClick}>
          <div className="px-rf-wrap" style={{ width: size.w * zoom, height: size.h * zoom }}>
            <div
              ref={boardRef}
              className={`px-rf-board px-rf-board--free${d?.moved ? ' px-rf-board--drag' : ''}${d && d.kind === 'flink' ? ' px-rf-board--linking' : ''}${linkMode ? ' px-rf-board--picking' : ''}`}
              data-testid="rf-board"
              data-fit-w={needSize.w}
              data-fit-h={needSize.h}
              style={{ width: size.w, height: size.h, transform: `scale(${zoom})` }}
              onPointerDown={fBoardDown}
              onPointerMove={onMove}
              onPointerUp={onUp}
              onPointerCancel={onCancel}
            >
              {/* milestones: glass round their projects, under every card; moved as one by any press on the glass */}
              {msRects.map(({ m, box }) => {
                const isSel = sel.kind === 'milestone' && sel.id === m.id;
                const settling = settle?.gid === m.id;
                return (
                  <div
                    key={m.id}
                    ref={glassRef}
                    className={['px-rf-msrect', 'px-glass', isSel && 'px-rf-msrect--sel', m.satisfied && 'px-rf-msrect--done', m.currentlyBlocking && 'px-rf-msrect--block', (frozen?.over === m.id || (d?.kind === 'fdec' && d.moved && d.over === m.id && !msDecs(m.id).includes(d.id))) && 'px-rf-msrect--drop', d?.kind === 'fmsz' && d.moved && d.mid === m.id && 'px-rf-msrect--sizing', liftG === m.id && 'px-rf-msrect--lift', settling && 'px-rf-msrect--settle', settling && settle.absorbed.length > 0 && 'px-rf-msrect--ripple'].filter(Boolean).join(' ')}
                    data-testid={`rf-msrect-${m.id}`}
                    style={{ left: box.x, top: box.y, width: box.w, height: box.h }}
                    onPointerDown={(e) => fMsDown(e, m.id)}
                  >
                    <span className="px-rf-msrect-head" title={m.blocking ? tr('Blocks what comes after until every project in it is done') : tr('A checkpoint: what comes after can start anyway')}>
                      <Ic name="flag" />
                      <span className="px-rf-msrect-name">{m.name || tr('Untitled milestone')}</span>
                      <span className="px-rf-msrect-n">{m.totalCount ? `${m.completedCount}/${m.totalCount}` : ''}</span>
                    </span>
                    {/* its edges and corners: drag one out to give the glass more room (never in past what is in it) */}
                    {GLASS_EDGES.map((edge) => (
                      <span key={edge} className={`px-rf-msgrip px-rf-msgrip--${edge}`} data-testid={`rf-msgrip-${edge}-${m.id}`} aria-hidden="true" onPointerDown={(e) => fMsGripDown(e, m.id, edge)} />
                    ))}
                  </div>
                );
              })}
              {glideLayer(size.w, size.h)}
              <svg className="px-rf-edges" width={size.w} height={size.h} aria-hidden="true">
                {(noVision ? [] : toVision(doorX)).map((v) => {
                      // a critical outcome's line into the vision glows
                      const ink = v.crit ? 'var(--px-rf-crit)' : v.warn ? 'var(--px-rf-amber-line)' : 'var(--px-rf-deliver)';
                      return (
                        <g key={v.key} className="px-rf-decor" data-testid={`rf-tovision-${v.key.slice(2)}`} data-crit={v.crit || undefined}>
                          {v.crit && <path className="px-rf-crit-glow" d={v.d} />}
                          <path d={v.d} fill="none" stroke={ink} strokeWidth={v.crit ? 2 : 1.5} strokeLinecap="round" />
                          {v.chev && <path className="px-rf-chevrons" d={v.chev} stroke={ink} />}
                          <path d={v.head} fill={ink} />
                        </g>
                      );
                    })}
                {!gliding && decLineEls(decLines)}
                {!gliding && delivers.map((v) => (
                  <g key={v.key} className="px-rf-deliver" data-testid={`rf-deliver-${v.key.slice(2)}`} data-crit={v.crit || undefined}>
                    {v.crit && <path className="px-rf-crit-glow" d={v.d} />}
                    <path d={v.d} fill="none" stroke={v.crit ? 'var(--px-rf-crit)' : 'var(--px-rf-deliver)'} strokeWidth={v.crit ? 2 : 1.5} strokeLinecap="round" />
                    <path d={v.head} fill={v.crit ? 'var(--px-rf-crit)' : 'var(--px-rf-deliver)'} />
                  </g>
                ))}
                {!gliding && links.map((v) => (
                  <g key={v.key} data-testid={`rf-link-${v.key}`} data-kind={v.l.kind} data-crit={flow.crit.links.has(v.key) || undefined}>
                    {flow.crit.links.has(v.key) && <path className="px-rf-crit-glow" d={v.d} />}
                    <path d={v.d} fill="none" stroke={v.stroke} strokeWidth={v.w} strokeDasharray={v.l.kind === 'SS' ? '6 5' : undefined} strokeLinecap="round" />
                    <path d={v.head} fill={v.stroke} />
                    <path className="px-rf-hit" d={v.d} data-testid={`rf-hit-${v.key}`} onPointerDown={(e) => fEdgeDown(e, v.key)} />
                  </g>
                ))}
                {preview && (
                  <g>
                    <path d={preview.d} fill="none" stroke="var(--px-accent)" strokeWidth={2} strokeDasharray="6 5" strokeLinecap="round" />
                    <path d={preview.head} fill="var(--px-accent)" />
                  </g>
                )}
              </svg>
              {/* the project being made: where it will land, nothing yet (see `addProject`) */}
              {pDraft &&
                (() => {
                  const at = pDraft.opts.at ?? spotIn(flow, free, pDraft.opts.outcomeId ?? null, null);
                  return (
                    <div className="px-rf-ghost" data-testid="rf-ghost" style={{ left: at.x, top: at.y, width: F.W, height: F.H }} aria-hidden="true">
                      <span className={pDraft.title.trim() ? undefined : 'px-rf-ghost-ph'}>{pDraft.title.trim() || tr('New project')}</span>
                    </div>
                  );
                })()}
              {/* outcomes: glass pentagons the projects that deliver them point at */}
              {outs.map((g) => {
                const { o, q, count, done, driver } = g;
                const gap = outcomeGap(g);
                const isSel = sel.kind === 'outcome' && sel.id === o.id;
                const crit = flow.crit.outcomes.has(o.id);
                return (
                  <div
                    key={o.id}
                    className={['px-rf-opent', isSel && 'px-rf-opent--sel', crit && 'px-rf-opent--crit', gap && 'px-rf-opent--empty', toGroup?.o.id === o.id && 'px-rf-opent--drop', d?.kind === 'fout' && d.moved && d.id === o.id && 'px-rf-opent--lift', settle?.gid === o.id && 'px-rf-opent--settle'].filter(Boolean).join(' ')}
                    data-testid={`rf-opent-${o.id}`}
                    data-crit={crit || undefined}
                    style={{ left: q.x, top: q.y, width: O.W, height: O.H }}
                    title={[o.statement || o.name, driver && capMeta(g)].filter(Boolean).join(' · ')}
                    onPointerDown={(e) => fOutDown(e, o.id)}
                  >
                    {/* its shadow, only round it: masked off where the glass is, or it would show through as grey */}
                    <svg className="px-rf-opent-shadow" width={O.W + 60} height={O.H + 70} viewBox={`-30 -30 ${O.W + 60} ${O.H + 70}`} aria-hidden="true">
                      <defs>
                        <filter id={`pxo-b-${o.id}`} x="-50%" y="-50%" width="200%" height="200%">
                          <feGaussianBlur stdDeviation="9" />
                        </filter>
                        <mask id={`pxo-m-${o.id}`} maskUnits="userSpaceOnUse" x="-30" y="-30" width={O.W + 60} height={O.H + 70}>
                          <rect x="-30" y="-30" width={O.W + 60} height={O.H + 70} fill="#fff" />
                          <path d={OUT_SHAPE} fill="#000" />
                        </mask>
                      </defs>
                      <g mask={`url(#pxo-m-${o.id})`}>
                        <path d={OUT_SHAPE} transform="translate(0 9)" filter={`url(#pxo-b-${o.id})`} />
                      </g>
                    </svg>
                    <div ref={outGlassRef} className="px-rf-opent-glass" style={{ clipPath: `path('${OUT_SHAPE}')` }} />
                    <svg className="px-rf-opent-rim" width={O.W} height={O.H} viewBox={`0 0 ${O.W} ${O.H}`} aria-hidden="true">
                      <path d={OUT_SHAPE} />
                    </svg>
                    {editing?.kind === 'outcome' && editing.id === o.id ? (
                      editInput(o.id, 'outcome', 'px-rf-opent-input', tr('Outcome name'), tr('Name this outcome'))
                    ) : (
                      <span className="px-rf-opent-t">
                        {gap && <Warn size={11} />}
                        <b>{o.name || tr('Outcome')}</b>
                        {driver && (
                          <span className="px-rf-opent-v" data-testid={`rf-opent-driver-${o.id}`} data-met={driver.achieved || undefined}>
                            <VisionDoor size={9} />
                            {driver.title}
                          </span>
                        )}
                        <small>{count ? `${done}/${count}` : driver ? '' : tr('nothing delivers it')}</small>
                      </span>
                    )}
                  </div>
                );
              })}              {/* the vision door, at the board's right end: it scrolls and zooms with the board (Personal Projects has none) */}
              {!noVision && (() => {
                const push = vPush(fVx);
                return (
                  <div
                    className={`px-rf-vdoor${sel.kind === 'roadmap' && !multiOn ? ' px-rf-vdoor--sel' : ''}${push > 0 ? ' px-rf-vdoor--pushed' : ''}${landed ? ' px-rf-vdoor--held' : ''}`}
                    data-glide="vision"
                    data-testid="rf-vdoor"
                    data-push={Math.round(push)}
                    style={{ left: fVx, top: F.VY, width: F.VW, height: size.vh, translate: push ? `${push}px 0` : undefined }}
                  >
                    <div className="px-rf-vdoor-frame" />
                    <div className="px-rf-vdoor-fill">
                      <VisionDoor size={22} />
                      <span className="px-rf-eyebrow">{tr('Vision')}</span>
                      <span className="px-rf-vdoor-text">{vision?.title ?? tr('No vision')}</span>
                      <span className="px-rf-vdoor-meta">{flow.maxStep ? `Reached after ${plural(flow.maxStep, 'phase')}` : 'Nothing leads here yet'}</span>
                    </div>
                    <div className="px-rf-vdoor-floor" />
                    <button type="button" className="px-rf-vdoor-btn" data-testid="rf-vision" aria-label={`${tr('The vision: ')}${vision?.title ?? ''}`} onPointerDown={(e) => e.stopPropagation()} onClick={openRoadmap} />
                  </div>
                );
              })()}
              {flow.cards.map((c) => {
                const q = live.get(c.id);
                if (!q) return null;
                const dragging = dragIds.includes(c.id);
                return (
                  <FreeCard
                    key={c.id}
                    c={c}
                    x={q.x}
                    y={q.y}
                    cls={[
                      'px-rf-fcard',
                      (selP?.id === c.id || inMulti(c.id)) && 'px-rf-card--sel',
                      dragging && 'px-rf-fcard--drag',
                      liftIds.includes(c.id) && 'px-rf-fcard--lift',
                      settle?.ids.includes(c.id) && 'px-rf-fcard--settle',
                      settle?.absorbed.includes(c.id) && 'px-rf-fcard--absorb',
                      dimCard(c) && !dragging && 'px-rf-card--dim',
                      chain && flow.onChain.has(c.id) && 'px-rf-card--chain',
                      c.critical && 'px-rf-card--crit-flag',
                      c.state === 'done' && 'px-rf-card--done',
                      d && d.kind === 'flink' && d.over === c.id && 'px-rf-card--target',
                      (linkFrom === c.id || (d && d.kind === 'flink' && d.moved && d.id === c.id)) && 'px-rf-card--from',
                      msLook(c.id),
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    ms={msState(c.id)}
                    tick={msTickIcon(c.id)}
                    crit={flow.crit.cards.has(c.id)}
                    pressed={picking ? msState(c.id) === 'on' : selP?.id === c.id}
                    deadEnd={hasOutcomes && !c.leads}
                    edit={editing?.kind === 'project' && editing.id === c.id ? editInput(c.id, 'project', 'px-rf-finput', tr('Project name'), tr('Name this project')) : null}
                    board={actionsRef}
                  />                );
              })}
              {!gliding && model.decisions.map((q) => {
                const b = fDecBox(q.id);
                return b ? diamondEl(q, b, true) : null;
              })}
              {chipLink && (
                <div className="px-rf-chip" style={{ left: chipLink.x, top: chipLink.y }} onPointerDown={(e) => e.stopPropagation()}>
                  {chipLink.link.edge && (
                    <>
                      <button type="button" className="px-rf-chip-btn" aria-label="Reverse this link" title="Reverse" onClick={() => void reverseLink(chipLink.link)}>
                        <svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true" className="px-rf-stroke"><path d="M4 8h14l-4-4M20 16H6l4 4" /></svg>
                      </button>
                      <button type="button" className="px-rf-chip-btn px-rf-chip-btn--danger" aria-label="Remove this link" title="Remove link" onClick={() => void removeLink(chipLink.link)}>
                        <Ic name="x" />
                      </button>
                    </>
                  )}
                  {!chipLink.link.edge && <span className="px-rf-chip-note">{tr('via tasks')}</span>}
                </div>
              )}
              {marquee && <div className="px-rf-marquee" style={marquee} />}
            </div>
          </div>
        </div>
      </>
    );
  };

  // --- the canvas -------------------------------------------------------------------------------
  // The board runs edge to edge; everything else floats over it on small islands: which roadmap
  // and how far along (top left), whether it reaches its vision (top right), how you look at it
  // and what you add (the dock), where you are (zoom and the minimap). Details slide in as a
  // sheet over the right edge, and the board pans so the picked card stays in view.
  const doneCount = flow.cards.filter((c) => c.state === 'done').length;
  const nowCount = flow.cards.filter((c) => c.state === 'now').length;
  const progress: { s: DoorState; n: number; label: string }[] = [
    { s: 'done', n: doneCount, label: 'done' },
    { s: 'now', n: nowCount, label: 'in progress' },
    { s: 'ready', n: flow.cards.filter((c) => c.state === 'ready').length, label: 'ready' },
    { s: 'wait', n: flow.cards.filter((c) => c.state === 'wait').length, label: 'waiting' },
  ];
  const truth = flow.caps.filter((c) => c.met).length;
  const sheetOpen = multiOn || sel.kind !== 'none';
  // While the sheet slides shut it keeps showing what it showed, rather than going blank first.
  const lastSheet = useRef<{ sel: Sel; multi: string[] }>({ sel: { kind: 'roadmap' }, multi: [] });
  if (sheetOpen) lastSheet.current = { sel, multi };
  const shown = sheetOpen ? { sel, multi } : lastSheet.current;
  const shownSel = shown.sel;
  const pMulti = shown.multi.length > 1;
  const pP = shownSel.kind === 'project' ? card(shownSel.id) : undefined;
  const pO = shownSel.kind === 'outcome' ? outcomeById(shownSel.id) : undefined;
  // (a milestone dropped unsaved as its sheet shuts still shows while the sheet slides away)
  const lastPM = useRef<RoadmapMilestoneModel | undefined>(undefined);
  const pM = shownSel.kind === 'milestone' ? (milestoneOf(shownSel.id) ?? (lastPM.current?.id === shownSel.id ? lastPM.current : undefined)) : undefined;
  if (pM) lastPM.current = pM;
  /** Whether the milestone in the sheet is in the roadmap yet (a new one is once it holds a project). */
  const pMSaved = !!pM && (msDraft?.m.id === pM.id ? msDraft.saved : model.milestoneById.has(pM.id));
  const pL = shownSel.kind === 'link' ? flow.links.find((l) => linkKey(l) === shownSel.key) : undefined;
  const pD = shownSel.kind === 'decision' ? decisionOf(shownSel.id) : undefined;
  // (a project draft let go as its sheet shuts still shows while the sheet slides away)
  const lastPDraft = useRef<ProjectDraft | null>(null);
  if (pDraft) lastPDraft.current = pDraft;
  const pNew = shownSel.kind === 'newproject' ? (pDraft ?? lastPDraft.current) : null;
  const pickMilestone = (id: string) => {
    setSel({ kind: 'milestone', id });
    setMulti([]);
  };

  /** Pan the board, gently, until card `id` is clear of the islands and the details sheet. */
  const revealCard = (id: string) => {
    const vp = scrollRef.current;
    if (!vp || view !== 'flow') return;
    let r: { x: number; y: number; w: number; h: number } | null = null;
    if (layout === 'free') {
      const q = free.proj.get(id);
      if (q) r = { x: q.x, y: q.y, w: F.W, h: F.H };
    } else {
      const c = sboard.byId.get(id);
      if (c) r = { x: c.x, y: c.y + offY, w: c.w, h: Math.min(c.h, 200) };
    }
    if (!r) return;
    const cs = getComputedStyle(vp);
    const padL = parseFloat(cs.paddingLeft) || 0;
    const padT = parseFloat(cs.paddingTop) || 0;
    const gap = 28;
    const x1 = padL + r.x * zoom;
    const x2 = padL + (r.x + r.w) * zoom;
    const y1 = padT + r.y * zoom;
    const y2 = padT + (r.y + r.h) * zoom;
    const vx1 = vp.scrollLeft + gap;
    // (Structured's outcomes and vision stand over the right end of the canvas)
    const vx2 = vp.scrollLeft + vp.clientWidth - INSET.SHEET - gap - (layout === 'structured' ? (sboard.boardW - sboard.capX) * zoom : 0);
    const vy1 = vp.scrollTop + INSET.T;
    const vy2 = vp.scrollTop + vp.clientHeight - INSET.B;
    let left = vp.scrollLeft;
    let top = vp.scrollTop;
    if (x1 < vx1) left -= vx1 - x1;
    else if (x2 > vx2) left += Math.min(x2 - vx2, x1 - vx1);
    if (y1 < vy1) top -= vy1 - y1;
    else if (y2 > vy2) top += Math.min(y2 - vy2, y1 - vy1);
    if (Math.abs(left - vp.scrollLeft) < 1 && Math.abs(top - vp.scrollTop) < 1) return;
    if (typeof vp.scrollTo === 'function') vp.scrollTo({ left, top, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  };
  const revealRef = useRef(revealCard);
  revealRef.current = revealCard;
  const pickedId = sel.kind === 'project' && !multiOn ? sel.id : null;
  useEffect(() => {
    if (!pickedId) return;
    // once the sheet has started to open, and again for a card that has only just synced in
    const a = setTimeout(() => revealRef.current(pickedId), 60);
    const b = setTimeout(() => revealRef.current(pickedId), 480);
    return () => {
      clearTimeout(a);
      clearTimeout(b);
    };
  }, [pickedId]);

  /** The minimap's shapes: the board drawn small, drawn again only when the board has changed. */
  const flowBag = bagOf(roadmap.id, roadmap.attributes);
  const minimapRects = useMemo(() => {
    const W = contentSize.w;
    const H = contentSize.h;
    if (view !== 'flow' || W <= 0 || H <= 0) return null;
    const sc = Math.min(196 / W, 140 / H);
    const fill = (s: DoorState) => (s === 'now' ? 'var(--px-door)' : s === 'done' ? 'var(--px-ok)' : '#c3cad6');
    const rects: ReactNode[] = [];
    if (layout === 'free') {
      model.milestones.forEach((m) => {
        const b = msGlass([...msCards(m.id).map((id) => free.proj.get(id)!), ...msDecs(m.id).map((id) => free.dec.get(id)!)], msGrow(m.id));
        if (b) rects.push(<rect key={`m${m.id}`} x={b.x * sc} y={b.y * sc} width={b.w * sc} height={b.h * sc} rx={3} fill="#e9ecf1" />);
      });
      for (const [id, q] of free.out) rects.push(<path key={`o${id}`} d={OUT_SHAPE} transform={`translate(${q.x * sc} ${q.y * sc}) scale(${sc})`} fill="#dfe4ec" />);
      for (const c of flow.cards) {
        const q = free.proj.get(c.id);
        if (q) rects.push(<rect key={c.id} x={q.x * sc} y={q.y * sc} width={F.W * sc} height={F.H * sc} rx={1.5} fill={fill(c.state)} />);
      }
      if (!noVision) rects.push(<rect key="door" x={contentSize.vx * sc} y={F.VY * sc} width={F.VW * sc} height={contentSize.vh * sc} rx={2} fill="var(--px-rf-ink)" />);
    } else {
      sboard.lanes.forEach((l, i) => rects.push(<rect key={`l${l.id}`} x={0} y={(l.top + offY) * sc} width={W * sc} height={l.h * sc} fill={i % 2 ? '#eef0f4' : '#f7f8fa'} />));
      for (const c of sboard.cards) rects.push(<rect key={c.id} x={c.x * sc} y={(c.y + offY) * sc} width={c.w * sc} height={c.h * sc} rx={1.5} fill={fill(c.state)} />);
      for (const c of sboard.caps) rects.push(<rect key={`c${c.outcome.id}`} x={c.x * sc} y={(c.cy - (c.thin ? 6 : S.H / 2) + offY) * sc} width={S.CAPW * sc} height={(c.thin ? 12 : S.H) * sc} rx={1.5} fill="#d5dae3" />);
      if (!noVision) rects.push(<rect key="door" x={sboard.thX * sc} y={(sboard.thTop + offY) * sc} width={S.THW * sc} height={sboard.thH * sc} rx={2} fill="var(--px-rf-ink)" />);
    }
    return rects;
    // msCards, msDecs and msGrow read `free`, `flowBag` and `msDraft`
  }, [view, layout, flow, free, sboard, model.milestones, model.milestoneById, contentSize.w, contentSize.h, contentSize.vx, contentSize.vh, offY, noVision, flowBag, msDraft]);
  /** The minimap (components/RoadmapMinimap). It follows the scroll itself. */
  const minimap = () => {
    const W = contentSize.w;
    const H = contentSize.h;
    if (!minimapRects) return null;
    return (
      <RoadmapMinimap scrollRef={scrollRef} zoom={zoom} w={W} h={H} scale={Math.min(196 / W, 140 / H)} pinned={mmOn} watch={`${layout}-${sheetOpen}`}>
        {minimapRects}
      </RoadmapMinimap>
    );
  };

  /** One item of an island's menu: a command, or (with `pressed`) a switch that leaves the menu open. */
  const menuItem = (o: { id: string; icon: IconName; label: string; pressed?: boolean; disabled?: boolean; note?: string; onClick: () => void }) => (
    <div key={o.id}>
      <button
        type="button"
        className="px-cv-mi"
        role={o.pressed === undefined ? 'menuitem' : 'menuitemcheckbox'}
        data-testid={o.id}
        aria-pressed={o.pressed}
        aria-checked={o.pressed}
        aria-disabled={o.disabled || undefined}
        onClick={() => {
          if (o.disabled) return;
          o.onClick();
          if (o.pressed === undefined) setPop(null);
        }}
      >
        <Ic name={o.icon} />
        <span>{o.label}</span>
        {o.pressed !== undefined && <span className="px-cv-sw" aria-hidden="true" />}
      </button>
      {o.note && <div className="px-cv-mi-note">{o.note}</div>}
    </div>
  );
  // (what is in a menu is only made while it is open: this whole view renders per frame of a drag)
  const popWrap = (which: Pop, trigger: ReactNode, body: () => ReactNode, cls = '') => (
    <div className="px-cv-popwrap" ref={pop === which ? popRef : undefined}>
      {trigger}
      {pop === which && <div className={`px-cv-pop${cls ? ` ${cls}` : ''}`}>{body()}</div>}
    </div>
  );
  const togglePop = (which: Pop) => setPop((p) => (p === which ? null : which));
  const roadmapName = name ?? roadmap.title;

  return (
    <div
      className={`px-rb px-cv${visionColor ? ' px-rb--vc' : ''}${sheetOpen ? ' px-cv--sheet' : ''}${notice ? ' px-cv--note' : ''}`}
      data-testid="rf"
      data-layout={layout}
      style={visionColor ? ({ '--px-rf-vc': visionColor.hex } as CSSProperties) : undefined}
    >
      {/* the board, or another view of the roadmap, edge to edge */}
      <section
        className="px-cv-stage"
        aria-label={tr('Roadmap builder')}
        data-testid="rm-views"
        data-view={view}
        ref={stageRef}
        style={visionColor ? ({ '--px-rm-c': visionColor.hex } as CSSProperties) : undefined}
      >
        {view === 'flow' ? (
          layout === 'free' ? (
            freeBoard()
          ) : (
            structured()
          )
        ) : (
          <ZoomStage fill zoom={zoom} viewportRef={otherVpRef} boardRef={otherBoardRef} className="px-rb-other px-cv-other" testId="rm-zoom-stage">
            {renderView?.(view, { selectedId: selP?.id ?? null, onPick: boardPick })}
          </ZoomStage>
        )}
      </section>

      {flow.cards.length === 0 && view === 'flow' && (
        <div className="px-cv-empty">
          <div>
            <VisionDoor size={30} />
            <h3>{hasOutcomes ? tr('Now, what delivers each outcome?') : 'Start with what has to be true'}</h3>
            <p data-testid="rm-no-projects">
              {tr('This roadmap has no projects yet.')} {hasOutcomes ? tr('Add the projects that make each outcome true; the order comes from the links between them.') : tr('Name the few outcomes it has to make true, then add the projects that deliver each one.')}
            </p>
            <div className="px-cv-empty-row">
              {!hasOutcomes && (
                <button type="button" className="px-cv-btn" onClick={() => void addOutcome()}>
                  <Ic name="target" /> {tr('Outcome')}
                </button>
              )}
              <button type="button" className="px-cv-btn px-cv-btn--ink" onClick={addProjectFromDock}>
                <Ic name="plus" /> {tr('Project')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* top left: which roadmap, and how far along */}
      <div className="px-cv-isl px-cv-id px-glass px-glass--layered">
        <span ref={glassRef} className="px-glass-pane" aria-hidden="true" />
        {popWrap(
          'switch',
          <button
            type="button"
            className="px-cv-rm"
            data-testid="rm-switch"
            aria-haspopup="dialog"
            aria-expanded={pop === 'switch'}
            title={tr('Switch roadmap')}
            disabled={!switcher}
            onClick={() => togglePop('switch')}
          >
            {visionColor && <VisionMark hex={visionColor.hex} color={visionColor.name} testId="rm-vision-swatch" />}
            <span className="px-cv-rm-t">
              <small>
                <span data-testid="rm-vision-name">{vision ? vision.title : tr('No vision')}</span>
                {horizon ? ` · ${horizon}` : ''}
              </small>
              <b data-testid="rm-name">{roadmapName}</b>
            </span>
            {switcher && <Ic name="chevd" />}
          </button>,
          () => switcher?.(() => setPop(null)),
          'px-cv-pop--switch',
        )}
        <span className="px-cv-pct" data-testid="rm-pct" title={tr('Tasks done across the roadmap')}>
          <Door state={model.pct >= 100 ? 'done' : 'now'} pct={model.pct} size={14} />
          {model.pct}%
        </span>
        {menu &&
          popWrap(
            'menu',
            <button type="button" className="px-cv-ib" data-testid="rm-menu" aria-haspopup="menu" aria-expanded={pop === 'menu'} aria-label={`Options for ${roadmapName}`} title={tr('Roadmap options')} onClick={() => togglePop('menu')}>
              <Ic name="dots" />
            </button>,
            () => (
              <div className="px-cv-menu" role="menu">
                {menu({ close: () => setPop(null), details: openRoadmap })}
              </div>
            ),
          )}
      </div>

      {notice && (
        <div className="px-cv-isl px-cv-note" data-testid="rm-standing-note">
          {notice}
        </div>
      )}

      {/* top right: whether it reaches its vision */}
      <div className="px-cv-isl px-cv-status px-glass px-glass--layered">
        <span ref={glassRef} className="px-glass-pane" aria-hidden="true" />
        <button type="button" className="px-cv-truth" data-testid="rf-outcomes" title={tr('This roadmap is done when every outcome is true')} onClick={toggleRoadmap}>
          {flow.caps.length > 0 && (
            <span className="px-cv-pents">
              {flow.caps.map((c) => (
                <span key={c.outcome.id} data-testid={`rf-ochip-${c.outcome.id}`} title={c.outcome.statement || c.outcome.name || tr('Untitled outcome')}>
                  <ORing frac={capFrac(c)} warn={outcomeGap(c)} />
                </span>
              ))}
            </span>
          )}
          <span>
            {hasOutcomes ? (
              <>
                <b>{truth}</b> of {plural(outcomes.length, 'outcome')} true
              </>
            ) : (
              tr('No outcomes yet')
            )}
          </span>
        </button>
        <span className="px-cv-div" />
        <button
          type="button"
          className={`px-cv-stats${progOpen ? ' px-cv-stats--open' : ''}`}
          data-testid="rm-stats"
          aria-expanded={progOpen}
          aria-controls="rm-progress"
          title={progOpen ? 'Hide progress' : 'Show progress'}
          onClick={() => setProgOpen(!progOpen)}
        >
          <span>
            <b data-testid="rm-step-count">{flow.maxStep}</b>{flow.maxStep === 1 ? 'phase' : 'phases'}
          </span>
          <span>
            <b data-testid="rm-project-count">{flow.cards.length}</b>{tr('projects')}
          </span>
          <span>
            <b>{doneCount}</b>done
          </span>
          <span>
            <b>{nowCount}</b>in progress
          </span>
          <Ic name="chevd" />
        </button>
        <span className="px-cv-div" />
        {flow.gaps.length > 0 &&
          popWrap(
            'gaps',
            <button
              type="button"
              className="px-cv-warn"
              data-testid="rf-gaps"
              aria-expanded={pop === 'gaps'}
              aria-haspopup="dialog"
              aria-controls="rf-gaps-menu"
              title={plural(flow.gaps.length, 'warning')}
              onClick={() => togglePop('gaps')}
            >
              <Warn size={13} />
              <span>{flow.gaps.length}</span>
              <span className="px-sr-only">{flow.gaps.length === 1 ? 'warning' : 'warnings'}</span>
            </button>,
            () => (
            <div id="rf-gaps-menu" className="px-cv-warnpop" role="dialog" aria-label={tr('Roadmap warnings')} data-testid="rf-gaps-menu">
              <div className="px-cv-warnpop-h">
                <Warn size={14} />
                <span>
                  <b>{plural(flow.gaps.length, 'gap')}</b> {tr('between this roadmap and its vision')}
                </span>
              </div>
              {flow.gaps.map((g) => (
                <button
                  key={g.key}
                  type="button"
                  className="px-cv-warnrow"
                  onClick={() => {
                    setPop(null);
                    if (g.kind === 'outcome') void addProject({ outcomeId: g.id });
                    else pick(g.id);
                  }}
                >
                  {g.kind === 'outcome' ? <ORing frac={0} warn /> : <Door state={card(g.id)?.state ?? 'ready'} pct={card(g.id)?.pct ?? 0} size={12} />}
                  <span>{g.text}</span>
                  <span className="px-cv-warnact">{g.kind === 'outcome' ? tr('Add a project') : 'Assign'}</span>
                </button>
              ))}
            </div>
            ),
            'px-cv-pop--end',
          )}
        {popWrap(
          'display',
          <button type="button" className="px-cv-ib" data-testid="rf-display" aria-haspopup="menu" aria-expanded={pop === 'display'} aria-label="Display options" title="Display" onClick={() => togglePop('display')}>
            <Ic name="sliders" />
          </button>,
          () => (
          <div className="px-cv-menu" role="menu">
            {menuItem({ id: 'rf-chain', icon: 'chain', label: 'Longest chain', pressed: chain, disabled: view !== 'flow', onClick: () => setChain(!chain), note: 'Light the chain that decides when it ends.' })}
            {menuItem({
              id: 'rf-open-all',
              icon: 'unfold',
              label: 'Open all cards',
              pressed: allOpen && openable.length > 0,
              disabled: view !== 'flow' || layout !== 'structured' || openable.length === 0,
              onClick: () => {
                if (allOpen) return openSet.clear();
                openSet.setAll(openable);
                setFolded(false);
              },
              note: layout === 'structured' ? tr('Show every project’s task groups and tasks in place.') : 'Only in Structured.',
            })}
            {menuItem({
              id: 'rf-fold-done',
              icon: 'check',
              label: 'Fold what is done',
              pressed: folded && foldable !== null,
              disabled: view !== 'flow' || layout !== 'structured' || foldable === null,
              onClick: () => setFolded(!folded),
            })}
            {menuItem({
              id: 'rf-implied',
              icon: 'link',
              label: 'Implied links',
              pressed: implied,
              disabled: view !== 'flow' || layout !== 'structured' || !sboard.lines.some((l) => l.implied),
              onClick: () => setImplied(!implied),
              note: layout === 'structured' ? 'Links a longer way round already says. Point at a project to see its own.' : undefined,
            })}
            {layout === 'free' && view === 'flow' && menuItem({ id: 'rf-tidy', icon: 'grid', label: 'Tidy up', onClick: () => void tidyUp(), note: tr('Line it all up like Structured: a row per outcome, a column per phase.') })}
            <div className="px-cv-msep" />
            {menuItem({ id: 'rf-minimap', icon: 'minimap', label: 'Minimap', pressed: mmOn, disabled: view !== 'flow', onClick: () => setMmOn(!mmOn) })}
          </div>
          ),
          'px-cv-pop--end',
        )}
        <button type="button" className="px-cv-ib" data-testid="rf-details" aria-pressed={sel.kind === 'roadmap'} aria-label={tr('Roadmap details')} title={tr('Roadmap details')} onClick={toggleRoadmap}>
          <Ic name="panel" />
        </button>
        {/* the stats open the island in place onto the roadmap's progress (mockup B's bar) */}
        <div id="rm-progress" className="px-cv-prog" data-testid="rm-progress" aria-hidden={!progOpen} inert={!progOpen}>
          <div className="px-cv-prog-in">
            <div className="px-cv-prog-top">
              <b data-testid="rm-progress-pct">{model.pct}%</b> {tr('of tasks done')}
              <span>
                <b>{flow.maxStep}</b> {flow.maxStep === 1 ? 'phase' : 'phases'} {tr('to the vision')}
              </span>
            </div>
            <div className="px-cv-prog-bar">
              {progress.some((p) => p.n > 0) ? (
                progress.filter((p) => p.n > 0).map((p) => <i key={p.s} className={`px-cv-s-${p.s}`} style={{ flexGrow: p.n }} />)
              ) : (
                <i className="px-cv-s-wait" style={{ flexGrow: 1 }} />
              )}
            </div>
            <div className="px-cv-prog-leg">
              {progress.map((p) => (
                <span key={p.s} data-testid={`rm-progress-${p.s}`}>
                  <i className={`px-cv-s-${p.s}`} />
                  {p.n} {p.label}
                </span>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* the dock: how you look at it, and what you add */}
      <div className="px-cv-isl px-cv-dock px-glass px-glass--layered">
        <span ref={glassRef} className="px-glass-pane" aria-hidden="true" />
        {renderView && (
          <div className="px-cv-seg px-cv-views" role="radiogroup" aria-label={tr('Roadmap view')}>
            {VIEW_TABS.map((v) => (
              <button key={v.value} type="button" role="radio" aria-checked={view === v.value} data-testid={`rm-view-${v.value}`} title={v.label} onClick={() => setView(v.value)}>
                <Ic name={v.icon} />
                <span>{v.label}</span>
              </button>
            ))}
          </div>
        )}
        {view === 'flow' && (
          <>
            {renderView && <span className="px-cv-div" />}
            <div className="px-cv-seg px-cv-seg--ic" role="radiogroup" aria-label="Flow layout">
              {(
                [
                  ['structured', tr('Structured: rows are outcomes, the phases come from the links'), 'flow'],
                  ['free', 'Free flow: move, group and relink by hand', 'freeflow'],
                ] as const
              ).map(([value, label, icon]) => (
                <button key={value} type="button" role="radio" aria-checked={layout === value} aria-label={value === 'structured' ? 'Structured' : 'Free flow'} data-testid={`rf-layout-${value}`} title={label} onClick={() => setLayout(value)}>
                  <Ic name={icon} />
                </button>
              ))}
            </div>
          </>
        )}
        <span className="px-cv-div" />
        <button type="button" className="px-cv-btn px-cv-btn--ink" data-testid="rf-add-project" title={tr('New project (P)')} onClick={addProjectFromDock}>
          <Ic name="plus" /> {tr('Project')}
        </button>
        <button type="button" className="px-cv-btn" data-testid="rf-add-outcome" title={multiOn ? tr('Group them as an outcome (O)') : tr('New outcome (O)')} onClick={() => void addOutcome(multiOn ? multi : [])}>
          <Ic name="target" /> <span>{multiOn ? tr('Group as outcome') : tr('Outcome')}</span>
        </button>
        <button type="button" className="px-cv-btn" data-testid="rf-add-milestone" title={multiOn ? tr('Group them as a milestone (M)') : tr('New milestone (M)')} onClick={() => void addMilestone(multiOn ? multi : [])}>
          <Ic name="flag" /> <span>{multiOn ? tr('Group as milestone') : tr('Milestone')}</span>
        </button>
        <button
          type="button"
          className="px-cv-btn"
          data-testid="rf-add-decision"
          title={selP && !multiOn ? `A decision after “${selP.title}” (D)` : 'New decision: two alternative paths (D)'}
          onClick={() => void addDecision(multiOn ? multi : selP ? [selP.id] : [])}
        >
          <Ic name="decision" /> <span>Decision</span>
        </button>
        {view === 'flow' && (
          <>
            <span className="px-cv-div" />
            <button type="button" className="px-cv-ib" data-testid="rf-link-tool" aria-pressed={linkMode} aria-label={tr('Link two projects')} title={tr('Link two projects (L)')} onClick={() => setLinkMode(!linkMode)}>
              <Ic name="link" />
            </button>
          </>
        )}
      </div>

      {/* bottom right: where you are (the minimap shows while you move around, or always with its switch) */}
      {view === 'flow' && minimap()}
      <div className="px-cv-isl px-cv-zoom px-glass px-glass--layered" data-testid="rm-zoom" title="Ctrl + scroll or pinch to zoom · drag empty space, or hold Space and drag, to move around">
        <span ref={glassRef} className="px-glass-pane" aria-hidden="true" />
        <button type="button" className="px-cv-ib" aria-label="Zoom out" title="Zoom out (−)" data-testid="rm-zoom-out" onClick={() => zp.zoomBy(-1)}>
          <Ic name="zout" />
        </button>
        <button type="button" className="px-cv-z" aria-label="Zoom to 100%" title="Back to 100% (0)" data-testid="rm-zoom-level" onClick={zp.reset}>
          {Math.round(zoom * 100)}%
        </button>
        <button type="button" className="px-cv-ib" aria-label="Zoom in" title="Zoom in (+)" data-testid="rm-zoom-in" onClick={() => zp.zoomBy(1)}>
          <Ic name="zin" />
        </button>
        <button type="button" className="px-cv-ib" aria-label="Fit" title={tr('Fit the roadmap (F)')} data-testid="rm-zoom-fit" onClick={zp.fit}>
          <Ic name="fit" />
        </button>
        <span className="px-cv-div" />
        <button type="button" className="px-cv-ib" aria-label="Minimap" title="Minimap" aria-pressed={mmOn && view === 'flow'} disabled={view !== 'flow'} onClick={() => setMmOn(!mmOn)}>
          <Ic name="minimap" />
        </button>
      </div>

      {/* the link tool says what it is waiting for */}
      {linkMode && view === 'flow' && (
        <div className="px-cv-pick" role="status" data-testid="rf-link-banner">
          <Ic name="link" />
          <span>{linkFrom ? `Now pick what comes after “${title(linkFrom)}”` : tr('Pick the project that has to happen first')}</span>
          <button type="button" onClick={() => setLinkMode(false)}>
            {linkFrom ? 'Cancel' : 'Done'}
          </button>
        </div>
      )}
      {/* a milestone picking says what a click on a project does */}
      {selM && msMode && !linkMode && (
        <div className={`px-cv-pick px-cv-pick--ms-${msMode}`} role="status" data-testid="rf-ms-banner">
          <Ic name={msMode === 'in' ? 'flag' : 'lock'} />
          <span>
            {msMode === 'in' ? `${tr('Click projects to add them to “')}${selM.name || tr('the milestone')}”` : `${tr('Click the projects “')}${selM.name || tr('the milestone')}” blocks`}
          </span>
          <button type="button" onClick={() => setMsPick(null)}>
            Done
          </button>
        </div>
      )}
      {/* a decision picking says what a click on a project does */}
      {selD && decMode && !linkMode && (
        <div className={`px-cv-pick px-cv-pick--ms-${decMode === 'a' || decMode === 'b' ? 'in' : 'after'}`} role="status" data-testid="rf-dec-banner">
          <Ic name="decision" />
          <span>
            {decMode === 'from'
              ? `${tr('Click the projects that lead into ')}${decName(selD)}`
              : decMode === 'back'
                ? `${tr('Click the projects that point back to ')}${decName(selD)}`
                : `${tr('Click the project that starts “')}${branchName(selD, decMode)}”`}
          </span>
          <button type="button" onClick={() => setDecPick(null)}>
            Done
          </button>
        </div>
      )}
      {/* the chain under the pointer, in words */}
      <p className={`px-cv-trace${trace ? ' px-cv-trace--on' : ''}`} data-testid="rf-trace" aria-live="polite">
        {trace?.text}
      </p>

      {/* the details sheet: whatever is picked, or the roadmap itself */}
      <aside
        className="px-cv-sheet"
        aria-label="Details"
        data-testid="rf-inspector"
        data-kind={sheetOpen ? (multiOn ? 'multi' : sel.kind) : 'none'}
        aria-hidden={!sheetOpen || undefined}
        inert={!sheetOpen}
      >
       <div className="px-cv-sheet-in">
        {pMulti ? (
          <MultiPanel
            key={shown.multi.join()}
            cards={shown.multi.map((id) => card(id)).filter((c): c is FlowCard => !!c)}
            outcomes={outcomes}
            onPick={pick}
            onClose={clearSel}
            onDeliver={async (oid) => {
              for (const id of multi) if (card(id)?.outcomeId !== oid) await setOutcome(id, oid);
              say(`${plural(multi.length, 'project')} now ${oid ? `deliver “${outcomeById(oid)?.name || tr('that outcome')}”` : tr('deliver no outcome')}.`);
            }}
            onGroup={() => void addOutcome(multi)}
            onMilestone={() => void addMilestone(multi)}
            onChain={() => void chainProjects(multi)}
            onDelete={() => void deleteProjects(multi)}
          />
        ) : pNew ? (
          <NewProjectPanel
            outcome={pNew.opts.outcomeId ? (outcomeById(pNew.opts.outcomeId)?.name || tr('Outcome')) : null}
            after={pNew.opts.after ? title(pNew.opts.after) : null}
            before={pNew.opts.before ? title(pNew.opts.before) : null}
            onTitle={(t) => setPDraft((d) => (d ? { ...d, title: t } : d))}
            onCreate={(t) => pDraft && void createProject(pDraft, t)}
            onClose={clearSel}
          />
        ) : pP ? (
          <ProjectPanel
            key={pP.id}
            c={pP}
            flow={flow}
            outcomes={outcomes}
            maxStep={flow.maxStep}
            loggedMinutes={logged?.get(pP.id) ?? 0}
            onPick={pick}
            onPickMilestone={pickMilestone}
            onPickDecision={pickDecision}
            onClose={clearSel}
            onRename={(t) => void safe('rename it', () => actions.rename(pP.id, t))}
            onOutcome={(oid) => void setOutcome(pP.id, oid)}
            onDoneWhen={(t) => void setExtras(pP.id, { doneWhen: t })}
            onSize={(s) => void setExtras(pP.id, { size: s })}
            onCritical={(on) => void setCritical(pP.id, on)}
            onAddBefore={(id) => void addLink(id, pP.id)}
            onAddAfter={(id) => (id === '__new' ? void addProject({ outcomeId: pP.outcomeId, after: pP.id }) : void addLink(pP.id, id))}
            onKind={(l, k) => void setLinkKind(l, k)}
            onRemoveLink={(l) => void removeLink(l)}
            onOpen={() => onOpenProject(pP.id)}
            onDelete={() => void deleteProjects([pP.id])}
          />
        ) : pL ? (
          <LinkPanel
            key={linkKey(pL)}
            l={pL}
            flow={flow}
            behind={flow.bundles.find((b) => b.key === linkKey(pL))?.edges ?? []}
            titleOf={(id) => model.tree.byId.get(id)?.title ?? 'Untitled'}
            onPick={pick}
            onClose={clearSel}
            onKind={(k) => void setLinkKind(pL, k)}
            onReverse={() => void reverseLink(pL)}
            onRemove={() => void removeLink(pL)}
          />
        ) : pO ? (
          <OutcomePanel
            key={pO.id}
            o={pO}
            index={outcomes.findIndex((o) => o.id === pO.id)}
            count={outcomes.length}
            cards={flow.cards.filter((c) => c.outcomeId === pO.id)}
            driver={flow.caps.find((c) => c.outcome.id === pO.id)?.driver ?? null}
            choices={[...driverMap.values()].filter((v) => v.visionId !== vision?.id)}
            loopIds={loopIds}
            onOpenVision={onOpenVision}
            free={layout === 'free'}
            onPick={pick}
            onClose={clearSel}
            onPatch={(patch) => void patchOutcome(pO.id, patch)}
            onAddProject={() => void addProject({ outcomeId: pO.id })}
            onMove={(dir) => moveOutcome(pO.id, dir)}
            onDelete={() => void deleteOutcome(pO.id)}
          />
        ) : pM ? (
          <MilestonePanel
            key={pM.id}
            m={{ ...pM, milestone: msNow(pM.id) ?? pM.milestone }}
            saved={pMSaved}
            decisions={model.decisions}
            onPickDecision={pickDecision}
            mode={msPick?.id === pM.id ? msPick.mode : null}
            flow={flow}
            milestones={model.milestones}
            onPick={pick}
            onPickMilestone={pickMilestone}
            onClose={clearSel}
            onMode={(mode) => setMsPick(mode ? { id: pM.id, mode } : null)}
            onPatch={(patch) => void patchMilestone(pM.id, patch)}
            onToggleBlocking={() => void toggleMilestoneBlocking(pM.id)}
            onDelete={() => void deleteMilestone(pM.id)}
          />
        ) : pD ? (
          <DecisionPanel
            key={pD.id}
            d={pD}
            flow={flow}
            mode={decPick?.id === pD.id ? decPick.mode : null}
            pathCount={(b) => pathOf(pD.decision, b).size}
            onPick={pick}
            onClose={clearSel}
            onMode={(mode) => setDecPick(mode ? { id: pD.id, mode } : null)}
            onQuestion={(q) => void patchDecision(pD.id, { question: q })}
            onLabel={(b, label) => {
              const cur = decisionsNow().find((x) => x.id === pD.id);
              if (cur) void patchDecision(pD.id, { [b]: { ...cur[b], label } });
            }}
            onRole={(pid, role, on) => void setDecisionRole(pD.id, pid, role, on)}
            onNewOnPath={(b) => void startPath(pD.id, b, null)}
            onDecide={(b) => void decide(pD.id, b)}
            onReopen={() => void reopenDecision(pD.id)}
            onDelete={() => void deleteDecision(pD.id)}
          />
        ) : (
          <RoadmapPanel
            vision={vision}
            visionColor={visionColor}
            horizon={horizon}
            caps={flow.caps}
            truth={truth}
            milestones={model.milestones}
            msStep={(m) => Math.max(0, ...m.projectIds.map((id) => flow.byId.get(id)?.step ?? 0))}
            layout={layout}
            title={roadmapName}
            titleSlot={titleSlot}
            description={roadmap.description}
            footSlot={footSlot}
            onClose={clearSel}
            onOutcome={(id) => {
              setSel({ kind: 'outcome', id });
              setMulti([]);
            }}
            onAddOutcome={() => void addOutcome()}
            onMilestone={pickMilestone}
            onAddMilestone={() => void addMilestone()}
            onLayout={setLayout}
            onEditVision={() => onNavigate('/vision')}
          />
        )}
       </div>
      </aside>
      <GlassToast message={toast} className="px-rf-toast" role="status" data-testid="rf-toast" />
    </div>
  );
}

/** JSON with sorted keys: the synced row's jsonb comes back in its own key order. */
function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  if (v && typeof v === 'object')
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableJson((v as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  return JSON.stringify(v) ?? 'null';
}

/** Free flow's board, big enough for every card, pentagon and diamond, and for milestone glass stretched past them (`glass`). */
function freeBoardSize(free: FreeLayout, drag: Drag | null, glass: readonly Box[] = []) {
  let right = 0;
  let bottom = 0;
  for (const b of glass) {
    right = Math.max(right, b.x + b.w + 16);
    bottom = Math.max(bottom, b.y + b.h + 14);
  }
  const ids = drag && (drag.kind === 'fcards' || drag.kind === 'fms') && drag.moved ? drag.ids : [];
  const dx = drag && 'dx' in drag ? drag.dx : 0;
  const dy = drag && 'dy' in drag ? drag.dy : 0;
  for (const [id, q] of free.proj) {
    const x = ids.includes(id) ? q.x + dx : q.x;
    const y = ids.includes(id) ? q.y + dy : q.y;
    right = Math.max(right, x + F.W + 16);
    bottom = Math.max(bottom, y + F.H + 14);
  }
  for (const q of free.out.values()) {
    right = Math.max(right, q.x + O.W + 16);
    bottom = Math.max(bottom, q.y + O.H + 14);
  }
  for (const q of free.dec.values()) {
    right = Math.max(right, q.x + F.W + 16);
    bottom = Math.max(bottom, q.y + F.H + 14);
  }
  const vx = Math.max(F.MIN_VX, right + 90);
  const h = Math.max(640, bottom + 70);
  return { w: vx + F.VW + 24, h, vx, vh: h - 48 };
}

type TickIcon = 'lock' | 'check';

interface BoardActions {
  pressStructured: (e: ReactPointerEvent, id: string) => void;
  pressFree: (e: ReactPointerEvent, id: string) => void;
  port: (e: ReactPointerEvent, id: string, side: 'l' | 'r', kind: 'slink' | 'flink') => void;
  /** A card picked with the keyboard (a pointer picks on release). */
  pick: (id: string) => void;
  arrow: (e: ReactKeyboardEvent, id: string) => void;
  toggleOpen: (id: string) => void;
}

const cardLabel = (c: FlowCard) => `${c.title}, ${c.step === null ? 'any time' : `phase ${c.step}`}, ${c.meta}${c.critical ? ', critical path' : ''}`;

/** A project picked for the milestone or decision whose details are open. */
function MsTick({ icon }: { icon: TickIcon | null }) {
  return icon === null ? null : (
    <span className="px-rf-mstick" aria-hidden="true">
      <Ic name={icon} />
    </span>
  );
}

/** What both boards' cards are given: plain values, so that one that looks the same is not drawn again (the board renders per frame of a drag). */
interface BoardCardProps {
  c: FlowCard;
  cls: string;
  ms: 'on' | 'can' | 'held' | null;
  tick: TickIcon | null;
  crit: boolean;
  pressed: boolean;
  board: RefObject<BoardActions>;
}

/**
 * Same props, the card's own fields compared one by one: the flow is worked out again
 * for each frame of a card opening, and hands every card a new object saying the same.
 */
function sameCard<P extends BoardCardProps>(a: P, b: P): boolean {
  for (const k of Object.keys(b) as (keyof P)[]) if (k !== 'c' && !Object.is(a[k], b[k])) return false;
  if (a.c === b.c) return true;
  for (const k of Object.keys(b.c) as (keyof FlowCard)[]) if (!Object.is(a.c[k], b.c[k])) return false;
  return Object.keys(a.c).length === Object.keys(b.c).length;
}

/** A project on the structured board, or the tick a finished one folds into. `open`: whether its insides show (null: it has none to show); `rows`: them, while they do. */
const StructuredCard = memo(function StructuredCard({ c, cls, ms, tick, crit, pressed, warn, open, openT, rows, board }: BoardCardProps & { c: BoardCard; warn: boolean; open: boolean | null; openT: number; rows: ReactNode }) {
  return (
    <div
      className={cls}
      data-testid={`rf-card-${c.id}`}
      data-glide={c.id}
      data-h={c.h > S.H ? `${c.h}px` : ''}
      data-trace={c.id}
      data-state={c.state}
      data-step={c.step ?? 'any'}
      data-lane={c.lane}
      data-ms={ms ?? undefined}
      data-tick={c.tick || undefined}
      title={c.tick ? c.title : undefined}
      data-crit={crit ? (c.critical ? 'flag' : 'path') : undefined}
      style={{ left: c.x, top: c.y, ...(c.h > S.H ? { height: c.h, ['--px-rf-rows-h' as string]: `${c.h - S.H}px` } : {}) }}
    >
      <MsTick icon={tick} />
      <button
        type="button"
        className="px-rf-body"
        aria-pressed={pressed}
        aria-label={cardLabel(c)}
        onPointerDown={(e) => board.current.pressStructured(e, c.id)}
        onClick={(e) => {
          if (e.detail === 0) board.current.pick(c.id); // keyboard; pointer picks on release
        }}
        onKeyDown={(e) => {
          if (open !== null) board.current.arrow(e, c.id);
        }}
      >
        {c.tick ? <Door state={c.state} pct={c.pct} size={B.TICK} /> : <CardFace c={c} warn={warn} />}
      </button>
      {open !== null && (
        <button
          type="button"
          className="px-rf-open"
          data-testid={`rf-open-${c.id}`}
          aria-expanded={open}
          aria-label={`Show ${insideOf(c)} in ${c.title}`}
          onClick={() => board.current.toggleOpen(c.id)}
        >
          <Chevron t={openT} />
        </button>
      )}
      {rows !== null && (
        <div className="px-rf-rows" style={{ ['--px-rf-t' as string]: openT }}>
          {rows}
        </div>
      )}
      {/* (a tick has no room for its dots: the link tool, or unfolding it, links it) */}
      {!c.tick && (
        <>
          <button type="button" className="px-rf-port px-rf-port--l" data-testid={`rf-port-l-${c.id}`} aria-label={`Drag onto what has to finish before ${c.title}`} onPointerDown={(e) => board.current.port(e, c.id, 'l', 'slink')} />
          <button type="button" className="px-rf-port px-rf-port--r" data-testid={`rf-port-r-${c.id}`} aria-label={`Drag onto what waits on ${c.title}`} onPointerDown={(e) => board.current.port(e, c.id, 'r', 'slink')} />
        </>
      )}
    </div>
  );
}, sameCard);

/** A project on the free board, at (x, y). `edit`: its name being typed, in place of what it says. */
const FreeCard = memo(function FreeCard({ c, x, y, cls, ms, tick, crit, pressed, deadEnd, edit, board }: BoardCardProps & { x: number; y: number; deadEnd: boolean; edit: ReactNode }) {
  return (
    <div
      className={cls}
      data-testid={`rf-fcard-${c.id}`}
      data-glide={c.id}
      data-outcome={c.outcomeId ?? ''}
      data-ms={ms ?? undefined}
      data-crit={crit ? (c.critical ? 'flag' : 'path') : undefined}
      style={{ left: x, top: y }}
    >
      <MsTick icon={tick} />
      {edit ?? (
        <button
          type="button"
          className="px-rf-body"
          aria-pressed={pressed}
          aria-label={cardLabel(c)}
          onPointerDown={(e) => board.current.pressFree(e, c.id)}
          onClick={(e) => {
            if (e.detail === 0) board.current.pick(c.id);
          }}
        >
          <span className="px-rf-ftop">
            <span className="px-rf-fstep" title="Phase in the order of work">{c.step ?? '·'}</span>
            <span className="px-rf-ftitle">{c.title}</span>
          </span>
          <span className="px-rf-meta">
            <Door state={c.state} pct={c.pct} />
            <span>{c.meta}</span>
            {deadEnd && (
              <span className="px-rf-dead" title={tr('Doesn’t deliver an outcome or lead to one')}>
                <Warn size={10} /> dead end
              </span>
            )}
          </span>
        </button>
      )}
      <button type="button" className="px-rf-handle px-rf-handle--l" data-testid={`rf-handle-l-${c.id}`} aria-label={`${tr('Add a project before ')}${c.title}, or drag to link`} onPointerDown={(e) => board.current.port(e, c.id, 'l', 'flink')}>
        <Ic name="plus" />
      </button>
      <button type="button" className="px-rf-handle px-rf-handle--r" data-testid={`rf-handle-r-${c.id}`} aria-label={`${tr('Add a project after ')}${c.title}, or drag to link`} onPointerDown={(e) => board.current.port(e, c.id, 'r', 'flink')}>
        <Ic name="plus" />
      </button>
    </div>
  );
}, sameCard);

function CardFace({ c, warn }: { c: FlowCard; warn: boolean }) {
  return (
    <>
      <span className="px-rf-title">{c.title}</span>
      {c.state === 'now' && (
        <span className="px-rf-bar-line">
          <i style={{ width: `${c.pct}%` } as CSSProperties} />
        </span>
      )}
      <span className="px-rf-meta">
        <Door state={c.state} pct={c.pct} />
        <span>{c.meta}</span>
        {warn && (
          <span title={tr('Doesn’t deliver an outcome')}>
            <Warn />
          </span>
        )}
        {c.extras.size && <span className="px-rf-size">{c.extras.size}</span>}
      </span>
    </>
  );
}

/** A text field that writes on blur / Enter, and follows the stored value while not being edited. */
function CommitText({
  id,
  value,
  onCommit,
  multiline,
  className,
  placeholder,
  label,
  rows,
}: {
  id: string;
  value: string;
  onCommit: (v: string) => void;
  multiline?: boolean;
  className: string;
  placeholder?: string;
  label: string;
  rows?: number;
}) {
  const [draft, setDraft] = useState(value);
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setDraft(value);
  }, [value]);
  const commit = () => {
    focused.current = false;
    if (draft !== value) onCommit(draft);
  };
  const common = {
    id,
    className,
    value: draft,
    placeholder,
    'aria-label': label,
    'data-testid': id,
    onFocus: () => (focused.current = true),
    onBlur: commit,
  };
  return multiline ? (
    <textarea {...common} rows={rows ?? 3} onChange={(e) => setDraft(e.target.value)} />
  ) : (
    <input
      {...common}
      onChange={(e) => setDraft(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key === 'Escape') {
          setDraft(value);
          focused.current = false;
        }
      }}
    />
  );
}

/** The details sheet's "Critical path" switch, for a project or an outcome. */
function CritToggle({ on, testId, hint, onToggle }: { on: boolean; testId: string; hint: string; onToggle: () => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} className={`px-rf-crit-toggle${on ? ' px-rf-crit-toggle--on' : ''}`} data-testid={testId} onClick={onToggle}>
      <span className="px-rf-sw" aria-hidden="true" />
      <span className="px-rf-crit-toggle-t">
        <span>Critical path</span>
        <span className="px-rf-crit-toggle-h">{hint}</span>
      </span>
      <Ic name="pinned" />
    </button>
  );
}

/**
 * The sheet of a project being made: just its title. Nothing exists until "Create project"
 * (or Enter) with a title; closing it, or picking anything else, leaves nothing behind.
 */
function NewProjectPanel({
  outcome,
  after,
  before,
  onTitle,
  onCreate,
  onClose,
}: {
  outcome: string | null;
  after: string | null;
  before: string | null;
  onTitle: (t: string) => void;
  onCreate: (t: string) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState('');
  const ready = text.trim().length > 0;
  const go = () => ready && onCreate(text.trim());
  return (
    <>
      <PanelHead eyebrow={tr('New project')} chip={tr('made once it has a title')} onClose={onClose} />
      <div className="px-rf-stack">
        <input
          id="rf-np-title"
          data-testid="rf-np-title"
          className="px-rf-title-input"
          aria-label={tr('Project title')}
          placeholder={tr('Project title…')}
          autoFocus
          autoComplete="off"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            onTitle(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              go();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              onClose();
            }
          }}
        />
        {(outcome || after || before) && (
          <p className="px-rf-np-where">
            {after && <span>{tr('After ')}<b>{after}</b></span>}
            {before && <span>{tr('Before ')}<b>{before}</b></span>}
            {outcome && <span>{tr('Delivers ')}<b>{outcome}</b></span>}
          </p>
        )}
        <div className="px-rf-np-actions">
          <button type="button" className="px-cv-btn px-cv-btn--ink" data-testid="rf-np-create" disabled={!ready} onClick={go}>
            {tr('Create project')}
          </button>
          <button type="button" className="px-cv-btn" data-testid="rf-np-cancel" onClick={onClose}>
            {tr('Cancel')}
          </button>
        </div>
      </div>
    </>
  );
}

function PanelHead({ eyebrow, chip, onClose }: { eyebrow: string; chip?: string; onClose: () => void }) {
  return (
    <div className="px-rf-insp-head">
      <span className="px-rf-eyebrow">{eyebrow}</span>
      {chip && <span className="px-rf-chipstep">{chip}</span>}
      <span style={{ flex: '1 1 auto' }} />
      <button type="button" className="px-btn px-btn--sm px-btn--ghost" aria-label="Close details" onClick={onClose}>
        <Ic name="x" />
      </button>
    </div>
  );
}

function DepRow({ id, flow, side, link, onPick, onKind, onRemove }: { id: string; flow: FlowModel; side: 'after' | 'unlocks'; link: RoadmapLink; onPick: (id: string) => void; onKind: (k: LinkKind) => void; onRemove: () => void }) {
  const q = flow.byId.get(id);
  if (!q) return null;
  return (
    <div className="px-rf-dep" data-testid={`rf-dep-${link.from}-${link.to}`}>
      <button type="button" className="px-rf-dep-name" onClick={() => onPick(id)}>
        <Door state={q.state} pct={q.pct} />
        <span>{q.title}</span>
      </button>
      {link.edge ? (
        <button
          type="button"
          className="px-rf-dep-kind"
          data-testid={`rf-dep-kind-${link.from}-${link.to}`}
          title="Switch between finish → start and start together"
          onClick={() => onKind(link.kind === 'SS' ? 'FS' : 'SS')}
        >
          {kindLabel(link.kind, side)}
        </button>
      ) : (
        <span className="px-rf-dep-kind px-rf-dep-kind--static" title={tr('Linked through tasks inside the two projects — edit those in Projects')}>
          {tr('via tasks')}
        </span>
      )}
      {link.edge && (
        <button type="button" className="px-btn px-btn--sm px-btn--ghost" aria-label={`Remove the link to ${q.title}`} data-testid={`rf-dep-remove-${link.from}-${link.to}`} onClick={onRemove}>
          <Ic name="x" />
        </button>
      )}
    </div>
  );
}

function ProjectPanel({
  c,
  flow,
  outcomes,
  maxStep,
  loggedMinutes,
  onPick,
  onPickMilestone,
  onPickDecision,
  onClose,
  onRename,
  onOutcome,
  onDoneWhen,
  onSize,
  onCritical,
  onAddBefore,
  onAddAfter,
  onKind,
  onRemoveLink,
  onOpen,
  onDelete,
}: {
  c: FlowCard;
  flow: FlowModel;
  outcomes: readonly FlowOutcome[];
  maxStep: number;
  loggedMinutes: number;
  onPick: (id: string) => void;
  onPickMilestone: (id: string) => void;
  onPickDecision: (id: string) => void;
  onClose: () => void;
  onRename: (t: string) => void;
  onOutcome: (id: string | null) => void;
  onDoneWhen: (t: string) => void;
  onSize: (s: ProjectSize | null) => void;
  onCritical: (on: boolean) => void;
  onAddBefore: (id: string) => void;
  onAddAfter: (id: string) => void;
  onKind: (l: RoadmapLink, k: LinkKind) => void;
  onRemoveLink: (l: RoadmapLink) => void;
  onOpen: () => void;
  onDelete: () => void;
}) {
  const p = c.project;
  const inLinks = flow.links.filter((l) => l.to === c.id);
  const outLinks = flow.links.filter((l) => l.from === c.id);
  const before = flow.cards.filter((q) => q.id !== c.id && !p.waitsOn.includes(q.id) && !reaches(flow.links, c.id, q.id));
  const after = flow.cards.filter((q) => q.id !== c.id && !p.unblocks.includes(q.id) && !reaches(flow.links, q.id, c.id));
  const milestones = p.shape.children.filter((x) => x.node.node_type === 'milestone');
  const blockerParts = [
    ...p.blockedBy.map((b) => flow.byId.get(b)?.title ?? '').filter(Boolean),
    ...p.blockedByMilestones.map((m) => `${tr('Milestone: ')}${m.name || 'Untitled'}`),
    ...p.blockedByDecisions.map((id) => `the decision “${flow.decisionById.get(id)?.model.question || 'Untitled'}”`),
  ];
  /** Its part in each decision it has one in. */
  const decParts = flow.decisions.flatMap((q) => {
    const m = q.model;
    const ask = `“${m.question || 'Untitled decision'}”`;
    if (m.fromIds.includes(c.id)) return [{ id: m.id, text: `Leads into ${ask}` }];
    for (const b of ['a', 'b'] as const) if (m[b].ids.includes(c.id)) return [{ id: m.id, text: `Starts ${branchName(m, b)} of ${ask}` }];
    if (m.backIds.includes(c.id)) return [{ id: m.id, text: `Points back to ${ask}` }];
    return [];
  });
  const stateText =
    c.state === 'done'
      ? tr('Done — every task in it is finished.')
      : c.state === 'now'
        ? `In progress · ${c.pct}% done`
        : c.state === 'ready'
          ? p.waitsOn.length
            ? 'Ready to start — everything before it is done.'
            : 'Ready to start — nothing has to come first.'
          : `Waiting on ${blockerParts.join(' and ')}`;
  const hasOutcomes = outcomes.length > 0;
  /** What it glows for, when it isn't flagged itself: the flagged projects and outcomes it leads to. */
  const critFor = c.critical || !flow.crit.cards.has(c.id)
    ? []
    : [
        ...flow.cards.filter((q) => q.critical && q.id !== c.id && reaches(flow.links, c.id, q.id)).map((q) => `“${q.title}”`),
        ...outcomes
          .filter((o) => o.critical && flow.cards.some((q) => q.outcomeId === o.id && (q.id === c.id || reaches(flow.links, c.id, q.id))))
          .map((o) => `${tr('the outcome “')}${o.name || tr('Outcome')}”`),
      ];
  return (
    <>
      <PanelHead eyebrow={tr('Project')} chip={c.step === null ? 'Any time' : `Phase ${c.step} of ${maxStep}`} onClose={onClose} />
      <div className="px-rf-stack">
        <CommitText id="rf-p-title" className="px-rf-title-input" value={c.title} label={tr('Project name')} onCommit={(t) => t.trim() && onRename(t.trim())} />
        <div className="px-rf-state" data-testid="rf-p-state">
          <Door state={c.state} pct={c.pct} size={12} />
          <span>{stateText}</span>
        </div>
        {p.blockedByMilestones.length > 0 && (
          <div className="px-rf-ms-blockers" data-testid="rf-p-milestone-blockers">
            {p.blockedByMilestones.map((m) => (
              <button
                key={m.id}
                type="button"
                className="px-rf-ms-blocker-chip"
                onClick={() => onPickMilestone(m.id)}
              >
                ◆ Blocked by {m.name || tr('Untitled milestone')} ({m.completedCount}/{m.totalCount})
              </button>
            ))}
          </div>
        )}
        {decParts.length > 0 && (
          <div className="px-rf-ms-blockers" data-testid="rf-p-decisions">
            {decParts.map((x) => (
              <button key={x.id} type="button" className="px-rf-ms-blocker-chip px-rf-dec-chip" onClick={() => onPickDecision(x.id)}>
                <Ic name="decision" /> {x.text}
              </button>
            ))}
          </div>
        )}
      </div>
      <CritToggle
        on={c.critical}
        testId="rf-p-critical"
        hint={c.critical ? tr('It glows, with every arrow and project before it.') : critFor.length > 0 ? `Glows: it comes before ${critFor.join(', ')}.` : 'Light it and everything before it.'}
        onToggle={() => onCritical(!c.critical)}
      />
      {flow.onChain.has(c.id) && c.state !== 'done' && <div className="px-rf-note">{tr('On the longest chain. A slip here pushes back the whole roadmap.')}</div>}
      {hasOutcomes && !c.outcomeId && (
        <div className="px-rf-warnnote">
          <Warn size={14} />
          <span>
            {tr('This doesn’t move any outcome')}{c.leads ? tr(' itself, though it leads to projects that do.') : tr(', so it doesn’t move the vision. Pick the outcome it serves.')}
          </span>
        </div>
      )}
      <div className="px-rf-field">
        <label className="px-rf-label" htmlFor="rf-p-outcome">
          Delivers
        </label>
        <Select id="rf-p-outcome" data-testid="rf-p-outcome" className={`px-rf-select${hasOutcomes && !c.outcomeId ? ' px-rf-select--warn' : ''}`} value={c.outcomeId ?? ''} onChange={(e) => onOutcome(e.target.value || null)}>
          <option value="">{tr('No outcome')}</option>
          {outcomes.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name || tr('Outcome')}
              {o.statement ? ` · ${o.statement}` : ''}
            </option>
          ))}
        </Select>
      </div>
      <div className="px-rf-field">
        <label className="px-rf-label" htmlFor="rf-p-done">
          Done when
        </label>
        <CommitText id="rf-p-done" multiline className="px-rf-textarea" value={c.extras.doneWhen} label="Done when" placeholder={tr('One sentence: what is true once this project is finished?')} onCommit={onDoneWhen} />
      </div>
      <div className="px-rf-field">
        <span className="px-rf-label" id="rf-p-size-l">
          Rough size
        </span>
        <div className="px-rf-seg" role="group" aria-labelledby="rf-p-size-l">
          {PROJECT_SIZES.map((s) => (
            <button key={s.value} type="button" aria-pressed={c.extras.size === s.value} data-testid={`rf-p-size-${s.value}`} onClick={() => onSize(c.extras.size === s.value ? null : s.value)}>
              {s.label}
            </button>
          ))}
        </div>
      </div>
      <div className="px-rf-field">
        <span className="px-rf-label">Time logged</span>
        <span className="px-rf-logged" data-testid="rf-p-logged">
          {loggedText(loggedMinutes, p.node.estimate_minutes)}
        </span>
      </div>
      <div className="px-rf-sec">
        <div className="px-rf-sec-head">
          <span>Has to happen first</span>
          <span className="px-rf-n">{inLinks.length}</span>
        </div>
        {inLinks.map((l) => (
          <DepRow key={linkKey(l)} id={l.from} flow={flow} side="after" link={l} onPick={onPick} onKind={(k) => onKind(l, k)} onRemove={() => onRemoveLink(l)} />
        ))}
        {inLinks.length === 0 && <p className="px-rf-empty">Nothing — it can start any time.</p>}
        <Select className="px-rf-add" data-testid="rf-add-before" aria-label="Add something that must come first" value="" onChange={(e) => e.target.value && onAddBefore(e.target.value)}>
          <option value="">+ Add something that must come first…</option>
          {before.map((q) => (
            <option key={q.id} value={q.id}>
              {q.title}
            </option>
          ))}
        </Select>
      </div>
      <div className="px-rf-sec">
        <div className="px-rf-sec-head">
          <span>Unlocks</span>
          <span className="px-rf-n">{outLinks.length}</span>
        </div>
        {outLinks.map((l) => (
          <DepRow key={linkKey(l)} id={l.to} flow={flow} side="unlocks" link={l} onPick={onPick} onKind={(k) => onKind(l, k)} onRemove={() => onRemoveLink(l)} />
        ))}
        {outLinks.length === 0 && <p className="px-rf-empty">Nothing waits on it yet.</p>}
        <Select className="px-rf-add" data-testid="rf-add-after" aria-label="Add what this makes possible" value="" onChange={(e) => e.target.value && onAddAfter(e.target.value)}>
          <option value="">+ Add what this makes possible…</option>
          <option value="__new">{tr('A new project')}</option>
          {after.map((q) => (
            <option key={q.id} value={q.id}>
              {q.title}
            </option>
          ))}
        </Select>
      </div>
      <div className="px-rf-sec">
        <div className="px-rf-sec-head">
          <span>{tr('Task groups')}</span>
          <span className="px-rf-n">{milestones.length ? `${milestones.filter(itemDone).length} of ${milestones.length}` : ''}</span>
        </div>
        {milestones.map((m) => (
          <div key={m.node.id} className={`px-rf-ms${itemDone(m) ? ' px-rf-ms--done' : ''}`}>
            <span className="px-rf-ms-box" aria-hidden="true" />
            <span>{m.node.title}</span>
          </div>
        ))}
        {milestones.length === 0 && <p className="px-rf-empty">{tr('No task groups yet.')}</p>}
        <p className="px-rf-hint">
          {p.shape.tasks ? `${plural(p.shape.tasks, 'task')}${tr(' live inside the project — ')}${p.shape.openTasks} open. This view never shows them.` : tr('No tasks yet. Add task groups and tasks in Projects when it gets closer.')}
        </p>
      </div>
      <div className="px-rf-foot">
        <button type="button" className="px-btn px-btn--sm" data-testid="rf-p-open" onClick={onOpen}>
          Open details
        </button>
        <span style={{ flex: '1 1 auto' }} />
        <button type="button" className="px-btn px-btn--sm px-btn--danger" data-testid="rf-p-delete" onClick={onDelete}>
          <Ic name="trash" /> Delete
        </button>
      </div>
    </>
  );
}

function OutcomePanel({
  o,
  index,
  count,
  cards,
  driver,
  choices,
  loopIds,
  onOpenVision,
  free,
  onPick,
  onClose,
  onPatch,
  onAddProject,
  onMove,
  onDelete,
}: {
  o: FlowOutcome;
  index: number;
  count: number;
  cards: readonly FlowCard[];
  /** The vision it waits on, while that vision exists. */
  driver: OutcomeDriver | null;
  /** The visions it could wait on (never this roadmap's own). */
  choices: readonly OutcomeDriver[];
  /** Of those, the ones that would close a loop. */
  loopIds?: ReadonlySet<string>;
  onOpenVision?: (visionId: string) => void;
  free: boolean;
  onPick: (id: string) => void;
  onClose: () => void;
  onPatch: (patch: Partial<FlowOutcome>) => void;
  onAddProject: () => void;
  onMove: (dir: -1 | 1) => void;
  onDelete: () => void;
}) {
  const sorted = [...cards].sort((a, b) => (a.step ?? 0) - (b.step ?? 0));
  const driven = !!o.visionId;
  const open = choices.filter((v) => !loopIds?.has(v.visionId));
  const doneN = cards.filter((c) => c.state === 'done').length;
  return (
    <>
      <PanelHead eyebrow={tr('Outcome')} chip={free ? 'a pentagon in free flow' : 'a row in the flow'} onClose={onClose} />
      <div className="px-rf-field">
        <label className="px-rf-label" htmlFor="rf-o-name">
          Short name
        </label>
        <CommitText id="rf-o-name" className="px-rf-input" value={o.name} label="Short name" placeholder={tr('Name this outcome')} onCommit={(v) => onPatch({ name: v.trim() })} />
      </div>
      <CritToggle
        on={!!o.critical}
        testId="rf-o-critical"
        hint={o.critical ? tr('It glows, with its arrow into the vision and everything that leads to it.') : tr('Light it, its arrow into the vision, and everything that leads to it.')}
        onToggle={() => onPatch({ critical: !o.critical })}
      />
      <div className="px-rf-field">
        <label className="px-rf-label" htmlFor="rf-o-statement">
          What has to be true
        </label>
        <CommitText id="rf-o-statement" multiline rows={2} className="px-rf-textarea" value={o.statement} label="What has to be true" placeholder="For example: the studio runs without me three days a week" onCommit={(v) => onPatch({ statement: v })} />
      </div>
      <div className="px-rf-field">
        <span className="px-rf-label" id="rf-o-by-l">
          {tr('Comes true when')}
        </span>
        <div className="px-rf-seg" role="group" aria-labelledby="rf-o-by-l">
          <button type="button" aria-pressed={!driven} data-testid="rf-o-by-projects" onClick={() => driven && onPatch({ visionId: undefined })}>
            {tr('Its projects are done')}
          </button>
          <button
            type="button"
            aria-pressed={driven}
            data-testid="rf-o-by-vision"
            disabled={!driven && open.length === 0}
            title={!driven && open.length === 0 ? tr('There’s no other vision for it to wait on') : undefined}
            onClick={() => !driven && open[0] && onPatch({ visionId: open[0].visionId })}
          >
            {tr('Another vision is achieved')}
          </button>
        </div>
        {driven && (
          <>
            <Select
              id="rf-o-vision"
              data-testid="rf-o-vision"
              aria-label={tr('The vision it waits on')}
              className={`px-rf-select${driver ? '' : ' px-rf-select--warn'}`}
              value={o.visionId}
              onChange={(e) => e.target.value && onPatch({ visionId: e.target.value })}
            >
              {!driver && <option value={o.visionId}>{tr('A vision that’s gone — pick another')}</option>}
              {choices.map((v) => {
                const loops = !!loopIds?.has(v.visionId) && v.visionId !== o.visionId;
                return (
                  <option key={v.visionId} value={v.visionId} disabled={loops}>
                    {v.title || tr('Untitled vision')}
                    {loops ? tr(' (it waits on this vision)') : v.achieved ? tr(' · achieved') : ''}
                  </option>
                );
              })}
            </Select>
            {driver && (
              <p className="px-rf-hint" data-testid="rf-o-vision-state">
                {driver.achieved
                  ? cards.length && doneN < cards.length
                    ? `${driver.title}${tr(' is achieved. It comes true once the projects below are done.')}`
                    : `${driver.title}${tr(' is achieved, so this is true.')}`
                  : `${tr('Comes true once ')}${driver.title}${tr(' is achieved — every outcome of its current roadmap true')}${cards.length ? tr(' — and the projects below are done.') : '.'}`}{' '}
                {onOpenVision && (
                  <button type="button" className="px-cv-link" data-testid="rf-o-open-vision" onClick={() => onOpenVision(driver.visionId)}>
                    {tr('Open its roadmap')}
                  </button>
                )}
              </p>
            )}
          </>
        )}
      </div>
      {cards.length === 0 && !driven && (
        <div className="px-rf-warnnote">
          <Warn size={14} />
          <span>{tr('Nothing on this roadmap delivers this yet. Until something does, the roadmap can’t reach its vision.')}</span>
        </div>
      )}
      <div className="px-rf-field">
        <label className="px-rf-label" htmlFor="rf-o-measure">
          How you’ll know it’s true
        </label>
        <CommitText id="rf-o-measure" multiline className="px-rf-textarea" value={o.measure} label="How you’ll know it’s true" onCommit={(v) => onPatch({ measure: v })} />
      </div>
      <div className="px-rf-sec">
        <div className="px-rf-sec-head">
          <span>{driven ? tr('Projects that also deliver it') : tr('Projects that deliver it')}</span>
          <span className="px-rf-n">
            {doneN} of {cards.length} done
          </span>
        </div>
        {sorted.map((c) => (
          <div key={c.id} className="px-rf-dep">
            <button type="button" className="px-rf-dep-name" onClick={() => onPick(c.id)}>
              <Door state={c.state} pct={c.pct} />
              <span>{c.title}</span>
            </button>
            <span className="px-rf-dep-kind px-rf-dep-kind--static">{c.step === null ? 'any time' : `phase ${c.step}`}</span>
          </div>
        ))}
        <button type="button" className="px-rf-addbtn" data-testid="rf-o-add-project" onClick={onAddProject}>
          <Ic name="plus" /> {tr('Add a project for this outcome')}
        </button>
      </div>
      <div className="px-rf-foot">
        <button type="button" className="px-btn px-btn--sm px-btn--ghost" disabled={index <= 0} onClick={() => onMove(-1)}>
          Move up
        </button>
        <button type="button" className="px-btn px-btn--sm px-btn--ghost" disabled={index >= count - 1} onClick={() => onMove(1)}>
          Move down
        </button>
        <span style={{ flex: '1 1 auto' }} />
        <button type="button" className="px-btn px-btn--sm px-btn--danger" data-testid="rf-o-delete" onClick={onDelete}>
          {free ? 'Ungroup' : tr('Remove outcome')}
        </button>
      </div>
    </>
  );
}

/** How many of the dependencies behind a link the details column spells out. */
const BEHIND_MAX = 8;

function LinkPanel({
  l,
  flow,
  behind,
  titleOf,
  onPick,
  onClose,
  onKind,
  onReverse,
  onRemove,
}: {
  l: RoadmapLink;
  flow: FlowModel;
  /** Every dependency it rolls up. */
  behind: readonly Edge[];
  titleOf: (id: string) => string;
  onPick: (id: string) => void;
  onClose: () => void;
  onKind: (k: LinkKind) => void;
  onReverse: () => void;
  onRemove: () => void;
}) {
  const a = flow.byId.get(l.from);
  const b = flow.byId.get(l.to);
  if (!a || !b) return null;
  return (
    <>
      <PanelHead eyebrow="Link" onClose={onClose} />
      <div className="px-rf-stack">
        <div className="px-rf-dep">
          <button type="button" className="px-rf-dep-name" onClick={() => onPick(a.id)}>
            <Door state={a.state} pct={a.pct} />
            <span>{a.title}</span>
          </button>
          <span className="px-rf-dep-kind px-rf-dep-kind--static">first</span>
        </div>
        <div className="px-rf-dep">
          <button type="button" className="px-rf-dep-name" onClick={() => onPick(b.id)}>
            <Door state={b.state} pct={b.pct} />
            <span>{b.title}</span>
          </button>
          <span className="px-rf-dep-kind px-rf-dep-kind--static">then</span>
        </div>
      </div>
      {behind.length > 0 && (
        <div className="px-rf-field">
          <span className="px-rf-label" id="rf-link-behind-l">
            Behind this link
          </span>
          <ul className="px-rf-behind" aria-labelledby="rf-link-behind-l" data-testid="rf-link-behind">
            {behind.slice(0, BEHIND_MAX).map((e) => (
              <li key={e.id}>
                {titleOf(e.predecessor_id)} → {titleOf(e.successor_id)}
                {e.edge_type !== 'FS' && <span className="px-rf-behind-kind">{e.edge_type === 'SS' ? kindLabel('SS', 'after') : e.edge_type}</span>}
              </li>
            ))}
          </ul>
          {behind.length > BEHIND_MAX && <p className="px-rf-hint">{behind.length - BEHIND_MAX} more</p>}
        </div>
      )}
      {l.edge ? (
        <>
          <div className="px-rf-field">
            <span className="px-rf-label" id="rf-link-kind-l">
              How they connect
            </span>
            <div className="px-rf-seg" role="group" aria-labelledby="rf-link-kind-l">
              <button type="button" aria-pressed={l.kind === 'FS'} data-testid="rf-link-fs" onClick={() => onKind('FS')}>
                Finish → start
              </button>
              <button type="button" aria-pressed={l.kind === 'SS'} data-testid="rf-link-ss" onClick={() => onKind('SS')}>
                Start together
              </button>
            </div>
            <p className="px-rf-hint">
              {l.kind === 'SS' ? `${b.title} can start once ${a.title} has started. They share a phase.` : `${b.title} starts after ${a.title} is finished.`}
              {l.inner && tr(' Tasks inside the two projects link them too.')}
            </p>
          </div>
          <div className="px-rf-foot">
            <button type="button" className="px-btn px-btn--sm" data-testid="rf-link-reverse" onClick={onReverse}>
              Reverse
            </button>
            <span style={{ flex: '1 1 auto' }} />
            <button type="button" className="px-btn px-btn--sm px-btn--danger" data-testid="rf-link-remove" onClick={onRemove}>
              Remove link
            </button>
          </div>
        </>
      ) : (
        <p className="px-rf-hint">{tr('These two are linked through tasks inside them. Change those links in Projects.')}</p>
      )}
    </>
  );
}

function MultiPanel({
  cards,
  outcomes,
  onPick,
  onClose,
  onDeliver,
  onGroup,
  onMilestone,
  onChain,
  onDelete,
}: {
  cards: readonly FlowCard[];
  outcomes: readonly FlowOutcome[];
  onPick: (id: string) => void;
  onClose: () => void;
  onDeliver: (outcomeId: string | null) => void;
  onGroup: () => void;
  onMilestone: () => void;
  onChain: () => void;
  onDelete: () => void;
}) {
  return (
    <>
      <PanelHead eyebrow={`${cards.length}${tr(' projects selected')}`} onClose={onClose} />
      <div className="px-rf-stack">
        {cards.map((c) => (
          <div key={c.id} className="px-rf-dep">
            <button type="button" className="px-rf-dep-name" onClick={() => onPick(c.id)}>
              <Door state={c.state} pct={c.pct} />
              <span>{c.title}</span>
            </button>
            <span className="px-rf-dep-kind px-rf-dep-kind--static">{outcomes.find((o) => o.id === c.outcomeId)?.name ?? tr('no outcome')}</span>
          </div>
        ))}
      </div>
      <div className="px-rf-field">
        <label className="px-rf-label" htmlFor="rf-multi-outcome">
          {tr('Deliver one outcome')}
        </label>
        <Select
          id="rf-multi-outcome"
          data-testid="rf-multi-outcome"
          className="px-rf-select"
          value=""
          onChange={(e) => {
            const v = e.target.value;
            if (!v) return;
            if (v === '__new') onGroup();
            else onDeliver(v === '__none' ? null : v);
          }}
        >
          <option value="">Choose…</option>
          {outcomes.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name || tr('Outcome')}
            </option>
          ))}
          <option value="__new">{tr('A new outcome (group them)')}</option>
          <option value="__none">{tr('No outcome')}</option>
        </Select>
        <p className="px-rf-hint">In free flow this is the same as dragging them into a group.</p>
      </div>
      <div className="px-rf-foot">
        <button type="button" className="px-btn px-btn--sm" data-testid="rf-multi-milestone" onClick={onMilestone}>
          {tr('Group as milestone')}
        </button>
        <button type="button" className="px-btn px-btn--sm" data-testid="rf-multi-chain" onClick={onChain}>
          Link left to right
        </button>
        <span style={{ flex: '1 1 auto' }} />
        <button type="button" className="px-btn px-btn--sm px-btn--danger" data-testid="rf-multi-delete" onClick={onDelete}>
          Delete {cards.length}
        </button>
      </div>
    </>
  );
}

function MilestonePanel({
  m,
  flow,
  milestones,
  onPick,
  onPickMilestone,
  onClose,
  onMode,
  onPatch,
  onToggleBlocking,
  onDelete,
  saved,
  mode,
  decisions,
  onPickDecision,
}: {
  m: RoadmapMilestoneModel;
  /** The roadmap's decisions: any can be drawn inside the milestone's glass (and move with it). */
  decisions: readonly RoadmapDecisionModel[];
  onPickDecision: (id: string) => void;
  /** In the roadmap yet: a new milestone is once it holds a project. Till then there is nothing to delete. */
  saved: boolean;
  /** What a click on a project on the board does: put it in this milestone, or after it. */
  mode: 'in' | 'after' | null;
  flow: FlowModel;
  milestones: readonly RoadmapMilestoneModel[];
  onPick: (id: string) => void;
  onPickMilestone: (id: string) => void;
  onClose: () => void;
  onMode: (mode: 'in' | 'after' | null) => void;
  onPatch: (patch: Partial<RoadmapMilestone>) => void;
  onToggleBlocking: () => void;
  onDelete: () => void;
}) {
  const memberSet = new Set(m.projectIds);
  const afterSet = new Set(m.afterIds);
  const decIds = (m.milestone.decisionIds ?? []).filter((id) => decisions.some((x) => x.id === id));
  const projectOption = (c: FlowCard): SearchPickOption => ({ id: c.id, label: c.title, lead: <Door state={c.state} pct={c.pct} /> });
  const addableMembers = flow.cards.filter((c) => !memberSet.has(c.id) && !afterSet.has(c.id)).map(projectOption);
  const addableAfter = [
    ...flow.cards.filter((c) => !memberSet.has(c.id) && !afterSet.has(c.id)).map(projectOption),
    ...milestones
      .filter((o) => o.id !== m.id && !afterSet.has(o.id))
      .map((o) => ({ id: o.id, label: o.name || tr('Untitled milestone'), lead: <span className="px-rf-ms-diamond" aria-hidden="true">◆</span> })),
  ];
  /** A section's own pick button: pressed, a click on a project on the board adds it there. */
  const pickButton = (which: 'in' | 'after') => (
    <button
      type="button"
      className={`px-rf-mspick px-rf-mspick--${which}`}
      data-testid={which === 'in' ? 'rf-m-pick-in' : 'rf-m-pick-after'}
      aria-pressed={mode === which}
      title={which === 'in' ? tr('Click projects on the board to add them to this milestone') : tr('Click the projects on the board that this milestone blocks')}
      onClick={() => onMode(mode === which ? null : which)}
    >
      <Ic name={which === 'in' ? 'plus' : 'lock'} />
      {which === 'in' ? 'Add' : 'Block'}
    </button>
  );

  return (
    <>
      <PanelHead eyebrow={tr('Milestone')} chip={m.blocking ? 'Blocks after' : 'Checkpoint'} onClose={onClose} />
      <div className="px-rf-stack">
        <CommitText
          id="rf-m-name"
          className="px-rf-title-input"
          value={m.name}
          label={tr('Milestone name')}
          placeholder={tr('Milestone name…')}
          onCommit={(t) => t.trim() && onPatch({ name: t.trim() })}
        />
        <div className="px-rf-ms-toggle-row">
          <button
            type="button"
            role="switch"
            aria-checked={m.blocking}
            data-testid="rf-m-blocking"
            className={`px-rf-ms-toggle${m.blocking ? ' px-rf-ms-toggle--on' : ''}`}
            onClick={onToggleBlocking}
          >
            <span className="px-rf-sw" aria-hidden="true" />
            <span>Block downstream items</span>
          </button>
        </div>
        <p className="px-rf-hint">
          {m.blocking
            ? tr('Projects and tasks after this milestone stay blocked until every project in this milestone finishes.')
            : tr('Non-blocking checkpoint — projects and tasks after this milestone can move forward freely.')}
        </p>
      </div>
      <div className="px-rf-sec">
        <div className="px-rf-sec-head">
          <span>{tr('Projects in this milestone')}</span>
          <span className="px-rf-n">{m.totalCount ? `${m.completedCount} of ${m.totalCount}` : '0'}</span>
          {pickButton('in')}
        </div>
        {m.projectIds.map((pid) => {
          const c = flow.byId.get(pid);
          if (!c) return null;
          return (
            <div key={pid} className="px-rf-dep">
              <button type="button" className="px-rf-dep-name" onClick={() => onPick(pid)}>
                <Door state={c.state} pct={c.pct} />
                <span>{c.title}</span>
              </button>
              <button
                type="button"
                className="px-rf-dep-x"
                aria-label={`Remove ${c.title}${tr(' from milestone')}`}
                onClick={() => onPatch({ projectIds: m.projectIds.filter((id) => id !== pid) })}
              >
                <Ic name="x" />
              </button>
            </div>
          );
        })}
        {m.projectIds.length === 0 && (
          <p className="px-rf-empty" data-testid="rf-m-empty">
            {saved
              ? tr('Add the projects that must finish for this milestone to be complete.')
              : mode === 'in'
                ? tr('Click the projects on the board that must finish for this milestone, or search for them below. It’s saved once it has a name or a project.')
                : tr('Add the projects that must finish for this milestone. It’s saved once it has a name or a project.')}
          </p>
        )}
        <SearchPick
          testId="rf-m-add-project"
          label={tr('Add project to milestone')}
          placeholder={tr('Add project to milestone…')}
          nothing={tr('Every project is already placed')}
          options={addableMembers}
          onPick={(id) => onPatch({ projectIds: [...m.projectIds, id] })}
        />
      </div>
      {decisions.length > 0 && (
        <div className="px-rf-sec" data-testid="rf-m-decisions">
          <div className="px-rf-sec-head">
            <span>{tr('Decisions in this milestone')}</span>
            <span className="px-rf-n">{decIds.length || ''}</span>
          </div>
          {decIds.map((did) => {
            const q = decisions.find((x) => x.id === did);
            if (!q) return null;
            return (
              <div key={did} className="px-rf-dep">
                <button type="button" className="px-rf-dep-name" onClick={() => onPickDecision(did)}>
                  <span className="px-rf-ms-diamond" aria-hidden="true">◆</span>
                  <span>{q.question || tr('Untitled decision')}</span>
                </button>
                <button type="button" className="px-rf-dep-x" aria-label={`Remove ${q.question || tr('the decision')}${tr(' from milestone')}`} onClick={() => onPatch({ decisionIds: decIds.filter((id) => id !== did) })}>
                  <Ic name="x" />
                </button>
              </div>
            );
          })}
          {decIds.length === 0 && <p className="px-rf-empty">{tr('Drag a decision onto this milestone’s glass, or add one here: it moves with the milestone.')}</p>}
          <SearchPick
            testId="rf-m-add-decision"
            label={tr('Add decision to milestone')}
            placeholder={tr('Add decision to milestone…')}
            nothing={tr('Every decision is already in it')}
            options={decisions.filter((x) => !decIds.includes(x.id)).map((x) => ({ id: x.id, label: x.question || tr('Untitled decision'), lead: <span className="px-rf-ms-diamond" aria-hidden="true">◆</span> }))}
            onPick={(id) => onPatch({ decisionIds: [...decIds, id] })}
          />
        </div>
      )}
      <div className="px-rf-sec">
        <div className="px-rf-sec-head">
          <span>{tr('Comes after this milestone')}</span>
          <span className="px-rf-n">{m.afterIds.length}</span>
          {pickButton('after')}
        </div>
        {m.afterIds.map((aid) => {
          const c = flow.byId.get(aid);
          const otherMs = milestones.find((o) => o.id === aid);
          if (!c && !otherMs) return null;
          return (
            <div key={aid} className="px-rf-dep">
              <button
                type="button"
                className="px-rf-dep-name"
                onClick={() => (c ? onPick(c.id) : onPickMilestone(otherMs!.id))}
              >
                {c ? <Door state={c.state} pct={c.pct} /> : <span className="px-rf-ms-diamond" aria-hidden="true">◆</span>}
                <span>{c ? c.title : otherMs!.name || tr('Untitled milestone')}</span>
              </button>
              <button
                type="button"
                className="px-rf-dep-x"
                aria-label={`Remove ${c ? c.title : otherMs!.name} from downstream`}
                onClick={() => onPatch({ afterIds: m.afterIds.filter((id) => id !== aid) })}
              >
                <Ic name="x" />
              </button>
            </div>
          );
        })}
        {m.afterIds.length === 0 && (
          <p className="px-rf-empty">{mode === 'after' ? tr('Click the projects on the board that wait on this milestone.') : tr('Nothing placed after this milestone yet.')}</p>
        )}
        <SearchPick
          testId="rf-m-add-after"
          label={tr('Add item after this milestone')}
          placeholder={tr('Add project or milestone after…')}
          nothing="Everything is already placed"
          options={addableAfter}
          onPick={(id) => onPatch({ afterIds: [...m.afterIds, id] })}
        />
      </div>
      {saved && (
        <div className="px-rf-foot">
          <span style={{ flex: '1 1 auto' }} />
          <button type="button" className="px-btn px-btn--sm px-btn--danger" data-testid="rf-m-delete" onClick={onDelete}>
            <Ic name="trash" /> Delete
          </button>
        </div>
      )}
    </>
  );
}

/**
 * A decision's details: what is being decided, what leads into it, its two paths (named, with
 * the projects each starts), what points back to it — and the decision itself. Going with a path
 * archives everything only the other path reaches; reopening brings it back.
 */
function DecisionPanel({
  d,
  flow,
  mode,
  pathCount,
  onPick,
  onClose,
  onMode,
  onQuestion,
  onLabel,
  onRole,
  onNewOnPath,
  onDecide,
  onReopen,
  onDelete,
}: {
  d: RoadmapDecisionModel;
  flow: FlowModel;
  /** What a click on a project on the board does now. */
  mode: DecRole | null;
  /** How many projects are on path `b`, all the way along. */
  pathCount: (b: DecisionBranch) => number;
  onPick: (id: string) => void;
  onClose: () => void;
  onMode: (mode: DecRole | null) => void;
  onQuestion: (q: string) => void;
  onLabel: (b: DecisionBranch, label: string) => void;
  /** Give a project a part in the decision, or (on false) take it away. */
  onRole: (pid: string, role: DecRole, on?: boolean) => void;
  onNewOnPath: (b: DecisionBranch) => void;
  onDecide: (b: DecisionBranch) => void;
  onReopen: () => void;
  onDelete: () => void;
}) {
  const option = (c: FlowCard): SearchPickOption => ({ id: c.id, label: c.title, lead: <Door state={c.state} pct={c.pct} /> });
  // leading in and starting a path rule each other out; pointing back goes with a path
  const placed = new Set([...d.fromIds, ...d.a.ids, ...d.b.ids]);
  const addable = flow.cards.filter((c) => !placed.has(c.id)).map(option);
  const addableBack = flow.cards.filter((c) => !d.backIds.includes(c.id) && !d.fromIds.includes(c.id)).map(option);
  const pickButton = (role: DecRole, what: string) => (
    <button
      type="button"
      className={`px-rf-mspick px-rf-mspick--${role === 'a' || role === 'b' ? 'in' : 'after'}`}
      data-testid={`rf-d-pick-${role}`}
      aria-pressed={mode === role}
      title={`${tr('Click projects on the board: ')}${what}`}
      onClick={() => onMode(mode === role ? null : role)}
    >
      <Ic name="plus" />
      Pick
    </button>
  );
  const rows = (ids: readonly string[], role: DecRole) =>
    ids.map((pid) => {
      const c = flow.byId.get(pid);
      if (!c) return null;
      return (
        <div key={pid} className="px-rf-dep" data-testid={`rf-d-${role}-${pid}`}>
          <button type="button" className="px-rf-dep-name" onClick={() => onPick(pid)}>
            <Door state={c.state} pct={c.pct} />
            <span>{c.title}</span>
          </button>
          <button type="button" className="px-rf-dep-x" aria-label={`Take ${c.title} off this list`} onClick={() => onRole(pid, role, false)}>
            <Ic name="x" />
          </button>
        </div>
      );
    });
  const path = (b: DecisionBranch) => {
    const n = pathCount(b);
    const lost = d.chosen !== null && d.chosen !== b;
    return (
      <div className={`px-rf-sec px-rf-dpath px-rf-dpath--${b}${d.chosen === b ? ' px-rf-dpath--took' : ''}`} data-testid={`rf-d-path-${b}`}>
        <div className="px-rf-sec-head">
          <span className="px-rf-dpath-badge" aria-hidden="true">
            {d.chosen === b ? <Ic name="check" /> : b.toUpperCase()}
          </span>
          <CommitText
            id={`rf-d-label-${b}`}
            className="px-rf-dpath-label"
            value={d[b].label}
            label={`Path ${b.toUpperCase()} name`}
            placeholder={`Path ${b.toUpperCase()}…`}
            onCommit={(t) => onLabel(b, t.trim())}
          />
          {!lost && <span className="px-rf-n">{n ? plural(n, 'project') : ''}</span>}
          {!d.chosen && pickButton(b, `what starts path ${b.toUpperCase()}`)}
        </div>
        {lost ? (
          <p className="px-rf-empty" data-testid={`rf-d-archived-${b}`}>
            <Ic name="archive" /> Not taken: {d.decision.archivedIds.length ? `${plural(d.decision.archivedIds.length, 'project')}${tr(' archived and hidden from the roadmap.')}` : 'nothing was only on this path.'}
          </p>
        ) : (
          <>
            {rows(d[b].ids, b)}
            {d[b].ids.length === 0 && <p className="px-rf-empty">{mode === b ? tr('Click the project this path starts with.') : tr('No project on this path yet.')}</p>}
            <div className="px-rf-dpath-add">
              <SearchPick testId={`rf-d-add-${b}`} label={`Start path ${b.toUpperCase()}${tr(' with a project')}`} placeholder="Starts with…" nothing={tr('Every project is already placed')} options={addable} onPick={(id) => onRole(id, b)} />
              <button type="button" className="px-btn px-btn--sm" data-testid={`rf-d-new-${b}`} onClick={() => onNewOnPath(b)}>
                <Ic name="plus" /> {tr('New project')}
              </button>
            </div>
          </>
        )}
      </div>
    );
  };
  const decidedOn = d.decision.decidedAt ? new Date(d.decision.decidedAt) : null;
  return (
    <>
      <PanelHead eyebrow="Decision" chip={d.chosen ? 'Decided' : 'Open'} onClose={onClose} />
      <div className="px-rf-stack">
        <CommitText id="rf-d-question" className="px-rf-title-input" value={d.question} label="What is being decided" placeholder="What has to be decided?" onCommit={(t) => onQuestion(t.trim())} />
        <p className="px-rf-hint">
          {d.chosen
            ? `Went with “${branchName(d, d.chosen)}”${decidedOn ? ` on ${decidedOn.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}` : ''}. The other path is archived and hidden.`
            : tr('Both paths wait until you decide. Going with one archives every project only the other path reaches, with all their tasks.')}
        </p>
      </div>
      <div className="px-rf-sec">
        <div className="px-rf-sec-head">
          <span>Comes after</span>
          <span className="px-rf-n">{d.fromIds.length || ''}</span>
          {pickButton('from', 'what leads into this decision')}
        </div>
        {rows(d.fromIds, 'from')}
        {d.fromIds.length === 0 && <p className="px-rf-empty">{mode === 'from' ? tr('Click the projects that lead into it.') : 'Nothing leads into it yet: it can be decided any time.'}</p>}
        <SearchPick testId="rf-d-add-from" label={tr('Add a project that leads into this decision')} placeholder="Add what comes before…" nothing={tr('Every project is already placed')} options={addable} onPick={(id) => onRole(id, 'from')} />
      </div>
      {path('a')}
      {path('b')}
      <div className="px-rf-sec">
        <div className="px-rf-sec-head">
          <span>Points back here</span>
          <span className="px-rf-n">{d.backIds.length || ''}</span>
          {pickButton('back', 'what points back to this decision')}
        </div>
        {rows(d.backIds, 'back')}
        {d.backIds.length === 0 && <p className="px-rf-empty">{mode === 'back' ? tr('Click the projects that return to this question.') : 'Nothing returns to this question yet.'}</p>}
        <SearchPick testId="rf-d-add-back" label={tr('Add a project that points back to this decision')} placeholder="Add what points back…" nothing={tr('Every project is already placed')} options={addableBack} onPick={(id) => onRole(id, 'back')} />
      </div>
      <div className="px-rf-sec px-rf-ddecide">
        {d.chosen ? (
          <button type="button" className="px-btn px-btn--sm" data-testid="rf-d-reopen" onClick={onReopen}>
            <Ic name="repeat" /> Reopen decision
          </button>
        ) : (
          (['a', 'b'] as const).map((b) => (
            <button key={b} type="button" className={`px-btn px-btn--sm px-rf-dgo px-rf-dgo--${b}`} data-testid={`rf-d-go-${b}`} onClick={() => onDecide(b)}>
              <span className="px-rf-dpath-badge" aria-hidden="true">
                {b.toUpperCase()}
              </span>
              Go with {branchName(d, b)}
            </button>
          ))
        )}
      </div>
      <div className="px-rf-foot">
        <span style={{ flex: '1 1 auto' }} />
        <button type="button" className="px-btn px-btn--sm px-btn--danger" data-testid="rf-d-delete" onClick={onDelete}>
          <Ic name="trash" /> Delete
        </button>
      </div>
    </>
  );
}

/** The roadmap's own details: its vision, its name, what has to be true for it to be done, its milestones, and how it is laid out. */
function RoadmapPanel({
  vision,
  visionColor,
  horizon,
  caps,
  truth,
  milestones,
  msStep,
  layout,
  title,
  titleSlot,
  description,
  footSlot,
  onClose,
  onOutcome,
  onAddOutcome,
  onMilestone,
  onAddMilestone,
  onLayout,
  onEditVision,
}: {
  vision?: Node;
  visionColor?: { name: string; hex: string };
  horizon?: string;
  caps: FlowModel['caps'];
  truth: number;
  milestones: readonly RoadmapMilestoneModel[];
  msStep: (m: RoadmapMilestoneModel) => number;
  layout: FlowLayout;
  title: string;
  titleSlot?: ReactNode;
  description: string;
  footSlot?: ReactNode;
  onClose: () => void;
  onOutcome: (id: string) => void;
  onAddOutcome: () => void;
  onMilestone: (id: string) => void;
  onAddMilestone: () => void;
  onLayout: (l: FlowLayout) => void;
  onEditVision: () => void;
}) {
  return (
    <>
      <PanelHead eyebrow={tr('Vision')} chip={horizon} onClose={onClose} />
      <div className="px-rf-stack px-cv-vis">
        <div className="px-rf-vision-title" data-testid="rf-vision-title">
          {visionColor && <VisionMark hex={visionColor.hex} color={visionColor.name} />}
          <span>{vision?.title ?? tr('No vision')}</span>
        </div>
        {vision?.description && <p className="px-rf-hint">{vision.description}</p>}
        <button type="button" className="px-cv-link" onClick={onEditVision}>
          {tr('Edit in Plan › Vision')}
        </button>
      </div>
      <div className="px-rf-sec">
        <div className="px-rf-sec-head">
          <span>{tr('Roadmap')}</span>
        </div>
        {titleSlot ?? <div className="px-cv-rmtitle">{title}</div>}
        {!titleSlot && description.trim() !== '' && (
          <p className="px-rm-desc" data-testid="rm-description">
            {description}
          </p>
        )}
      </div>
      <div className="px-rf-sec">
        <div className="px-rf-sec-head">
          <span>{tr('Done when every outcome is true')}</span>
          <span className="px-rf-n">
            {truth}/{caps.length}
          </span>
        </div>
        <div className="px-cv-ocards">
          {caps.map((c) => (
            <button key={c.outcome.id} type="button" className={`px-cv-ocard${outcomeGap(c) ? ' px-cv-ocard--gap' : ''}`} data-testid={`rf-panel-outcome-${c.outcome.id}`} onClick={() => onOutcome(c.outcome.id)}>
              <ORing frac={capFrac(c)} warn={outcomeGap(c)} />
              <b>{c.outcome.statement || c.outcome.name || tr('Untitled outcome')}</b>
              <small>{c.driver ? (c.met ? tr('true') : c.driver.achieved ? `${c.done}/${c.count}` : tr('waits')) : c.count ? `${c.done}/${c.count}` : 'gap'}</small>
            </button>
          ))}
        </div>
        {caps.length === 0 && <p className="px-rf-empty">{tr('No outcomes yet. Add the few things that have to be true — each becomes a row of the flow.')}</p>}
        <button type="button" className="px-rf-addbtn" data-testid="rf-panel-add-outcome" onClick={onAddOutcome}>
          <Ic name="plus" /> {tr('Add an outcome')}
        </button>
      </div>
      <div className="px-rf-sec">
        <div className="px-rf-sec-head">
          <span>{tr('Milestones')}</span>
          <span className="px-rf-n">{milestones.length}</span>
        </div>
        {milestones.map((m) => (
          <button key={m.id} type="button" className="px-cv-msrow" data-testid={`rf-panel-ms-${m.id}`} onClick={() => onMilestone(m.id)}>
            <Ic name="flag" />
            <span>{m.name || tr('Untitled milestone')}</span>
            <span className="px-rf-n">after phase {msStep(m) || '–'}</span>
          </button>
        ))}
        {milestones.length === 0 && <p className="px-rf-empty">{tr('No milestones yet. Group projects into one to gate what comes after.')}</p>}
        <button type="button" className="px-rf-addbtn" data-testid="rf-panel-add-milestone" onClick={onAddMilestone}>
          <Ic name="plus" /> {tr('Add a milestone')}
        </button>
      </div>
      <div className="px-rf-sec">
        <div className="px-rf-sec-head">
          <span>Lay it out</span>
        </div>
        <div className="px-cv-lay">
          <button type="button" aria-pressed={layout === 'structured'} onClick={() => onLayout('structured')}>
            <b>
              <Ic name="flow" /> Structured
            </b>
            {tr('Rows are outcomes; phases come from the links.')}
          </button>
          <button type="button" aria-pressed={layout === 'free'} onClick={() => onLayout('free')}>
            <b>
              <Ic name="freeflow" /> Free flow
            </b>
            Move, group and relink anything by hand.
          </button>
        </div>
      </div>
      {footSlot && <div className="px-rf-foot">{footSlot}</div>}
    </>
  );
}
