/**
 * Vision screen (Plan › Vision) — where a vision is managed ONE AT A TIME.
 *
 * A vision is the root everything else hangs from (I1: a roadmap's only legal
 * parent), and it carries more identity than a title: a description, a dateless
 * horizon, and a colour every roadmap under it wears. Until now those could only
 * be set at creation, from a tab inside Projects; this screen is their home —
 * pick a vision on the left, see where its work sits on the right.
 *
 * Each vision in the list has a ⋯ menu: Refine… (the create dialog, opened on that
 * vision: name, description, timeline, colour), Move up / Move down, and Delete.
 * That menu is the ONLY way to edit a vision; the detail card is read-only. Every save writes
 * one command per CHANGED field, so an edit survives offline and reconciles like
 * any other (§7.2).
 *
 * Deleting a vision cascades (I10) to its roadmaps, projects and tasks, so the
 * confirm names what goes with it. I2 caps the workspace at MAX_VISIONS.
 *
 * Every account has a Personal vision from the start: gray, a single pentagon, not
 * counted in that cap, and with no Delete in its menu. A roadmap added to it here is
 * temporary.
 *
 * Under its name and counts sits the Shape card (components/VisionShape): an
 * icicle (or sunburst) chart of where the work under the vision is, and how
 * much is done.
 */
import { useEffect, useMemo, useRef, useState } from 'react';

import {
  childrenOf,
  defaultRoadmapTerm,
  descendantsOf,
  findImplicitDefaultRoadmap,
  initialSortOrder,
  isImplicitDefaultRoadmap,
  isPersonalVision,
  MAX_VISIONS,
  readRoadmapOrGroupId,
  sortOrderBetween,
  visionCompletion,
  withRoadmapExpiry,
  type Edge,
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
  useCommands,
  useDependencyEdges,
  useIsHydrated,
  useNodeTree,
  visionColorOf,
  visionHex,
  type CommandContext,
  type PrismsCommands,
  type VisionColor,
} from '@prisms/ui';
import { PageActions, PageHead } from '../components/PageHead';
import { Term } from '../components/Term';
import { lower, tr } from '../terms';

import { NewVisionDialog, type NewVisionValues } from '../components/NewVisionDialog';
import { useTaskDetail } from '../components/TaskDetail';
import { VisionMark, visionMarkWidth, type PentagonCount } from '../components/VisionMark';
import { VisionShape } from '../components/VisionShape';
import { useStepsByTask } from '../task-steps';
import { useTodayDate } from '../use-today-date';
import { visionPentagons } from '../vision-achieved';
import { buildShape, donePercentLabel, nextAlternateTitle, planRoadmapClone } from '../vision-shape';
import { Select } from '../components/Select';

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const solid = (c: VisionColor) => visionHex(c);
const soft = (c: VisionColor) => `color-mix(in srgb, ${visionHex(c)} 10%, var(--px-surface))`;
const plural = (n: number, word: string) => tr(`${n} ${word}${n === 1 ? '' : 's'}`);

function nextSortOrder(tree: TreeIndex, parentId: string | null): string {
  const last = childrenOf(tree, parentId).at(-1)?.sort_order ?? null;
  return last === null ? initialSortOrder() : sortOrderBetween(last, null);
}

function sortOrderAfter(siblings: readonly Node[], afterId: string): string {
  const idx = siblings.findIndex((s) => s.id === afterId);
  const current = idx >= 0 ? siblings[idx] : siblings.at(-1);
  const next = idx >= 0 ? siblings[idx + 1] : undefined;
  if (!current) return initialSortOrder();
  if (next && current.sort_order < next.sort_order) {
    return sortOrderBetween(current.sort_order, next.sort_order);
  }
  const last = siblings.at(-1)!;
  return sortOrderBetween(last.sort_order, null);
}

/**
 * Where a new vision goes: at the end, but above the Personal one while that is
 * last — so the list still opens on a vision of the user's own.
 */
