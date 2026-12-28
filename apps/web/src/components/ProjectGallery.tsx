/**
 * Plan › Projects › Gallery: one quiet card per project, grouped under the
 * platform's section headers (by vision, by state, or not at all). A card is the
 * project itself — its pentagon, where it sits, its name, where it stands, how
 * much is done, and a line of facts (milestones, window, links between
 * projects, tags) — never its task list. Clicking a card opens its details.
 */
import type { Node } from '@prisms/core';
import { Ic } from '@prisms/ui';

import {
  formatDateRange,
  groupProjectsByStanding,
  groupProjectsByVision,
  relativeDueText,
  standingText,
  type ProjectGroup,
  type ProjectOverview,
  type ProjectStanding,
} from '../projects-model';
import { shortMinutes } from '../vision-shape';
import { ProjectEmblem } from './ProjectEmblem';
import { Term } from './Term';
import { RunningDot } from './RunningDot';
import { VisionMark } from './VisionMark';
import { tr } from '../terms';

export type GalleryGroupMode = 'vision' | 'standing' | 'none';

/**
 * The states worth a tag on a card. "In progress" needs none — the bar says it —
 * and a project with no tasks says so where its progress would be.
 */
const CARD_TAG: Partial<Record<ProjectStanding, string>> = {
  blocked: 'red',
  ready: 'teal',
  done: 'green',
  aside: 'grey',
};

function ProjectCard({
  project,
  selected,
  todayDate,
  onSelect,
}: {
  project: ProjectOverview;
  selected: boolean;
  todayDate: string;
  onSelect: (id: string) => void;
}) {
  const done = project.standing === 'done';
  const dateText = formatDateRange(project.span.start, project.span.end);
  const dueRel = relativeDueText(project.span.end, todayDate, done);
  const doneMilestones = project.milestones.filter((m) => m.done).length;
  const tagTone = CARD_TAG[project.standing];
  const health =
    project.scheduleHealth === 'overdue'
      ? ' px-pj-meta--over'
      : project.scheduleHealth === 'due_soon' || project.scheduleHealth === 'behind'
        ? ' px-pj-meta--warn'
        : '';
  const crumb = [project.roadmap?.title ?? tr('No roadmap'), project.outcome?.name].filter(Boolean).join(' · ');

  return (
    <button
      type="button"
      className={`px-pj-card${selected ? ' px-pj-card--sel' : ''}${done ? ' px-pj-card--done' : ''}`}
      style={{ ['--pj-c' as string]: project.visionHex }}
      data-testid={`pj-card-${project.id}`}
      aria-pressed={selected}
      onClick={() => onSelect(project.id)}
    >
      <span className="px-pj-card-top">
        <ProjectEmblem color={project.visionHex} pct={project.pct} standing={project.standing} size={18} />
        <span className="px-pj-card-crumb">{crumb}</span>
        <RunningDot running={project.isRunning && !done} />
        {project.overBudgetMinutes > 0 && !done && (
          <span
            className="px-pj-meta px-pj-meta--over"
            data-testid={`pj-card-over-budget-${project.id}`}
            title={`${tr('Tasks estimated ')}${shortMinutes(project.overBudgetMinutes)} past the strict hours budget`}
            aria-label={tr('Tasks estimated past the strict hours budget')}
          >
            <Ic name="alert" />
          </span>
        )}
        {project.details.size && (
          <span className="px-pj-size" title={`Rough size: ${project.details.size}`}>
            {project.details.size}
          </span>
        )}
        {tagTone && <span className={`px-tag px-tag--${tagTone}`}>{standingText(project)}</span>}
      </span>

      <span className="px-pj-card-name">{project.node.title || tr('Untitled project')}</span>
      {project.details.statusNote && <span className="px-pj-card-pulse">{project.details.statusNote}</span>}
      {project.details.doneWhen && (
        <span className="px-pj-card-done" title="Done when">
          <Ic name="check" />
          {project.details.doneWhen}
        </span>
      )}

      <span className="px-pj-card-progress">
        <span className="px-pj-track">
          <span style={{ width: `${done ? 100 : project.exactPct}%` }} />
        </span>
        <span className="px-pj-card-metrics">
          {project.tasks === 0 && !done ? (
            <span>{tr('No tasks yet')}</span>
          ) : (
            <>
              <b>{project.pct}%</b>
              <span>
                {project.doneTasks}/{project.tasks} tasks
              </span>
            </>
          )}
          <span className="px-grow" />
          {project.loggedMinutes > 0 && <span>{shortMinutes(project.loggedMinutes)} logged</span>}
          {project.openMinutes > 0 && !done && <span>{shortMinutes(project.openMinutes)} left</span>}
        </span>
      </span>

      {(project.milestones.length > 0 ||
        dateText ||
        project.blockedBy.length > 0 ||
        project.unblocks.length > 0 ||
        (project.priorityScore ?? 0) > 0 ||
        project.details.links.length > 0 ||
        project.details.tags.length > 0) && (
        <span className="px-pj-card-foot">
          {project.milestones.length > 0 && (
            <span className="px-pj-meta" title={`${doneMilestones} of ${project.milestones.length}${tr(' milestones reached')}`}>
              <span className="px-pj-beads" aria-hidden="true">
                {project.milestones.slice(0, 6).map((m) => (
                  <ProjectEmblem key={m.id} color={project.visionHex} pct={m.pct} standing={m.done ? 'done' : 'active'} size={9} />
                ))}
              </span>
              {doneMilestones}/{project.milestones.length}
            </span>
          )}
          {dateText && (
            <span className={`px-pj-meta${health}`}>
              <Ic name="cal" />
              {dueRel ?? dateText}
            </span>
          )}
          {project.blockedBy.length > 0 && (
            <span className="px-pj-meta px-pj-meta--warn">
              <Ic name="lock" />
              <Term of={(t) => t.pd.waitsFor} /> {project.blockedBy.length}
            </span>
          )}
          {project.unblocks.length > 0 && (
            <span className="px-pj-meta">
              <Ic name="net" />
              <Term of={(t) => t.pd.unlocks} /> {project.unblocks.length}
            </span>
          )}
          {project.priorityScore !== null && project.priorityScore > 0 && (
            <span className="px-pj-meta" title="Priority on the decision board">
              <Ic name="scale" />
              {project.priorityScore.toFixed(1)}
            </span>
          )}
          {project.details.links.length > 0 && (
            <span className="px-pj-meta" title={`${project.details.links.length} link${project.details.links.length === 1 ? '' : 's'}`}>
              <Ic name="link" />
              {project.details.links.length}
            </span>
          )}
          {project.details.tags.slice(0, 2).map((t) => (
            <span key={t} className="px-pj-tag">
              #{t}
            </span>
          ))}
          {project.details.tags.length > 2 && <span className="px-pj-meta">+{project.details.tags.length - 2}</span>}
        </span>
      )}
    </button>
  );
}

