/**
 * Roadmap screen (Plan › Roadmap) — one roadmap at a time, on the canvas.
 *
 * The builder (components/RoadmapFlow) runs edge to edge under the top bar, with
 * small islands floating over it. This screen hands it what it owns:
 *
 *   the switcher  every roadmap, grouped by its VISION (I1: a roadmap's only legal
 *                 parent), each with how far along it is, and a "+" per vision that
 *                 names a new roadmap under it in place;
 *   the ⋯ menu    Edit…, Roadmap details, Manage visions, Delete roadmap;
 *   the details   the roadmap's name, renamed in place, and what it is for.
 *
 * The roadmap's projects, and how they depend on each other, come from
 * roadmap-model: dependency edges anywhere inside two projects roll up to
 * "this project waits on that one". Flow edits the roadmap's outcomes, what each
 * project delivers, the project-to-project links and the milestones; tasks and the
 * links between tasks are still edited in Projects.
 *
 * The selected roadmap rides in `location.hash`, so a roadmap is linkable —
 * that is how Plan › Vision hands one over.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import {
  addDays,
  childrenOf,
  currentRoadmapOf,
  defaultRoadmapExpiry,
  defaultRoadmapTerm,
  descendantsOf,
  IMPLICIT_DEFAULT_ROADMAP_TITLE,
  roadmapDisplayTitle,
  initialSortOrder,
  isArchivedRoadmap,
  isAsideProject,
  isExpiredRoadmap,
  isImplicitDefaultRoadmap,
  isTemporaryRoadmap,
  roadmapArchivedAt,
  roadmapExpiresOn,
  roadmapStanding,
  sortOrderBetween,
  TEMPORARY_ROADMAP_DAYS,
  withoutImplicitDefault,
  withRoadmapExpiry,
  type IsoDate,
  type Node,
  type TreeIndex,
} from '@prisms/core';
import {
  formatHorizon,
  Ic,
  Modal,
  newId,
  readVisionHorizon,
  Skeleton,
  useArchivedNodeIds,
  useCommands,
  useDependencyEdges,
  useFlowchart,
  useFullNodeTree,
  useIsHydrated,
  useNodeTree,
  useProjectLoggedMinutes,
  visionColorOf,
  visionHex,
  type CommandContext,
  type VisionColor,
} from '@prisms/ui';
import { PageHead } from '../components/PageHead';
import { Term } from '../components/Term';

import { ProjectDetailPanel } from '../components/ProjectDetailPanel';
import { RoadmapFlow, type FlowActions, type SavedSpot } from '../components/RoadmapFlow';
import { RoadmapViews } from '../components/RoadmapViews';
import { useRunningTaskIds } from '../components/RunningDot';
import { ensureDirectRoadmap } from '../components/useNewProject';
import { VisionMark } from '../components/VisionMark';
import { usePersistedText } from '../drafts';
import { buildRoadmapModel } from '../roadmap-model';
import { visionDrivers, wouldLoop } from '../vision-achieved';
import { restoreLabel, termLeft, weekdayLabel } from '../roadmap-term';
import { useProjectsPortfolio } from '../use-projects-portfolio';
import { useTodayDate } from '../use-today-date';
import { useStepsByTask } from '../task-steps';
import { tr } from '../terms';
import { Select } from '../components/Select';

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const solid = (c: VisionColor) => visionHex(c);
const plural = (n: number, word: string) => tr(`${n} ${word}${n === 1 ? '' : 's'}`);
/** What a roadmap is called on the canvas: a vision's direct projects have no name of their own. */
const nameOf = (r: Node) => roadmapDisplayTitle(r);

/** Next sibling key for a fractional-index insert at the end of `parentId`. */
function nextSortOrder(tree: TreeIndex, parentId: string | null): string {
  const last = childrenOf(tree, parentId).at(-1)?.sort_order ?? null;
  return last === null ? initialSortOrder() : sortOrderBetween(last, null);
}

/** What sits under a roadmap: its projects and tasks, for what switching or archiving takes with it. */
function contentsOf(tree: TreeIndex, roadmapId: string) {
  const below = descendantsOf(tree, roadmapId);
  return {
    ids: new Set(below.map((n) => n.id)),
    projects: below.filter((n) => n.node_type === 'project').length,
    tasks: below.filter((n) => n.node_type === 'task').length,
  };
}

const shortDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

/** A typed date never lands before today: a roadmap cannot be made already expired. */
const notBefore = (date: IsoDate, today: IsoDate): IsoDate => (date < today ? today : date);

/**
 * "Temporary": a roadmap that files itself in the archive once its last day is
 * over (graph/archive.ts) — for something personal or short-lived, planned and
 * tracked like any other. On, it lasts TEMPORARY_ROADMAP_DAYS from today unless
 * another day is picked. `until` null = off (a permanent roadmap).
 */
function TemporaryPick({
  until,
  today,
  onChange,
  testId,
}: {
  until: IsoDate | null;
  today: IsoDate;
  onChange: (until: IsoDate | null) => void;
  testId: string;
}) {
  return (
    <div className="px-rm-temp" data-testid={testId}>
      <button
        type="button"
        className="px-rm-temp-tg"
        aria-pressed={until !== null}
        data-testid={`${testId}-toggle`}
        title={tr('A temporary roadmap is archived, with everything in it, once its last day is over')}
        onClick={() => onChange(until === null ? defaultRoadmapExpiry(today) : null)}
      >
        <Ic name="clock" />
        <span>Temporary</span>
        <span className="px-cv-sw" />
      </button>
      {until !== null && (
        <label className="px-rm-temp-until">
          <span>until</span>
          <input
            type="date"
            className="px-input"
            data-testid={`${testId}-date`}
            aria-label={tr('Last day of the temporary roadmap')}
            min={today}
            value={until}
            onChange={(e) => {
              if (e.target.value) onChange(e.target.value);
            }}
          />
        </label>
      )}
    </div>
  );
}