function newVisionOrder(visions: readonly Node[]): string {
  const at = isPersonalVision(visions.at(-1)) ? visions.length - 1 : visions.length;
  const before = visions[at - 1]?.sort_order ?? null;
  const after = visions[at]?.sort_order ?? null;
  const next = before === null ? initialSortOrder() : sortOrderBetween(before, null);
  if (after === null || next < after || (before !== null && before >= after)) return next;
  return sortOrderBetween(before, after);
}

/** What a vision owns, for the list line, the stats and the delete warning. */
interface VisionCounts {
  roadmaps: Node[];
  directRoadmap: Node | null;
  projects: number;
  tasks: number;
}

function countsFor(tree: TreeIndex, visionId: string): VisionCounts {
  const allRoadmaps = childrenOf(tree, visionId).filter((n) => n.node_type === 'roadmap');
  const roadmaps = allRoadmaps.filter((n) => !isImplicitDefaultRoadmap(n));
  const directRoadmap = findImplicitDefaultRoadmap(tree, visionId) ?? null;
  const below = descendantsOf(tree, visionId);
  return {
    roadmaps: [...roadmaps],
    directRoadmap,
    projects: below.filter((n) => n.node_type === 'project').length,
    tasks: below.filter((n) => n.node_type === 'task').length,
  };
}