export function ProjectGallery({
  projects,
  visions,
  roadmaps,
  groupBy,
  selectedId,
  todayDate,
  onSelect,
  onAddInVision,
}: {
  projects: readonly ProjectOverview[];
  visions: readonly Node[];
  roadmaps: readonly Node[];
  groupBy: GalleryGroupMode;
  selectedId: string | null;
  todayDate: string;
  onSelect: (id: string) => void;
  onAddInVision?: (roadmapId: string) => void;
}) {
  if (projects.length === 0) {
    return (
      <p className="px-pj-none" data-testid="pj-gallery-empty">
        {tr('No projects match these filters.')}
      </p>
    );
  }

  const groups: ProjectGroup[] =
    groupBy === 'vision'
      ? groupProjectsByVision(projects, visions)
      : groupBy === 'standing'
        ? groupProjectsByStanding(projects)
        : [{ key: 'all', label: '', projects }];

  const firstRoadmapInVision = (visionId: string) => roadmaps.find((r) => r.parent_id === visionId)?.id ?? null;

  return (
    <div className="px-pj-gallery" data-testid="pj-gallery">
      {groups.map((g) => {
        const avg = g.projects.length > 0 ? Math.round(g.projects.reduce((s, p) => s + p.pct, 0) / g.projects.length) : 0;
        const addRoadmapId = g.vision && onAddInVision ? firstRoadmapInVision(g.vision.id) : null;
        return (
          <section key={g.key} className="px-pj-group" data-testid={`pj-group-${g.key}`}>
            {g.label && (
              <div className="px-sec">
                {g.color && <VisionMark hex={g.color} />}
                {g.label}
                <span className="px-sec-cnt">
                  {g.projects.length}
                  {groupBy === 'vision' && ` · ${avg}% done`}
                </span>
                <span className="px-sec-ln" />
                {addRoadmapId && onAddInVision && (
                  <button type="button" className="px-pj-sec-add" onClick={() => onAddInVision(addRoadmapId)}>
                    <Ic name="plus" /> {tr('Project')}
                  </button>
                )}
              </div>
            )}
            <div className="px-pj-grid">
              {g.projects.map((p) => (
                <ProjectCard key={p.id} project={p} selected={p.id === selectedId} todayDate={todayDate} onSelect={onSelect} />
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}
