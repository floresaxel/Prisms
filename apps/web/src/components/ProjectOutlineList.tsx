/**
 * Plan › Projects › Outline and List: every project (after the filters), read two
 * ways. Both moved here from Plan › Roadmap, where they showed one roadmap; here
 * they show them all.
 *
 *   Outline  the tree as it is: each vision, its roadmaps, the outcomes each
 *            roadmap has to make true, and the projects delivering each one —
 *            plus the projects that deliver no outcome, and outcomes nothing
 *            delivers yet.
 *   List     one row per project: what it delivers, where it stands, how far
 *            along it is, what it waits on, its size, the time logged, its due date.
 *
 * Read-only: a click on a project's row drops its tasks open under it (and shuts
 * them again); its title text opens its details card (onSelect); a task's name
 * opens the task's card; a roadmap opens it on Plan › Roadmap (onOpenRoadmap).
 * With `templating`, a task's row can keep it as a template, and a project can add
 * a task from one.
 */
import { Fragment, useState, type ReactNode } from 'react';

import {
  descendantsOf,
  IMPLICIT_DEFAULT_ROADMAP_TITLE,
  incomingEdges,
  isImplicitDefaultRoadmap,
  outgoingEdges,
  taskStatus,
  type FactContext,
  type Instant,
  type Node,
  type TaskStatus,
  type TreeIndex,
} from '@prisms/core';
import { formatHorizon, Ic, readVisionHorizon, visionColorOf, visionHex } from '@prisms/ui';

import { formatShortDate, sizeLabel, STANDING_LABEL, type ProjectOverview, type ProjectStanding } from '../projects-model';
import { readOutcomes, type FlowOutcome } from '../roadmap-flow';
import { shortMinutes } from '../vision-shape';

import { ORing } from './OutcomeRing';
import { ProjectEmblem } from './ProjectEmblem';
import { Term } from './Term';
import { SlideOpen } from './SlideOpen';
import { TaskOpenLink } from './TaskDetail';
import { AddFromTemplate, SaveAsTemplate, type TemplateTools } from './TaskTemplates';
import { VisionMark } from './VisionMark';
import { tr } from '../terms';

const plural = (n: number, w: string) => tr(`${n} ${w}${n === 1 ? '' : 's'}`);
const roadmapName = (r: Node) => (isImplicitDefaultRoadmap(r) ? IMPLICIT_DEFAULT_ROADMAP_TITLE : r.title);
const outcomeName = (o: FlowOutcome) => o.name || o.statement || tr('Untitled outcome');
/** The share of tasks done across some projects, 0–100. */
const pctOf = (ps: readonly ProjectOverview[]) => {
  const tasks = ps.reduce((n, p) => n + p.tasks, 0);
  return tasks ? Math.round((ps.reduce((n, p) => n + p.doneTasks, 0) / tasks) * 100) : 0;
};
const PILL: Record<ProjectStanding, string> = { active: 'now', blocked: 'warn', ready: 'wait', empty: 'wait', done: 'done' };

function Warn() {
  return (
    <svg className="px-rf-warn" width={12} height={12} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 3l10 18H2z" />
      <path d="M12 10v5" />
    </svg>
  );
}