export function Vision({ ctx, onNavigate }: { ctx: CommandContext; onNavigate: (href: string) => void }) {
  const tree = useNodeTree();
  const edges = useDependencyEdges();
  const commands = useCommands(ctx);
  const hydrated = useIsHydrated();

  const visions = useMemo(
    () =>
      [...tree.byId.values()]
        .filter((n) => n.node_type === 'vision')
        .sort((a, b) => cmp(a.sort_order, b.sort_order) || cmp(a.id, b.id)),
    [tree],
  );
  /** What each vision holds, kept between renders (the detail card builds on it). */
  const countsById = useMemo(() => new Map(visions.map((v) => [v.id, countsFor(tree, v.id)])), [tree, visions]);

  // The Personal vision comes with the account, so it takes none of the MAX_VISIONS.
  const counted = visions.filter((v) => !isPersonalVision(v)).length;

  // Each mark's pentagons count the other visions its current roadmap waits on.
  const pentagons = useMemo(() => visionPentagons(tree), [tree]);
  const markWidth = Math.max(...visions.map((v) => visionMarkWidth(pentagons.get(v.id) ?? 2)));

  const [selected, setSelected] = useState('');
  // Follow the tree when the chosen vision is deleted (or none is chosen yet).
  const activeId = visions.some((v) => v.id === selected) ? selected : (visions[0]?.id ?? '');
  const active = activeId ? tree.byId.get(activeId) : undefined;

  const [busy, setBusy] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  /** The vision open in the edit dialog; '' when it is closed (or creating). */
  const [editingId, setEditingId] = useState('');
  /** The vision whose ⋯ menu is open (kept here, so a row re-mount does not close it). */
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const editing = editingId ? tree.byId.get(editingId) : undefined;

  async function addVision(values: NewVisionValues) {
    if (busy || counted >= MAX_VISIONS) return;
    setBusy(true);
    try {
      const id = await commands.createVision(values.title, {
        color: values.color,
        horizon: values.horizon,
        description: values.description,
        sortOrder: newVisionOrder(visions),
      });
      setSelected(id); // land on the vision that was just made
      setDialogOpen(false);
    } finally {
      setBusy(false);
    }
  }

  /** Move a vision one place in the picker order (fractional re-key, §7.10a). */
  async function reorder(index: number, delta: -1 | 1) {
    const target = visions[index];
    const swap = visions[index + delta];
    if (!target || !swap || busy) return;
    const outer = visions[index + delta * 2]?.sort_order ?? null;
    setBusy(true);
    try {
      await commands.reorderNode(
        target.id,
        delta === -1 ? sortOrderBetween(outer, swap.sort_order) : sortOrderBetween(swap.sort_order, outer),
      );
    } finally {
      setBusy(false);
    }
  }

  /** Write only what the edit dialog changed, one command per field. */
  function saveVision(v: Node, values: NewVisionValues) {
    if (values.title !== v.title) void commands.rename(v.id, values.title);
    if (values.description !== v.description) void commands.setDescription(v.id, values.description);
    const h = readVisionHorizon(v.attributes);
    const recolour = values.color !== visionColorOf(v);
    const retime = h?.unit !== values.horizon.unit || h?.amount !== values.horizon.amount;
    // Attributes are replaced whole (the verb's contract), so patch onto the current bag.
    if (recolour || retime) {
      void commands.setNodeAttributes(v.id, {
        ...v.attributes,
        color: values.color,
        horizon: { unit: values.horizon.unit, amount: values.horizon.amount },
      });
    }
    setEditingId('');
  }

  function removeVision(v: Node) {
    const counts = countsFor(tree, v.id);
    const owned = [
      `${counts.roadmaps.length}${tr(' roadmap' + (counts.roadmaps.length === 1 ? '' : 's'))}`,
      `${counts.projects}${tr(' project' + (counts.projects === 1 ? '' : 's'))}`,
      `${counts.tasks}${tr(' task' + (counts.tasks === 1 ? '' : 's'))}`,
    ].join(', ');
    if (!window.confirm(`Delete "${v.title}"? Everything under it goes with it: ${owned}.`)) return;
    void commands.softDelete(v.id);
  }

  const dialog = (
    <>
      <NewVisionDialog
        open={dialogOpen}
        busy={busy}
        existing={visions}
        onClose={() => setDialogOpen(false)}
        onCreate={(values) => void addVision(values)}
      />
      <NewVisionDialog
        open={editing !== undefined}
        existing={visions}
        editing={editing ?? null}
        onClose={() => setEditingId('')}
        onCreate={(values) => editing && saveVision(editing, values)}
      />
    </>
  );

  const newVisionBtn = (
    <button
      className="px-btn px-btn--primary"
      data-testid="vis-new"
      disabled={busy || counted >= MAX_VISIONS}
      title={counted >= MAX_VISIONS ? `At most ${MAX_VISIONS}${tr(' visions (I2)')}` : undefined}
      onClick={() => setDialogOpen(true)}
    >
      <Ic name="plus" /> New <Term of={(t) => lower(t.vision.one)} />
    </button>
  );

  if (visions.length === 0) {
    if (!hydrated) return <Skeleton testId="vision-skeleton" rows={4} />;
    return (
      <section>
        <PageHead>
          <h1>
          <Term of={(t) => t.vision.one} />
        </h1>
        </PageHead>
        <div className="px-rm-empty" data-testid="vision-empty">
          <p>
            {tr('Nothing hangs from anything yet. A vision is the root — name it, say what it means, give it a rough timeline and a colour. Its roadmaps, and every project and task under them, carry that colour.')}
          </p>
          {newVisionBtn}
        </div>
        {dialog}
      </section>
    );
  }

  return (
    <section>
      <PageHead>
        <h1>
          <Term of={(t) => t.vision.one} />
        </h1>
        <span className="px-page-sub" data-testid="vis-count">
          {counted} of {MAX_VISIONS}
        </span>
        <PageActions>{newVisionBtn}</PageActions>
      </PageHead>

      <div className="px-mgr">
        <div className="px-mgr-list" data-testid="vis-list">
          {visions.map((v, i) => {
            const color = visionColorOf(v);
            const counts = countsById.get(v.id)!;
            const horizon = formatHorizon(readVisionHorizon(v.attributes));
            return (
              <div
                key={v.id}
                className={`px-mgr-item${v.id === activeId ? ' px-mgr-item--on' : ''}`}
                data-testid={`vis-item-${v.id}`}
                data-color={color}
                data-personal={isPersonalVision(v) || undefined}
              >
                <button className="px-mgr-pick" onClick={() => setSelected(v.id)} aria-current={v.id === activeId}>
                  {/* as wide as the list's widest mark, so the titles line up */}
                  <span className="px-mgr-mark" style={{ width: markWidth }}>
                    <VisionMark hex={solid(color)} pentagons={pentagons.get(v.id)} />
                  </span>
                  <span className="px-mgr-item-main">
                    <span className="px-mgr-item-title">{v.title}</span>
                    {/* Personal is just its name: no roadmap count, no timeframe */}
                    {!isPersonalVision(v) && (
                      <span className="px-mgr-item-sub">
                        {counts.roadmaps.length > 0 || counts.projects === 0
                          ? `${counts.roadmaps.length}${tr(' roadmap' + (counts.roadmaps.length === 1 ? '' : 's'))}`
                          : `${counts.projects}${tr(' project' + (counts.projects === 1 ? '' : 's'))}`}
                        {horizon && ` · ${horizon}`}
                      </span>
                    )}
                  </span>
                </button>
                <VisionMenu
                  vision={v}
                  open={menuFor === v.id}
                  onOpenChange={(o) => setMenuFor(o ? v.id : null)}
                  canUp={i > 0 && !busy}
                  canDown={i < visions.length - 1 && !busy}
                  onEdit={() => {
                    setSelected(v.id);
                    setEditingId(v.id);
                  }}
                  onUp={() => void reorder(i, -1)}
                  onDown={() => void reorder(i, 1)}
                  onDelete={() => removeVision(v)}
                />
              </div>
            );
          })}
        </div>

        {/* keyed by id: the draft fields re-arm from the node whenever the
            selection changes, instead of carrying the last vision's text over. */}
        {active && (
          <VisionDetail
            key={active.id}
            tree={tree}
            edges={edges}
            vision={active}
            pentagons={pentagons.get(active.id)}
            counts={countsById.get(active.id) ?? countsFor(tree, active.id)}
            commands={commands}
            onNavigate={onNavigate}
          />
        )}
      </div>

      {dialog}
    </section>
  );
}