export function Roadmap({ ctx, onNavigate }: { ctx: CommandContext; onNavigate: (href: string) => void }) {
  // The whole tree, archived roadmaps' projects included: an archived roadmap can
  // still be looked at here (everywhere else, useNodeTree leaves them out).
  const tree = useFullNodeTree();
  const commands = useCommands(ctx);
  const hydrated = useIsHydrated();
  const today = useTodayDate();

  const visions = useMemo(
    () =>
      [...tree.byId.values()]
        .filter((n) => n.node_type === 'vision')
        .sort((a, b) => cmp(a.sort_order, b.sort_order) || cmp(a.id, b.id)),
    [tree],
  );
  const roadmaps = useMemo(
    () =>
      [...tree.byId.values()]
        .filter((n) => n.node_type === 'roadmap')
        .sort((a, b) => cmp(a.sort_order, b.sort_order) || cmp(a.id, b.id)),
    [tree],
  );

  // The URL names the roadmap being managed (Plan › Vision links straight here).
  const [selected, setSelected] = useState(() => window.location.hash.replace(/^#/, ''));
  const activeId = roadmaps.some((r) => r.id === selected) ? selected : (roadmaps[0]?.id ?? '');
  const active = activeId ? tree.byId.get(activeId) : undefined;

  function select(id: string) {
    setSelected(id);
    // replace, not push: switching roadmaps is not a browser-history step.
    if (window.location.hash !== `#${id}`) window.history.replaceState({}, '', `${window.location.pathname}#${id}`);
  }

  const [busy, setBusy] = useState(false);
  /** The roadmap whose "switch to it, or just view?" question is open (null = none). */
  const [asking, setAsking] = useState<{ id: string; viewing: boolean } | null>(null);

  /**
   * A roadmap picked in the switcher: its vision's current one opens; any other asks
   * first. A live temporary one opens too: it is a side plan worked alongside the
   * current one (its work is in the lists already), not one to switch the vision to.
   */
  function pickRoadmap(r: Node) {
    const standing = roadmapStanding(tree, r);
    if (r.id === activeId || standing === 'current' || (standing === 'alternate' && isTemporaryRoadmap(r))) select(r.id);
    else setAsking({ id: r.id, viewing: false });
  }
  async function switchTo(id: string) {
    if (busy) return;
    setBusy(true);
    try {
      await commands.switchRoadmap(id);
      select(id);
      setAsking(null);
    } finally {
      setBusy(false);
    }
  }
  /** The vision a new roadmap is being made under; null = the form is closed. */
  const [creatingIn, setCreatingIn] = useState<string | null>(null);
  const [rmTitle, setRmTitle] = usePersistedText('roadmap.new-title');
  /**
   * What was picked for the new roadmap: its last day, or null for a permanent one.
   * Nothing picked yet (undefined) = its vision's default: temporary under Personal.
   */
  const [tempPick, setTempPick] = useState<IsoDate | null | undefined>(undefined);
  const termFor = (visionId: string) => (tempPick !== undefined ? tempPick : defaultRoadmapTerm(tree.byId.get(visionId), today));

  async function addRoadmap(visionId: string): Promise<boolean> {
    const t = rmTitle.trim();
    if (!t || !visionId || busy) return false;
    setBusy(true);
    const until = termFor(visionId);
    try {
      const id = await commands.createRoadmap({
        visionId,
        title: t,
        sortOrder: nextSortOrder(tree, visionId),
        ...(until !== null ? { attributes: withRoadmapExpiry({}, notBefore(until, today)) } : {}),
      });
      select(id);
      setRmTitle('');
      setTempPick(undefined);
      setCreatingIn(null);
      return true;
    } finally {
      setBusy(false);
    }
  }

  async function startDirect(visionId: string) {
    if (!visionId || busy) return;
    setBusy(true);
    try {
      const id = await ensureDirectRoadmap(tree, commands, visionId);
      select(id);
    } finally {
      setBusy(false);
    }
  }

  // Nothing to manage yet: send the user to the level that is missing rather
  // than dead-ending them here.
  if (roadmaps.length === 0) {
    if (!hydrated) return <Skeleton testId="roadmap-skeleton" rows={4} />;
    const formVision = creatingIn ?? visions[0]?.id ?? '';
    return (
      <section className="px-rm-screen px-rm-screen--empty">
        <PageHead>
          <h1>
          <Term of={(t) => t.roadmap.many} />
        </h1>
        </PageHead>
        <div className="px-rm-empty" data-testid="roadmap-empty">
          <p>
            {visions.length === 0
              ? tr('A roadmap belongs to a vision, and there is no vision yet. Start one in Plan › Vision — every roadmap under it carries its colour.')
              : tr('No roadmaps yet. Create a named roadmap, or start adding projects directly under a vision — roadmaps are optional.')}
          </p>
          {visions.length === 0 ? (
            <button className="px-btn px-btn--primary" data-testid="rm-go-vision" onClick={() => onNavigate('/vision')}>
              <Ic name="eye" /> {tr('Go to Vision')}
            </button>
          ) : (
            <>
              <div className="px-rm-form" data-testid="rm-roadmap-form">
                <input
                  className="px-input"
                  data-testid="rm-new-roadmap-title"
                  placeholder={tr('Roadmap name…')}
                  value={rmTitle}
                  onChange={(e) => setRmTitle(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void addRoadmap(formVision);
                  }}
                />
                <label className="px-scope">
                  <VisionMark hex={solid(visionColorOf(tree.byId.get(formVision)))} />
                  <Select data-testid="rm-roadmap-vision" value={formVision} onChange={(e) => setCreatingIn(e.target.value)}>
                    {visions.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.title}
                      </option>
                    ))}
                  </Select>
                </label>
                <button
                  className="px-btn px-btn--primary"
                  data-testid="rm-create-roadmap"
                  disabled={busy || rmTitle.trim() === ''}
                  onClick={() => void addRoadmap(formVision)}
                >
                  {tr('Create roadmap')}
                </button>
              </div>
              <TemporaryPick until={termFor(formVision)} today={today} onChange={setTempPick} testId="rm-new-temp" />
              <div className="px-rm-empty-alt">
                <button
                  type="button"
                  className="px-btn"
                  data-testid="rm-start-direct"
                  disabled={busy || !formVision}
                  onClick={() => void startDirect(formVision)}
                >
                  <Ic name="plus" /> {tr('Add projects without a roadmap')}
                </button>
              </div>
            </>
          )}
        </div>
      </section>
    );
  }

  const switcher = (close: () => void) => (
    <RoadmapSwitcher
      close={close}
      tree={tree}
      visions={visions}
      roadmaps={roadmaps}
      activeId={activeId}
      today={today}
      busy={busy}
      creatingIn={creatingIn}
      onCreatingIn={setCreatingIn}
      title={rmTitle}
      onTitle={setRmTitle}
      termFor={termFor}
      onTerm={setTempPick}
      onAdd={addRoadmap}
      onPick={pickRoadmap}
      onNavigate={onNavigate}
    />
  );
  return (
    <section className="px-rm-screen">
      {/* the screen's name goes in the top bar, as on every other tab */}
      <PageHead>
        <h1>
          <Term of={(t) => t.roadmap.many} />
        </h1>
      </PageHead>
      {/* keyed by id: the draft fields re-arm from the node whenever the
          selection changes, instead of carrying the last roadmap's text over. */}
      {active && (
        <RoadmapDetail
          key={active.id}
          roadmap={active}
          tree={tree}
          visions={visions}
          commands={commands}
          onNavigate={onNavigate}
          switcher={switcher}
          onAskSwitch={() => setAsking({ id: active.id, viewing: true })}
          onSelectRoadmap={select}
        />
      )}
      <SwitchDialog
        target={asking ? (tree.byId.get(asking.id) ?? null) : null}
        viewing={asking?.viewing ?? false}
        tree={tree}
        busy={busy}
        onClose={() => setAsking(null)}
        onView={(id) => {
          select(id);
          setAsking(null);
        }}
        onSwitch={(id) => void switchTo(id)}
      />
    </section>
  );
}

