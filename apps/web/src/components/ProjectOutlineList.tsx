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
 * Read-only: a project opens its details card (onSelect), a roadmap opens it on
 * Plan › Roadmap (onOpenRoadmap).
 */
import type { ReactNode } from 'react';

import { IMPLICIT_DEFAULT_ROADMAP_TITLE, isImplicitDefaultRoadmap, type Node } from '@prisms/core';
import { formatHorizon, Ic, readVisionHorizon, visionColorOf, visionHex } from '@prisms/ui';

import { formatShortDate, sizeLabel, STANDING_LABEL, type ProjectOverview, type ProjectStanding } from '../projects-model';
import { readOutcomes, type FlowOutcome } from '../roadmap-flow';
import { shortMinutes } from '../vision-shape';

import { ORing } from './OutcomeRing';
import { ProjectEmblem } from './ProjectEmblem';
import { VisionMark } from './VisionMark';

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const roadmapName = (r: Node) => (isImplicitDefaultRoadmap(r) ? IMPLICIT_DEFAULT_ROADMAP_TITLE : r.title);
const outcomeName = (o: FlowOutcome) => o.name || o.statement || 'Untitled outcome';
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
  selectedId: string | null;
  onSelect: (id: string) => void;
  onOpenRoadmap?: (id: string) => void;
}) {
  const tree = treeOf(projects, visions, roadmaps);
  const row = (p: ProjectOverview) => (
    <li key={p.id}>
      <button
        type="button"
        className={`px-pj-ol-r${selectedId === p.id ? ' px-pj-ol-r--sel' : ''}`}
        data-testid={`pj-outline-${p.id}`}
        aria-pressed={selectedId === p.id}
        onClick={() => onSelect(p.id)}
      >
        <ProjectEmblem color={p.visionHex} pct={p.pct} standing={p.standing} size={14} />
        <span className="px-pj-ol-t">{p.node.title}</span>
        <small>
          {STANDING_LABEL[p.standing].toLowerCase()}
          {p.standing !== 'done' && p.tasks > 0 ? ` · ${p.pct}%` : ''}
        </small>
      </button>
    </li>
  );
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
              <b>Not delivering an outcome</b>
            </div>
            <ul>{none.map(row)}</ul>
          </li>,
        );
      }
    }
    return (
      <li key={r?.id ?? 'none'}>
        {r ? (
          <button type="button" className="px-pj-ol-r" data-testid={`pj-outline-roadmap-${r.id}`} title="Open on Plan › Roadmaps" onClick={() => onOpenRoadmap?.(r.id)}>
            <Ic name="route" />
            <b>{roadmapName(r)}</b>
            <small>
              {pctOf(all.filter((p) => p.roadmap?.id === r.id))}% · {plural(all.filter((p) => p.roadmap?.id === r.id).length, 'project')}
            </small>
          </button>
        ) : (
          <div className="px-pj-ol-r">
            <Ic name="route" />
            <b>No roadmap</b>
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
        <span>Each vision, the outcomes its roadmaps have to make true, and what delivers each.</span>
      </div>
      <ul className="px-pj-ol">
        {tree.map((v) => {
          const hex = visionHex(visionColorOf(v.vision ?? undefined));
          const horizon = v.vision ? formatHorizon(readVisionHorizon(v.vision.attributes)) : '';
          return (
            <li key={v.vision?.id ?? 'none'}>
              <div className="px-pj-ol-r px-pj-ol-r--v" data-testid={`pj-outline-vision-${v.vision?.id ?? 'none'}`}>
                <VisionMark hex={hex} />
                <b>{v.vision ? v.vision.title : 'No vision'}</b>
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
  selectedId,
  onSelect,
}: {
  projects: readonly ProjectOverview[];
  byId: ReadonlyMap<string, ProjectOverview>;
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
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
              <th>Project</th>
              <th>Roadmap</th>
              <th>Delivers</th>
              <th>State</th>
              <th>Progress</th>
              <th>Waits on</th>
              <th>Size</th>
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
              return (
                <tr
                  key={p.id}
                  className={`px-pj-tr${selectedId === p.id ? ' px-pj-tr--sel' : ''}`}
                  data-testid={`pj-row-${p.id}`}
                  tabIndex={0}
                  aria-selected={selectedId === p.id}
                  onClick={() => onSelect(p.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSelect(p.id);
                    }
                  }}
                >
                  <td className="px-pj-td-t">
                    <span>
                      <ProjectEmblem color={p.visionHex} pct={p.pct} standing={p.standing} size={13} />
                      {p.node.title}
                      {p.overBudgetMinutes > 0 && p.standing !== 'done' && (
                        <span
                          className="px-pj-meta px-pj-meta--over"
                          data-testid={`pj-row-over-budget-${p.id}`}
                          title={`Tasks estimated ${shortMinutes(p.overBudgetMinutes)} past the strict hours budget`}
                          aria-label="Tasks estimated past the strict hours budget"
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
              );
            })}
          </tbody>
        </table>
      </div>
      {projects.length === 0 && <p className="px-pj-ov-empty">No projects match these filters.</p>}
    </div>
  );
}
