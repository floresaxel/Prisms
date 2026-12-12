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
  childrenOf,
  descendantsOf,
  IMPLICIT_DEFAULT_ROADMAP_TITLE,
  initialSortOrder,
  isImplicitDefaultRoadmap,
  sortOrderBetween,
  withoutImplicitDefault,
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
  useFlowchart,
  useIsHydrated,
  useNodeTree,
  useProjectLoggedMinutes,
  visionColorOf,
  visionHex,
  type CommandContext,
  type VisionColor,
} from '@prisms/ui';
import { PageHead } from '../components/PageHead';

import { RoadmapFlow, type FlowActions, type SavedSpot } from '../components/RoadmapFlow';
import { RoadmapViews } from '../components/RoadmapViews';
import { ensureDirectRoadmap } from '../components/useNewProject';
import { VisionMark } from '../components/VisionMark';
import { usePersistedText } from '../drafts';
import { buildRoadmapModel } from '../roadmap-model';
import { useStepsByTask } from '../task-steps';

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const solid = (c: VisionColor) => visionHex(c);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
/** What a roadmap is called on the canvas: a vision's direct projects have no name of their own. */
const nameOf = (r: Node) => (isImplicitDefaultRoadmap(r) ? IMPLICIT_DEFAULT_ROADMAP_TITLE : r.title);

/** Next sibling key for a fractional-index insert at the end of `parentId`. */
function nextSortOrder(tree: TreeIndex, parentId: string | null): string {
  const last = childrenOf(tree, parentId).at(-1)?.sort_order ?? null;
  return last === null ? initialSortOrder() : sortOrderBetween(last, null);
}