/**
 * The roadmap switcher's list (mounted only while it is open, so the counts it shows
 * are only worked out then: every roadmap with its projects, on every change of the
 * tree, is a lot to know about a closed menu). What must outlast it, like the name
 * being typed for a new roadmap, is the screen's.
 */
function RoadmapSwitcher({
  close,
  tree,
  visions,
  roadmaps,
  activeId,
  today,
  busy,
  creatingIn,
  onCreatingIn,
  title,
  onTitle,
  termFor,
  onTerm,
  onAdd,
  onPick,
  onNavigate,
}: {
  close: () => void;
  tree: TreeIndex;
  visions: readonly Node[];
  roadmaps: readonly Node[];
  activeId: string;
  today: IsoDate;
  busy: boolean;
  /** The vision a new roadmap is being made under; null = the form is closed. */
  creatingIn: string | null;
  onCreatingIn: (visionId: string | null) => void;
  title: string;
  onTitle: (title: string) => void;
  termFor: (visionId: string) => IsoDate | null;
  onTerm: (until: IsoDate | null | undefined) => void;
  onAdd: (visionId: string) => Promise<boolean>;
  onPick: (roadmap: Node) => void;
  onNavigate: (href: string) => void;
}) {
  const edges = useDependencyEdges();
  const steps = useStepsByTask();
  /** Each roadmap's project count and % done. */
  const totals = useMemo(
    () =>
      new Map(
        roadmaps.map((r) => {
          const m = buildRoadmapModel(tree, edges, r.id, steps);
          return [r.id, { projects: m?.projects.length ?? 0, pct: m?.pct ?? 0 }] as const;
        }),
      ),
    [tree, edges, roadmaps, steps],
  );
  /** Every vision (an empty one still gets its "+"); orphaned roadmaps last. */
  const groups = [
    ...visions.map((v) => ({
      vision: v as Node | undefined,
      // archived ones last: what the vision is working from comes first
      items: roadmaps
        .filter(
          (r) =>
            r.parent_id === v.id &&
            (!isImplicitDefaultRoadmap(r) || r.id === activeId || (totals.get(r.id)?.projects ?? 0) > 0),
        )
        .sort((a, b) => Number(isArchivedRoadmap(a)) - Number(isArchivedRoadmap(b))),
    })),
    { vision: undefined, items: roadmaps.filter((r) => !r.parent_id || !tree.byId.get(r.parent_id)) },
  ].filter((g) => g.vision || g.items.length > 0);

  // The switcher: every roadmap in a list grouped by its vision, each with a meter,
  // and a "+" per vision that names a new one in place.
  return (
    <div className="px-cv-rs" role="dialog" aria-label={tr('Roadmaps')} data-testid="rm-list">
      {groups.map((g) => {
        const color = visionColorOf(g.vision);
        const horizon = formatHorizon(readVisionHorizon(g.vision?.attributes));
        const vid = g.vision?.id;
        return (
          <div key={vid ?? 'none'} className="px-cv-rs-grp" style={{ ['--px-rm-pc' as string]: solid(color) }}>
            <div className="px-cv-rs-gh" title={g.vision?.description || undefined}>
              <VisionMark hex={solid(color)} />
              <span>{g.vision ? g.vision.title : tr('No vision')}</span>
              {horizon && <small>· {horizon}</small>}
              {g.vision && (
                <button
                  type="button"
                  className="px-cv-ib"
                  data-testid={`rm-add-${vid}`}
                  aria-label={`${tr('New roadmap in ')}${g.vision.title}`}
                  title={`${tr('New roadmap in ')}${g.vision.title}`}
                  aria-expanded={creatingIn === vid}
                  onClick={() => {
                    onTitle('');
                    onTerm(undefined);
                    onCreatingIn(creatingIn === vid ? null : vid!);
                  }}
                >
                  <Ic name="plus" />
                </button>
              )}
            </div>
            {g.items.map((r) => {
              const { projects, pct } = totals.get(r.id) ?? { projects: 0, pct: 0 };
              const on = r.id === activeId;
              const standing = roadmapStanding(tree, r);
              const expiresOn = roadmapExpiresOn(r);
              const expired = isExpiredRoadmap(r, today);
              // "Current" only means something beside another roadmap of the same vision
              const tag =
                standing === 'archived' ? (expired ? 'Expired' : 'Archived') : standing === 'current' && g.items.length > 1 ? 'Current' : null;
              // a live temporary roadmap shows the time it has left
              const left = standing !== 'archived' && expiresOn ? termLeft(r, today) : null;
              return (
                <button
                  key={r.id}
                  type="button"
                  className={`px-cv-rs-row${on ? ' px-cv-rs-row--on' : ''}${isImplicitDefaultRoadmap(r) ? ' px-cv-rs-row--implicit' : ''}${standing === 'archived' ? ' px-cv-rs-row--archived' : ''}`}
                  data-testid={`rm-item-${r.id}`}
                  data-color={color}
                  data-standing={standing}
                  data-temporary={expiresOn ? 'true' : undefined}
                  aria-current={on}
                  title={
                    `${plural(projects, 'project')} · ${pct}% done${standing === 'alternate' ? tr(' · an alternate roadmap') : standing === 'archived' ? ' · archived' : ''}` +
                    (expiresOn ? ` · temporary, ${expired ? 'expired' : 'archived after'} ${weekdayLabel(expiresOn)}` : '')
                  }
                  onClick={() => {
                    close();
                    onPick(r);
                  }}
                >
                  <b>{nameOf(r)}</b>
                  {left && (
                    <span className="px-cv-rs-tag px-cv-rs-tag--temporary" data-testid={`rm-term-${r.id}`}>
                      <Ic name="clock" />
                      {left}
                    </span>
                  )}
                  {tag && (
                    <span className={`px-cv-rs-tag px-cv-rs-tag--${standing}`} data-testid={`rm-standing-${r.id}`}>
                      {tag}
                    </span>
                  )}
                  <span className="px-cv-rs-meter">
                    <i style={{ width: `${pct}%` }} />
                  </span>
                  <small>{pct}%</small>
                  <span className="px-cv-rs-ck">{on && <Ic name="check" />}</span>
                </button>
              );
            })}
            {g.vision && g.items.length === 0 && <div className="px-cv-rs-none">{tr('No roadmaps yet')}</div>}
            {g.vision && creatingIn === vid && (
              <div className="px-cv-rs-newwrap">
                <div className="px-cv-rs-new" data-testid="rm-roadmap-form">
                  <input
                    className="px-input"
                    data-testid="rm-new-roadmap-title"
                    placeholder={tr('Roadmap name…')}
                    aria-label={tr('New roadmap name')}
                    autoFocus
                    value={title}
                    onChange={(e) => onTitle(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void onAdd(vid!).then((ok) => ok && close());
                      if (e.key === 'Escape') {
                        e.stopPropagation();
                        onCreatingIn(null);
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="px-cv-btn px-cv-btn--ink px-cv-btn--sm"
                    data-testid="rm-create-roadmap"
                    disabled={busy || title.trim() === ''}
                    onClick={() => void onAdd(vid!).then((ok) => ok && close())}
                  >
                    Create
                  </button>
                </div>
                <TemporaryPick until={termFor(vid!)} today={today} onChange={onTerm} testId="rm-new-temp" />
              </div>
            )}
          </div>
        );
      })}
      <div className="px-cv-rs-foot">
        <span className="px-cv-rs-count" data-testid="rm-count">
          {plural(roadmaps.filter((r) => !isImplicitDefaultRoadmap(r)).length, 'roadmap')} across {plural(visions.length, 'vision')}
        </span>
        <button
          type="button"
          className="px-cv-btn px-cv-btn--quiet px-cv-btn--sm"
          data-testid="rm-switch-visions"
          onClick={() => {
            close();
            onNavigate('/vision');
          }}
        >
          <Ic name="eye" /> {tr('Manage visions')}
        </button>
      </div>
    </div>
  );
}

/**
 * The details card of a project opened from the flow: the same card the Projects
 * screen opens, so a project is edited right here instead of on that page. It reads
 * the live tree, or the full one for an archived project (as Projects does).
 */
function FlowProjectDetail({
  id,
  fullTree,
  commands,
  onNavigate,
  onOpen,
  onClose,
}: {
  /** The project the card shows; null keeps it closed. */
  id: string | null;
  fullTree: TreeIndex;
  commands: ReturnType<typeof useCommands>;
  onNavigate: (href: string) => void;
  /** Opens another project's card (a dependency link inside this one). */
  onOpen: (id: string) => void;
  onClose: () => void;
}) {
  const liveTree = useNodeTree();
  const archivedIds = useArchivedNodeIds();
  const todayDate = useTodayDate();
  // an archived project, or one set aside, has its tasks in the full tree only
  const tree = id !== null && (archivedIds.has(id) || isAsideProject(liveTree.byId.get(id))) ? fullTree : liveTree;
  const portfolio = useProjectsPortfolio(tree, id !== null); // (closing, the card goes with what it last showed)
  return (
    <ProjectDetailPanel
      project={id === null ? null : (portfolio.byId.get(id) ?? null)}
      portfolio={portfolio}
      tree={tree}
      todayDate={todayDate}
      commands={commands}
      onSelectProject={onOpen}
      onClose={onClose}
      onNavigate={onNavigate}
    />
  );
}

/**
 * The selected roadmap, laid out by the builder (components/RoadmapFlow): this
 * wires its writes to the commands and hands it the pieces the screen owns —
 * the switcher, the ⋯ menu, the renamable name and the read-only views.
 */
function RoadmapDetail({
  roadmap,
  tree,
  visions,
  commands,
  onNavigate,
  switcher,
  onAskSwitch,
  onSelectRoadmap,
}: {
  roadmap: Node;
  tree: TreeIndex;
  visions: readonly Node[];
  commands: ReturnType<typeof useCommands>;
  onNavigate: (href: string) => void;
  switcher: (close: () => void) => ReactNode;
  /** Ask to make this roadmap its vision's current one. */
  onAskSwitch: () => void;
  /** Show another roadmap here. */
  onSelectRoadmap: (id: string) => void;
}) {
  const edges = useDependencyEdges();
  const vision = roadmap.parent_id ? tree.byId.get(roadmap.parent_id) : undefined;
  // Vision-driven outcomes: every vision one can wait on, and those that would close a loop.
  const drivers = useMemo(() => visionDrivers(tree), [tree]);
  const loopIds = useMemo(() => new Set([...drivers.keys()].filter((id) => wouldLoop(tree, vision?.id ?? null, id))), [tree, drivers, vision?.id]);
  const openVision = (visionId: string) => {
    const r = currentRoadmapOf(tree, visionId);
    if (r) onSelectRoadmap(r.id);
    else onNavigate('/vision');
  };
  const color = visionColorOf(vision);
  const steps = useStepsByTask();
  const model = useMemo(() => buildRoadmapModel(tree, edges, roadmap.id, steps), [tree, edges, roadmap.id, steps]);
  const logged = useProjectLoggedMinutes();
  /** The project whose details card is open over the flow (null = none). */
  const [openProjectId, setOpenProjectId] = useState<string | null>(null);

  // Flow's free-flow spots: diagram_layouts rows with this roadmap as the diagram.
  const chart = useFlowchart(roadmap.id);
  const layouts = useMemo(() => {
    const m = new Map<string, SavedSpot>();
    for (const n of chart.nodes) if (n.layoutId) m.set(n.id, { id: n.layoutId, x: n.x, y: n.y });
    return m;
  }, [chart.nodes]);
  // The tree moves on every write; the builder needs the latest when it mints a sort key.
  const treeRef = useRef(tree);
  treeRef.current = tree;
  const flowActions = useMemo<FlowActions>(
    () => ({
      createProject: ({ title: t, attributes }) =>
        commands.createProject({ roadmapId: roadmap.id, title: t, sortOrder: nextSortOrder(treeRef.current, roadmap.id), ...(attributes ? { attributes } : {}) }),
      rename: (id, t) => commands.rename(id, t),
      setAttributes: (id, attributes) => commands.setNodeAttributes(id, attributes),
      createLink: async (from, to, kind) => {
        await commands.createEdge({ predecessorId: from, successorId: to, edgeType: kind });
      },
      deleteLink: (id) => commands.deleteEdge(id),
      setPosition: (id, spot, existingId) =>
        commands.setLayoutPosition({ ...(existingId ? { existingId } : {}), diagramId: roadmap.id, nodeId: id, x: spot.x, y: spot.y }),
      deleteProject: (id) => commands.softDelete(id),
      decide: (decisionId, branch, losing) => commands.decideRoadmapDecision(roadmap.id, decisionId, branch, losing),
      reopenDecision: (decisionId) => commands.reopenRoadmapDecision(roadmap.id, decisionId),
      newId,
      confirm: (message) => window.confirm(message),
    }),
    [commands, roadmap.id],
  );

  const [title, setTitle] = useState(roadmap.title);
  const [desc, setDesc] = useState(roadmap.description);
  // A rename from the Edit dialog (or another device) lands here too, unless
  // the user is mid-edit in the field.
  const typing = useRef<'title' | 'desc' | null>(null);
  useEffect(() => {
    if (typing.current !== 'title') setTitle(roadmap.title);
  }, [roadmap.title]);
  useEffect(() => {
    if (typing.current !== 'desc') setDesc(roadmap.description);
  }, [roadmap.description]);

  const [editing, setEditing] = useState(false);

  function commitTitle() {
    typing.current = null;
    const t = title.trim();
    if (t === '' || t === roadmap.title) {
      setTitle(roadmap.title); // an empty name is not a rename — put the old one back
      return;
    }
    void commands.rename(roadmap.id, t);
  }
  function commitDesc() {
    typing.current = null;
    if (desc !== roadmap.description) void commands.setDescription(roadmap.id, desc);
  }

  function remove() {
    const projects = model?.projects.length ?? 0;
    const tasks = descendantsOf(tree, roadmap.id).filter((n) => n.node_type === 'task').length;
    const owned = `${plural(projects, 'project')}, ${plural(tasks, 'task')}`;
    if (!window.confirm(`Delete "${roadmap.title}"? Everything under it goes with it: ${owned}.`)) return;
    void commands.softDelete(roadmap.id);
  }

  const implicit = isImplicitDefaultRoadmap(roadmap);
  const today = useTodayDate();

  // Where it stands within its vision: the current roadmap, an alternate, or archived.
  const standing = roadmapStanding(tree, roadmap);
  const current = vision ? currentRoadmapOf(tree, vision.id) : null;
  function archive() {
    const { projects, tasks } = contentsOf(tree, roadmap.id);
    const next = standing === 'current' && vision ? childrenOf(tree, vision.id).find((r) => r.node_type === 'roadmap' && r.id !== roadmap.id && !isArchivedRoadmap(r)) : undefined;
    const msg =
      `Archive "${nameOf(roadmap)}"? Its ${plural(projects, 'project')} and ${plural(tasks, 'task')}${tr(' move to Archived in Projects and Tasks, ')}` +
      tr(`and leave your lists and the projects you can assign tasks to. Restore it any time.`) +
      (next ? ` "${nameOf(next)}${tr("\" becomes the current roadmap.")}` : '');
    if (window.confirm(msg)) void commands.archiveRoadmap(roadmap.id);
  }
  const archivedAt = roadmapArchivedAt(roadmap);
  // A temporary roadmap (graph/archive.ts): the last day it is live, and how long it has left.
  const expiresOn = roadmapExpiresOn(roadmap);
  const expired = isExpiredRoadmap(roadmap, today);
  /** Another TEMPORARY_ROADMAP_DAYS on top of its date (or of today, if that has gone). */
  function extend() {
    if (!expiresOn) return;
    void commands.setRoadmapExpiry(roadmap.id, addDays(notBefore(expiresOn, today), TEMPORARY_ROADMAP_DAYS));
  }
  const term =
    expiresOn && standing !== 'archived' ? (
      <span
        className="px-cv-note-tag px-cv-note-tag--temporary"
        data-testid="rm-term-tag"
        title={`Temporary: it is archived, with everything in it, once ${weekdayLabel(expiresOn)} is over`}
      >
        <Ic name="clock" />
        {termLeft(roadmap, today)}
      </span>
    ) : null;
  // A live temporary roadmap says how long it has left, whether it is its vision's
  // current roadmap or one worked alongside it (switching stays in the ⋯ menu).
  const notice =
    term ? (
      <>
        {term}
        <span className="px-cv-note-t" data-testid="rm-standing-text">
          Temporary · archived after {weekdayLabel(expiresOn!)}
        </span>
        <button type="button" className="px-cv-btn px-cv-btn--sm" data-testid="rm-note-extend" title={`Keep it ${TEMPORARY_ROADMAP_DAYS} days longer`} onClick={extend}>
          <Ic name="plus" /> {TEMPORARY_ROADMAP_DAYS} days
        </button>
        <button type="button" className="px-cv-btn px-cv-btn--sm px-cv-btn--quiet" data-testid="rm-note-expiry" onClick={() => setEditing(true)}>
          Change…
        </button>
      </>
    ) : standing === 'current' ? undefined : (
      <>
        <span className={`px-cv-note-tag px-cv-note-tag--${standing}`}>
          <Ic name={standing === 'archived' ? 'archive' : 'swap'} />
          {standing === 'archived' ? (expired ? 'Expired' : 'Archived') : 'Alternate'}
        </span>
        <span className="px-cv-note-t" data-testid="rm-standing-text">
          {standing === 'archived'
            ? expired && expiresOn
              ? `Ended ${weekdayLabel(expiresOn)}${tr(' · its projects and tasks are in the archive')}`
              : `Since ${shortDate(archivedAt!)}${tr(' · its projects and tasks are in the archive')}`
            : current
              ? `Just viewing · ${vision?.title ?? tr('The vision')} works from “${nameOf(current)}”`
              : 'Just viewing'}
        </span>
        <button type="button" className="px-cv-btn px-cv-btn--sm px-cv-btn--ink" data-testid="rm-note-switch" onClick={onAskSwitch}>
          <Ic name="swap" /> {tr('Switch to this roadmap')}
        </button>
        {standing === 'archived' && (
          <button
            type="button"
            className="px-cv-btn px-cv-btn--sm"
            data-testid="rm-note-restore"
            title={expired ? `${tr('Bring it back as an alternate roadmap, for another ')}${TEMPORARY_ROADMAP_DAYS} days` : tr('Bring it back as an alternate roadmap')}
            onClick={() => void commands.restoreRoadmap(roadmap.id)}
          >
            {restoreLabel(roadmap, today)}
          </button>
        )}
      </>
    );

  /** Write only what the Edit dialog changed, one command per field. */
  function save(values: { title: string; description: string; visionId: string; expiresOn: IsoDate | null }) {
    if (values.title !== roadmap.title) void commands.rename(roadmap.id, values.title);
    // the attribute bag is replaced whole, so its two possible changes go out as ONE write
    // (a date only moves when it was changed: an expired one left as it is stays as it is)
    const nextExpiry = values.expiresOn === expiresOn || values.expiresOn === null ? values.expiresOn : notBefore(values.expiresOn, today);
    if (implicit || nextExpiry !== expiresOn) {
      const base = implicit ? withoutImplicitDefault(roadmap.attributes) : roadmap.attributes;
      void commands.setNodeAttributes(roadmap.id, nextExpiry !== expiresOn ? withRoadmapExpiry(base, nextExpiry) : base);
    }
    if (values.description !== roadmap.description) void commands.setDescription(roadmap.id, values.description);
    // Re-parent onto another vision: the whole subtree re-tints with it.
    if (values.visionId && values.visionId !== roadmap.parent_id) {
      void commands.moveNode(roadmap.id, values.visionId, nextSortOrder(tree, values.visionId));
    }
    setEditing(false);
  }

  if (!model) return null;

  const menuItem = (o: { id: string; icon: 'pen' | 'panel' | 'eye' | 'trash' | 'archive' | 'swap'; label: string; danger?: boolean; onClick: () => void }, close: () => void) => (
    <button
      type="button"
      className={`px-cv-mi${o.danger ? ' px-cv-mi--danger' : ''}`}
      role="menuitem"
      data-testid={o.id}
      onClick={() => {
        close();
        o.onClick();
      }}
    >
      <Ic name={o.icon} />
      <span>{o.label}</span>
    </button>
  );

  return (
    <div className="px-rm-detail" data-testid="rm-detail" data-roadmap={roadmap.id}>
      <RoadmapFlow
        model={model}
        roadmap={roadmap}
        vision={vision}
        layouts={layouts}
        actions={flowActions}
        onNavigate={onNavigate}
        onOpenProject={setOpenProjectId}
        name={nameOf(roadmap)}
        horizon={formatHorizon(readVisionHorizon(vision?.attributes)) || undefined}
        switcher={switcher}
        menu={({ close, details }) => (
          <>
            {menuItem({ id: 'rm-menu-edit', icon: 'pen', label: implicit ? tr('Name as roadmap…') : 'Edit…', onClick: () => setEditing(true) }, close)}
            {menuItem({ id: 'rm-menu-details', icon: 'panel', label: tr('Roadmap details'), onClick: details }, close)}
            {menuItem({ id: 'rm-manage-vision', icon: 'eye', label: tr('Manage visions'), onClick: () => onNavigate('/vision') }, close)}
            <div className="px-cv-msep" />
            {standing !== 'current' && menuItem({ id: 'rm-menu-switch', icon: 'swap', label: tr('Switch to this roadmap…'), onClick: onAskSwitch }, close)}
            {standing === 'archived'
              ? menuItem({ id: 'rm-menu-restore', icon: 'archive', label: restoreLabel(roadmap, today, tr('Restore roadmap')), onClick: () => void commands.restoreRoadmap(roadmap.id) }, close)
              : menuItem({ id: 'rm-menu-archive', icon: 'archive', label: tr('Archive roadmap…'), onClick: archive }, close)}
            {menuItem({ id: 'rm-delete', icon: 'trash', label: tr('Delete roadmap'), danger: true, onClick: remove }, close)}
          </>
        )}
        visionColor={{ name: color, hex: solid(color) }}
        logged={logged}
        notice={notice}
        drivers={drivers}
        loopIds={loopIds}
        onOpenVision={openVision}
        titleSlot={
          implicit ? (
            <div className="px-rb-title-direct" data-testid="rm-direct-title">
              <span className="px-rb-title-static">{vision ? `${vision.title}${tr(' projects')}` : IMPLICIT_DEFAULT_ROADMAP_TITLE}</span>
              <button type="button" className="px-btn px-btn--sm" data-testid="rm-promote-roadmap" onClick={() => setEditing(true)}>
                {tr('Name as roadmap')}
              </button>
            </div>
          ) : (
            <>
              <input
                className="px-cv-rmtitle"
                data-testid="rm-title"
                aria-label={tr('roadmap name')}
                value={title}
                onFocus={() => (typing.current = 'title')}
                onChange={(e) => setTitle(e.target.value)}
                onBlur={commitTitle}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur();
                  if (e.key === 'Escape') setTitle(roadmap.title);
                }}
              />
              <textarea
                className="px-rf-textarea"
                data-testid="rm-description"
                aria-label={tr('What this roadmap is for')}
                rows={2}
                placeholder={tr('What does this roadmap deliver, and when is it done?')}
                value={desc}
                onFocus={() => (typing.current = 'desc')}
                onChange={(e) => setDesc(e.target.value)}
                onBlur={commitDesc}
              />
            </>
          )
        }
        footSlot={
          <>
            <button type="button" className="px-btn px-btn--sm" data-testid="rm-details-edit" onClick={() => setEditing(true)}>
              <Ic name="pen" /> {implicit ? tr('Name as roadmap…') : 'Edit…'}
            </button>
            <span style={{ flex: '1 1 auto' }} />
            <button type="button" className="px-btn px-btn--sm px-btn--danger" data-testid="rm-details-delete" onClick={remove}>
              <Ic name="trash" /> {tr('Delete roadmap')}
            </button>
          </>
        }
        renderView={(view, ctx) => <RoadmapViews model={model} color={solid(color)} onNavigate={onNavigate} embedded={{ view, ...ctx }} />}
      />

      <FlowProjectDetail
        id={openProjectId}
        fullTree={tree}
        commands={commands}
        onNavigate={onNavigate}
        onOpen={setOpenProjectId}
        onClose={() => setOpenProjectId(null)}
      />

      <RoadmapDialog
        open={editing}
        roadmap={roadmap}
        implicit={implicit}
        visions={visions}
        today={today}
        onClose={() => setEditing(false)}
        onSave={save}
      />
    </div>
  );
}

/** Edit a roadmap: its name, what it is for, which vision owns it, and whether it is temporary. */
function RoadmapDialog({
  open,
  roadmap,
  implicit,
  visions,
  today,
  onClose,
  onSave,
}: {
  open: boolean;
  roadmap: Node;
  implicit: boolean;
  visions: readonly Node[];
  today: IsoDate;
  onClose: () => void;
  onSave: (values: { title: string; description: string; visionId: string; expiresOn: IsoDate | null }) => void;
}) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [visionId, setVisionId] = useState('');
  const [expiresOn, setExpiresOn] = useState<IsoDate | null>(null);
  // Re-arm on open only: the node takes a new identity on every sync tick.
  const ref = useRef(roadmap);
  ref.current = roadmap;
  const edited = useRef(new Set<'title' | 'description' | 'vision' | 'expiry'>());
  useEffect(() => {
    if (!open) return;
    setTitle(implicit ? '' : ref.current.title);
    setDescription(ref.current.description);
    setVisionId(ref.current.parent_id ?? '');
    setExpiresOn(roadmapExpiresOn(ref.current));
    edited.current = new Set();
  }, [open, implicit]);
  // A field the user has not changed yet follows the stored roadmap while the
  // dialog is open: a just-written edit can read back stale for a moment as its
  // synced copy replaces the local one. A field the user has typed in is theirs.
  const storedExpiry = roadmapExpiresOn(roadmap);
  useEffect(() => {
    if (!open) return;
    if (!edited.current.has('title')) setTitle(implicit ? '' : roadmap.title);
    if (!edited.current.has('description')) setDescription(roadmap.description);
    if (!edited.current.has('vision')) setVisionId(roadmap.parent_id ?? '');
    if (!edited.current.has('expiry')) setExpiresOn(storedExpiry);
  }, [open, implicit, roadmap.title, roadmap.description, roadmap.parent_id, storedExpiry]);
  const ok = title.trim() !== '';
  const archived = isArchivedRoadmap(roadmap);
  const color = visionColorOf(visions.find((v) => v.id === visionId));
  return (
    <Modal
      open={open}
      size="card"
      title={implicit ? tr('Name as roadmap') : tr('Edit roadmap')}
      subtitle={
        implicit
          ? tr('Give these direct projects a named roadmap to organize them alongside other roadmaps.')
          : 'Its name, what it is for, the vision it belongs to, and how long it lasts. Moving it re-tints everything under it.'
      }
      onClose={onClose}
      actions={
        <>
          <button className="px-btn" data-testid="rm-dialog-cancel" onClick={onClose}>
            Cancel
          </button>
          <button
            className="px-btn px-btn--primary"
            data-testid="rm-dialog-save"
            disabled={!ok}
            onClick={() => onSave({ title: title.trim(), description, visionId, expiresOn })}
          >
            {implicit ? tr('Create roadmap') : 'Save changes'}
          </button>
        </>
      }
    >
      <div className="px-vd-field">
        <label className="px-vd-lbl" htmlFor="rm-d-title">
          Name
        </label>
        <input id="rm-d-title" className="px-vd-input" data-testid="rm-dialog-title" placeholder={implicit ? tr('Roadmap name…') : undefined} value={title} onChange={(e) => { edited.current.add('title'); setTitle(e.target.value); }} />
      </div>
      <div className="px-vd-field">
        <label className="px-vd-lbl" htmlFor="rm-d-desc">
          {tr('What this roadmap is for')}
        </label>
        <textarea
          id="rm-d-desc"
          className="px-vd-input"
          data-testid="rm-dialog-description"
          placeholder={tr('What does this roadmap deliver, and when is it done?')}
          value={description}
          onChange={(e) => {
            edited.current.add('description');
            setDescription(e.target.value);
          }}
        />
      </div>
      <div className="px-vd-field">
        <label className="px-vd-lbl" htmlFor="rm-d-vision">
          {tr('Vision')}
        </label>
        <label className="px-scope">
          <VisionMark hex={solid(color)} />
          <Select
            id="rm-d-vision"
            data-testid="rm-dialog-vision"
            value={visionId}
            onChange={(e) => {
              edited.current.add('vision');
              setVisionId(e.target.value);
            }}
          >
            {/* an orphaned roadmap has to show SOMETHING selected until it is re-homed */}
            {!roadmap.parent_id && <option value="">{tr('No vision')}</option>}
            {visions.map((v) => (
              <option key={v.id} value={v.id}>
                {v.title}
              </option>
            ))}
          </Select>
        </label>
      </div>
      <div className="px-vd-field" style={{ marginBottom: 0 }}>
        <span className="px-vd-lbl">Duration</span>
        <TemporaryPick
          until={expiresOn}
          today={today}
          testId="rm-dialog-temp"
          onChange={(v) => {
            edited.current.add('expiry');
            setExpiresOn(v);
          }}
        />
        <p className="px-rm-temp-note" data-testid="rm-dialog-temp-note">
          {expiresOn === null
            ? 'Permanent: it stays until you archive it.'
            : archived
              ? 'It is in the archive now: the new date applies once it is restored.'
              : `Archived, with everything in it, once ${weekdayLabel(expiresOn)} is over. Restore it any time.`}
        </p>
      </div>
    </Modal>
  );
}

