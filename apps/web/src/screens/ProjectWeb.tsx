/**
 * Projects › Web — radial visual hub for a single project.
 *
 * Structure:
 * - Center hub: Selected project (Threshold pentagon, completion %, quick + Outcome).
 * - Inner ring: Outcomes stored in `project.attributes.outcomes` (add, rename, edit, delete).
 * - Outer sub-rings: Tasks (`task.attributes.outcome_id` links tasks to outcomes, with
 *   unlinked tasks cleanly grouped in an unlinked outer sector so none are lost).
 * - Blocker links: Task-to-task FS dependency edges (`commands.createEdge` / `deleteEdge`).
 *   Adding or removing a blocker automatically recalculates topological sub-rings &
 *   angular dependency clustering, animating nodes + connectors smoothly when motion is
 *   permitted (`prefers-reduced-motion` is respected).
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';

import {
  asEpochMillis,
  buildEdgeIndex,
  childrenOf,
  sortOrderBetween,
  validateEdge,
  type EdgeIndex,
  type Node,
  type TreeIndex,
} from '@prisms/core';
import {
  Ic,
  newId,
  Skeleton,
  useCommands,
  useDependencyEdges,
  useFactContext,
  useIsHydrated,
  useNodeTree,
  useRunningTimers,
  type CommandContext,
} from '@prisms/ui';

import { pentagonPath, projectVisionHex } from '../components/ProjectDot';
import { RunMark } from '../components/RunMark';
import { useOptionalTaskDetail } from '../components/TaskDetail';
import { formatMinutes } from '../format';
import { markCompleted, markReopened } from '../row-exit';
import {
  arrowTrianglePoints,
  buildProjectWebModel,
  curvedBlockerPath,
  curvedRadialPath,
  layoutProjectWeb,
  readOutcomes,
  WEB_CENTER_SIZE,
  WEB_OUTCOME_SIZE,
  WEB_TASK_SIZE,
  withOutcomes,
  withTaskOutcome,
  type FlowOutcome,
  type Point,
  type WebLayout,
  type WebModel,
} from '../project-web';
import { tr } from '../terms';
import { Select } from '../components/Select';

export interface ProjectWebProps {
  ctx: CommandContext;
  projectId: string | null;
  onSelectProject?: (id: string) => void;
  onOpenTask?: (taskId: string) => void;
}

type Selection =
  | { readonly kind: 'project' }
  | { readonly kind: 'outcome'; readonly outcomeId: string }
  | { readonly kind: 'edge'; readonly edgeId: string };

type DragLinkInit =
  | { readonly kind: 'outcome-to-task'; readonly outcomeId: string }
  | { readonly kind: 'task-to-outcome'; readonly taskId: string }
  | { readonly kind: 'task-blocker'; readonly predecessorId: string };

type DragLink =
  | {
      readonly kind: 'outcome-to-task';
      readonly outcomeId: string;
      readonly start: Point;
      readonly cursor: Point;
      readonly moved: boolean;
      readonly hoverTaskId: string | null;
    }
  | {
      readonly kind: 'task-to-outcome';
      readonly taskId: string;
      readonly start: Point;
      readonly cursor: Point;
      readonly moved: boolean;
      readonly hoverOutcomeId: string | null;
    }
  | {
      readonly kind: 'task-blocker';
      readonly predecessorId: string;
      readonly start: Point;
      readonly cursor: Point;
      readonly moved: boolean;
      readonly hoverTaskId: string | null;
    };

const ANIM_MS = 320;
const DRAG_THRESHOLD_PX = 6;
const MIN_ZOOM = 0.5;
const MAX_ZOOM = 1.65;
const ZOOM_STEP = 0.15;

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function easeOutCubic(t: number): number {
  const inv = 1 - Math.max(0, Math.min(1, t));
  return 1 - inv * inv * inv;
}

interface AnimatedCoords {
  readonly hub: Point;
  readonly outcomes: ReadonlyMap<string, Point>;
  readonly tasks: ReadonlyMap<string, Point>;
}

function toStaticCoords(layout: WebLayout): AnimatedCoords {
  const outcomes = new Map<string, Point>();
  for (const [id, p] of layout.outcomes) outcomes.set(id, { x: p.x, y: p.y });
  const tasks = new Map<string, Point>();
  for (const [id, p] of layout.tasks) tasks.set(id, { x: p.x, y: p.y });
  return { hub: { x: layout.cx, y: layout.cy }, outcomes, tasks };
}

function sameCoords(a: AnimatedCoords | null, b: AnimatedCoords): boolean {
  if (!a) return false;
  if (a.hub.x !== b.hub.x || a.hub.y !== b.hub.y) return false;
  if (a.outcomes.size !== b.outcomes.size || a.tasks.size !== b.tasks.size) return false;
  for (const [id, pt] of b.outcomes) {
    const prev = a.outcomes.get(id);
    if (!prev || prev.x !== pt.x || prev.y !== pt.y) return false;
  }
  for (const [id, pt] of b.tasks) {
    const prev = a.tasks.get(id);
    if (!prev || prev.x !== pt.x || prev.y !== pt.y) return false;
  }
  return true;
}

/**
 * Smoothly tween hub, outcome, and task coordinates on topological reorganization
 * within the same project, or snap immediately under `prefers-reduced-motion` / no RAF.
 */