export function Roadmap({ ctx, onNavigate }: { ctx: CommandContext; onNavigate: (href: string) => void }) {
  const tree = useNodeTree();
  const edges = useDependencyEdges();
  const steps = useStepsByTask();
  const commands = useCommands(ctx);
  const hydrated = useIsHydrated();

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
  const explicitRoadmaps = useMemo(
    () => roadmaps.filter((r) => !isImplicitDefaultRoadmap(r)),
    [roadmaps],
  );
  /** Each roadmap's project count and % done, for the switcher. */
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
  /** The vision a new roadmap is being made under; null = the form is closed. */
  const [creatingIn, setCreatingIn] = useState<string | null>(null);
  const [rmTitle, setRmTitle] = usePersistedText('roadmap.new-title');

  async function addRoadmap(visionId: string): Promise<boolean> {
    const t = rmTitle.trim();
    if (!t || !visionId || busy) return false;
    setBusy(true);
    try {
      const id = await commands.createRoadmap({ visionId, title: t, sortOrder: nextSortOrder(tree, visionId) });
      select(id);
      setRmTitle('');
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
          <h1>Roadmaps</h1>
        </PageHead>
        <div className="px-rm-empty" data-testid="roadmap-empty">
          <p>
            {visions.length === 0
              ? 'A roadmap belongs to a vision, and there is no vision yet. Start one in Plan › Vision — every roadmap under it carries its colour.'
              : 'No roadmaps yet. Create a named roadmap, or start adding projects directly under a vision — roadmaps are optional.'}
          </p>
          {visions.length === 0 ? (
            <button className="px-btn px-btn--primary" data-testid="rm-go-vision" onClick={() => onNavigate('/vision')}>
              <Ic name="eye" /> Go to Vision
            </button>
          ) : (
            <>
              <div className="px-rm-form" data-testid="rm-roadmap-form">
                <input
                  className="px-input"
                  data-testid="rm-new-roadmap-title"
                  placeholder="Roadmap name…"
                  value={rmTitle}
                  onChange={(e) => setRmTitle(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void addRoadmap(formVision);
                  }}
                />
                <label className="px-scope">
                  <VisionMark hex={solid(visionColorOf(tree.byId.get(formVision)))} />
                  <select data-testid="rm-roadmap-vision" value={formVision} onChange={(e) => setCreatingIn(e.target.value)}>
                    {visions.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.title}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  className="px-btn px-btn--primary"
                  data-testid="rm-create-roadmap"
                  disabled={busy || rmTitle.trim() === ''}
                  onClick={() => void addRoadmap(formVision)}
                >
                  Create roadmap
                </button>
              </div>
              <div className="px-rm-empty-alt">
                <button
                  type="button"
                  className="px-btn"
                  data-testid="rm-start-direct"
                  disabled={busy || !formVision}
                  onClick={() => void startDirect(formVision)}
                >
                  <Ic name="plus" /> Add projects without a roadmap
                </button>
              </div>
            </>
          )}
        </div>
      </section>
    );
  }

  /** Every vision (an empty one still gets its "+"); orphaned roadmaps last. */
  const groups = [
    ...visions.map((v) => ({
      vision: v as Node | undefined,
      items: roadmaps.filter(
        (r) =>
          r.parent_id === v.id &&
          (!isImplicitDefaultRoadmap(r) || r.id === activeId || (totals.get(r.id)?.projects ?? 0) > 0),
      ),
    })),
    { vision: undefined, items: roadmaps.filter((r) => !r.parent_id || !tree.byId.get(r.parent_id)) },
  ].filter((g) => g.vision || g.items.length > 0);

  // The switcher: every roadmap in a list grouped by its vision, each with a meter,
  // and a "+" per vision that names a new one in place.
  const switcher = (close: () => void) => (
    <div className="px-cv-rs" role="dialog" aria-label="Roadmaps" data-testid="rm-list">
      {groups.map((g) => {
        const color = visionColorOf(g.vision);
        const horizon = formatHorizon(readVisionHorizon(g.vision?.attributes));
        const vid = g.vision?.id;
        return (
          <div key={vid ?? 'none'} className="px-cv-rs-grp" style={{ ['--px-rm-pc' as string]: solid(color) }}>
            <div className="px-cv-rs-gh" title={g.vision?.description || undefined}>
              <VisionMark hex={solid(color)} />
              <span>{g.vision ? g.vision.title : 'No vision'}</span>
              {horizon && <small>· {horizon}</small>}
              {g.vision && (
                <button
                  type="button"
                  className="px-cv-ib"
                  data-testid={`rm-add-${vid}`}
                  aria-label={`New roadmap in ${g.vision.title}`}
                  title={`New roadmap in ${g.vision.title}`}
                  aria-expanded={creatingIn === vid}
                  onClick={() => {
                    setRmTitle('');
                    setCreatingIn(creatingIn === vid ? null : vid!);
                  }}
                >
                  <Ic name="plus" />
                </button>
              )}
            </div>
            {g.items.map((r) => {
              const { projects, pct } = totals.get(r.id) ?? { projects: 0, pct: 0 };
              const on = r.id === activeId;
              return (
                <button
                  key={r.id}
                  type="button"
                  className={`px-cv-rs-row${on ? ' px-cv-rs-row--on' : ''}${isImplicitDefaultRoadmap(r) ? ' px-cv-rs-row--implicit' : ''}`}
                  data-testid={`rm-item-${r.id}`}
                  data-color={color}
                  aria-current={on}
                  title={`${plural(projects, 'project')} · ${pct}% done`}
                  onClick={() => {
                    select(r.id);
                    close();
                  }}
                >
                  <b>{nameOf(r)}</b>
                  <span className="px-cv-rs-meter">
                    <i style={{ width: `${pct}%` }} />
                  </span>
                  <small>{pct}%</small>
                  <span className="px-cv-rs-ck">{on && <Ic name="check" />}</span>
                </button>
              );
            })}
            {g.vision && g.items.length === 0 && <div className="px-cv-rs-none">No roadmaps yet</div>}
            {g.vision && creatingIn === vid && (
              <div className="px-cv-rs-new" data-testid="rm-roadmap-form">
                <input
                  className="px-input"
                  data-testid="rm-new-roadmap-title"
                  placeholder="Roadmap name…"
                  aria-label="New roadmap name"
                  autoFocus
                  value={rmTitle}
                  onChange={(e) => setRmTitle(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void addRoadmap(vid!).then((ok) => ok && close());
                    if (e.key === 'Escape') {
                      e.stopPropagation();
                      setCreatingIn(null);
                    }
                  }}
                />
                <button
                  type="button"
                  className="px-cv-btn px-cv-btn--ink px-cv-btn--sm"
                  data-testid="rm-create-roadmap"
                  disabled={busy || rmTitle.trim() === ''}
                  onClick={() => void addRoadmap(vid!).then((ok) => ok && close())}
                >
                  Create
                </button>
              </div>
            )}
          </div>
        );
      })}
      <div className="px-cv-rs-foot">
        <span className="px-cv-rs-count" data-testid="rm-count">
          {plural(explicitRoadmaps.length, 'roadmap')} across {plural(visions.length, 'vision')}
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
          <Ic name="eye" /> Manage visions
        </button>
      </div>
    </div>
  );

  return (
    <section className="px-rm-screen">
      {/* the screen's name goes in the top bar, as on every other tab */}
      <PageHead>
        <h1>Roadmaps</h1>
      </PageHead>
      {/* keyed by id: the draft fields re-arm from the node whenever the
          selection changes, instead of carrying the last roadmap's text over. */}
      {active && <RoadmapDetail key={active.id} roadmap={active} tree={tree} visions={visions} commands={commands} onNavigate={onNavigate} switcher={switcher} />}
    </section>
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
}: {
  roadmap: Node;
  tree: TreeIndex;
  visions: readonly Node[];
  commands: ReturnType<typeof useCommands>;
  onNavigate: (href: string) => void;
  switcher: (close: () => void) => ReactNode;
}) {
  const edges = useDependencyEdges();
  const vision = roadmap.parent_id ? tree.byId.get(roadmap.parent_id) : undefined;
  const color = visionColorOf(vision);
  const steps = useStepsByTask();
  const model = useMemo(() => buildRoadmapModel(tree, edges, roadmap.id, steps), [tree, edges, roadmap.id, steps]);
  const logged = useProjectLoggedMinutes();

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

  /** Write only what the Edit dialog changed, one command per field. */
  function save(values: { title: string; description: string; visionId: string }) {
    if (values.title !== roadmap.title) void commands.rename(roadmap.id, values.title);
    if (implicit) void commands.setNodeAttributes(roadmap.id, withoutImplicitDefault(roadmap.attributes));
    if (values.description !== roadmap.description) void commands.setDescription(roadmap.id, values.description);
    // Re-parent onto another vision: the whole subtree re-tints with it.
    if (values.visionId && values.visionId !== roadmap.parent_id) {
      void commands.moveNode(roadmap.id, values.visionId, nextSortOrder(tree, values.visionId));
    }
    setEditing(false);
  }

  if (!model) return null;

  const menuItem = (o: { id: string; icon: 'pen' | 'panel' | 'eye' | 'trash'; label: string; danger?: boolean; onClick: () => void }, close: () => void) => (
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
        name={nameOf(roadmap)}
        horizon={formatHorizon(readVisionHorizon(vision?.attributes)) || undefined}
        switcher={switcher}
        menu={({ close, details }) => (
          <>
            {menuItem({ id: 'rm-menu-edit', icon: 'pen', label: implicit ? 'Name as roadmap…' : 'Edit…', onClick: () => setEditing(true) }, close)}
            {menuItem({ id: 'rm-menu-details', icon: 'panel', label: 'Roadmap details', onClick: details }, close)}
            {menuItem({ id: 'rm-manage-vision', icon: 'eye', label: 'Manage visions', onClick: () => onNavigate('/vision') }, close)}
            <div className="px-cv-msep" />
            {menuItem({ id: 'rm-delete', icon: 'trash', label: 'Delete roadmap', danger: true, onClick: remove }, close)}
          </>
        )}
        visionColor={{ name: color, hex: solid(color) }}
        logged={logged}
        titleSlot={
          implicit ? (
            <div className="px-rb-title-direct" data-testid="rm-direct-title">
              <span className="px-rb-title-static">{vision ? `${vision.title} projects` : IMPLICIT_DEFAULT_ROADMAP_TITLE}</span>
              <button type="button" className="px-btn px-btn--sm" data-testid="rm-promote-roadmap" onClick={() => setEditing(true)}>
                Name as roadmap
              </button>
            </div>
          ) : (
            <>
              <input
                className="px-cv-rmtitle"
                data-testid="rm-title"
                aria-label="roadmap name"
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
                aria-label="What this roadmap is for"
                rows={2}
                placeholder="What does this roadmap deliver, and when is it done?"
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
              <Ic name="pen" /> {implicit ? 'Name as roadmap…' : 'Edit…'}
            </button>
            <span style={{ flex: '1 1 auto' }} />
            <button type="button" className="px-btn px-btn--sm px-btn--danger" data-testid="rm-details-delete" onClick={remove}>
              <Ic name="trash" /> Delete roadmap
            </button>
          </>
        }
        renderView={(view, ctx) => <RoadmapViews model={model} color={solid(color)} onNavigate={onNavigate} embedded={{ view, ...ctx }} />}
      />

      <RoadmapDialog
        open={editing}
        roadmap={roadmap}
        implicit={implicit}
        visions={visions}
        onClose={() => setEditing(false)}
        onSave={save}
      />
    </div>
  );
}

/** Edit a roadmap: its name, what it is for, and which vision owns it. */
function RoadmapDialog({
  open,
  roadmap,
  implicit,
  visions,
  onClose,
  onSave,
}: {
  open: boolean;
  roadmap: Node;
  implicit: boolean;
  visions: readonly Node[];
  onClose: () => void;
  onSave: (values: { title: string; description: string; visionId: string }) => void;
}) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [visionId, setVisionId] = useState('');
  // Re-arm on open only: the node takes a new identity on every sync tick.
  const ref = useRef(roadmap);
  ref.current = roadmap;
  const edited = useRef(new Set<'title' | 'description' | 'vision'>());
  useEffect(() => {
    if (!open) return;
    setTitle(implicit ? '' : ref.current.title);
    setDescription(ref.current.description);
    setVisionId(ref.current.parent_id ?? '');
    edited.current = new Set();
  }, [open, implicit]);
  // A field the user has not changed yet follows the stored roadmap while the
  // dialog is open: a just-written edit can read back stale for a moment as its
  // synced copy replaces the local one. A field the user has typed in is theirs.
  useEffect(() => {
    if (!open) return;
    if (!edited.current.has('title')) setTitle(implicit ? '' : roadmap.title);
    if (!edited.current.has('description')) setDescription(roadmap.description);
    if (!edited.current.has('vision')) setVisionId(roadmap.parent_id ?? '');
  }, [open, implicit, roadmap.title, roadmap.description, roadmap.parent_id]);
  const ok = title.trim() !== '';
  const color = visionColorOf(visions.find((v) => v.id === visionId));
  return (
    <Modal
      open={open}
      size="card"
      title={implicit ? 'Name as roadmap' : 'Edit roadmap'}
      subtitle={
        implicit
          ? 'Give these direct projects a named roadmap to organize them alongside other roadmaps.'
          : 'Its name, what it is for, and the vision it belongs to. Moving it re-tints everything under it.'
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
            onClick={() => onSave({ title: title.trim(), description, visionId })}
          >
            {implicit ? 'Create roadmap' : 'Save changes'}
          </button>
        </>
      }
    >
      <div className="px-vd-field">
        <label className="px-vd-lbl" htmlFor="rm-d-title">
          Name
        </label>
        <input id="rm-d-title" className="px-vd-input" data-testid="rm-dialog-title" placeholder={implicit ? 'Roadmap name…' : undefined} value={title} onChange={(e) => { edited.current.add('title'); setTitle(e.target.value); }} />
      </div>
      <div className="px-vd-field">
        <label className="px-vd-lbl" htmlFor="rm-d-desc">
          What this roadmap is for
        </label>
        <textarea
          id="rm-d-desc"
          className="px-vd-input"
          data-testid="rm-dialog-description"
          placeholder="What does this roadmap deliver, and when is it done?"
          value={description}
          onChange={(e) => {
            edited.current.add('description');
            setDescription(e.target.value);
          }}
        />
      </div>
      <div className="px-vd-field" style={{ marginBottom: 0 }}>
        <label className="px-vd-lbl" htmlFor="rm-d-vision">
          Vision
        </label>
        <label className="px-scope">
          <VisionMark hex={solid(color)} />
          <select
            id="rm-d-vision"
            data-testid="rm-dialog-vision"
            value={visionId}
            onChange={(e) => {
              edited.current.add('vision');
              setVisionId(e.target.value);
            }}
          >
            {/* an orphaned roadmap has to show SOMETHING selected until it is re-homed */}
            {!roadmap.parent_id && <option value="">No vision</option>}
            {visions.map((v) => (
              <option key={v.id} value={v.id}>
                {v.title}
              </option>
            ))}
          </select>
        </label>
      </div>
    </Modal>
  );
}
