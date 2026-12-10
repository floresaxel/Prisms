/**
 * Plan › Projects › Gallery: sculptural project cards presenting the projects
 * themselves (identity, progress emblem, brief/done-when, effort & window,
 * milestone bead track, tags, and dependencies) — never task checklists.
 */
import { Ic } from '@prisms/ui';

import {
  formatDateRange,
  groupProjectsByStanding,
  groupProjectsByVision,
  relativeDueText,
  STANDING_LABEL,
  type ProjectGroup,
  type ProjectOverview,
} from '../projects-model';
import { shortMinutes } from '../vision-shape';
import { ProjectEmblem } from './ProjectEmblem';
import { VisionMark } from './VisionMark';
import type { Node } from '@prisms/core';

export type GalleryGroupMode = 'vision' | 'standing' | 'none';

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
  const dateText = formatDateRange(project.span.start, project.span.end);
  const dueRel = relativeDueText(project.span.end, todayDate, project.standing === 'done');
  const snippet = project.details.doneWhen || project.node.description.trim();
  const snippetKind = project.details.doneWhen ? 'Done when' : project.node.description.trim() ? 'Brief' : null;
  const doneMilestones = project.milestones.filter((m) => m.done).length;

  return (
    <button
      type="button"
      className={
        `px-pj-card px-pj-card--${project.standing}` +
        (selected ? ' px-pj-card--sel' : '') +
        (project.isRunning ? ' px-pj-card--run' : '')
      }
      style={{ ['--pj-c' as string]: project.visionHex }}
      data-testid={`pj-card-${project.id}`}
      aria-pressed={selected}
      onClick={() => onSelect(project.id)}
    >
      <div className="px-pj-card-glow" aria-hidden="true" />

      {/* Header: Pentagon progress emblem + Title + Provenance */}
      <div className="px-pj-card-head">
        <ProjectEmblem
          color={project.visionHex}
          pct={project.pct}
          standing={project.standing}
          size={36}
          isRunning={project.isRunning}
        />
        <div className="px-pj-card-titles">
          <div className="px-pj-card-crumb">
            <span>{project.roadmap?.title ?? 'No roadmap'}</span>
            {project.outcome && (
              <>
                <span className="px-pj-sep">·</span>
                <span className="px-pj-card-outcome">{project.outcome.name}</span>
              </>
            )}
          </div>
          <h3 className="px-pj-card-name">{project.node.title || 'Untitled project'}</h3>
        </div>
        <div className="px-pj-card-badges">
          {project.details.size && (
            <span className="px-pj-size" title={`Size: ${project.details.size}`}>
              {project.details.size}
            </span>
          )}
          <span className={`px-pj-pill px-pj-pill--${project.standing}`}>{STANDING_LABEL[project.standing]}</span>
        </div>
      </div>

      {/* Live status pulse note, if set */}
      {project.details.statusNote && (
        <div className="px-pj-card-pulse">
          <span className="px-pj-pulse-dot" aria-hidden="true" />
          <span>{project.details.statusNote}</span>
        </div>
      )}

      {/* Project identity snippet: Done when or Brief */}
      <div className="px-pj-card-body">
        {snippet ? (
          <p className="px-pj-card-snippet">
            {snippetKind && <span className="px-pj-card-kicker">{snippetKind}: </span>}
            {snippet}
          </p>
        ) : (
          <p className="px-pj-card-placeholder">Click to add a brief, definition of done, or target window…</p>
        )}
      </div>

      {/* Milestone bead track (visual checkpoints — never tasks) */}
      {project.milestones.length > 0 && (
        <div className="px-pj-card-beads" title={`${doneMilestones} of ${project.milestones.length} milestones finished`}>
          <span className="px-pj-beads-track" aria-hidden="true">
            {project.milestones.slice(0, 8).map((m) => (
              <span
                key={m.id}
                className={`px-pj-bead${m.done ? ' px-pj-bead--done' : m.pct > 0 ? ' px-pj-bead--mid' : ''}`}
                title={`${m.title} (${m.pct}%)`}
              />
            ))}
          </span>
          <span className="px-pj-beads-lbl">
            {doneMilestones}/{project.milestones.length} milestone{project.milestones.length === 1 ? '' : 's'}
          </span>
        </div>
      )}

      {/* Progress & effort composition bar */}
      <div className="px-pj-card-progress">
        <div className="px-pj-card-track">
          <span className="px-pj-card-fill" style={{ width: `${project.exactPct}%` }} />
        </div>
        <div className="px-pj-card-metrics">
          <span className="px-pj-card-pct">
            {project.tasks === 0 && project.standing !== 'done' ? 'No tasks yet' : `${project.pct}%`}
          </span>
          <span className="px-pj-card-effort">
            {project.loggedMinutes > 0 && <span>{shortMinutes(project.loggedMinutes)} logged</span>}
            {project.openMinutes > 0 && project.standing !== 'done' && (
              <span>{shortMinutes(project.openMinutes)} left</span>
            )}
            {project.budgetMinutes != null && project.loggedMinutes === 0 && project.openMinutes === 0 && (
              <span>{shortMinutes(project.budgetMinutes)} budget</span>
            )}
          </span>
        </div>
      </div>

      {/* Footer: window, dependencies, tags, priority */}
      <div className="px-pj-card-foot">
        {dateText && (
          <span
            className={
              `px-pj-meta-chip` +
              (project.scheduleHealth === 'overdue'
                ? ' px-pj-meta-chip--danger'
                : project.scheduleHealth === 'due_soon' || project.scheduleHealth === 'behind'
                  ? ' px-pj-meta-chip--warn'
                  : '')
            }
          >
            <Ic name="cal" />
            <span>{dueRel ?? dateText}</span>
          </span>
        )}
        {project.blockedBy.length > 0 && (
          <span className="px-pj-meta-chip px-pj-meta-chip--warn">
            Waits on {project.blockedBy.length}
          </span>
        )}
        {project.unblocks.length > 0 && (
          <span className="px-pj-meta-chip">
            Unlocks {project.unblocks.length}
          </span>
        )}
        {project.priorityScore !== null && (
          <span className="px-pj-meta-chip px-pj-meta-chip--score" title="Decision board priority score">
            <Ic name="scale" />
            <span>{project.priorityScore.toFixed(1)}</span>
          </span>
        )}
        {project.details.tags.slice(0, 2).map((t) => (
          <span key={t} className="px-pj-card-tag">
            #{t}
          </span>
        ))}
        {project.details.tags.length > 2 && <span className="px-pj-card-tag">+{project.details.tags.length - 2}</span>}
        {project.details.links.length > 0 && (
          <span className="px-pj-meta-chip px-pj-meta-chip--quiet" title={`${project.details.links.length} resource link(s)`}>
            <Ic name="link" />
            <span>{project.details.links.length}</span>
          </span>
        )}
      </div>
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
      <div className="px-pj-empty-filter" data-testid="pj-gallery-empty">
        <p>No projects match these filters.</p>
      </div>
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
        const visionPct =
          g.projects.length > 0
            ? Math.round(g.projects.reduce((s, p) => s + p.pct, 0) / g.projects.length)
            : 0;
        const addRoadmapId = g.vision && onAddInVision ? firstRoadmapInVision(g.vision.id) : null;

        return (
          <section key={g.key} className="px-pj-group" data-testid={`pj-group-${g.key}`}>
            {g.label && (
              <header className="px-pj-group-head">
                {g.color && <VisionMark hex={g.color} />}
                <h2>{g.label}</h2>
                {g.subtitle && <span className="px-pj-group-sub">{g.subtitle}</span>}
                {groupBy === 'vision' && (
                  <span className="px-pj-group-avg">{visionPct}% avg</span>
                )}
                {addRoadmapId && onAddInVision && (
                  <button
                    type="button"
                    className="px-btn px-btn--sm px-btn--ghost px-pj-group-add"
                    onClick={() => onAddInVision(addRoadmapId)}
                  >
                    <Ic name="plus" /> Add project
                  </button>
                )}
              </header>
            )}
            <div className="px-pj-grid">
              {g.projects.map((p) => (
                <ProjectCard
                  key={p.id}
                  project={p}
                  selected={p.id === selectedId}
                  todayDate={todayDate}
                  onSelect={onSelect}
                />
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}