/** Which projects have their tasks dropped open. */
function useExpanded() {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = (id: string) =>
    setOpen((cur) => {
      const next = new Set(cur);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  return [open, toggle] as const;
}

/** A project's live tasks (obsolete ones not), open first, each group in the project's own order. */
function tasksOf(tree: TreeIndex, projectId: string): Node[] {
  const tasks = descendantsOf(tree, projectId).filter((n) => n.node_type === 'task' && n.completion_disposition !== 'obsolete');
  return [...tasks.filter((t) => t.completed_at === null), ...tasks.filter((t) => t.completed_at !== null)];
}

/**
 * What a task's row in the drop-down reads besides its name: where it stands,
 * the time logged on it, and what links it to other work.
 */
export interface TaskFacts {
  /** Status and dependency edges come from here (`taskStatus`, `edgeIndex`). */
  readonly ctx: FactContext;
  readonly now: Instant;
  /** Minutes logged per task (split-focus shares respected). */
  readonly loggedMinutes: ReadonlyMap<string, number>;
}

const STATUS: Record<TaskStatus, { label: string; tone: string }> = {
  done: { label: 'Done', tone: 'done' },
  ongoing: { label: 'In progress', tone: 'now' },
  blocked: { label: 'Blocked', tone: 'warn' },
  scheduled: { label: 'Scheduled', tone: 'wait' },
  prioritized: { label: 'Prioritized', tone: 'wait' },
  available: { label: 'Ready', tone: 'wait' },
};

/** Live nodes on the far side of some edges, leaving out deleted ones. */
const liveEnds = (ctx: FactContext, ids: readonly string[]) => ids.map((id) => ctx.tree.byId.get(id)).filter((n): n is Node => n !== undefined);

/** The tasks a project holds, dropped open under its row. */
function ProjectTasks({
  tree,
  project,
  todayDate,
  facts,
  templating,
}: {
  tree: TreeIndex;
  project: ProjectOverview;
  todayDate: string;
  facts: TaskFacts;
  templating?: TemplateTools;
}) {
  const tasks = tasksOf(tree, project.id);
  // a finished project takes no new tasks until it is reopened
  const foot = templating && project.standing !== 'done' && (
    <div className="px-pj-tasks-foot">
      <AddFromTemplate tools={templating} projectId={project.id} testId={`pj-tpl-add-to-${project.id}`} />
    </div>
  );
  if (tasks.length === 0) {
    return (
      <>
        <p className="px-pj-tasks-empty" data-testid={`pj-tasks-${project.id}`}>
          {tr('No tasks yet.')}
        </p>
        {foot}
      </>
    );
  }
  const { ctx, now, loggedMinutes } = facts;
  return (
    <>
      <ul className={`px-pj-tasks${templating ? ' px-pj-tasks--tpl' : ''}`} data-testid={`pj-tasks-${project.id}`}>
        {tasks.map((t) => {
          const done = t.completed_at !== null;
          const status = STATUS[taskStatus(t, ctx, now)];
          const logged = Math.round(loggedMinutes.get(t.id) ?? 0);
          const estimate = t.estimate_minutes !== null && t.estimate_minutes > 0 ? t.estimate_minutes : null;
          // waits on: what has to finish first and has not yet; unlocks: what waits on this
          const waits = liveEnds(ctx, incomingEdges(ctx.edgeIndex, t.id).map((e) => e.predecessor_id)).filter((n) => n.completed_at === null);
          const unlocks = liveEnds(ctx, outgoingEdges(ctx.edgeIndex, t.id).map((e) => e.successor_id));
          const late = !done && t.due_date !== null && t.due_date < todayDate;
          return (
            <li key={t.id} className={`px-pj-task${done ? ' px-pj-task--done' : ''}`} data-testid={`pj-task-${t.id}`}>
              <span className="px-pj-task-mark" aria-label={done ? 'Done' : 'Open'}>
                {done && <Ic name="check" />}
              </span>
              <span className="px-pj-task-name" title={t.title || undefined}>
                <TaskOpenLink taskId={t.id} className="px-pj-task-t" testId={`pj-task-open-${t.id}`}>
                  {t.title || tr('Untitled task')}
                </TaskOpenLink>
              </span>
              <span className="px-pj-task-c">
                <span className={`px-pj-pill px-pj-pill--${status.tone}`} data-testid={`pj-task-state-${t.id}`}>
                  {status.label}
                </span>
              </span>
              <span className="px-pj-task-c px-pj-num" data-testid={`pj-task-logged-${t.id}`} title={estimate ? 'Logged / estimated' : 'Logged'}>
                <span>
                  {logged > 0 ? shortMinutes(logged) : '–'}
                  {estimate !== null && <span className="px-pj-faint"> / {shortMinutes(estimate)}</span>}
                </span>
              </span>
              <span className={`px-pj-task-c px-pj-num${late ? ' px-due--past' : ''}`} data-testid={`pj-task-due-${t.id}`} title="Due">
                {t.due_date ? formatShortDate(t.due_date) : <span className="px-pj-faint">–</span>}
              </span>
              <span className="px-pj-task-c px-pj-task-links" data-testid={`pj-task-links-${t.id}`}>
                {waits.length > 0 && (
                  <span className="px-pj-meta px-pj-meta--warn" title={`Waits on ${waits.map((n) => n.title).join(', ')}`}>
                    <Ic name="lock" />
                    <Term of={(t) => t.pd.waitsFor} /> {waits.length}
                  </span>
                )}
                {unlocks.length > 0 && (
                  <span className="px-pj-meta" title={`Unlocks ${unlocks.map((n) => n.title).join(', ')}`}>
                    <Ic name="net" />
                    <Term of={(t) => t.pd.unlocks} /> {unlocks.length}
                  </span>
                )}
              </span>
              {templating && (
                <span className="px-pj-task-c">
                  <SaveAsTemplate tools={templating} taskId={t.id} title={t.title} />
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {foot}
    </>
  );
}

/** A project's title: the one place on its row that opens the details card. */
function ProjectTitle({ project, className, onSelect }: { project: ProjectOverview; className: string; onSelect: (id: string) => void }) {
  return (
    <button
      type="button"
      className={className}
      data-testid={`pj-title-${project.id}`}
      aria-haspopup="dialog"
      title={tr('Open project details')}
      onClick={(e) => {
        e.stopPropagation();
        onSelect(project.id);
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      {project.node.title}
    </button>
  );
}

interface RoadmapBranch {
  roadmap: Node | null;
  outcomes: readonly FlowOutcome[];
  projects: ProjectOverview[];
}
interface VisionBranch {
  vision: Node | null;
  roadmaps: RoadmapBranch[];
}

/** Vision → roadmap → projects, in the portfolio's order; only branches that hold a shown project. */
function treeOf(projects: readonly ProjectOverview[], visions: readonly Node[], roadmaps: readonly Node[]): VisionBranch[] {
  const byRoadmap = new Map<string, ProjectOverview[]>();
  for (const p of projects) {
    const k = p.roadmap?.id ?? '';
    const list = byRoadmap.get(k);
    if (list) list.push(p);
    else byRoadmap.set(k, [p]);
  }
  const branch = (r: Node | null): RoadmapBranch | null => {
    const ps = byRoadmap.get(r?.id ?? '');
    return ps?.length ? { roadmap: r, outcomes: r ? readOutcomes(r.attributes) : [], projects: ps } : null;
  };
  const known = new Set(visions.map((v) => v.id));
  const out: VisionBranch[] = visions.map((v) => ({
    vision: v,
    roadmaps: roadmaps.filter((r) => r.parent_id === v.id).map(branch).filter((b): b is RoadmapBranch => b !== null),
  }));
  const orphans = [
    ...roadmaps.filter((r) => !r.parent_id || !known.has(r.parent_id)).map(branch),
    branch(null),
  ].filter((b): b is RoadmapBranch => b !== null);
  out.push({ vision: null, roadmaps: orphans });
  return out.filter((v) => v.roadmaps.length > 0);
}

// --- Outline -------------------------------------------------------------------

export function ProjectOutline({
  projects,
  all = projects,
  visions,
  roadmaps,
  nodes,
  todayDate,
  facts,
  templating,
  selectedId,
  onSelect,
  onOpenRoadmap,
}: {
  /** The projects to show (after the filters). */
  projects: readonly ProjectOverview[];
  /**
   * Every project, filtered or not: what an outcome and a roadmap count. A filter
   * hides projects, it does not make an outcome that something delivers read as a gap.
   */
  all?: readonly ProjectOverview[];
  visions: readonly Node[];
  roadmaps: readonly Node[];
  /** Where each project's tasks are read from. */
  nodes: TreeIndex;
  todayDate: string;
  /** What each task's row reads: its state, time logged and links. */
  facts: TaskFacts;
  templating?: TemplateTools;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onOpenRoadmap?: (id: string) => void;
}) {
  const tree = treeOf(projects, visions, roadmaps);
  const [expanded, toggle] = useExpanded();
  const row = (p: ProjectOverview) => {
    const isOpen = expanded.has(p.id);
    return (
      <li key={p.id}>
        <div
          role="button"
          tabIndex={0}
          className={`px-pj-ol-r px-pj-ol-r--p${selectedId === p.id ? ' px-pj-ol-r--sel' : ''}`}
          data-testid={`pj-outline-${p.id}`}
          aria-expanded={isOpen}
          aria-controls={`pj-ol-tasks-${p.id}`}
          title={isOpen ? tr('Hide its tasks') : tr('Show its tasks')}
          onClick={() => toggle(p.id)}
          onKeyDown={(e) => {
            if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
              e.preventDefault();
              toggle(p.id);
            }
          }}
        >
          <span className={`px-pj-chev${isOpen ? ' px-pj-chev--open' : ''}`} aria-hidden="true">
            <Ic name="chevr" />
          </span>
          <ProjectEmblem color={p.visionHex} pct={p.pct} standing={p.standing} size={14} />
          <ProjectTitle project={p} className="px-pj-ol-t" onSelect={onSelect} />
          <small>
            {STANDING_LABEL[p.standing].toLowerCase()}
            {p.standing !== 'done' && p.tasks > 0 ? ` · ${p.doneTasks}/${p.tasks} · ${p.pct}%` : ''}
          </small>
        </div>
        <SlideOpen open={isOpen} id={`pj-ol-tasks-${p.id}`} className="px-pj-ol-drop">
          <ProjectTasks tree={nodes} project={p} todayDate={todayDate} facts={facts} templating={templating} />
        </SlideOpen>
      </li>
    );
  };
  const roadmapItem = (b: RoadmapBranch): ReactNode => {
    const r = b.roadmap;
    const lanes: ReactNode[] = [];
    if (b.outcomes.length > 0) {
      for (const o of b.outcomes) {
        const ps = b.projects.filter((p) => p.outcome?.id === o.id);
        const delivering = all.filter((p) => p.roadmap?.id === r?.id && p.outcome?.id === o.id);
        const count = delivering.length;
        const done = delivering.filter((p) => p.standing === 'done').length;
        // filtered out, not missing: an outcome only reads as a gap when nothing at all delivers it
        if (ps.length === 0 && count > 0) continue;
        lanes.push(
          <li key={o.id}>
            <div className={`px-pj-ol-r px-pj-ol-r--o${count ? '' : ' px-pj-ol-r--gap'}`} data-testid={`pj-outline-outcome-${o.id}`} title={o.statement || undefined}>
              <ORing frac={count ? done / count : 0} warn={!count} size={12} />
              <b>{outcomeName(o)}</b>
              <small>{count ? `${done}/${count} done` : 'nothing delivers this'}</small>
            </div>
            {ps.length > 0 && <ul>{ps.map(row)}</ul>}
          </li>,
        );
      }
      const none = b.projects.filter((p) => !p.outcome || !b.outcomes.some((o) => o.id === p.outcome!.id));
      if (none.length > 0) {
        lanes.push(
          <li key="none">
            <div className="px-pj-ol-r px-pj-ol-r--o px-pj-ol-r--gap" data-testid={`pj-outline-none-${r?.id ?? 'none'}`}>
              <Warn />
              <b>{tr('Not delivering an outcome')}</b>
            </div>
            <ul>{none.map(row)}</ul>
          </li>,
        );
      }
    }
    return (
      <li key={r?.id ?? 'none'}>
        {r ? (
          <button type="button" className="px-pj-ol-r" data-testid={`pj-outline-roadmap-${r.id}`} title={tr('Open on Plan › Roadmaps')} onClick={() => onOpenRoadmap?.(r.id)}>
            <Ic name="route" />
            <b>{roadmapName(r)}</b>
            <small>
              {pctOf(all.filter((p) => p.roadmap?.id === r.id))}% · {plural(all.filter((p) => p.roadmap?.id === r.id).length, 'project')}
            </small>
          </button>
        ) : (
          <div className="px-pj-ol-r">
            <Ic name="route" />
            <b>{tr('No roadmap')}</b>
            <small>{plural(b.projects.length, 'project')}</small>
          </div>
        )}
        <ul>{lanes.length > 0 ? lanes : b.projects.map(row)}</ul>
      </li>
    );
  };
  return (
    <div className="px-pj-ov" data-testid="pj-outline">
      <div className="px-pj-ov-h">
        <h3>Outline</h3>
        <span>{tr('Each vision, the outcomes its roadmaps have to make true, and what delivers each.')}</span>
      </div>
      <ul className="px-pj-ol">
        {tree.map((v) => {
          const hex = visionHex(visionColorOf(v.vision ?? undefined));
          const horizon = v.vision ? formatHorizon(readVisionHorizon(v.vision.attributes)) : '';
          return (
            <li key={v.vision?.id ?? 'none'}>
              <div className="px-pj-ol-r px-pj-ol-r--v" data-testid={`pj-outline-vision-${v.vision?.id ?? 'none'}`}>
                <VisionMark hex={hex} />
                <b>{v.vision ? v.vision.title : tr('No vision')}</b>
                {horizon && <small>{horizon}</small>}
              </div>
              <ul>{v.roadmaps.map(roadmapItem)}</ul>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// --- List ----------------------------------------------------------------------

export function ProjectList({
  projects,
  byId,
  nodes,
  todayDate,
  facts,
  templating,
  selectedId,
  onSelect,
}: {
  projects: readonly ProjectOverview[];
  byId: ReadonlyMap<string, ProjectOverview>;
  /** Where each project's tasks are read from. */
  nodes: TreeIndex;
  todayDate: string;
  /** What each task's row reads: its state, time logged and links. */
  facts: TaskFacts;
  templating?: TemplateTools;
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const [expanded, toggle] = useExpanded();
  return (
    <div className="px-pj-ov" data-testid="pj-list">
      <div className="px-pj-ov-h">
        <h3>List</h3>
        <span>{plural(projects.length, 'project')}, one row each.</span>
      </div>
      <div className="px-pj-tbl-wrap">
        <table className="px-pj-tbl">
          <thead>
            <tr>
              <th>{tr('Project')}</th>
              <th>{tr('Roadmap')}</th>
              <th>Delivers</th>
              <th>State</th>
              <th>Progress</th>
              <th>
                <Term of={(t) => t.pd.waitsFor} />
              </th>
              <th>
                <Term of={(t) => t.pd.size} />
              </th>
              <th>Logged</th>
              <th>Due</th>
            </tr>
          </thead>
          <tbody>
            {projects.map((p) => {
              const hasOutcomes = p.roadmap ? readOutcomes(p.roadmap.attributes).length > 0 : false;
              const waits = p.blockedBy.map((id) => byId.get(id)?.node.title).filter((t): t is string => !!t);
              const due = p.span.end;
              const late = p.scheduleHealth === 'overdue';
              const isOpen = expanded.has(p.id);
              return (
                <Fragment key={p.id}>
                  <tr
                    className={`px-pj-tr${selectedId === p.id ? ' px-pj-tr--sel' : ''}${isOpen ? ' px-pj-tr--open' : ''}`}
                    data-testid={`pj-row-${p.id}`}
                    tabIndex={0}
                    aria-selected={selectedId === p.id}
                    aria-expanded={isOpen}
                    aria-controls={`pj-tbl-tasks-${p.id}`}
                    title={isOpen ? tr('Hide its tasks') : tr('Show its tasks')}
                    onClick={() => toggle(p.id)}
                    onKeyDown={(e) => {
                      if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                        e.preventDefault();
                        toggle(p.id);
                      }
                    }}
                  >
                    <td className="px-pj-td-t">
                      <span>
                        <span className={`px-pj-chev${isOpen ? ' px-pj-chev--open' : ''}`} aria-hidden="true">
                          <Ic name="chevr" />
                        </span>
                        <ProjectEmblem color={p.visionHex} pct={p.pct} standing={p.standing} size={13} />
                        <ProjectTitle project={p} className="px-pj-td-title" onSelect={onSelect} />
                        {p.overBudgetMinutes > 0 && p.standing !== 'done' && (
                          <span
                            className="px-pj-meta px-pj-meta--over"
                            data-testid={`pj-row-over-budget-${p.id}`}
                            title={`${tr('Tasks estimated ')}${shortMinutes(p.overBudgetMinutes)} past the strict hours budget`}
                            aria-label={tr('Tasks estimated past the strict hours budget')}
                          >
                            <Ic name="alert" />
                          </span>
                        )}
                      </span>
                    </td>
                    <td>
                      {p.roadmap ? (
                        <span className="px-pj-td-rm">
                          <VisionMark hex={p.visionHex} />
                          {roadmapName(p.roadmap)}
                        </span>
                      ) : (
                        <span className="px-pj-faint">–</span>
                      )}
                    </td>
                    <td>
                      {p.outcome ? (
                        outcomeName(p.outcome)
                      ) : hasOutcomes ? (
                        <span className="px-pj-pill px-pj-pill--warn">
                          <Warn /> None
                        </span>
                      ) : (
                        <span className="px-pj-faint">–</span>
                      )}
                    </td>
                    <td>
                      <span className={`px-pj-pill px-pj-pill--${PILL[p.standing]}`}>{STANDING_LABEL[p.standing]}</span>
                    </td>
                    <td>
                      <span className="px-pj-pbar">
                        <i style={{ width: `${p.pct}%` }} />
                      </span>
                      <span className="px-pj-num">{p.pct}%</span>
                    </td>
                    <td className="px-pj-td-wait">{waits.length ? waits.join(', ') : <span className="px-pj-faint">–</span>}</td>
                    <td className="px-pj-num">{sizeLabel(p.details.size) || '–'}</td>
                    <td className="px-pj-num">{p.loggedMinutes > 0 ? shortMinutes(p.loggedMinutes) : '–'}</td>
                    <td className={`px-pj-num${late ? ' px-due--past' : ''}`}>{due ? formatShortDate(due) : '–'}</td>
                  </tr>
                  <tr className="px-pj-tr-x">
                    <td colSpan={9}>
                      <SlideOpen open={isOpen} id={`pj-tbl-tasks-${p.id}`} className="px-pj-tbl-drop">
                        <ProjectTasks tree={nodes} project={p} todayDate={todayDate} facts={facts} templating={templating} />
                      </SlideOpen>
                    </td>
                  </tr>
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      {projects.length === 0 && <p className="px-pj-ov-empty">{tr('No projects match these filters.')}</p>}
    </div>
  );
}