function useAnimatedWebCoords(projectId: string | null, layout: WebLayout | null): AnimatedCoords | null {
  const [coords, setCoords] = useState<AnimatedCoords | null>(() =>
    layout ? toStaticCoords(layout) : null,
  );
  const currentRef = useRef<AnimatedCoords | null>(coords);
  const targetRef = useRef<AnimatedCoords | null>(coords);
  const prevProjectRef = useRef<string | null>(projectId);

  useEffect(() => {
    if (!layout) {
      currentRef.current = null;
      targetRef.current = null;
      setCoords(null);
      return;
    }

    const target = toStaticCoords(layout);
    const sameProject = prevProjectRef.current === projectId;
    prevProjectRef.current = projectId;

    // Skip redundant animations / state updates if geometry did not actually move.
    if (sameProject && sameCoords(targetRef.current, target)) {
      return;
    }
    targetRef.current = target;

    const canAnimate =
      sameProject &&
      currentRef.current !== null &&
      !prefersReducedMotion() &&
      typeof window !== 'undefined' &&
      typeof window.requestAnimationFrame === 'function';

    if (!canAnimate) {
      currentRef.current = target;
      setCoords(target);
      return;
    }

    const from = currentRef.current!;
    const startTime = typeof performance !== 'undefined' ? performance.now() : Date.now();
    let rafId = 0;

    const step = (now: number) => {
      const t = Math.min(1, (now - startTime) / ANIM_MS);
      const k = easeOutCubic(t);
      const lerpPt = (a: Point | undefined, b: Point): Point =>
        a ? { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k } : b;

      const nextOutcomes = new Map<string, Point>();
      for (const [id, pt] of target.outcomes) {
        nextOutcomes.set(id, lerpPt(from.outcomes.get(id), pt));
      }
      const nextTasks = new Map<string, Point>();
      for (const [id, pt] of target.tasks) {
        nextTasks.set(id, lerpPt(from.tasks.get(id), pt));
      }

      const frame: AnimatedCoords = {
        hub: lerpPt(from.hub, target.hub),
        outcomes: nextOutcomes,
        tasks: nextTasks,
      };
      currentRef.current = frame;
      setCoords(frame);

      if (t < 1) {
        rafId = window.requestAnimationFrame(step);
      } else {
        currentRef.current = target;
        setCoords(target);
      }
    };

    rafId = window.requestAnimationFrame(step);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [projectId, layout]);

  return coords;
}

function nextChildSortOrder(
  tree: TreeIndex,
  parentId: string,
  cache: Map<string, string>,
): string {
  const children = childrenOf(tree, parentId);
  let last = children.length > 0 ? children[children.length - 1]!.sort_order : null;
  const cached = cache.get(parentId);
  if (cached && (!last || cached > last)) last = cached;
  const next = sortOrderBetween(last, null);
  cache.set(parentId, next);
  return next;
}

function findPointInBox(
  wx: number,
  wy: number,
  boxCenter: Point,
  w: number,
  h: number,
): boolean {
  return Math.abs(wx - boxCenter.x) <= w / 2 + 12 && Math.abs(wy - boxCenter.y) <= h / 2 + 12;
}

function statusLabel(status: string): string {
  if (status === 'done') return 'Done';
  if (status === 'blocked') return 'Blocked';
  if (status === 'ongoing') return 'In progress';
  if (status === 'scheduled') return 'Scheduled';
  if (status === 'prioritized') return 'Prioritized';
  return 'Ready';
}

export function ProjectWeb({
  ctx,
  projectId,
  onSelectProject,
  onOpenTask,
}: ProjectWebProps) {
  const hydrated = useIsHydrated();
  const tree = useNodeTree();
  const dependencyEdges = useDependencyEdges();
  const edgeIndex = useMemo(() => buildEdgeIndex(dependencyEdges), [dependencyEdges]);
  const factContext = useFactContext();
  const nowInstant = useMemo(() => asEpochMillis(Date.now()), []);
  const { timers: runningTimers } = useRunningTimers(nowInstant);
  const commands = useCommands(ctx);
  const detail = useOptionalTaskDetail();

  const runningTaskIds = useMemo(
    () => new Set(runningTimers.map((t) => t.entry.task_id)),
    [runningTimers],
  );

  const projects = useMemo(
    () =>
      [...tree.byId.values()]
        .filter((p) => p.node_type === 'project')
        .sort((a, b) => a.title.localeCompare(b.title)),
    [tree],
  );

  const selectedProject = useMemo(
    () => (projectId ? projects.find((p) => p.id === projectId) : null) ?? projects[0] ?? null,
    [projectId, projects],
  );

  const [showDone, setShowDone] = useState(true);
  const [selection, setSelection] = useState<Selection>({ kind: 'project' });
  const [linkingOutcomeId, setLinkingOutcomeId] = useState<string | null>(null);
  const [blockerSourceId, setBlockerSourceId] = useState<string | null>(null);
  const [editingOutcomeId, setEditingOutcomeId] = useState<string | null>(null);
  const [editingOutcomeText, setEditingOutcomeText] = useState('');
  const [composerOpen, setComposerOpen] = useState(false);
  const [newOutcomeName, setNewOutcomeName] = useState('');
  const [newTaskTitle, setNewTaskTitle] = useState('');
  const [newTaskOutcomeId, setNewTaskOutcomeId] = useState<string>('');
  const [confirmDeleteOutcomeId, setConfirmDeleteOutcomeId] = useState<string | null>(null);
  const [blockerPredId, setBlockerPredId] = useState<string>('');
  const [blockerSuccId, setBlockerSuccId] = useState<string>('');
  const [inspTaskTitle, setInspTaskTitle] = useState('');
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [dragLink, setDragLink] = useState<DragLink | null>(null);

  const worldRef = useRef<HTMLDivElement | null>(null);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const newOutcomeInputRef = useRef<HTMLInputElement | null>(null);
  const sortCacheRef = useRef<Map<string, string>>(new Map());
  // Tracks the latest written attributes snapshot paired with the store object
  // reference it originated from so consecutive rapid mutations never clobber keys.
  const writtenAttrsRef = useRef<
    Map<string, { readonly baseRef: Readonly<Record<string, unknown>>; readonly attrs: Record<string, unknown> }>
  >(new Map());

  const model: WebModel | null = useMemo(() => {
    if (!selectedProject) return null;
    return buildProjectWebModel(tree, edgeIndex, factContext, selectedProject.id, undefined, {
      includeCompleted: showDone,
    });
  }, [tree, edgeIndex, factContext, selectedProject, showDone]);

  const layout = useMemo(() => (model ? layoutProjectWeb(model) : null), [model]);
  const anim = useAnimatedWebCoords(selectedProject?.id ?? null, layout);

  // Reset contextual selections cleanly when switching projects or when selected entities vanish.
  useEffect(() => {
    setSelection({ kind: 'project' });
    setLinkingOutcomeId(null);
    setBlockerSourceId(null);
    setEditingOutcomeId(null);
    setConfirmDeleteOutcomeId(null);
    setErrorBanner(null);
    setNewTaskOutcomeId('');
  }, [selectedProject?.id]);

  useEffect(() => {
    if (!model) return;
    if (selection.kind === 'outcome' && !model.outcomes.some((o) => o.id === selection.outcomeId)) {
      setSelection({ kind: 'project' });
      setConfirmDeleteOutcomeId(null);
    }
    if (selection.kind === 'edge' && !model.edges.some((e) => e.id === selection.edgeId)) {
      setSelection({ kind: 'project' });
    }
    if (linkingOutcomeId && !model.outcomes.some((o) => o.id === linkingOutcomeId)) {
      setLinkingOutcomeId(null);
    }
    if (blockerSourceId && !model.byId.has(blockerSourceId)) {
      setBlockerSourceId(null);
    }
  }, [model, selection, linkingOutcomeId, blockerSourceId]);

  const attrsOf = useCallback((node: Node): Record<string, unknown> => {
    const cached = writtenAttrsRef.current.get(node.id);
    if (cached && cached.baseRef === node.attributes) {
      return { ...cached.attrs };
    }
    writtenAttrsRef.current.delete(node.id);
    return { ...(node.attributes ?? {}) };
  }, []);

  const writeAttrs = useCallback(
    async (node: Node, nextAttrs: Record<string, unknown>) => {
      writtenAttrsRef.current.set(node.id, { baseRef: node.attributes, attrs: nextAttrs });
      await commands.setNodeAttributes(node.id, nextAttrs);
    },
    [commands],
  );

  // --- Mutations: Outcomes, Task-Outcome links, Blockers, Tasks -------------

  const handleCreateOutcome = useCallback(
    async (nameRaw: string) => {
      if (!selectedProject) return;
      const name = nameRaw.trim().slice(0, 80);
      if (!name) return;
      const id = newId();
      const base = attrsOf(selectedProject);
      const current = readOutcomes(base);
      const created: FlowOutcome = { id, name, statement: '', measure: '' };
      await writeAttrs(selectedProject, withOutcomes(base, [...current, created]));
      setNewOutcomeName('');
      setComposerOpen(false);
      setSelection({ kind: 'outcome', outcomeId: id });
      setNewTaskOutcomeId(id);
      setConfirmDeleteOutcomeId(null);
    },
    [selectedProject, attrsOf, writeAttrs],
  );

  const handlePatchOutcome = useCallback(
    async (outcomeId: string, patch: Partial<Pick<FlowOutcome, 'name' | 'statement' | 'measure'>>) => {
      if (!selectedProject) return;
      const base = attrsOf(selectedProject);
      const current = readOutcomes(base);
      const next = current.map((o) => (o.id === outcomeId ? { ...o, ...patch } : o));
      await writeAttrs(selectedProject, withOutcomes(base, next));
    },
    [selectedProject, attrsOf, writeAttrs],
  );

  const handleDeleteOutcome = useCallback(
    async (outcomeId: string) => {
      if (!selectedProject || !model) return;
      const base = attrsOf(selectedProject);
      const nextOutcomes = readOutcomes(base).filter((o) => o.id !== outcomeId);
      await writeAttrs(selectedProject, withOutcomes(base, nextOutcomes));
      // Clear orphaned outcome_id links from tasks belonging to this outcome.
      const affected = model.tasks.filter((t) => t.outcomeId === outcomeId);
      for (const t of affected) {
        await writeAttrs(t.node, withTaskOutcome(attrsOf(t.node), null));
      }
      if (newTaskOutcomeId === outcomeId) setNewTaskOutcomeId('');
      if (linkingOutcomeId === outcomeId) setLinkingOutcomeId(null);
      setConfirmDeleteOutcomeId(null);
      setSelection({ kind: 'project' });
    },
    [selectedProject, model, attrsOf, writeAttrs, newTaskOutcomeId, linkingOutcomeId],
  );

  const handleSetTaskOutcome = useCallback(
    async (taskNode: Node, outcomeId: string | null) => {
      const current = attrsOf(taskNode);
      const currentId = typeof current['outcome_id'] === 'string' ? current['outcome_id'] : null;
      if ((currentId || null) === (outcomeId || null)) return;
      await writeAttrs(taskNode, withTaskOutcome(current, outcomeId));
    },
    [attrsOf, writeAttrs],
  );

  const handleToggleTaskForOutcome = useCallback(
    async (taskId: string, outcomeId: string) => {
      const task = model?.byId.get(taskId);
      if (!task) return;
      const target = task.outcomeId === outcomeId ? null : outcomeId;
      await handleSetTaskOutcome(task.node, target);
    },
    [model, handleSetTaskOutcome],
  );

  const handleCreateTask = useCallback(
    async (titleRaw: string, outcomeId: string | null) => {
      if (!selectedProject) return;
      const title = titleRaw.trim();
      if (!title) return;
      const sortOrder = nextChildSortOrder(tree, selectedProject.id, sortCacheRef.current);
      await commands.createTask({
        parentId: selectedProject.id,
        title,
        sortOrder,
        ...(outcomeId ? { attributes: { outcome_id: outcomeId } } : {}),
      });
    },
    [selectedProject, tree, commands],
  );

  const handleCreateBlocker = useCallback(
    async (predecessorId: string, successorId: string, activeEdgeIndex: EdgeIndex = edgeIndex) => {
      if (!predecessorId || !successorId) return false;
      const check = validateEdge(tree, activeEdgeIndex, {
        predecessor_id: predecessorId,
        successor_id: successorId,
      });
      if (!check.ok) {
        const msg =
          check.error.code === 'E_CYCLE'
            ? 'Adding this blocker would create a dependency cycle.'
            : check.error.code === 'E_DUPLICATE'
              ? 'This blocker link already exists.'
              : check.error.message;
        setErrorBanner(msg);
        return false;
      }
      setErrorBanner(null);
      await commands.createEdge({
        predecessorId,
        successorId,
        edgeType: 'FS',
      });
      return true;
    },
    [tree, edgeIndex, commands],
  );

  const handleDeleteBlocker = useCallback(
    async (edgeId: string) => {
      setErrorBanner(null);
      await commands.deleteEdge(edgeId);
      if (selection.kind === 'edge' && selection.edgeId === edgeId) {
        setSelection({ kind: 'project' });
      }
    },
    [commands, selection],
  );

  const openTaskDetail = useCallback(
    (taskId: string) => {
      if (onOpenTask) onOpenTask(taskId);
      else detail?.open(taskId);
    },
    [onOpenTask, detail],
  );

  // --- World-Coordinate Pointer Drag Handling (Outcome↔Task, Task→Task Blocker) ---

  const toWorldPoint = useCallback(
    (clientX: number, clientY: number): Point => {
      const el = worldRef.current;
      if (!el) return { x: clientX, y: clientY };
      const rect = el.getBoundingClientRect();
      return {
        x: (clientX - rect.left) / zoom,
        y: (clientY - rect.top) / zoom,
      };
    },
    [zoom],
  );

  useEffect(() => {
    if (!dragLink || !anim || !model) return;

    const handleMove = (e: PointerEvent) => {
      const pt = toWorldPoint(e.clientX, e.clientY);
      const moved =
        dragLink.moved || Math.hypot(pt.x - dragLink.start.x, pt.y - dragLink.start.y) >= DRAG_THRESHOLD_PX;

      if (dragLink.kind === 'outcome-to-task' || dragLink.kind === 'task-blocker') {
        let hoverTaskId: string | null = null;
        for (const t of model.tasks) {
          if (dragLink.kind === 'task-blocker' && t.id === dragLink.predecessorId) continue;
          const pos = anim.tasks.get(t.id);
          if (pos && findPointInBox(pt.x, pt.y, pos, WEB_TASK_SIZE.w, WEB_TASK_SIZE.h)) {
            hoverTaskId = t.id;
            break;
          }
        }
        setDragLink({ ...dragLink, cursor: pt, moved, hoverTaskId });
      } else {
        let hoverOutcomeId: string | null = null;
        for (const o of model.outcomes) {
          const pos = anim.outcomes.get(o.id);
          if (pos && findPointInBox(pt.x, pt.y, pos, WEB_OUTCOME_SIZE.w, WEB_OUTCOME_SIZE.h)) {
            hoverOutcomeId = o.id;
            break;
          }
        }
        setDragLink({ ...dragLink, cursor: pt, moved, hoverOutcomeId });
      }
    };

    const handleUp = () => {
      const finished = dragLink;
      setDragLink(null);

      if (finished.kind === 'outcome-to-task') {
        if (finished.moved && finished.hoverTaskId) {
          const t = model.byId.get(finished.hoverTaskId);
          if (t) void handleSetTaskOutcome(t.node, finished.outcomeId);
        } else if (!finished.moved) {
          setBlockerSourceId(null);
          setLinkingOutcomeId((cur) => (cur === finished.outcomeId ? null : finished.outcomeId));
          setSelection({ kind: 'outcome', outcomeId: finished.outcomeId });
        }
      } else if (finished.kind === 'task-to-outcome') {
        if (finished.moved && finished.hoverOutcomeId) {
          const t = model.byId.get(finished.taskId);
          if (t) void handleSetTaskOutcome(t.node, finished.hoverOutcomeId);
        }
      } else if (finished.kind === 'task-blocker') {
        if (finished.moved && finished.hoverTaskId) {
          void handleCreateBlocker(finished.predecessorId, finished.hoverTaskId);
        } else if (!finished.moved) {
          setLinkingOutcomeId(null);
          setBlockerSourceId((cur) =>
            cur === finished.predecessorId ? null : finished.predecessorId,
          );
        }
      }
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
    };
  }, [dragLink, anim, model, toWorldPoint, handleSetTaskOutcome, handleCreateBlocker]);

  const beginDrag = useCallback(
    (e: ReactPointerEvent, next: DragLinkInit) => {
      e.stopPropagation();
      const pt = toWorldPoint(e.clientX, e.clientY);
      if (next.kind === 'outcome-to-task') {
        setDragLink({
          kind: 'outcome-to-task',
          outcomeId: next.outcomeId,
          start: pt,
          cursor: pt,
          moved: false,
          hoverTaskId: null,
        });
      } else if (next.kind === 'task-to-outcome') {
        setDragLink({
          kind: 'task-to-outcome',
          taskId: next.taskId,
          start: pt,
          cursor: pt,
          moved: false,
          hoverOutcomeId: null,
        });
      } else {
        setDragLink({
          kind: 'task-blocker',
          predecessorId: next.predecessorId,
          start: pt,
          cursor: pt,
          moved: false,
          hoverTaskId: null,
        });
      }
    },
    [toWorldPoint],
  );

  // --- Fit View Helper ------------------------------------------------------

  const fitView = useCallback(() => {
    const scroller = scrollerRef.current;
    if (!scroller || !layout || scroller.clientWidth === 0 || scroller.clientHeight === 0) {
      setZoom(1);
      return;
    }
    const fitScale = Math.min(
      1,
      (scroller.clientWidth - 24) / Math.max(1, layout.width),
      (scroller.clientHeight - 24) / Math.max(1, layout.height),
    );
    setZoom(Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Number(fitScale.toFixed(2)))));
  }, [layout]);

  // --- Guards: Unhydrated / No projects -------------------------------------

  if (!hydrated) {
    return (
      <div className="px-web" data-testid="project-web">
        <Skeleton rows={4} />
      </div>
    );
  }

  if (!selectedProject || !model || !layout || !anim) {
    return (
      <div className="px-web-empty" data-testid="project-web-empty">
        <p className="px-muted">{tr('No projects yet. Create a project in Plan or Tasks to explore its Web.')}</p>
      </div>
    );
  }

  const visionHex = projectVisionHex(tree, selectedProject.id);
  const selectedOutcome =
    selection.kind === 'outcome'
      ? model.outcomes.find((o) => o.id === selection.outcomeId) ?? null
      : null;
  const selectedEdge =
    selection.kind === 'edge'
      ? model.edges.find((e) => e.id === selection.edgeId) ?? null
      : null;

  const outcomeById = new Map(model.outcomes.map((o) => [o.id, o]));
  const unlinkedTasks = model.tasks.filter((t) => !t.outcomeId);
  const activeLinkingOutcome = linkingOutcomeId ? outcomeById.get(linkingOutcomeId) ?? null : null;
  const activeBlockerSource = blockerSourceId ? model.byId.get(blockerSourceId) ?? null : null;

  const onToolbarAddOutcome = (e: FormEvent) => {
    e.preventDefault();
    void handleCreateOutcome(newOutcomeName);
  };

  const onToolbarAddTask = (e: FormEvent) => {
    e.preventDefault();
    if (!newTaskTitle.trim()) return;
    void handleCreateTask(newTaskTitle, newTaskOutcomeId || null);
    setNewTaskTitle('');
  };

  const onInspAddTaskToOutcome = (e: FormEvent) => {
    e.preventDefault();
    if (!selectedOutcome || !inspTaskTitle.trim()) return;
    void handleCreateTask(inspTaskTitle, selectedOutcome.id);
    setInspTaskTitle('');
  };

  const onInspAddBlocker = (e: FormEvent) => {
    e.preventDefault();
    if (!blockerPredId || !blockerSuccId) return;
    void handleCreateBlocker(blockerPredId, blockerSuccId).then((ok) => {
      if (ok) {
        setBlockerPredId('');
        setBlockerSuccId('');
      }
    });
  };

  const openOutcomeComposer = () => {
    setComposerOpen(true);
    setTimeout(() => newOutcomeInputRef.current?.focus(), 0);
  };

  return (
    <div className="px-web" data-testid="project-web" data-project-id={selectedProject.id}>
      {/* Top Bar */}
      <div className="px-web-bar">
        <div className="px-web-bar-l">
          {projectId === null && projects.length > 1 ? (
            <div className="px-web-project-pills" data-testid="web-project-pills" aria-label={tr('Choose project web')}>
              <span className="px-web-scope-hint">{tr('All projects — viewing:')}</span>
              {projects.map((p) => {
                const active = p.id === selectedProject.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    className={`px-web-pill${active ? ' active' : ''}`}
                    aria-pressed={active}
                    data-testid={`web-project-pill-${p.id}`}
                    onClick={() => onSelectProject?.(p.id)}
                  >
                    {p.title}
                  </button>
                );
              })}
            </div>
          ) : (
            <span className="px-web-summary" data-testid="web-summary">
              <strong>{selectedProject.title}</strong> · {model.outcomes.length} {tr('outcomes ·')} {model.tasks.length} tasks
            </span>
          )}

          <button
            type="button"
            className={`px-web-pill${showDone ? ' active' : ''}`}
            data-testid="web-toggle-done"
            onClick={() => setShowDone((v) => !v)}
          >
            {showDone ? 'Hide done' : 'Show done'}
          </button>
        </div>

        <div className="px-web-bar-r">
          {composerOpen ? (
            <form className="px-web-inline-form" onSubmit={onToolbarAddOutcome} data-testid="web-outcome-form">
              <input
                ref={newOutcomeInputRef}
                type="text"
                className="px-web-input"
                placeholder={tr('Outcome name…')}
                aria-label={tr('New outcome name')}
                data-testid="web-outcome-input"
                value={newOutcomeName}
                onChange={(e) => setNewOutcomeName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    setComposerOpen(false);
                    setNewOutcomeName('');
                  }
                }}
              />
              <button type="submit" className="px-btn px-btn--primary px-btn--sm" data-testid="web-outcome-submit">
                Add
              </button>
              <button
                type="button"
                className="px-btn px-btn--sm"
                onClick={() => {
                  setComposerOpen(false);
                  setNewOutcomeName('');
                }}
              >
                Cancel
              </button>
            </form>
          ) : (
            <button
              type="button"
              className="px-btn px-btn--sm px-web-add-outcome-btn"
              data-testid="web-add-outcome-btn"
              onClick={openOutcomeComposer}
            >
              <Ic name="plus" size={12} /> {tr('Outcome')}
            </button>
          )}

          <form className="px-web-inline-form" onSubmit={onToolbarAddTask} data-testid="web-new-task-form">
            <input
              type="text"
              className="px-web-input"
              placeholder={tr('New task…')}
              aria-label={tr('New task title')}
              data-testid="web-new-task-input"
              value={newTaskTitle}
              onChange={(e) => setNewTaskTitle(e.target.value)}
            />
            {model.outcomes.length > 0 && (
              <Select
                className="px-web-select"
                aria-label={tr('Assign task to outcome')}
                data-testid="web-new-task-outcome"
                value={newTaskOutcomeId}
                onChange={(e) => setNewTaskOutcomeId(e.target.value)}
              >
                <option value="">Outer ring (unlinked)</option>
                {model.outcomes.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </Select>
            )}
            <button type="submit" className="px-btn px-btn--sm" data-testid="web-new-task-submit">
              {tr('Add task')}
            </button>
          </form>

          <div className="px-web-zoom" aria-label="Zoom controls">
            <button
              type="button"
              className="px-web-zoom-btn"
              aria-label="Zoom out"
              onClick={() => setZoom((z) => Math.max(MIN_ZOOM, Number((z - ZOOM_STEP).toFixed(2))))}
            >
              −
            </button>
            <span className="px-web-zoom-pct">{Math.round(zoom * 100)}%</span>
            <button
              type="button"
              className="px-web-zoom-btn"
              aria-label="Zoom in"
              onClick={() => setZoom((z) => Math.min(MAX_ZOOM, Number((z + ZOOM_STEP).toFixed(2))))}
            >
              +
            </button>
            <button
              type="button"
              className="px-web-zoom-btn"
              data-testid="web-zoom-fit"
              onClick={fitView}
            >
              Fit
            </button>
          </div>
        </div>
      </div>

      {/* Mode / Validation Banners */}
      {(activeLinkingOutcome || activeBlockerSource || errorBanner) && (
        <div className="px-web-banners">
          {activeLinkingOutcome && (
            <div className="px-web-mode-banner" data-testid="web-link-mode-banner">
              <span>
                {tr('Click tasks on the web to link or unlink with')} <strong>{activeLinkingOutcome.name}</strong>.
              </span>
              <button type="button" className="px-btn px-btn--sm" onClick={() => setLinkingOutcomeId(null)}>
                Done
              </button>
            </div>
          )}
          {activeBlockerSource && (
            <div className="px-web-mode-banner" data-testid="web-blocker-mode-banner">
              <span>
                {tr('Select the task that')} <strong>{activeBlockerSource.title}</strong> blocks.
              </span>
              <button type="button" className="px-btn px-btn--sm" onClick={() => setBlockerSourceId(null)}>
                Cancel
              </button>
            </div>
          )}
          {errorBanner && (
            <div className="px-web-error" role="status" data-testid="web-error">
              <span>{errorBanner}</span>
              <button
                type="button"
                className="px-web-error-close"
                aria-label="Dismiss error"
                onClick={() => setErrorBanner(null)}
              >
                ×
              </button>
            </div>
          )}
        </div>
      )}

      {/* Workspace Body: Radial Canvas + Inspector */}
      <div className="px-web-body">
        <div
          ref={scrollerRef}
          className="px-web-stage"
          onClick={(e) => {
            if (e.target === e.currentTarget || e.target === worldRef.current) {
              setSelection({ kind: 'project' });
            }
          }}
        >
          <div
            className="px-web-zoom-box"
            style={{ width: layout.width * zoom, height: layout.height * zoom }}
          >
            <div
              ref={worldRef}
              className="px-web-world"
              data-testid="web-canvas"
              style={{
                width: layout.width,
                height: layout.height,
                transform: `scale(${zoom})`,
                transformOrigin: '0 0',
              }}
            >
              {/* SVG Layer: Concentric Rings, Radial Spokes & Curved Blocker Edges */}
              <svg
                className="px-web-svg"
                width={layout.width}
                height={layout.height}
                viewBox={`0 0 ${layout.width} ${layout.height}`}
                aria-hidden="true"
              >
                {/* Inner Outcomes Guide Ring */}
                <circle
                  cx={anim.hub.x}
                  cy={anim.hub.y}
                  r={layout.innerRadius}
                  className="px-web-ring-inner"
                />
                <text
                  x={anim.hub.x}
                  y={anim.hub.y - layout.innerRadius - 8}
                  textAnchor="middle"
                  className="px-web-ring-label"
                >
                  {tr('OUTCOMES RING')}
                </text>

                {/* Outer Task Sub-rings (Topological Layers) */}
                {layout.ringRadii.map((radius, idx) => (
                  <g key={`ring-${idx}`}>
                    <circle
                      cx={anim.hub.x}
                      cy={anim.hub.y}
                      r={radius}
                      className={idx === 0 ? 'px-web-ring-outer' : 'px-web-ring-sub'}
                    />
                    <text
                      x={anim.hub.x}
                      y={anim.hub.y - radius - 8}
                      textAnchor="middle"
                      className="px-web-ring-label"
                    >
                      {idx === 0 ? tr('TASKS RING') : `BLOCKED SUB-RING ${idx + 1}`}
                    </text>
                  </g>
                ))}

                {/* Radial Sector Dividers */}
                {layout.sectorAngles.map((angle, i) => {
                  const outerR =
                    (layout.ringRadii[layout.ringRadii.length - 1] ?? layout.innerRadius + 180) + 46;
                  const x1 = anim.hub.x + Math.cos(angle) * (WEB_CENTER_SIZE.w * 0.65);
                  const y1 = anim.hub.y + Math.sin(angle) * (WEB_CENTER_SIZE.h * 0.65);
                  const x2 = anim.hub.x + Math.cos(angle) * outerR;
                  const y2 = anim.hub.y + Math.sin(angle) * outerR;
                  return (
                    <line
                      key={`sec-${i}`}
                      x1={x1}
                      y1={y1}
                      x2={x2}
                      y2={y2}
                      className="px-web-sector-ray"
                    />
                  );
                })}

                {/* Center -> Outcomes Spokes */}
                {model.outcomes.map((o) => {
                  const oPos = anim.outcomes.get(o.id) ?? layout.outcomes.get(o.id);
                  if (!oPos) return null;
                  const active =
                    (selection.kind === 'outcome' && selection.outcomeId === o.id) ||
                    linkingOutcomeId === o.id;
                  return (
                    <path
                      key={`co-${o.id}`}
                      d={curvedRadialPath(anim.hub, WEB_CENTER_SIZE, oPos, WEB_OUTCOME_SIZE, anim.hub)}
                      className={`px-web-spoke-outcome${active ? ' active' : ''}`}
                      style={active && visionHex ? { stroke: visionHex } : undefined}
                    />
                  );
                })}

                {/* Outcomes (or Center for unlinked) -> Tasks Spokes */}
                {model.tasks.map((t) => {
                  const tPos = anim.tasks.get(t.id) ?? layout.tasks.get(t.id);
                  if (!tPos) return null;
                  const oPos = t.outcomeId
                    ? (anim.outcomes.get(t.outcomeId) ?? layout.outcomes.get(t.outcomeId) ?? null)
                    : null;
                  const fromPt = oPos ?? anim.hub;
                  const fromSize = oPos ? WEB_OUTCOME_SIZE : WEB_CENTER_SIZE;
                  const highlighted =
                    t.outcomeId !== null &&
                    ((selection.kind === 'outcome' && selection.outcomeId === t.outcomeId) ||
                      linkingOutcomeId === t.outcomeId);
                  return (
                    <path
                      key={`ot-${t.id}`}
                      d={curvedRadialPath(fromPt, fromSize, tPos, WEB_TASK_SIZE, anim.hub)}
                      data-testid={`web-spoke-task-${t.id}`}
                      data-from-outcome={t.outcomeId ?? ''}
                      className={
                        oPos
                          ? `px-web-spoke-task${highlighted ? ' active' : ''}`
                          : 'px-web-spoke-unlinked'
                      }
                    />
                  );
                })}

                {/* Task-to-Task Blocker Connectors */}
                {model.edges.map((edge) => {
                  const fromPt =
                    anim.tasks.get(edge.predecessorId) ?? layout.tasks.get(edge.predecessorId);
                  const toPt =
                    anim.tasks.get(edge.successorId) ?? layout.tasks.get(edge.successorId);
                  if (!fromPt || !toPt) return null;
                  const pred = model.byId.get(edge.predecessorId);
                  const satisfied = pred?.isDone ?? false;
                  const selected = selection.kind === 'edge' && selection.edgeId === edge.id;
                  const curve = curvedBlockerPath(fromPt, toPt, anim.hub, WEB_TASK_SIZE);
                  const cls = `px-web-blocker${satisfied ? ' satisfied' : ''}${selected ? ' selected' : ''}`;
                  return (
                    <g
                      key={edge.id}
                      className={cls}
                      data-testid={`web-edge-${edge.id}`}
                      data-predecessor={edge.predecessorId}
                      data-successor={edge.successorId}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelection({ kind: 'edge', edgeId: edge.id });
                      }}
                    >
                      <path d={curve.d} className="px-web-blocker-hit" />
                      <path d={curve.d} className="px-web-blocker-line" />
                      <polygon
                        points={arrowTrianglePoints(curve.end, curve.angleRad, selected ? 10 : 8)}
                        className="px-web-blocker-arrow"
                      />
                    </g>
                  );
                })}

                {/* Live Drag Connector Preview */}
                {dragLink && dragLink.moved && (
                  <path
                    d={`M ${dragLink.start.x} ${dragLink.start.y} L ${dragLink.cursor.x} ${dragLink.cursor.y}`}
                    className={`px-web-drag-line${dragLink.kind === 'task-blocker' ? ' blocker' : ''}`}
                  />
                )}
              </svg>

              {/* Center Project Hub */}
              <div
                className={`px-web-hub${selection.kind === 'project' ? ' selected' : ''}`}
                data-testid="web-hub"
                style={{
                  width: WEB_CENTER_SIZE.w,
                  minHeight: WEB_CENTER_SIZE.h,
                  left: anim.hub.x - WEB_CENTER_SIZE.w / 2,
                  top: anim.hub.y - WEB_CENTER_SIZE.h / 2,
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  setSelection({ kind: 'project' });
                }}
              >
                <div className="px-web-hub-head">
                  <svg className="px-pentagon" width={20} height={20} viewBox="0 0 24 24" aria-hidden="true">
                    <path
                      d={pentagonPath(model.completionPercent)}
                      fill="none"
                      stroke={visionHex ?? 'var(--px-accent)'}
                      strokeWidth={2.2}
                      strokeLinejoin="round"
                    />
                  </svg>
                  <span className="px-web-hub-pct">{Math.round(model.completionPercent)}%</span>
                </div>
                <div className="px-web-hub-title" title={selectedProject.title}>
                  {selectedProject.title}
                </div>
                <div className="px-web-hub-actions">
                  <button
                    type="button"
                    className="px-web-hub-btn"
                    data-testid="web-hub-add-outcome"
                    onClick={(e) => {
                      e.stopPropagation();
                      openOutcomeComposer();
                    }}
                  >
                    {tr('+ Outcome')}
                  </button>
                </div>
              </div>

              {/* Inner Ring: Outcome Cards */}
              {model.outcomes.map((outcome) => {
                const target = layout.outcomes.get(outcome.id);
                if (!target) return null;
                const pos = anim.outcomes.get(outcome.id) ?? target;
                const isSelected = selection.kind === 'outcome' && selection.outcomeId === outcome.id;
                const isLinking = linkingOutcomeId === outcome.id;
                const isDropTarget = dragLink?.kind === 'task-to-outcome' && dragLink.hoverOutcomeId === outcome.id;
                const isEditing = editingOutcomeId === outcome.id;
                const linkedCount = target.taskCount;

                return (
                  <div
                    key={outcome.id}
                    className={`px-web-outcome${isSelected ? ' selected' : ''}${isLinking ? ' linking' : ''}${isDropTarget ? ' drop' : ''}`}
                    data-testid={`web-outcome-${outcome.id}`}
                    data-layout-x={target.x}
                    data-layout-y={target.y}
                    style={{
                      width: WEB_OUTCOME_SIZE.w,
                      minHeight: WEB_OUTCOME_SIZE.h,
                      left: pos.x - WEB_OUTCOME_SIZE.w / 2,
                      top: pos.y - WEB_OUTCOME_SIZE.h / 2,
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (blockerSourceId) return;
                      setSelection({ kind: 'outcome', outcomeId: outcome.id });
                      setNewTaskOutcomeId(outcome.id);
                    }}
                  >
                    <div className="px-web-outcome-head">
                      <span className="px-web-outcome-eyebrow">{tr('OUTCOME')}</span>
                      <span className="px-web-outcome-count">{linkedCount}</span>
                    </div>

                    {isEditing ? (
                      <input
                        type="text"
                        className="px-web-outcome-edit"
                        aria-label={tr('Rename outcome')}
                        data-testid={`web-outcome-rename-input-${outcome.id}`}
                        autoFocus
                        value={editingOutcomeText}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => setEditingOutcomeText(e.target.value)}
                        onBlur={() => {
                          const trimmed = editingOutcomeText.trim();
                          if (trimmed && trimmed !== outcome.name) {
                            void handlePatchOutcome(outcome.id, { name: trimmed.slice(0, 80) });
                          }
                          setEditingOutcomeId(null);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            (e.target as HTMLInputElement).blur();
                          } else if (e.key === 'Escape') {
                            setEditingOutcomeId(null);
                          }
                        }}
                      />
                    ) : (
                      <div
                        className="px-web-outcome-title"
                        title={`${outcome.name} (double-click to rename)`}
                        onDoubleClick={(e) => {
                          e.stopPropagation();
                          setEditingOutcomeId(outcome.id);
                          setEditingOutcomeText(outcome.name);
                        }}
                      >
                        {outcome.name}
                      </div>
                    )}

                    <div className="px-web-outcome-foot">
                      <button
                        type="button"
                        className={`px-web-port-btn${isLinking ? ' active' : ''}`}
                        data-testid={`web-outcome-link-${outcome.id}`}
                        title="Drag to a task to link, or click to toggle multi-link mode"
                        onPointerDown={(e) =>
                          beginDrag(e, { kind: 'outcome-to-task', outcomeId: outcome.id })
                        }
                        onClick={(e) => e.stopPropagation()}
                      >
                        {isLinking ? 'Linking…' : tr('Link tasks')}
                      </button>
                    </div>
                  </div>
                );
              })}

              {/* Outer Sub-Rings: Task Cards */}
              {model.tasks.map((task) => {
                const target = layout.tasks.get(task.id);
                if (!target) return null;
                const pos = anim.tasks.get(task.id) ?? target;
                const isRunning = runningTaskIds.has(task.id);
                const isLinkedToActiveOutcome =
                  linkingOutcomeId !== null && task.outcomeId === linkingOutcomeId;
                const isBlockerSource = blockerSourceId === task.id;
                const isHoverTarget =
                  (dragLink?.kind === 'outcome-to-task' && dragLink.hoverTaskId === task.id) ||
                  (dragLink?.kind === 'task-blocker' && dragLink.hoverTaskId === task.id);

                return (
                  <div
                    key={task.id}
                    className={`px-web-task status-${task.status}${task.isDone ? ' done' : ''}${linkingOutcomeId ? ' linkable' : ''}${isLinkedToActiveOutcome ? ' linked-active' : ''}${isBlockerSource ? ' blocker-src' : ''}${isHoverTarget ? ' drop' : ''}`}
                    data-testid={`web-task-${task.id}`}
                    data-outcome-id={task.outcomeId ?? ''}
                    data-topo-depth={target.topoDepth}
                    data-ring-index={target.ringIndex}
                    data-layout-x={target.x}
                    data-layout-y={target.y}
                    style={{
                      width: WEB_TASK_SIZE.w,
                      minHeight: WEB_TASK_SIZE.h,
                      left: pos.x - WEB_TASK_SIZE.w / 2,
                      top: pos.y - WEB_TASK_SIZE.h / 2,
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (linkingOutcomeId) {
                        void handleToggleTaskForOutcome(task.id, linkingOutcomeId);
                        return;
                      }
                      if (blockerSourceId) {
                        if (blockerSourceId === task.id) {
                          setBlockerSourceId(null);
                        } else {
                          void handleCreateBlocker(blockerSourceId, task.id).then((ok) => {
                            if (ok) setBlockerSourceId(null);
                          });
                        }
                        return;
                      }
                      openTaskDetail(task.id);
                    }}
                  >
                    <div className="px-web-task-top">
                      <button
                        type="button"
                        className={`px-web-task-check${task.isDone ? ' done' : ''}`}
                        aria-label={task.isDone ? `Mark ${task.title} incomplete` : `Complete ${task.title}`}
                        data-testid={`web-task-toggle-${task.id}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (task.isDone) {
                            markReopened(task.id);
                            void commands.uncheck(task.id);
                          } else {
                            markCompleted(task.id);
                            void commands.checkOff(task.id);
                          }
                        }}
                      >
                        {task.isDone && <Ic name="check" size={11} />}
                      </button>

                      <span className="px-web-task-title" title={task.title}>
                        {task.title}
                      </span>

                      {isRunning && <RunMark tone="blue" size={9} />}
                    </div>

                    <div className="px-web-task-meta">
                      {task.status === 'blocked' ? (
                        <span className="px-web-tag blocked">Blocked</span>
                      ) : task.blocksIds.length > 0 ? (
                        <span className="px-web-tag blocker-role">Blocks {task.blocksIds.length}</span>
                      ) : task.milestoneTitle ? (
                        <span className="px-web-tag subtle">{task.milestoneTitle}</span>
                      ) : task.estimateMinutes ? (
                        <span className="px-web-tag subtle">{formatMinutes(task.estimateMinutes)}</span>
                      ) : (
                        <span className="px-web-tag subtle">{statusLabel(task.status)}</span>
                      )}

                      <div className="px-web-task-ports">
                        {model.outcomes.length > 0 && (
                          <button
                            type="button"
                            className="px-web-mini-port"
                            title={tr('Drag onto an outcome to link')}
                            aria-label={`Assign ${task.title}${tr(' to an outcome')}`}
                            data-testid={`web-task-outcome-handle-${task.id}`}
                            onPointerDown={(e) =>
                              beginDrag(e, { kind: 'task-to-outcome', taskId: task.id })
                            }
                            onClick={(e) => e.stopPropagation()}
                          >
                            ◎
                          </button>
                        )}
                        <button
                          type="button"
                          className={`px-web-mini-port${isBlockerSource ? ' active' : ''}`}
                          title={tr('Drag onto another task (or click, then click target) to add blocker')}
                          aria-label={`Add blocker from ${task.title}`}
                          data-testid={`web-task-block-${task.id}`}
                          onPointerDown={(e) =>
                            beginDrag(e, { kind: 'task-blocker', predecessorId: task.id })
                          }
                          onClick={(e) => e.stopPropagation()}
                        >
                          Blocks →
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Right Inspector */}
        <aside className="px-web-insp" data-testid="web-inspector">
          {selectedOutcome ? (
            <OutcomeInspector
              key={selectedOutcome.id}
              outcome={selectedOutcome}
              model={model}
              linkingActive={linkingOutcomeId === selectedOutcome.id}
              confirmDelete={confirmDeleteOutcomeId === selectedOutcome.id}
              taskTitleInput={inspTaskTitle}
              onTaskTitleChange={setInspTaskTitle}
              onAddTask={onInspAddTaskToOutcome}
              onPatch={(patch) => void handlePatchOutcome(selectedOutcome.id, patch)}
              onToggleLinkMode={() =>
                setLinkingOutcomeId((cur) => (cur === selectedOutcome.id ? null : selectedOutcome.id))
              }
              onToggleTask={(taskId) => void handleToggleTaskForOutcome(taskId, selectedOutcome.id)}
              onOpenTask={openTaskDetail}
              onRequestDelete={() => setConfirmDeleteOutcomeId(selectedOutcome.id)}
              onCancelDelete={() => setConfirmDeleteOutcomeId(null)}
              onConfirmDelete={() => void handleDeleteOutcome(selectedOutcome.id)}
              onBackToProject={() => setSelection({ kind: 'project' })}
            />
          ) : selectedEdge ? (
            <EdgeInspector
              edge={selectedEdge}
              model={model}
              onOpenTask={openTaskDetail}
              onRemove={() => void handleDeleteBlocker(selectedEdge.id)}
              onBackToProject={() => setSelection({ kind: 'project' })}
            />
          ) : (
            <div className="px-web-insp-pane" data-testid="web-insp-project">
              <div className="px-web-insp-eyebrow">{tr('PROJECT WEB')}</div>
              <h3 className="px-web-insp-title">{selectedProject.title}</h3>
              <p className="px-web-insp-sub">
                {model.completedCount} of {model.totalCount} {tr('tasks done (')}{Math.round(model.completionPercent)}%)
              </p>

              {/* Outcomes summary */}
              <div className="px-web-insp-sec">
                <div className="px-web-insp-sec-head">
                  <span>{tr('Inner ring · Outcomes (')}{model.outcomes.length})</span>
                  <button
                    type="button"
                    className="px-web-text-btn"
                    onClick={openOutcomeComposer}
                  >
                    + Add
                  </button>
                </div>
                {model.outcomes.length === 0 ? (
                  <p className="px-muted px-web-help">
                    {tr('Add outcomes to form the inner ring, then link project tasks onto each outcome.')}
                  </p>
                ) : (
                  <ul className="px-web-insp-list">
                    {model.outcomes.map((o) => {
                      const count = layout.outcomes.get(o.id)?.taskCount ?? 0;
                      return (
                        <li key={o.id}>
                          <button
                            type="button"
                            className="px-web-insp-row-btn"
                            onClick={() => {
                              setSelection({ kind: 'outcome', outcomeId: o.id });
                              setNewTaskOutcomeId(o.id);
                            }}
                          >
                            <span>{o.name}</span>
                            <span className="px-muted">{count}</span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>

              {/* Unlinked tasks */}
              {unlinkedTasks.length > 0 && model.outcomes.length > 0 && (
                <div className="px-web-insp-sec">
                  <div className="px-web-insp-sec-head">
                    <span>{tr('Unlinked tasks (')}{unlinkedTasks.length})</span>
                  </div>
                  <ul className="px-web-insp-list">
                    {unlinkedTasks.map((t) => (
                      <li key={t.id} className="px-web-unlinked-row">
                        <button
                          type="button"
                          className="px-web-link-title"
                          onClick={() => openTaskDetail(t.id)}
                        >
                          {t.title}
                        </button>
                        <Select
                          className="px-web-select compact"
                          aria-label={`Assign ${t.title}${tr(' to outcome')}`}
                          data-testid={`web-unlinked-assign-${t.id}`}
                          value=""
                          onChange={(e) => {
                            if (e.target.value) void handleSetTaskOutcome(t.node, e.target.value);
                          }}
                        >
                          <option value="">Link…</option>
                          {model.outcomes.map((o) => (
                            <option key={o.id} value={o.id}>
                              {o.name}
                            </option>
                          ))}
                        </Select>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Task-to-task blockers */}
              <div className="px-web-insp-sec">
                <div className="px-web-insp-sec-head">
                  <span>{tr('Task blockers (')}{model.edges.length})</span>
                </div>
                {model.tasks.length >= 2 && (
                  <form className="px-web-blocker-form" onSubmit={onInspAddBlocker} data-testid="web-blocker-form">
                    <Select
                      className="px-web-select"
                      aria-label={tr('Blocker task')}
                      data-testid="web-blocker-pred"
                      value={blockerPredId}
                      onChange={(e) => setBlockerPredId(e.target.value)}
                    >
                      <option value="">{tr('Blocker task…')}</option>
                      {model.tasks.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.title}
                        </option>
                      ))}
                    </Select>
                    <span className="px-web-blocker-arrow-txt">blocks</span>
                    <Select
                      className="px-web-select"
                      aria-label={tr('Blocked task')}
                      data-testid="web-blocker-succ"
                      value={blockerSuccId}
                      onChange={(e) => setBlockerSuccId(e.target.value)}
                    >
                      <option value="">{tr('Target task…')}</option>
                      {model.tasks
                        .filter((t) => t.id !== blockerPredId)
                        .map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.title}
                          </option>
                        ))}
                    </Select>
                    <button
                      type="submit"
                      className="px-btn px-btn--sm"
                      disabled={!blockerPredId || !blockerSuccId}
                      data-testid="web-blocker-submit"
                    >
                      Link blocker
                    </button>
                  </form>
                )}

                {model.edges.length > 0 ? (
                  <ul className="px-web-insp-list">
                    {model.edges.map((edge) => {
                      const pred = model.byId.get(edge.predecessorId);
                      const succ = model.byId.get(edge.successorId);
                      if (!pred || !succ) return null;
                      return (
                        <li key={edge.id} className="px-web-edge-row">
                          <button
                            type="button"
                            className="px-web-edge-label"
                            onClick={() => setSelection({ kind: 'edge', edgeId: edge.id })}
                          >
                            {pred.title} → {succ.title}
                          </button>
                          <button
                            type="button"
                            className="px-web-icon-x"
                            aria-label={`Remove blocker ${pred.title} blocks ${succ.title}`}
                            data-testid={`web-blocker-remove-${edge.id}`}
                            onClick={() => void handleDeleteBlocker(edge.id)}
                          >
                            ×
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p className="px-muted px-web-help">
                    {tr('Drag “Blocks →” between tasks (or link above) to add dependencies and reorganize the web.')}
                  </p>
                )}
              </div>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}

// --- Sub-inspectors ---------------------------------------------------------

function OutcomeInspector({
  outcome,
  model,
  linkingActive,
  confirmDelete,
  taskTitleInput,
  onTaskTitleChange,
  onAddTask,
  onPatch,
  onToggleLinkMode,
  onToggleTask,
  onOpenTask,
  onRequestDelete,
  onCancelDelete,
  onConfirmDelete,
  onBackToProject,
}: {
  outcome: FlowOutcome;
  model: WebModel;
  linkingActive: boolean;
  confirmDelete: boolean;
  taskTitleInput: string;
  onTaskTitleChange: (v: string) => void;
  onAddTask: (e: FormEvent) => void;
  onPatch: (patch: Partial<Pick<FlowOutcome, 'name' | 'statement' | 'measure'>>) => void;
  onToggleLinkMode: () => void;
  onToggleTask: (taskId: string) => void;
  onOpenTask: (taskId: string) => void;
  onRequestDelete: () => void;
  onCancelDelete: () => void;
  onConfirmDelete: () => void;
  onBackToProject: () => void;
}) {
  const [name, setName] = useState(outcome.name);
  const [statement, setStatement] = useState(outcome.statement);
  const [measure, setMeasure] = useState(outcome.measure);

  useEffect(() => {
    setName(outcome.name);
    setStatement(outcome.statement);
    setMeasure(outcome.measure);
  }, [outcome.id, outcome.name, outcome.statement, outcome.measure]);

  const outcomeNameMap = new Map(model.outcomes.map((o) => [o.id, o.name]));
  const linked = model.tasks.filter((t) => t.outcomeId === outcome.id);

  const commitName = () => {
    const clean = name.trim().slice(0, 80);
    if (clean && clean !== outcome.name) onPatch({ name: clean });
    else if (!clean) setName(outcome.name);
  };

  return (
    <div className="px-web-insp-pane" data-testid="web-insp-outcome">
      <div className="px-web-insp-top">
        <span className="px-web-insp-eyebrow">{tr('OUTCOME')}</span>
        <button type="button" className="px-web-text-btn" onClick={onBackToProject}>
          Overview
        </button>
      </div>

      <label className="px-web-field">
        <span>Name</span>
        <input
          type="text"
          className="px-web-input"
          data-testid="web-insp-outcome-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={commitName}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commitName();
            }
          }}
        />
      </label>

      <label className="px-web-field">
        <span>What has to be true</span>
        <textarea
          rows={2}
          className="px-web-textarea"
          data-testid="web-insp-outcome-statement"
          value={statement}
          onChange={(e) => setStatement(e.target.value)}
          onBlur={() => {
            if (statement !== outcome.statement) onPatch({ statement });
          }}
        />
      </label>

      <label className="px-web-field">
        <span>How you’ll know</span>
        <input
          type="text"
          className="px-web-input"
          data-testid="web-insp-outcome-measure"
          value={measure}
          onChange={(e) => setMeasure(e.target.value)}
          onBlur={() => {
            if (measure !== outcome.measure) onPatch({ measure });
          }}
        />
      </label>

      <div className="px-web-insp-sec">
        <div className="px-web-insp-sec-head">
          <span>{tr('Tasks linked (')}{linked.length})</span>
          <button
            type="button"
            className={`px-web-pill compact${linkingActive ? ' active' : ''}`}
            data-testid="web-insp-outcome-link-mode"
            onClick={onToggleLinkMode}
          >
            {linkingActive ? 'Done linking' : 'Link on canvas'}
          </button>
        </div>

        <form
          className="px-web-inline-form stretch"
          onSubmit={onAddTask}
          data-testid="web-insp-outcome-add-task-form"
        >
          <input
            type="text"
            className="px-web-input"
            placeholder={tr('New task in outcome…')}
            aria-label={tr('New task in this outcome')}
            data-testid="web-insp-outcome-new-task"
            value={taskTitleInput}
            onChange={(e) => onTaskTitleChange(e.target.value)}
          />
          <button type="submit" className="px-btn px-btn--sm" data-testid="web-insp-outcome-new-task-submit">
            Add
          </button>
        </form>

        {model.tasks.length > 0 ? (
          <ul className="px-web-checklist" data-testid="web-insp-outcome-checklist">
            {model.tasks.map((t) => {
              const checked = t.outcomeId === outcome.id;
              const otherName = !checked && t.outcomeId ? outcomeNameMap.get(t.outcomeId) : null;
              return (
                <li key={t.id} className="px-web-check-row">
                  <label className="px-web-check-label">
                    <input
                      type="checkbox"
                      checked={checked}
                      data-testid={`web-outcome-check-${t.id}`}
                      onChange={() => onToggleTask(t.id)}
                    />
                    <span className="px-web-check-title">{t.title}</span>
                  </label>
                  {otherName && <span className="px-web-tag subtle">{otherName}</span>}
                  <button
                    type="button"
                    className="px-web-text-btn"
                    title={tr('Open task details')}
                    onClick={() => onOpenTask(t.id)}
                  >
                    Open
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="px-muted px-web-help">{tr('No tasks in this project yet.')}</p>
        )}
      </div>

      <div className="px-web-insp-danger">
        {confirmDelete ? (
          <div className="px-web-confirm-row">
            <span>{tr('Remove outcome and unlink its tasks?')}</span>
            <div className="px-web-confirm-btns">
              <button
                type="button"
                className="px-btn px-btn--danger px-btn--sm"
                data-testid="web-insp-outcome-confirm-delete"
                onClick={onConfirmDelete}
              >
                Confirm delete
              </button>
              <button type="button" className="px-btn px-btn--sm" onClick={onCancelDelete}>
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            className="px-web-danger-btn"
            data-testid="web-insp-outcome-delete"
            onClick={onRequestDelete}
          >
            {tr('Delete outcome')}
          </button>
        )}
      </div>
    </div>
  );
}

function EdgeInspector({
  edge,
  model,
  onOpenTask,
  onRemove,
  onBackToProject,
}: {
  edge: WebModel['edges'][number];
  model: WebModel;
  onOpenTask: (taskId: string) => void;
  onRemove: () => void;
  onBackToProject: () => void;
}) {
  const pred = model.byId.get(edge.predecessorId);
  const succ = model.byId.get(edge.successorId);

  return (
    <div className="px-web-insp-pane" data-testid="web-insp-edge">
      <div className="px-web-insp-top">
        <span className="px-web-insp-eyebrow">BLOCKER LINK · {edge.edgeType}</span>
        <button type="button" className="px-web-text-btn" onClick={onBackToProject}>
          Overview
        </button>
      </div>
      <div className="px-web-edge-detail">
        <button type="button" className="px-web-link-title" onClick={() => pred && onOpenTask(pred.id)}>
          {pred?.title ?? edge.predecessorId}
        </button>
        <span className="px-muted">blocks</span>
        <button type="button" className="px-web-link-title" onClick={() => succ && onOpenTask(succ.id)}>
          {succ?.title ?? edge.successorId}
        </button>
      </div>
      <p className="px-muted px-web-help">
        Downstream tasks shift outward into subsequent sub-rings automatically.
      </p>
      <button
        type="button"
        className="px-btn px-btn--danger px-btn--sm"
        data-testid="web-insp-edge-remove"
        onClick={onRemove}
      >
        Remove blocker
      </button>
    </div>
  );
}