/** The selected vision, read-only: every edit goes through the ⋯ menu → Refine…. */
function VisionDetail({
  tree,
  edges,
  vision,
  pentagons,
  counts,
  commands,
  onNavigate,
}: {
  tree: TreeIndex;
  edges: readonly Edge[];
  vision: Node;
  pentagons: PentagonCount | undefined;
  counts: VisionCounts;
  commands: PrismsCommands;
  onNavigate: (href: string) => void;
}) {
  const color = visionColorOf(vision);
  const horizon = readVisionHorizon(vision.attributes);
  const personal = isPersonalVision(vision);
  const today = useTodayDate();
  const detail = useTaskDetail();
  const steps = useStepsByTask();
  const shape = useMemo(() => buildShape(tree, vision.id, steps), [tree, vision.id, steps]);
  const vc = useMemo(() => visionCompletion(vision.id, tree, steps), [tree, vision.id, steps]);
  const completionPct = shape && shape.tasks > 0 ? donePercentLabel(shape) : 0;

  const [addingPrism, setAddingPrism] = useState(false);
  const [orSourceId, setOrSourceId] = useState<string | null>(null);
  const [cloning, setCloning] = useState(false);

  async function addPrism(title: string) {
    const trimmed = title.trim();
    if (!trimmed || addingPrism) return;
    setAddingPrism(true);
    try {
      const until = defaultRoadmapTerm(vision, today);
      await commands.createRoadmap({
        visionId: vision.id,
        title: trimmed,
        sortOrder: nextSortOrder(tree, vision.id),
        ...(until !== null ? { attributes: withRoadmapExpiry({}, until) } : {}),
      });
    } finally {
      setAddingPrism(false);
    }
  }

  async function createAlternateRoadmap(sourceId: string, title: string) {
    const trimmed = title.trim();
    if (!trimmed || cloning) return;
    const source = tree.byId.get(sourceId);
    if (!source || source.node_type !== 'roadmap') return;
    setCloning(true);
    try {
      const existingGroupId = readRoadmapOrGroupId(source);
      const groupMembers = existingGroupId
        ? counts.roadmaps.filter((r) => readRoadmapOrGroupId(r) === existingGroupId)
        : [source];
      const anchor = groupMembers.at(-1) ?? source;
      const plan = planRoadmapClone(tree, edges, sourceId, {
        title: trimmed,
        sortOrder: sortOrderAfter(counts.roadmaps, anchor.id),
        mintId: newId,
      });
      if (!plan) return;

      if (plan.needsSourceGroupUpdate) {
        await commands.setNodeAttributes(plan.sourceRoadmap.id, plan.sourceUpdatedAttributes);
      }

      for (const spec of plan.nodes) {
        if (spec.nodeType === 'roadmap') {
          await commands.createRoadmap({
            id: spec.id,
            visionId: spec.parentId,
            title: spec.title,
            sortOrder: spec.sortOrder,
            description: spec.description || undefined,
            attributes: spec.attributes,
          });
        } else if (spec.nodeType === 'project') {
          await commands.createProject({
            id: spec.id,
            roadmapId: spec.parentId,
            title: spec.title,
            sortOrder: spec.sortOrder,
            description: spec.description || undefined,
            startDate: spec.startDate,
            dueDate: spec.dueDate,
            attributes: spec.attributes,
          });
        } else if (spec.nodeType === 'milestone') {
          await commands.createMilestone({
            id: spec.id,
            projectId: spec.parentId,
            title: spec.title,
            sortOrder: spec.sortOrder,
            description: spec.description || undefined,
            startDate: spec.startDate,
            dueDate: spec.dueDate,
            attributes: spec.attributes,
          });
        } else {
          await commands.createTask({
            id: spec.id,
            parentId: spec.parentId,
            title: spec.title,
            sortOrder: spec.sortOrder,
            description: spec.description || undefined,
            startDate: spec.startDate,
            dueDate: spec.dueDate,
            estimateMinutes: spec.estimateMinutes ?? undefined,
            attributes: spec.attributes,
            // a copy is exact: its steps come over with copyRoadmapExtras, not the project's defaults
            projectDefaults: false,
          });
        }
      }

      for (const e of plan.edges) {
        await commands.createEdge({
          id: e.id,
          predecessorId: e.predecessorId,
          successorId: e.successorId,
          edgeType: e.edgeType,
          lagMinutes: e.lagMinutes,
        });
      }

      await commands.copyRoadmapExtras?.(plan.sourceRoadmap.id, plan.newRoadmapId, plan.nodeIdMap);
      setOrSourceId(null);
    } finally {
      setCloning(false);
    }
  }

  // Group roadmaps for display: multi-roadmap OR groups render together with "OR"
  // separators and a "Leading" indicator; standalone roadmaps stay inline.
  const roadmapEntries = useMemo(() => {
    const groupById = new Map(vc.orGroups.map((g) => [g.groupId, g]));
    const seenGroups = new Set<string>();
    const entries: Array<
      | { kind: 'single'; roadmap: Node }
      | { kind: 'or'; groupId: string; roadmaps: readonly Node[]; leadingId: string }
    > = [];
    for (const r of counts.roadmaps) {
      const gid = readRoadmapOrGroupId(r);
      const group = gid ? groupById.get(gid) : undefined;
      if (group) {
        if (seenGroups.has(group.groupId)) continue;
        seenGroups.add(group.groupId);
        entries.push({ kind: 'or', groupId: group.groupId, roadmaps: group.roadmaps, leadingId: group.leadingId });
      } else {
        entries.push({ kind: 'single', roadmap: r });
      }
    }
    return entries;
  }, [counts.roadmaps, vc.orGroups]);

  const roadmapPctById = useMemo(() => {
    const m = new Map<string, number>();
    if (!shape) return m;
    for (const c of shape.children) {
      if (c.node.node_type === 'roadmap') m.set(c.node.id, c.tasks > 0 ? donePercentLabel(c) : 0);
    }
    return m;
  }, [shape]);

  const renderRoadmapChip = (r: Node, opts?: { leading?: boolean; showPct?: boolean }) => {
    const pct = roadmapPctById.get(r.id) ?? 0;
    return (
      <span key={r.id} className="px-rm-chip-wrap">
        <button
          type="button"
          className={`px-rm-chip${opts?.leading ? ' px-rm-chip--lead' : ''}`}
          data-testid={`vis-roadmap-${r.id}`}
          style={{ background: soft(color), borderColor: solid(color), color: solid(color) }}
          onClick={() => onNavigate(`/roadmap#${r.id}`)}
        >
          <span>{r.title}</span>
          {opts?.showPct && <span className="px-rm-chip-pct">{pct}%</span>}
          {opts?.leading && (
            <span className="px-or-badge px-or-badge--lead" data-testid={`vis-roadmap-leading-${r.id}`}>
              Leading
            </span>
          )}
        </button>
        <button
          type="button"
          className="px-rm-alt-btn"
          data-testid={`vis-alt-roadmap-${r.id}`}
          title={`${tr('Create alternate roadmap (OR plan) from ')}${r.title}`}
          aria-label={`${tr('Create alternate roadmap (OR plan) from ')}${r.title}`}
          disabled={cloning}
          onClick={() => setOrSourceId(r.id)}
        >
          + OR
        </button>
      </span>
    );
  };

  return (
    <div className="px-mgr-detail" data-testid="vis-detail" data-vision={vision.id}>
      <div className="px-mgr-card" style={{ borderTopColor: solid(color), borderTopWidth: 3 }}>
        <div className="px-mgr-head">
          <VisionMark hex={solid(color)} color={color} pentagons={pentagons} testId="vis-swatch" />
          {/* Read-only: the name is changed from the vision's ⋯ menu → Refine…. */}
          <h2 className="px-mgr-title" data-testid="vis-title">
            {vision.title}
          </h2>
        </div>

        {/* What it means, read-only here: it is edited from the vision's ⋯ menu. */}
        {vision.description.trim() !== '' && (
          <p className="px-mgr-desc" data-testid="vis-description">
            {vision.description}
          </p>
        )}

        <div className="px-mgr-stats" data-testid="vis-stats">
          {!personal && (
            <span className="px-mgr-stat">
              <b>{counts.roadmaps.length}</b> {tr('roadmaps')}
            </span>
          )}
          <span className="px-mgr-stat">
            <b>{counts.projects}</b> {tr('projects')}
          </span>
          <span className="px-mgr-stat">
            <b>{counts.tasks}</b> {tr('tasks')}
          </span>
          <span className="px-mgr-stat" data-testid="vis-completion">
            <b>{completionPct}%</b> complete
          </span>
          {!personal && (
            <span className="px-mgr-stat">
              <b>{formatHorizon(horizon) || '—'}</b> horizon
            </span>
          )}
        </div>
      </div>

      {/* Where the work under this vision sits. */}
      <VisionShape
        shape={shape}
        tree={tree}
        visionId={vision.id}
        color={solid(color)}
        onNavigate={onNavigate}
        onOpenTask={detail.open}
        onAddPrism={addPrism}
        addingPrism={addingPrism}
      />

      <div className="px-mgr-card">
        <div className="px-mgr-head" style={{ marginBottom: 10 }}>
          <b style={{ fontSize: 13 }}>{tr('Roadmaps')}</b>
          <div className="px-head-actions">
            {counts.roadmaps.length > 0 && (
              <button
                type="button"
                className="px-btn px-btn--sm"
                data-testid="vis-create-or"
                disabled={cloning}
                onClick={() => setOrSourceId(counts.roadmaps[0]!.id)}
              >
                <Ic name="plus" /> {tr('Create alternate roadmap')}
              </button>
            )}
            <button className="px-btn px-btn--sm" data-testid="vis-manage-roadmaps" onClick={() => onNavigate('/roadmap')}>
              <Ic name="route" /> {tr('Manage roadmaps')}
            </button>
          </div>
        </div>
        {counts.roadmaps.length === 0 ? (
          counts.directRoadmap && counts.projects > 0 ? (
            <div className="px-mgr-chips">
              <p className="px-muted" data-testid="vis-no-roadmaps" style={{ margin: '0 0 8px', fontSize: 12.5, width: '100%' }}>
                {tr('No named roadmaps yet — this vision has')} {counts.projects} {tr('direct project' + (counts.projects === 1 ? '' : 's'))}.
              </p>
              <button
                className="px-rm-chip"
                data-testid={`vis-roadmap-${counts.directRoadmap.id}`}
                style={{ background: soft(color), borderColor: solid(color), color: solid(color) }}
                onClick={() => onNavigate(`/roadmap#${counts.directRoadmap!.id}`)}
              >
                {tr('Open projects flow')}
              </button>
            </div>
          ) : (
            <p className="px-muted" data-testid="vis-no-roadmaps" style={{ margin: 0, fontSize: 12.5 }}>
              {tr('No roadmaps under this vision yet — roadmaps are optional, or create one to organize projects.')}
            </p>
          )
        ) : (
          <div className="px-mgr-roadmaps">
            {roadmapEntries.map((entry) =>
              entry.kind === 'single' ? (
                <div key={entry.roadmap.id} className="px-mgr-chips">
                  {renderRoadmapChip(entry.roadmap)}
                </div>
              ) : (
                <div key={entry.groupId} className="px-or-group" data-testid={`vis-or-group-${entry.groupId}`}>
                  <div className="px-or-group-head">
                    <span className="px-or-badge px-or-badge--lead">OR paths</span>
                    <span className="px-or-group-note">{tr('Furthest path counts toward vision progress')}</span>
                  </div>
                  <div className="px-mgr-chips px-or-group-chips">
                    {entry.roadmaps.map((r, i) => (
                      <span key={r.id} className="px-or-branch">
                        {i > 0 && <span className="px-or-sep" aria-hidden="true">OR</span>}
                        {renderRoadmapChip(r, { leading: r.id === entry.leadingId, showPct: true })}
                      </span>
                    ))}
                  </div>
                </div>
              ),
            )}
          </div>
        )}
      </div>

      <AlternateRoadmapDialog
        open={orSourceId !== null}
        tree={tree}
        edges={edges}
        roadmaps={counts.roadmaps}
        initialSourceId={orSourceId ?? ''}
        busy={cloning}
        onClose={() => setOrSourceId(null)}
        onCreate={(sourceId, title) => void createAlternateRoadmap(sourceId, title)}
      />
    </div>
  );
}

