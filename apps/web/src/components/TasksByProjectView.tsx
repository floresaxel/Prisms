import {
  initialSortOrder,
  sortOrderBetween,
  type Node,
  type TreeIndex,
} from '@prisms/core';
import {
  Ic,
  type PrismsCommands,
} from '@prisms/ui';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import {
  allLiveProjects,
  buildProjectGroups,
  centredScrollTop,
  legendSectionsForGroups,
  projectFilterLabel,
  readByProjectLayout,
  readUnassignedPinned,
  saveByProjectLayout,
  saveUnassignedPinned,
  visionOptionsForProjects,
  type ByProjectLayout,
  type ProjectFilter,
  type ProjectGroup,
} from '../tasks-by-project';
import { ProjectDot } from './ProjectDot';
import { ScrollRows } from './ScrollRows';
import { useTabSwap } from './tabSwap';
import { useColumnsFit } from './useColumnsFit';
import { useLegendLens } from './useLegendLens';
import { tr } from '../terms';

export interface RowDragBindings {
  onMouseDown: (e: ReactMouseEvent) => void;
  dragging: boolean;
  gripTestId: string;
}

interface DragOrigin {
  kind: 'inbox' | 'task';
  nodeId: string;
  title: string;
  fromProjectId: string | null;
  startX: number;
  startY: number;
}

interface ActiveDrag extends DragOrigin {
  x: number;
  y: number;
}

const DRAG_THRESHOLD_PX = 5;
const EDGE_SCROLL_PX = 56;
const EDGE_SCROLL_STEP = 14;