/**
 * Picking a vision's alternate (or archived) roadmap asks first: switch the vision
 * over to it, or just look at it. Switching archives the roadmap that was current
 * — its projects and tasks leave every working list for the archive — and brings
 * the new one back if it was archived. `viewing`: asked from the roadmap itself,
 * already on screen, so there is nothing to "just view".
 */
function SwitchDialog({
  target,
  viewing,
  tree,
  busy,
  onClose,
  onView,
  onSwitch,
}: {
  target: Node | null;
  viewing: boolean;
  tree: TreeIndex;
  busy: boolean;
  onClose: () => void;
  onView: (id: string) => void;
  onSwitch: (id: string) => void;
}) {
  const running = useRunningTaskIds();
  const vision = target?.parent_id ? tree.byId.get(target.parent_id) : undefined;
  const current = vision ? currentRoadmapOf(tree, vision.id) : null;
  const leaving = current && target && current.id !== target.id ? current : null;
  const gone = leaving ? contentsOf(tree, leaving.id) : null;
  const back = target && isArchivedRoadmap(target) ? contentsOf(tree, target.id) : null;
  const today = useTodayDate();
  // a temporary roadmap whose time ran out comes back for a fresh term (graph/archive.ts withRoadmapRestored)
  const renewed = target && isExpiredRoadmap(target, today) ? defaultRoadmapExpiry(today) : null;
  const stopping = gone ? [...running].filter((id) => gone.ids.has(id)).length : 0;
  const name = target ? nameOf(target) : '';
  const visionName = vision?.title ?? tr('its vision');
  return (
    <Modal
      open={target !== null}
      size="card"
      title={`Switch to “${name}”?`}
      subtitle={
        back
          ? `“${name}” is archived. Make it ${visionName}${tr('’s current roadmap again')}${viewing ? '' : ', or just look at it'}.`
          : `“${name}${tr('” is an alternate roadmap for ')}${visionName}. Make it the current one${viewing ? '' : ', or just look at it'}.`
      }
      onClose={onClose}
      actions={
        <>
          <button className="px-btn" data-testid="rm-switch-cancel" onClick={onClose}>
            Cancel
          </button>
          {!viewing && target && (
            <button className="px-btn" data-testid="rm-switch-view" onClick={() => onView(target.id)}>
              <Ic name="eye" /> Just view
            </button>
          )}
          <button className="px-btn px-btn--primary" data-testid="rm-switch-confirm" disabled={busy || !target} onClick={() => target && onSwitch(target.id)}>
            <Ic name="swap" /> {tr('Switch roadmaps')}
          </button>
        </>
      }
    >
      <div className="px-rm-switch" data-testid="rm-switch-dialog">
        {leaving && gone && (
          <p className="px-rm-switch-row" data-testid="rm-switch-archives">
            <Ic name="archive" />
            <span>
              <b>“{nameOf(leaving)}” is archived.</b> Its {plural(gone.projects, 'project')} and {plural(gone.tasks, 'task')} {tr('move to Archived in Projects and Tasks. They leave your lists and the projects you can assign tasks to.')}
              {stopping > 0 && ` ${stopping === 1 ? tr('The timer running on one of its tasks stops') : `The ${stopping}${tr(' timers running on its tasks stop')}`}.`}
            </span>
          </p>
        )}
        {back && (
          <p className="px-rm-switch-row" data-testid="rm-switch-restores">
            <Ic name="swap" />
            <span>
              <b>Its {plural(back.projects, 'project')} and {plural(back.tasks, 'task')} come back</b> from the archive, where you left them.
            </span>
          </p>
        )}
        {renewed && (
          <p className="px-rm-switch-row" data-testid="rm-switch-renews">
            <Ic name="clock" />
            <span>
              <b>Its time had run out,</b> so it stays temporary for another {TEMPORARY_ROADMAP_DAYS} days: it is archived again once{' '}
              {weekdayLabel(renewed)} is over, unless you change the date.
            </span>
          </p>
        )}
        <p className="px-rm-switch-note">Switch back any time: nothing is deleted.</p>
      </div>
    </Modal>
  );
}