/** Duplicate an existing roadmap into an alternate OR plan under the same vision. */
function AlternateRoadmapDialog({
  open,
  tree,
  edges,
  roadmaps,
  initialSourceId,
  busy,
  onClose,
  onCreate,
}: {
  open: boolean;
  tree: TreeIndex;
  edges: readonly Edge[];
  roadmaps: readonly Node[];
  initialSourceId: string;
  busy: boolean;
  onClose: () => void;
  onCreate: (sourceId: string, title: string) => void;
}) {
  const [sourceId, setSourceId] = useState(initialSourceId);
  const [title, setTitle] = useState('');

  useEffect(() => {
    if (!open) return;
    const picked = roadmaps.find((r) => r.id === initialSourceId) ?? roadmaps[0];
    if (!picked) return;
    setSourceId(picked.id);
    setTitle(nextAlternateTitle(picked.title, roadmaps));
  }, [open, initialSourceId, roadmaps]);

  const preview = useMemo(() => {
    if (!open || !sourceId) return null;
    let seq = 0;
    return planRoadmapClone(tree, edges, sourceId, {
      title: title.trim() || 'Alternate',
      sortOrder: 'a0',
      mintId: () => `preview-${++seq}`,
    });
  }, [open, tree, edges, sourceId, title]);

  const canSubmit = !busy && sourceId !== '' && title.trim() !== '';

  return (
    <Modal
      open={open}
      size="card"
      title={tr('Create alternate roadmap (OR plan)')}
      subtitle={tr('Duplicates all projects, milestones, tasks, dependency links, and outcomes as an alternate path under this vision. Vision progress follows whichever OR path is furthest.')}
      onClose={onClose}
      actions={
        <>
          <button type="button" className="px-btn" data-testid="vis-or-cancel" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="px-btn px-btn--primary"
            data-testid="vis-or-submit"
            disabled={!canSubmit}
            onClick={() => onCreate(sourceId, title.trim())}
          >
            {tr('Create alternate roadmap')}
          </button>
        </>
      }
    >
      <div data-testid="vis-or-dialog">
        <div className="px-vd-field">
          <label className="px-vd-lbl" htmlFor="vis-or-source">
            {tr('Duplicate from roadmap')}
          </label>
          <Select
            id="vis-or-source"
            className="px-vd-input"
            data-testid="vis-or-source"
            value={sourceId}
            onChange={(e) => {
              const next = roadmaps.find((r) => r.id === e.target.value);
              setSourceId(e.target.value);
              if (next) setTitle(nextAlternateTitle(next.title, roadmaps));
            }}
          >
            {roadmaps.map((r) => (
              <option key={r.id} value={r.id}>
                {r.title}
              </option>
            ))}
          </Select>
        </div>

        <div className="px-vd-field" style={{ marginBottom: 8 }}>
          <label className="px-vd-lbl" htmlFor="vis-or-title">
            {tr('Alternate roadmap name')}
          </label>
          <input
            id="vis-or-title"
            className="px-vd-input"
            data-testid="vis-or-title"
            placeholder="e.g. Self-publish (OR)"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && canSubmit) onCreate(sourceId, title.trim());
            }}
          />
        </div>

        {preview && (
          <p className="px-vd-hint" data-testid="vis-or-preview">
            Copies {plural(preview.counts.projects, 'project')}, {plural(preview.counts.milestones, 'milestone')},{' '}
            {plural(preview.counts.tasks, 'task')}, {plural(preview.counts.edges, 'dependency link')}, and{' '}
            {plural(preview.counts.outcomes, 'outcome')}.
          </p>
        )}
      </div>
    </Modal>
  );
}