function prefersReducedMotion(): boolean {
  try {
    return typeof window !== 'undefined'
      && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

/**
 * Scroll By project › List so a section (heading and rows) sits in the middle of
 * what shows under the Tasks top bar — or, too tall for that, with its heading
 * near the top. Unassigned's heading stands apart from its rows: both count.
 */
function centreSection(targetId: string, behavior: ScrollBehavior): void {
  const el = document.getElementById(`byproject-sec-${targetId}`);
  if (!el) return;
  const scroller = el.closest<HTMLElement>('.px-content');
  if (!scroller || typeof scroller.scrollTo !== 'function') {
    el.scrollIntoView?.({ behavior, block: 'center' });
    return;
  }
  const r = el.getBoundingClientRect();
  const rows = targetId === 'unassigned' ? (el.nextElementSibling as HTMLElement | null) : null;
  const block = { top: r.top, bottom: rows ? Math.max(r.bottom, rows.getBoundingClientRect().bottom) : r.bottom };
  const sr = scroller.getBoundingClientRect();
  const head = document.querySelector<HTMLElement>('.px-tasks-top');
  const view = { top: head ? Math.max(sr.top, head.getBoundingClientRect().bottom) : sr.top, bottom: sr.bottom };
  const top = centredScrollTop(block, view, scroller.scrollTop, scroller.scrollHeight - scroller.clientHeight);
  scroller.scrollTo({ top, behavior });
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  // The explicit drag grip always initiates a drag.
  if (target.closest('.px-drag-grip')) return false;
  return Boolean(
    target.closest(
      'button, input, select, textarea, a, [role="button"], [role="combobox"], [role="listbox"], .px-promote, .px-ppick, .px-substeps',
    ),
  );
}

function findDropProjectAt(clientX: number, clientY: number, container: HTMLElement | null): string | null {
  if (container) {
    const cols = container.querySelectorAll<HTMLElement>('[data-drop-project]');
    for (const col of cols) {
      const r = col.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom) {
        return col.dataset['dropProject'] ?? null;
      }
    }
  }
  if (typeof document !== 'undefined' && typeof document.elementsFromPoint === 'function') {
    for (const el of document.elementsFromPoint(clientX, clientY)) {
      const col = el.closest<HTMLElement>('[data-drop-project]');
      if (col?.dataset['dropProject']) return col.dataset['dropProject'];
    }
  }
  return null;
}

function portalInto(slot: HTMLElement | null | undefined, node: ReactNode): ReactNode {
  return slot ? createPortal(node, slot) : node;
}

function nextSortOrderInProject(tree: TreeIndex, projectId: string): string {
  const kids = (tree.childrenByParent.get(projectId) ?? []).filter((n) => n.deleted_at === null);
  let last: string | null = null;
  for (const k of kids) {
    if (last === null || k.sort_order > last) last = k.sort_order;
  }
  return last === null ? initialSortOrder() : sortOrderBetween(last, null);
}

export interface TasksByProjectViewProps {
  tree: TreeIndex;
  hydrated: boolean;
  activities: readonly Node[];
  inboxNewestFirst: readonly Node[];
  inboxRows: number;
  activeGroups: readonly ProjectGroup[];
  isProjectCollapsed: (projectId: string) => boolean;
  toggleProjectFold: (projectId: string) => void;
  expandProjectFold: (projectId: string) => void;
  commands: PrismsCommands;
  renderInboxRow: (activity: Node, drag?: RowDragBindings) => ReactNode;
  renderTaskRow: (item: ProjectGroup['tasks'][number], drag?: RowDragBindings) => ReactNode;
  /** Where the List | Columns toggle goes (the end of the Tasks tab row); inline when absent. */
  toolbarSlot?: HTMLElement | null;
}

export function TasksByProjectView({
  tree,
  hydrated,
  activities,
  inboxNewestFirst,
  inboxRows,
  activeGroups,
  isProjectCollapsed,
  toggleProjectFold,
  expandProjectFold,
  commands,
  renderInboxRow,
  renderTaskRow,
  toolbarSlot,
}: TasksByProjectViewProps) {
  const [layout, setLayout] = useState<ByProjectLayout>(() => readByProjectLayout());
  const [unassignedPinned, setUnassignedPinned] = useState<boolean>(() => readUnassignedPinned());
  const [filter, setFilter] = useState<ProjectFilter>({ kind: 'all' });
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const [moveError, setMoveError] = useState<string | null>(null);

  // Horizontal drag-and-drop state
  const pendingDrag = useRef<DragOrigin | null>(null);
  const [drag, setDrag] = useState<ActiveDrag | null>(null);
  const [dropProjectId, setDropProjectId] = useState<string | null>(null);
  const colsRef = useRef<HTMLDivElement>(null);
  const unassignedColRef = useRef<HTMLElement>(null);
  const highlightTimer = useRef<number | null>(null);
  // Columns: the board runs down to the page's foot, so its sideways scrollbar stays at the bottom of the window
  const colsFit = useColumnsFit(colsRef, layout === 'horizontal');

  const liveProjects = useMemo(() => allLiveProjects(tree), [tree]);
  const visions = useMemo(() => visionOptionsForProjects(tree, liveProjects), [tree, liveProjects]);

  const displayedGroups = useMemo(
    () => buildProjectGroups(tree, activeGroups, { includeEmpty: layout === 'horizontal', filter }),
    [tree, activeGroups, layout, filter],
  );

  const legendSections = useMemo(
    () => legendSectionsForGroups(tree, displayedGroups),
    [tree, displayedGroups],
  );

  // List ↔ Columns blurs out / in like a tab switch (tabSwap.ts); the toggle
  // itself sits in the tab row, outside the swapped body, like the tabs do.
  const [bodyRef, swapBody] = useTabSwap();
  const switchLayout = (next: ByProjectLayout) => {
    if (next === layout) return;
    saveByProjectLayout(next);
    swapBody(() => setLayout(next));
  };

  const toggleUnassignedPin = () => {
    setUnassignedPinned((prev) => {
      const next = !prev;
      saveUnassignedPinned(next);
      return next;
    });
  };

  useEffect(() => {
    return () => {
      if (highlightTimer.current !== null) window.clearTimeout(highlightTimer.current);
    };
  }, []);

  const flashHighlight = useCallback((id: string) => {
    setHighlightedId(id);
    if (highlightTimer.current !== null) window.clearTimeout(highlightTimer.current);
    highlightTimer.current = window.setTimeout(() => {
      setHighlightedId((cur) => (cur === id ? null : cur));
      highlightTimer.current = null;
    }, 1200);
  }, []);

  const jumpToTarget = useCallback(
    (targetId: string) => {
      const behavior: ScrollBehavior = prefersReducedMotion() ? 'auto' : 'smooth';
      if (layout === 'vertical') {
        const unfolding = targetId !== 'unassigned' && isProjectCollapsed(targetId);
        if (unfolding) expandProjectFold(targetId);
        // a folded project is measured once its rows are in (they size during layout)
        if (unfolding) requestAnimationFrame(() => centreSection(targetId, behavior));
        else centreSection(targetId, behavior);
        flashHighlight(targetId);
        return;
      }

      const domId = targetId === 'unassigned' ? 'byproject-col-unassigned' : `byproject-col-${targetId}`;
      const col = document.getElementById(domId);
      const scroller = colsRef.current;
      if (col && scroller && typeof scroller.scrollTo === 'function') {
        if (targetId === 'unassigned') {
          scroller.scrollTo({ left: 0, behavior });
        } else {
          const stickyW = unassignedPinned && unassignedColRef.current
            ? unassignedColRef.current.getBoundingClientRect().width + 14
            : 0;
          const left = Math.max(0, col.offsetLeft - stickyW);
          scroller.scrollTo({ left, behavior });
        }
      } else {
        col?.scrollIntoView?.({ behavior, inline: 'start', block: 'nearest' });
      }
      flashHighlight(targetId);
    },
    [layout, isProjectCollapsed, expandProjectFold, unassignedPinned, flashHighlight],
  );

  const commitDrop = useCallback(
    async (origin: DragOrigin, targetProjectId: string) => {
      if (origin.fromProjectId === targetProjectId) return;
      setMoveError(null);
      try {
        if (origin.kind === 'inbox') {
          await commands.promoteActivity(origin.nodeId, { parentId: targetProjectId });
        } else {
          const sortOrder = nextSortOrderInProject(tree, targetProjectId);
          await commands.moveNode(origin.nodeId, targetProjectId, sortOrder);
        }
      } catch (err) {
        setMoveError(err instanceof Error ? err.message : tr('Could not move task'));
      }
    },
    [commands, tree],
  );

  // Global mouse listeners while a drag is pending or active.
  useEffect(() => {
    let stopClick: ((ev: MouseEvent) => void) | null = null;
    let stopTimer: number | null = null;
    const clearSuppressClick = () => {
      if (stopClick) {
        window.removeEventListener('click', stopClick, { capture: true });
        stopClick = null;
      }
      if (stopTimer !== null) {
        window.clearTimeout(stopTimer);
        stopTimer = null;
      }
    };
    const suppressNextClick = () => {
      clearSuppressClick();
      stopClick = (ev: MouseEvent) => {
        ev.preventDefault();
        ev.stopPropagation();
        clearSuppressClick();
      };
      window.addEventListener('click', stopClick, { capture: true, once: true });
      stopTimer = window.setTimeout(clearSuppressClick, 80);
    };

    const onMove = (e: MouseEvent) => {
      const p = pendingDrag.current;
      if (!p) return;
      const dx = e.clientX - p.startX;
      const dy = e.clientY - p.startY;
      if (!drag && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
      e.preventDefault();
      setDrag({ ...p, x: e.clientX, y: e.clientY });
      const target = findDropProjectAt(e.clientX, e.clientY, colsRef.current);
      setDropProjectId(target && target !== p.fromProjectId ? target : null);

      // Gentle horizontal auto-scroll near scroller edges.
      const scroller = colsRef.current;
      if (scroller) {
        const rect = scroller.getBoundingClientRect();
        if (e.clientX > rect.right - EDGE_SCROLL_PX) {
          scroller.scrollLeft += EDGE_SCROLL_STEP;
        } else if (e.clientX < rect.left + EDGE_SCROLL_PX) {
          scroller.scrollLeft -= EDGE_SCROLL_STEP;
        }
      }
    };

    const onUp = (e: MouseEvent) => {
      const p = pendingDrag.current;
      if (!p) return;
      pendingDrag.current = null;
      const wasActive = drag !== null;
      const target = wasActive ? findDropProjectAt(e.clientX, e.clientY, colsRef.current) : null;
      setDrag(null);
      setDropProjectId(null);
      if (wasActive) {
        suppressNextClick();
        if (target && target !== p.fromProjectId) {
          void commitDrop(p, target);
        }
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && (pendingDrag.current || drag)) {
        pendingDrag.current = null;
        setDrag(null);
        setDropProjectId(null);
      }
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      clearSuppressClick();
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [drag, commitDrop]);

  const makeDragBindings = (
    kind: 'inbox' | 'task',
    node: Node,
    fromProjectId: string | null,
  ): RowDragBindings => ({
    dragging: drag?.nodeId === node.id,
    gripTestId: `col-drag-${node.id}`,
    onMouseDown: (e: ReactMouseEvent) => {
      if (e.button !== 0) return;
      if (isInteractiveTarget(e.target)) return;
      pendingDrag.current = {
        kind,
        nodeId: node.id,
        title: node.title,
        fromProjectId,
        startX: e.clientX,
        startY: e.clientY,
      };
    },
  });

  const filterActive = filter.kind !== 'all';
  // The filter lives in the legend card, so the card stays up while a
  // filter hides every project — otherwise there'd be no way to clear it.
  const showLegend = displayedGroups.length > 0 || liveProjects.length > 0 || filterActive;
  // the Projects card's lens follows what the list is showing (List only)
  const listMainRef = useRef<HTMLDivElement>(null);
  const legendNavRef = useRef<HTMLElement>(null);
  useLegendLens(listMainRef, legendNavRef, layout === 'vertical' && showLegend);
  const filterPicker = (placement: 'rail' | 'bar') => (
    <ProjectFilterPicker
      placement={placement}
      tree={tree}
      liveProjects={liveProjects}
      visions={visions}
      filter={filter}
      onChange={setFilter}
    />
  );

  return (
    <div
      ref={bodyRef}
      className={`px-byproj${layout === 'horizontal' ? ' px-byproj--horiz' : ' px-byproj--vert'}${drag ? ' px-byproj--dragging' : ''}`}
      data-testid="byproject-root"
      data-layout={layout}
    >
      {portalInto(toolbarSlot, (
      <div className="px-byproj-bar" data-testid="byproject-toolbar">
        <div className="px-byproj-views" role="group" aria-label={tr('By project layout')}>
          <button
            type="button"
            className={`px-byproj-vbtn${layout === 'vertical' ? ' px-byproj-vbtn--on' : ''}`}
            data-testid="byproject-view-vertical"
            aria-pressed={layout === 'vertical'}
            onClick={() => switchLayout('vertical')}
          >
            <Ic name="list" />
            <span>List</span>
          </button>
          <button
            type="button"
            className={`px-byproj-vbtn${layout === 'horizontal' ? ' px-byproj-vbtn--on' : ''}`}
            data-testid="byproject-view-horizontal"
            aria-pressed={layout === 'horizontal'}
            onClick={() => switchLayout('horizontal')}
          >
            <Ic name="cols" />
            <span>Columns</span>
          </button>
        </div>
      </div>
      ))}

      {moveError && (
        <p className="px-error" role="alert" data-testid="byproject-move-error">
          {moveError}
        </p>
      )}

      {layout === 'vertical' ? (
        <div className="px-byproj-split">
          <div ref={listMainRef} className="px-byproj-main">
            <div
              id="byproject-sec-unassigned"
              className={`px-sec${highlightedId === 'unassigned' ? ' px-byproj-hit' : ''}`}
            >
              Unassigned <span className="px-sec-cnt">· {activities.length} — no parent yet</span>
              <span className="px-sec-ln" />
            </div>
            <ScrollRows testId="inbox" maxRows={inboxRows}>
              {activities.length === 0 && (
                <li className="px-trow px-muted">{hydrated ? 'Nothing unassigned.' : 'Loading…'}</li>
              )}
              {inboxNewestFirst.map((a) => renderInboxRow(a))}
            </ScrollRows>

            {displayedGroups.length === 0 && filterActive && (
              <div className="px-rows" style={{ marginTop: 12 }}>
                <ul className="px-list">
                  <li className="px-trow px-muted" data-testid="byproject-filter-empty">
                    {tr('No matching projects with open tasks.')}
                  </li>
                </ul>
              </div>
            )}

            {displayedGroups.map((g) => {
              const folded = isProjectCollapsed(g.project.id);
              const listId = `project-group-${g.project.id}`;
              return (
                <div
                  key={g.project.id}
                  id={`byproject-sec-${g.project.id}`}
                  className={highlightedId === g.project.id ? 'px-byproj-hit' : undefined}
                >
                  <button
                    type="button"
                    className="px-sec px-sec--clps"
                    data-testid={`project-toggle-${g.project.id}`}
                    aria-expanded={!folded}
                    aria-controls={listId}
                    title={folded ? tr('Show this project’s tasks') : tr('Hide this project’s tasks')}
                    onClick={() => toggleProjectFold(g.project.id)}
                  >
                    <Ic name="chevd" className="px-ic px-sec-cv" />
                    <ProjectDot tree={tree} projectId={g.project.id} />
                    {g.project.title} <span className="px-sec-cnt">· {g.tasks.length}</span>
                    <span className="px-sec-ln" />
                  </button>
                  {!folded && (
                    <ScrollRows
                      id={listId}
                      testId={listId}
                      maxRows={inboxRows}
                    >
                      {g.tasks.length === 0 && <li className="px-trow px-muted">{tr('No open tasks.')}</li>}
                      {g.tasks.map((t) => renderTaskRow(t))}
                    </ScrollRows>
                  )}
                </div>
              );
            })}
          </div>

          {showLegend && (
            <ProjectLegend
              variant="rail"
              navRef={legendNavRef}
              tree={tree}
              sections={legendSections}
              unassignedCount={activities.length}
              highlightedId={highlightedId}
              onJump={jumpToTarget}
              filter={filterPicker('rail')}
            />
          )}
        </div>
      ) : (
        <>
          {showLegend && (
            <ProjectLegend
              variant="bar"
              tree={tree}
              sections={legendSections}
              unassignedCount={activities.length}
              highlightedId={highlightedId}
              onJump={jumpToTarget}
              filter={filterPicker('bar')}
            />
          )}
          <div
            ref={colsRef}
            className={`px-proj-cols${colsFit ? ' px-proj-cols--fit' : ''}`}
            data-testid="byproject-columns"
            style={colsFit ? { height: colsFit.boardPx } : undefined}
          >
            <section
              ref={unassignedColRef}
              id="byproject-col-unassigned"
              className={`px-proj-col px-proj-col--unassigned${unassignedPinned ? ' px-proj-col--pinned' : ''}${highlightedId === 'unassigned' ? ' px-proj-col--hit' : ''}`}
              data-testid="unassigned-col"
              data-pinned={unassignedPinned ? 'true' : 'false'}
              aria-label="Unassigned"
            >
              <div className="px-proj-col-hd">
                <span className="px-proj-col-title">Unassigned</span>
                <span className="px-sec-cnt">· {activities.length}</span>
                <button
                  type="button"
                  className={`px-col-pin${unassignedPinned ? ' px-col-pin--on' : ''}`}
                  data-testid="unassigned-col-pin"
                  aria-pressed={unassignedPinned}
                  aria-label={unassignedPinned ? 'Unpin Unassigned column' : 'Pin Unassigned column on left'}
                  title={unassignedPinned ? 'Unpin Unassigned column' : 'Pin Unassigned column while scrolling'}
                  onClick={toggleUnassignedPin}
                >
                  <Ic name="pin" className={unassignedPinned ? 'px-ic px-ic--solid' : 'px-ic'} />
                </button>
              </div>
              <ScrollRows testId="inbox" maxRows={24} maxHeightPx={colsFit?.rowsPx} className="px-proj-col-rows">
                {activities.length === 0 && (
                  <li className="px-trow px-muted">{hydrated ? 'Nothing unassigned.' : 'Loading…'}</li>
                )}
                {inboxNewestFirst.map((a) => renderInboxRow(a, makeDragBindings('inbox', a, null)))}
              </ScrollRows>
            </section>

            {displayedGroups.length === 0 && (
              <div className="px-proj-col px-proj-col--empty" data-testid="byproject-filter-empty">
                <div className="px-rows">
                  <ul className="px-list">
                    <li className="px-trow px-muted">
                      {filterActive ? tr('No projects match this filter.') : tr('No projects yet.')}
                    </li>
                  </ul>
                </div>
              </div>
            )}

            {displayedGroups.map((g) => {
              const isDropTarget = dropProjectId === g.project.id;
              return (
                <section
                  key={g.project.id}
                  id={`byproject-col-${g.project.id}`}
                  className={`px-proj-col${isDropTarget ? ' px-proj-col--target' : ''}${highlightedId === g.project.id ? ' px-proj-col--hit' : ''}`}
                  data-testid={`proj-col-${g.project.id}`}
                  data-drop-project={g.project.id}
                  aria-label={g.project.title}
                >
                  <div className="px-proj-col-hd">
                    <ProjectDot tree={tree} projectId={g.project.id} />
                    <span className="px-proj-col-title" title={g.project.title}>{g.project.title}</span>
                    <span className="px-sec-cnt">· {g.tasks.length}</span>
                  </div>
                  <ScrollRows testId={`project-group-${g.project.id}`} maxRows={24} maxHeightPx={colsFit?.rowsPx} className="px-proj-col-rows">
                    {g.tasks.length === 0 && (
                      <li className="px-trow px-muted">
                        {isDropTarget ? 'Drop here to assign' : tr('No open tasks.')}
                      </li>
                    )}
                    {g.tasks.map((t) => renderTaskRow(t, makeDragBindings('task', t.task, g.project.id)))}
                  </ScrollRows>
                </section>
              );
            })}
          </div>
        </>
      )}

      {drag && (
        <div
          className="px-proj-drag-ghost"
          data-testid="byproject-drag-ghost"
          style={{ left: drag.x + 12, top: drag.y + 12 }}
          aria-hidden="true"
        >
          {drag.title}
        </div>
      )}
    </div>
  );
}

function ProjectFilterPicker({
  placement,
  tree,
  liveProjects,
  visions,
  filter,
  onChange,
}: {
  /** Which legend card it sits in: the List rail (full-width row) or the Columns bar. */
  placement: 'rail' | 'bar';
  tree: TreeIndex;
  liveProjects: readonly Node[];
  visions: readonly ReturnType<typeof visionOptionsForProjects>[number][];
  filter: ProjectFilter;
  onChange: (next: ProjectFilter) => void;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as globalThis.Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const selectedIds = filter.kind === 'projects' ? new Set(filter.projectIds) : new Set<string>();
  const label = projectFilterLabel(filter, tree, liveProjects);

  const toggleProject = (projectId: string) => {
    const next = new Set(selectedIds);
    if (next.has(projectId)) next.delete(projectId);
    else next.add(projectId);
    if (next.size === 0) onChange({ kind: 'all' });
    else onChange({ kind: 'projects', projectIds: [...next] });
  };

  return (
    <div ref={wrapRef} className={`px-pfilter px-pfilter--${placement}`}>
      <button
        type="button"
        className={`px-pfilter-btn${filter.kind !== 'all' ? ' px-pfilter-btn--on' : ''}`}
        data-testid="byproject-filter-btn"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((v) => !v)}
      >
        <Ic name="sliders" />
        <span className="px-pfilter-lbl">{label}</span>
        <Ic name="chevd" className="px-ic px-pfilter-chev" />
      </button>
      {filter.kind !== 'all' && (
        <button
          type="button"
          className="px-pfilter-clr"
          data-testid="byproject-filter-clear"
          aria-label={tr('Show all projects')}
          title={tr('Show all projects')}
          onClick={() => onChange({ kind: 'all' })}
        >
          <Ic name="x" />
        </button>
      )}
      {open && (
        <div
          className="px-pfilter-pop"
          role="dialog"
          aria-label={tr('Filter projects')}
          data-testid="byproject-filter-menu"
        >
          <button
            type="button"
            className={`px-pfilter-opt${filter.kind === 'all' ? ' px-pfilter-opt--on' : ''}`}
            data-testid="byproject-filter-all"
            onClick={() => {
              onChange({ kind: 'all' });
              setOpen(false);
            }}
          >
            <span>{tr('All projects')}</span>
            <span className="px-sec-cnt">{liveProjects.length}</span>
          </button>

          {visions.length > 0 && (
            <div className="px-pfilter-grp">
              <div className="px-pfilter-hd">{tr('By vision')}</div>
              <div className="px-pfilter-chips">
                {visions.map((v) => {
                  const active = filter.kind === 'vision' && filter.visionId === v.id;
                  return (
                    <button
                      key={v.id}
                      type="button"
                      className={`px-fchip${active ? ' px-fchip--on' : ''}`}
                      data-testid={`byproject-filter-vision-${v.id}`}
                      aria-pressed={active}
                      onClick={() => {
                        onChange(active ? { kind: 'all' } : { kind: 'vision', visionId: v.id });
                        setOpen(false);
                      }}
                    >
                      <span className="px-pfilter-vdot" style={{ background: v.hex }} aria-hidden="true" />
                      {v.title}
                      <span className="px-sec-cnt">{v.projectCount}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {liveProjects.length > 0 && (
            <div className="px-pfilter-grp">
              <div className="px-pfilter-hd">{tr('Specific projects')}</div>
              <div className="px-pfilter-list">
                {liveProjects.map((p) => {
                  const checked = selectedIds.has(p.id);
                  return (
                    <button
                      key={p.id}
                      type="button"
                      className={`px-pfilter-opt${checked ? ' px-pfilter-opt--on' : ''}`}
                      data-testid={`byproject-filter-proj-${p.id}`}
                      aria-pressed={checked}
                      onClick={() => toggleProject(p.id)}
                    >
                      <span className="px-pfilter-chk" aria-hidden="true">
                        {checked && <Ic name="check" />}
                      </span>
                      <ProjectDot tree={tree} projectId={p.id} testId={`filter-dot-${p.id}`} />
                      <span className="px-pfilter-name">{p.title}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function ProjectLegend({
  variant,
  tree,
  sections,
  unassignedCount,
  highlightedId,
  onJump,
  filter,
  navRef,
}: {
  variant: 'rail' | 'bar';
  /** The rail's row list, for the lens (useLegendLens). */
  navRef?: RefObject<HTMLElement | null>;
  tree: TreeIndex;
  sections: ReturnType<typeof legendSectionsForGroups>;
  unassignedCount: number;
  highlightedId: string | null;
  onJump: (targetId: string) => void;
  /** The project filter, shown in the card's head (outside the scroller so its menu isn't clipped). */
  filter: ReactNode;
}) {
  if (variant === 'bar') {
    const flatGroups = sections.flatMap((s) => s.groups);
    return (
      <nav
        className="px-proj-legend px-proj-legend--bar"
        aria-label={tr('Project legend')}
        data-testid="project-legend"
      >
        <span className="px-proj-legend-lbl">{tr('Projects')}</span>
        {filter}
        <div className="px-proj-legend-bar-items">
          <button
            type="button"
            className={`px-proj-legend-pill${highlightedId === 'unassigned' ? ' px-proj-legend-pill--on' : ''}`}
            data-testid="legend-item-unassigned"
            onClick={() => onJump('unassigned')}
          >
            <span>Unassigned</span>
            <span className="px-proj-legend-cnt">{unassignedCount}</span>
          </button>
          {flatGroups.map((g) => (
            <button
              key={g.project.id}
              type="button"
              className={`px-proj-legend-pill${highlightedId === g.project.id ? ' px-proj-legend-pill--on' : ''}`}
              data-testid={`legend-item-${g.project.id}`}
              onClick={() => onJump(g.project.id)}
            >
              <ProjectDot tree={tree} projectId={g.project.id} testId={`legend-dot-${g.project.id}`} />
              <span className="px-proj-legend-name">{g.project.title}</span>
              <span className="px-proj-legend-cnt">{g.tasks.length}</span>
            </button>
          ))}
        </div>
      </nav>
    );
  }

  return (
    <aside className="px-proj-legend-wrap" aria-label={tr('Project legend')}>
      <div className="px-proj-legend-head">
        <div className="px-proj-legend-hd">{tr('Projects')}</div>
        {filter}
      </div>
      <nav ref={navRef} className="px-proj-legend px-proj-legend--rail" data-testid="project-legend">
        {/* the lens's strips (useLegendLens); React renders none inside it */}
        <div className="px-proj-lens-layer" aria-hidden="true" />
        <button
          type="button"
          className={`px-proj-legend-item${highlightedId === 'unassigned' ? ' px-proj-legend-item--on' : ''}`}
          data-testid="legend-item-unassigned"
          data-lens-row="unassigned"
          onClick={() => onJump('unassigned')}
        >
          <span className="px-proj-legend-unassigned-dot" aria-hidden="true" />
          <span className="px-proj-legend-name">Unassigned</span>
          <span className="px-proj-legend-cnt">{unassignedCount}</span>
        </button>
        {sections.map((sec, idx) => (
          <div key={sec.visionId ?? `flat-${idx}`} className="px-proj-legend-sec">
            {sec.visionTitle && (
              <div className="px-proj-legend-v">
                {sec.hex && <span className="px-pfilter-vdot" style={{ background: sec.hex }} aria-hidden="true" />}
                <span>{sec.visionTitle}</span>
              </div>
            )}
            {sec.groups.map((g) => (
              <button
                key={g.project.id}
                type="button"
                className={`px-proj-legend-item${highlightedId === g.project.id ? ' px-proj-legend-item--on' : ''}`}
                data-testid={`legend-item-${g.project.id}`}
                data-lens-row={g.project.id}
                onClick={() => onJump(g.project.id)}
              >
                <ProjectDot tree={tree} projectId={g.project.id} testId={`legend-dot-${g.project.id}`} />
                <span className="px-proj-legend-name">{g.project.title}</span>
                <span className="px-proj-legend-cnt">{g.tasks.length}</span>
              </button>
            ))}
          </div>
        ))}
      </nav>
    </aside>
  );
}
