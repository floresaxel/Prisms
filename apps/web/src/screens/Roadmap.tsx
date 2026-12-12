/**
 * Roadmap screen (Plan › Roadmap) — one roadmap at a time, in the builder.
 *
 * Across the top, every roadmap as a pill in a row grouped by its VISION (I1: a
 * roadmap's only legal parent), with a quiet "+" at the end of each vision's
 * run that starts a new roadmap under that vision.
 *
 * Under it the builder (components/RoadmapFlow) lays out the selected roadmap:
 * a header card (its vision, its name renamed in place, what it is for, the
 * outcomes it is realized by, and its counts, with a ⋯ menu to Edit…, go to
 * Plan › Vision, or Delete), the builder card (Flow — Structured or Free flow —
 * then Outline, List, Order and Mind map from components/RoadmapViews), and a
 * details column down the right for whatever is selected.
 *
 * The roadmap's projects, and how they depend on each other, come from
 * roadmap-model: dependency edges anywhere inside two projects roll up to
 * "this project waits on that one". Flow edits the roadmap's outcomes, what each
 * project delivers and the project-to-project links; milestones, tasks and the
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
import { useTodayDate } from '../use-today-date';

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const solid = (c: VisionColor) => visionHex(c);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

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
  /** Each roadmap's project count and % done, for the strip. */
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

  async function addRoadmap(visionId: string) {
    const t = rmTitle.trim();
    if (!t || !visionId || busy) return;
    setBusy(true);
    try {
      const id = await commands.createRoadmap({ visionId, title: t, sortOrder: nextSortOrder(tree, visionId) });
      select(id);
      setRmTitle('');
      setCreatingIn(null);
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

  const formVision = creatingIn ?? visions[0]?.id ?? '';
  const roadmapForm = (
    <div className="px-rm-form" data-testid="rm-roadmap-form">
      <input
        className="px-input"
        data-testid="rm-new-roadmap-title"
        placeholder="Roadmap name…"
        autoFocus={creatingIn !== null}
        value={rmTitle}
        onChange={(e) => setRmTitle(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') void addRoadmap(formVision);
          if (e.key === 'Escape' && roadmaps.length > 0) setCreatingIn(null);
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
      {roadmaps.length > 0 && (
        <button className="px-btn" data-testid="rm-cancel-roadmap" onClick={() => setCreatingIn(null)}>
          Cancel
        </button>
      )}
    </div>
  );

  // Nothing to manage yet: send the user to the level that is missing rather
  // than dead-ending them here.
  if (roadmaps.length === 0) {
    if (!hydrated) return <Skeleton testId="roadmap-skeleton" rows={4} />;
    return (
      <section>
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
              {roadmapForm}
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

  const implicitOnly = explicitRoadmaps.length === 0 && roadmaps.length === 1 && isImplicitDefaultRoadmap(roadmaps[0]);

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

  // The picker: every roadmap as a pill, in a row grouped by its vision, with a
  // "+" per vision. Hidden to a minimal bar when only an auto-created hidden
  // default roadmap exists, so roadmaps stay optional without extra chrome.
  const picker = implicitOnly ? (
    <>
      <nav className="px-rm-strip px-rm-strip--quiet" data-testid="rm-list" aria-label="Roadmaps">
        {visions[0] && (
          <button
            type="button"
            className="px-btn px-btn--sm"
            data-testid={`rm-add-${visions[0].id}`}
            onClick={() => {
              setRmTitle('');
              setCreatingIn(creatingIn === visions[0]!.id ? null : visions[0]!.id);
            }}
          >
            <Ic name="plus" /> New roadmap
          </button>
        )}
      </nav>
      {creatingIn !== null && roadmapForm}
    </>
  ) : (
    <>
      <nav className="px-rm-strip" data-testid="rm-list" aria-label="Roadmaps">
        {groups.map((g) => {
          const color = visionColorOf(g.vision);
          const horizon = formatHorizon(readVisionHorizon(g.vision?.attributes));
          return (
            <div key={g.vision?.id ?? 'none'} className="px-rm-group" style={{ ['--px-rm-pc' as string]: solid(color) }}>
              <span className="px-rm-group-head" title={g.vision?.description || undefined}>
                <VisionMark hex={solid(color)} />
                {g.vision ? g.vision.title : 'No vision'}
                {horizon && <span className="px-rm-group-h"> · {horizon}</span>}
              </span>
              {g.items.map((r) => {
                const { projects, pct } = totals.get(r.id) ?? { projects: 0, pct: 0 };
                const label = isImplicitDefaultRoadmap(r) ? IMPLICIT_DEFAULT_ROADMAP_TITLE : r.title;
                return (
                  <button
                    key={r.id}
                    className={`px-rm-pick${r.id === activeId ? ' px-rm-pick--on' : ''}${isImplicitDefaultRoadmap(r) ? ' px-rm-pick--implicit' : ''}`}
                    data-testid={`rm-item-${r.id}`}
                    data-color={color}
                    aria-current={r.id === activeId}
                    title={`${plural(projects, 'project')} · ${pct}% done`}
                    onClick={() => select(r.id)}
                  >
                    <b>{label}</b>
                    <span>{pct}%</span>
                  </button>
                );
              })}
              {g.vision && (
                <button
                  className="px-rm-add"
                  data-testid={`rm-add-${g.vision.id}`}
                  aria-label={`New roadmap in ${g.vision.title}`}
                  title={`New roadmap in ${g.vision.title}`}
                  onClick={() => {
                    setRmTitle('');
                    setCreatingIn(creatingIn === g.vision!.id ? null : g.vision!.id);
                  }}
                >
                  <Ic name="plus" />
                </button>
              )}
            </div>
          );
        })}
        <span className="px-rm-count" data-testid="rm-count">
          {plural(explicitRoadmaps.length, 'roadmap')} across {plural(visions.length, 'vision')}
        </span>
      </nav>
      {creatingIn !== null && roadmapForm}
    </>
  );

  return (
    <section className="px-rm-screen">
      {/* the screen's name goes in the top bar, as on every other tab */}
      <PageHead>
        <h1>Roadmaps</h1>
      </PageHead>
      {/* keyed by id: the draft fields re-arm from the node whenever the
          selection changes, instead of carrying the last roadmap's text over. */}
      {active ? (
        <RoadmapDetail key={active.id} roadmap={active} tree={tree} visions={visions} commands={commands} onNavigate={onNavigate} top={picker} />
      ) : (
        picker
      )}
    </section>
  );
}

/**
 * The selected roadmap, laid out by the builder (components/RoadmapFlow): this
 * wires its writes to the commands and hands it the pieces the screen owns —
 * the picker, the renamable title, the ⋯ menu and the read-only views.
 */
function RoadmapDetail({
  roadmap,
  tree,
  visions,
  commands,
  onNavigate,
  top,
}: {
  roadmap: Node;
  tree: TreeIndex;
  visions: readonly Node[];
  commands: ReturnType<typeof useCommands>;
  onNavigate: (href: string) => void;
  top: ReactNode;
}) {
  const edges = useDependencyEdges();
  const todayDate = useTodayDate();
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
  // A rename from the Edit dialog (or another device) lands here too, unless
  // the user is mid-rename in the field.
  const typing = useRef(false);
  useEffect(() => {
    if (!typing.current) setTitle(roadmap.title);
  }, [roadmap.title]);

  const [editing, setEditing] = useState(false);

  function commitTitle() {
    typing.current = false;
    const t = title.trim();
    if (t === '' || t === roadmap.title) {
      setTitle(roadmap.title); // an empty name is not a rename — put the old one back
      return;
    }
    void commands.rename(roadmap.id, t);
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

  return (
    <div className="px-rm-detail" data-testid="rm-detail" data-roadmap={roadmap.id}>
      <RoadmapFlow
        model={model}
        roadmap={roadmap}
        vision={vision}
        layouts={layouts}
        actions={flowActions}
        onNavigate={onNavigate}
        top={top}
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
            <input
              className="px-rb-title"
              data-testid="rm-title"
              aria-label="roadmap name"
              value={title}
              onFocus={() => (typing.current = true)}
              onChange={(e) => setTitle(e.target.value)}
              onBlur={commitTitle}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
                if (e.key === 'Escape') setTitle(roadmap.title);
              }}
            />
          )
        }
        menuSlot={<RoadmapMenu roadmap={roadmap} implicit={implicit} onEdit={() => setEditing(true)} onVisions={() => onNavigate('/vision')} onDelete={remove} />}
        renderView={(view, ctx) => <RoadmapViews model={model} color={solid(color)} todayDate={todayDate} onNavigate={onNavigate} embedded={{ view, ...ctx }} />}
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

/** The roadmap's ⋯ menu: edit it, go to its visions, delete it. */
function RoadmapMenu({
  roadmap,
  implicit,
  onEdit,
  onVisions,
  onDelete,
}: {
  roadmap: Node;
  implicit: boolean;
  onEdit: () => void;
  onVisions: () => void;
  onDelete: () => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  const btn = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as HTMLElement)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      btn.current?.focus();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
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
        data-testid="rm-menu"
        aria-label={`Options for ${roadmap.title}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <Ic name="dots" />
      </button>
      {open && (
        <div className="px-menu-pop" role="menu">
          <button className="px-menu-item" role="menuitem" data-testid="rm-menu-edit" onClick={pick(onEdit)}>
            <Ic name="pen" /> {implicit ? 'Name as roadmap…' : 'Edit…'}
          </button>
          <button className="px-menu-item" role="menuitem" data-testid="rm-manage-vision" onClick={pick(onVisions)}>
            <Ic name="eye" /> Manage visions
          </button>
          <div className="px-menu-sep" />
          <button className="px-menu-item px-menu-item--danger" role="menuitem" data-testid="rm-delete" onClick={pick(onDelete)}>
            <Ic name="trash" /> Delete
          </button>
        </div>
      )}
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