/**
 * A vision's ⋯ menu in the list: edit it, move it, delete it. Closes on an
 * outside click, on Escape (focus goes back to the button) and after any choice.
 *
 * Whether it is open is held by the SCREEN, not the row: a just-created vision's
 * row can re-mount when its synced copy replaces the local one, and a menu that
 * kept its own state closed under the user's pointer.
 */
function VisionMenu({
  vision,
  open,
  onOpenChange,
  canUp,
  canDown,
  onEdit,
  onUp,
  onDown,
  onDelete,
}: {
  vision: Node;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  canUp: boolean;
  canDown: boolean;
  onEdit: () => void;
  onUp: () => void;
  onDown: () => void;
  onDelete: () => void;
}) {
  const setOpen = (next: boolean | ((o: boolean) => boolean)) =>
    onOpenChange(typeof next === 'function' ? next(open) : next);
  const ref = useRef<HTMLDivElement | null>(null);
  const btn = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDownOutside = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as HTMLElement)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      btn.current?.focus();
    };
    document.addEventListener('mousedown', onDownOutside);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDownOutside);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const pick = (fn: () => void) => () => {
    setOpen(false);
    fn();
  };

  return (
    <div className="px-menu px-mgr-menu" ref={ref}>
      <button
        ref={btn}
        className="px-btn px-menu-btn"
        data-testid={`vis-menu-${vision.id}`}
        aria-label={`Options for ${vision.title}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <Ic name="dots" />
      </button>
      {open && (
        <div className="px-menu-pop" role="menu" data-testid="vis-menu-pop">
          <button className="px-menu-item" role="menuitem" data-testid="vis-menu-refine" onClick={pick(onEdit)}>
            <Ic name="pen" /> Refine…
          </button>
          <button className="px-menu-item" role="menuitem" data-testid="vis-menu-up" disabled={!canUp} onClick={pick(onUp)}>
            <Ic name="chevd" style={{ transform: 'rotate(180deg)' }} /> Move up
          </button>
          <button
            className="px-menu-item"
            role="menuitem"
            data-testid="vis-menu-down"
            disabled={!canDown}
            onClick={pick(onDown)}
          >
            <Ic name="chevd" /> Move down
          </button>
          {/* the Personal vision is part of the account: there is no deleting it */}
          {!isPersonalVision(vision) && (
            <>
              <div className="px-menu-sep" />
              <button
                className="px-menu-item px-menu-item--danger"
                role="menuitem"
                data-testid="vis-menu-delete"
                onClick={pick(onDelete)}
              >
                <Ic name="trash" /> Delete
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
