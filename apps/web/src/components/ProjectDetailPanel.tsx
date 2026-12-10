/**
 * Project Details & Editor Panel (Plan › Projects).
 *
 * Clicking any project across Gallery, Landscape, Timeline, or Decisions opens
 * this inspector to view and edit EVERY aspect of the project itself — title,
 * standing/completion, current pulse, brief, definition of done, owning roadmap
 * & outcome, rough size, start/target dates, hours budget, milestones
 * (checkpoints), project-to-project dependencies, tags, and external links.
 *
 * Every edit writes straight through Prisms' local-first commands so changes
 * appear instantly and sync cleanly offline.
 */
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';

import {
  childrenOf,
  initialSortOrder,
  sortOrderBetween,
  type Edge,
  type Node,
  type TreeIndex,
} from '@prisms/core';
import { Ic, newId, type PrismsCommands } from '@prisms/ui';

import { formatMinutes, loggedText } from '../format';
import {
  normalizeProjectTags,
  relativeDueText,
  sanitizeProjectUrl,
  STANDING_LABEL,
  withProjectDetails,
  type ProjectDetails,
  type ProjectLink,
  type ProjectOverview,
  type ProjectsPortfolio,
} from '../projects-model';
import { PROJECT_SIZES, reaches, readOutcomes, type ProjectSize } from '../roadmap-flow';
import { shortMinutes } from '../vision-shape';
import { ProjectEmblem } from './ProjectEmblem';
import { VisionMark } from './VisionMark';

/** Blur-commit text input that stays synced with remote updates unless focused. */
function CommitField({
  id,
  value,
  placeholder,
  label,
  multiline,
  rows = 3,
  className,
  onCommit,
}: {
  id: string;
  value: string;
  placeholder?: string;
  label: string;
  multiline?: boolean;
  rows?: number;
  className: string;
  onCommit: (next: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setDraft(value);
  }, [value]);

  const commit = () => {
    focused.current = false;
    if (draft !== value) onCommit(draft);
  };

  if (multiline) {
    return (
      <textarea
        id={id}
        data-testid={id}
        aria-label={label}
        className={className}
        placeholder={placeholder}
        rows={rows}
        value={draft}
        onFocus={() => (focused.current = true)}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            setDraft(value);
            focused.current = false;
            e.currentTarget.blur();
          }
        }}
      />
    );
  }
  return (
    <input
      id={id}
      data-testid={id}
      aria-label={label}
      className={className}
      placeholder={placeholder}
      value={draft}
      onFocus={() => (focused.current = true)}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key === 'Escape') {
          setDraft(value);
          focused.current = false;
          e.currentTarget.blur();
        }
      }}
    />
  );
}

function nextSortOrder(tree: TreeIndex, parentId: string): string {
  const last = childrenOf(tree, parentId).at(-1)?.sort_order ?? null;
  return last === null ? initialSortOrder() : sortOrderBetween(last, null);
}

export function ProjectDetailPanel({
  project,
  portfolio,
  tree,
  todayDate,
  commands,
  onSelectProject,
  onClose,
  onNavigate,
}: {
  project: ProjectOverview;
  portfolio: ProjectsPortfolio;
  tree: TreeIndex;
  todayDate: string;
  commands: PrismsCommands;
  onSelectProject: (id: string) => void;
  onClose: () => void;
  onNavigate?: (href: string) => void;
}) {
  // Keep latest attribute bag locally across rapid edits so `node.set_attributes`
  // (whole-bag replace) never overwrites a sibling edit before sync settles.
  const attrsRef = useRef<{ id: string; attrs: Record<string, unknown>; at: number } | null>(null);
  const currentAttrs = (): Record<string, unknown> => {
    const cached = attrsRef.current;
    if (cached && cached.id === project.id && Date.now() - cached.at < 8000) return cached.attrs;
    return { ...project.node.attributes };
  };
  const patchDetails = (patch: Partial<ProjectDetails>) => {
    const next = withProjectDetails(currentAttrs(), patch);
    attrsRef.current = { id: project.id, attrs: next, at: Date.now() };
    void commands.setNodeAttributes(project.id, next);
  };

  // Budget hours draft
  const initialBudgetStr = project.budgetMinutes != null ? String(Math.round((project.budgetMinutes / 60) * 10) / 10) : '';
  const [budgetDraft, setBudgetDraft] = useState(initialBudgetStr);
  const budgetFocused = useRef(false);
  useEffect(() => {
    if (!budgetFocused.current) {
      setBudgetDraft(project.budgetMinutes != null ? String(Math.round((project.budgetMinutes / 60) * 10) / 10) : '');
    }
  }, [project.budgetMinutes]);

  // Inline milestone add
  const [msTitle, setMsTitle] = useState('');
  const [msDate, setMsDate] = useState('');

  // Inline tag add
  const [tagDraft, setTagDraft] = useState('');

  // Inline link add
  const [addingLink, setAddingLink] = useState(false);
  const [linkLabel, setLinkLabel] = useState('');
  const [linkUrl, setLinkUrl] = useState('');
  const [linkErr, setLinkErr] = useState<string | null>(null);

  // Toast/inline feedback for dependency cycles
  const [depError, setDepError] = useState<string | null>(null);

  const visionById = useMemo(() => new Map(portfolio.visions.map((v) => [v.id, v])), [portfolio.visions]);
  const groupedRoadmaps = useMemo(() => {
    const groups = portfolio.visions
      .map((v) => ({ vision: v, items: portfolio.roadmaps.filter((r) => r.parent_id === v.id) }))
      .filter((g) => g.items.length > 0);
    const orphan = portfolio.roadmaps.filter((r) => !r.parent_id || !visionById.has(r.parent_id));
    if (orphan.length > 0) groups.push({ vision: null as unknown as Node, items: orphan });
    return groups;
  }, [portfolio.visions, portfolio.roadmaps, visionById]);

  const outcomes = useMemo(() => (project.roadmap ? readOutcomes(project.roadmap.attributes) : []), [project.roadmap]);

  const inLinks = useMemo(() => portfolio.links.filter((l) => l.to === project.id), [portfolio.links, project.id]);
  const outLinks = useMemo(() => portfolio.links.filter((l) => l.from === project.id), [portfolio.links, project.id]);

  // Candidate projects for adding dependencies (no cycles, no duplicates)
  const addableBefore = useMemo(
    () =>
      portfolio.projects.filter(
        (q) => q.id !== project.id && !project.waitsOn.includes(q.id) && !reaches(portfolio.links, project.id, q.id),
      ),
    [portfolio.projects, portfolio.links, project.id, project.waitsOn],
  );
  const addableAfter = useMemo(
    () =>
      portfolio.projects.filter(
        (q) => q.id !== project.id && !project.unblocks.includes(q.id) && !reaches(portfolio.links, q.id, project.id),
      ),
    [portfolio.projects, portfolio.links, project.id, project.unblocks],
  );

  function commitBudget() {
    budgetFocused.current = false;
    const t = budgetDraft.trim();
    if (t === '') {
      if (project.budgetMinutes !== null) void commands.setEstimate(project.id, null);
      return;
    }
    const hrs = Number(t);
    if (!Number.isFinite(hrs) || hrs <= 0) {
      setBudgetDraft(initialBudgetStr);
      return;
    }
    const mins = Math.max(1, Math.round(hrs * 60));
    if (mins !== project.budgetMinutes) void commands.setEstimate(project.id, mins);
  }

  function handleMoveRoadmap(newRoadmapId: string) {
    if (!newRoadmapId || newRoadmapId === project.node.parent_id) return;
    void commands.moveNode(project.id, newRoadmapId, nextSortOrder(tree, newRoadmapId));
    // Clear outcome_id because outcomes belong to the previous roadmap
    if (project.details.outcomeId) patchDetails({ outcomeId: null });
  }

  async function handleAddMilestone(e: FormEvent) {
    e.preventDefault();
    const t = msTitle.trim();
    if (!t) return;
    await commands.createMilestone({
      projectId: project.id,
      title: t,
      sortOrder: nextSortOrder(tree, project.id),
      dueDate: msDate || null,
    });
    setMsTitle('');
    setMsDate('');
  }

  function handleAddTag() {
    const raw = tagDraft.trim();
    if (!raw) return;
    const next = normalizeProjectTags([...project.details.tags, ...raw.split(',')]);
    patchDetails({ tags: next });
    setTagDraft('');
  }

  function handleRemoveTag(tag: string) {
    patchDetails({ tags: project.details.tags.filter((t) => t !== tag) });
  }

  function handleAddLink(e: FormEvent) {
    e.preventDefault();
    const url = sanitizeProjectUrl(linkUrl);
    if (!url) {
      setLinkErr('Enter a valid http(s) URL.');
      return;
    }
    const next: ProjectLink[] = [
      ...project.details.links,
      { id: newId(), label: linkLabel.trim() || new URL(url).hostname.replace(/^www\./, ''), url },
    ];
    patchDetails({ links: next });
    setLinkLabel('');
    setLinkUrl('');
    setLinkErr(null);
    setAddingLink(false);
  }

  function handleRemoveLink(id: string) {
    patchDetails({ links: project.details.links.filter((l) => l.id !== id) });
  }

  async function handleAddEdge(from: string, to: string) {
    setDepError(null);
    try {
      await commands.createEdge({ predecessorId: from, successorId: to, edgeType: 'FS' });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setDepError(/E_CYCLE/.test(msg) ? 'That link would create a cycle.' : `Couldn't link projects: ${msg}`);
    }
  }

  async function handleToggleEdgeKind(edge: Edge) {
    const nextKind = edge.edge_type === 'SS' ? 'FS' : 'SS';
    await commands.deleteEdge(edge.id);
    await commands.createEdge({ predecessorId: edge.predecessor_id, successorId: edge.successor_id, edgeType: nextKind });
  }

  function handleToggleComplete() {
    if (project.node.completed_at !== null) void commands.uncheck(project.id);
    else void commands.checkOff(project.id);
  }

  function handleDelete() {
    const parts: string[] = [];
    if (project.milestones.length > 0) parts.push(`${project.milestones.length} milestone${project.milestones.length === 1 ? '' : 's'}`);
    if (project.tasks > 0) parts.push(`${project.tasks} task${project.tasks === 1 ? '' : 's'}`);
    const suffix = parts.length > 0 ? ` Everything inside it goes with it: ${parts.join(' and ')}.` : '';
    if (!window.confirm(`Delete "${project.node.title}"?${suffix}`)) return;
    void commands.softDelete(project.id);
    onClose();
  }

  const dueRel = relativeDueText(project.span.end, todayDate, project.standing === 'done');
  const budgetPct =
    project.budgetMinutes && project.budgetMinutes > 0 ? Math.round((project.loggedMinutes / project.budgetMinutes) * 100) : null;

  return (
    <aside
      className="px-pj-insp"
      data-testid="pj-detail-panel"
      data-project={project.id}
      style={{ ['--pj-c' as string]: project.visionHex }}
      aria-label={`Project details: ${project.node.title}`}
    >
      <div className="px-pj-insp-bar" />
      <div className="px-pj-insp-in">
        {/* Top identity bar */}
        <div className="px-pj-insp-top">
          <ProjectEmblem color={project.visionHex} pct={project.pct} standing={project.standing} size={36} isRunning={project.isRunning} />
          <div className="px-pj-insp-crumb">
            <span className="px-pj-insp-vision">
              <VisionMark hex={project.visionHex} />
              <span>{project.vision?.title ?? 'No vision'}</span>
            </span>
            <span className={`px-pj-pill px-pj-pill--${project.standing}`} data-testid="pj-detail-standing">
              {STANDING_LABEL[project.standing]}
            </span>
          </div>
          <button
            type="button"
            className="px-btn px-btn--sm px-btn--ghost"
            data-testid="pj-detail-close"
            aria-label="Close project details"
            onClick={onClose}
          >
            <Ic name="x" />
          </button>
        </div>

        {/* Editable display title */}
        <CommitField
          id="pj-detail-title"
          label="Project name"
          className="px-pj-insp-title"
          value={project.node.title}
          placeholder="Untitled project"
          onCommit={(t) => {
            const clean = t.trim();
            if (clean) void commands.rename(project.id, clean);
          }}
        />

        {/* Quick actions strip */}
        <div className="px-pj-insp-actions">
          <button
            type="button"
            className={`px-btn px-btn--sm${project.node.completed_at !== null ? ' px-pj-btn-done' : ''}`}
            data-testid="pj-detail-complete"
            onClick={handleToggleComplete}
          >
            <Ic name="check" />
            {project.node.completed_at !== null ? 'Completed (reopen)' : 'Mark complete'}
          </button>
          {onNavigate && project.roadmap && (
            <button
              type="button"
              className="px-btn px-btn--sm px-btn--ghost"
              data-testid="pj-detail-roadmap-link"
              onClick={() => onNavigate(`/roadmap#${project.roadmap!.id}`)}
            >
              <Ic name="route" /> Roadmap
            </button>
          )}
          {onNavigate && (
            <button
              type="button"
              className="px-btn px-btn--sm px-btn--ghost"
              data-testid="pj-detail-tasks-link"
              onClick={() => onNavigate('/tasks')}
            >
              <Ic name="list" /> Tasks
            </button>
          )}
        </div>

        {/* Visual vitals strip */}
        <div className="px-pj-vitals">
          <div className="px-pj-vital">
            <span>Progress</span>
            <strong>{project.tasks === 0 && project.standing !== 'done' ? '—' : `${project.pct}%`}</strong>
            <small>{project.tasks === 0 ? 'No tasks yet' : `${project.doneTasks}/${project.tasks} done`}</small>
          </div>
          <div className="px-pj-vital">
            <span>Logged</span>
            <strong>{project.loggedMinutes > 0 ? shortMinutes(project.loggedMinutes) : '0m'}</strong>
            <small>{budgetPct != null ? `${budgetPct}% of budget` : 'No budget'}</small>
          </div>
          <div className="px-pj-vital">
            <span>Remaining</span>
            <strong>{project.openMinutes > 0 ? shortMinutes(project.openMinutes) : '—'}</strong>
            <small>
              {project.openUnestimated > 0
                ? `+${project.openUnestimated} unest.`
                : dueRel ?? (project.span.end ? 'On runway' : 'Undated')}
            </small>
          </div>
        </div>

        {/* Visual completion + budget ribbon */}
        <div className="px-pj-meter-card">
          <div className="px-pj-meter-head">
            <span>Completion</span>
            <span>{project.pct}%</span>
          </div>
          <div className="px-pj-meter-track">
            <div className="px-pj-meter-fill" style={{ width: `${project.exactPct}%` }} />
          </div>
          {project.budgetMinutes != null && project.budgetMinutes > 0 && (
            <div className="px-pj-meter-sub">
              <span>{loggedText(project.loggedMinutes, project.budgetMinutes)}</span>
              <span>{formatMinutes(project.budgetMinutes)} budget</span>
            </div>
          )}
        </div>

        {/* Section: Purpose & Brief */}
        <div className="px-pj-sec">
          <h3 className="px-pj-sec-title">Identity &amp; brief</h3>

          <div className="px-pj-field">
            <label className="px-pj-lbl" htmlFor="pj-detail-pulse">
              Current pulse
            </label>
            <CommitField
              id="pj-detail-pulse"
              label="Current pulse"
              className="px-pj-input"
              value={project.details.statusNote}
              placeholder="Where does this stand right now?"
              onCommit={(v) => patchDetails({ statusNote: v })}
            />
          </div>

          <div className="px-pj-field">
            <label className="px-pj-lbl" htmlFor="pj-detail-done-when">
              Done when
            </label>
            <CommitField
              id="pj-detail-done-when"
              label="Done when"
              multiline
              rows={2}
              className="px-pj-textarea"
              value={project.details.doneWhen}
              placeholder="One sentence: what is true once this project is finished?"
              onCommit={(v) => patchDetails({ doneWhen: v.trim() })}
            />
          </div>

          <div className="px-pj-field">
            <label className="px-pj-lbl" htmlFor="pj-detail-desc">
              Brief &amp; notes
            </label>
            <CommitField
              id="pj-detail-desc"
              label="Brief and notes"
              multiline
              rows={4}
              className="px-pj-textarea"
              value={project.node.description}
              placeholder="Goals, context, decisions, boundaries, open questions…"
              onCommit={(v) => void commands.setDescription(project.id, v)}
            />
          </div>
        </div>

        {/* Section: Placement in Plan */}
        <div className="px-pj-sec">
          <h3 className="px-pj-sec-title">Plan placement</h3>

          <div className="px-pj-field">
            <label className="px-pj-lbl" htmlFor="pj-detail-roadmap">
              Roadmap
            </label>
            <select
              id="pj-detail-roadmap"
              data-testid="pj-detail-roadmap"
              className="px-pj-select"
              value={project.node.parent_id ?? ''}
              onChange={(e) => handleMoveRoadmap(e.target.value)}
            >
              {!project.node.parent_id && <option value="">No roadmap</option>}
              {groupedRoadmaps.map((g) => (
                <optgroup key={g.vision?.id ?? 'none'} label={g.vision?.title ?? 'No vision'}>
                  {g.items.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.title}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </div>

          {outcomes.length > 0 && (
            <div className="px-pj-field">
              <label className="px-pj-lbl" htmlFor="pj-detail-outcome">
                Delivers outcome
              </label>
              <select
                id="pj-detail-outcome"
                data-testid="pj-detail-outcome"
                className="px-pj-select"
                value={project.details.outcomeId ?? ''}
                onChange={(e) => patchDetails({ outcomeId: e.target.value || null })}
              >
                <option value="">No specific outcome</option>
                {outcomes.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name || 'Outcome'}
                    {o.statement ? ` · ${o.statement}` : ''}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        {/* Section: Schedule & Scope */}
        <div className="px-pj-sec">
          <h3 className="px-pj-sec-title">Window &amp; scope</h3>

          <div className="px-pj-field">
            <span className="px-pj-lbl">Rough size</span>
            <div className="px-rf-seg" role="group" aria-label="Rough size">
              {PROJECT_SIZES.map((s) => (
                <button
                  key={s.value}
                  type="button"
                  aria-pressed={project.details.size === s.value}
                  data-testid={`pj-detail-size-${s.value}`}
                  onClick={() => patchDetails({ size: project.details.size === s.value ? null : (s.value as ProjectSize) })}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>

          <div className="px-pj-dates">
            <div className="px-pj-field">
              <label className="px-pj-lbl" htmlFor="pj-detail-start">
                Start date
              </label>
              <div className="px-pj-date-wrap">
                <input
                  id="pj-detail-start"
                  type="date"
                  className="px-pj-input"
                  data-testid="pj-detail-start"
                  value={project.node.start_date ?? ''}
                  onChange={(e) => void commands.setDates(project.id, { startDate: e.target.value || null })}
                />
                {project.node.start_date && (
                  <button
                    type="button"
                    className="px-pj-clear"
                    aria-label="Clear start date"
                    onClick={() => void commands.setDates(project.id, { startDate: null })}
                  >
                    <Ic name="x" />
                  </button>
                )}
              </div>
            </div>

            <div className="px-pj-field">
              <label className="px-pj-lbl" htmlFor="pj-detail-due">
                Target date
              </label>
              <div className="px-pj-date-wrap">
                <input
                  id="pj-detail-due"
                  type="date"
                  className="px-pj-input"
                  data-testid="pj-detail-due"
                  value={project.node.due_date ?? ''}
                  onChange={(e) => void commands.setDates(project.id, { dueDate: e.target.value || null })}
                />
                {project.node.due_date && (
                  <button
                    type="button"
                    className="px-pj-clear"
                    aria-label="Clear target date"
                    onClick={() => void commands.setDates(project.id, { dueDate: null })}
                  >
                    <Ic name="x" />
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="px-pj-field">
            <label className="px-pj-lbl" htmlFor="pj-detail-budget">
              Hours budget
            </label>
            <div className="px-pj-date-wrap">
              <input
                id="pj-detail-budget"
                type="number"
                min="0.5"
                step="0.5"
                className="px-pj-input"
                data-testid="pj-detail-budget"
                placeholder="Optional time budget in hours"
                value={budgetDraft}
                onFocus={() => (budgetFocused.current = true)}
                onChange={(e) => setBudgetDraft(e.target.value)}
                onBlur={commitBudget}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur();
                  if (e.key === 'Escape') {
                    setBudgetDraft(initialBudgetStr);
                    budgetFocused.current = false;
                    e.currentTarget.blur();
                  }
                }}
              />
              {project.budgetMinutes != null && (
                <button
                  type="button"
                  className="px-pj-clear"
                  aria-label="Clear hours budget"
                  onClick={() => {
                    setBudgetDraft('');
                    void commands.setEstimate(project.id, null);
                  }}
                >
                  <Ic name="x" />
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Section: Milestones (project checkpoints) */}
        <div className="px-pj-sec">
          <div className="px-pj-sec-head">
            <h3 className="px-pj-sec-title">Milestones</h3>
            <span className="px-pj-sec-count">{project.milestones.length}</span>
          </div>

          {project.milestones.length > 0 && (
            <div className="px-pj-ms-list" data-testid="pj-detail-milestones">
              {project.milestones.map((m) => (
                <div key={m.id} className={`px-pj-ms-row${m.done ? ' px-pj-ms-row--done' : ''}`} data-testid={`pj-ms-${m.id}`}>
                  <span className="px-pj-ms-diamond" aria-hidden="true" />
                  <div className="px-pj-ms-main">
                    <CommitField
                      id={`pj-ms-title-${m.id}`}
                      label="Milestone name"
                      className="px-pj-ms-input"
                      value={m.title}
                      onCommit={(t) => {
                        const clean = t.trim();
                        if (clean) void commands.rename(m.id, clean);
                      }}
                    />
                    <div className="px-pj-ms-meta">
                      <span>{m.tasks === 0 ? 'Checkpoint' : `${m.pct}% · ${m.doneTasks}/${m.tasks}`}</span>
                      <input
                        type="date"
                        aria-label={`Target date for ${m.title}`}
                        className="px-pj-ms-date"
                        value={m.dueDate ?? ''}
                        onChange={(e) => void commands.setDates(m.id, { dueDate: e.target.value || null })}
                      />
                    </div>
                  </div>
                  <button
                    type="button"
                    className="px-btn px-btn--sm px-btn--ghost"
                    aria-label={`Delete milestone ${m.title}`}
                    onClick={() => {
                      if (m.tasks > 0 && !window.confirm(`Delete milestone "${m.title}" and its ${m.tasks} task${m.tasks === 1 ? '' : 's'}?`)) {
                        return;
                      }
                      void commands.softDelete(m.id);
                    }}
                  >
                    <Ic name="x" />
                  </button>
                </div>
              ))}
            </div>
          )}

          <form className="px-pj-ms-add" onSubmit={(e) => void handleAddMilestone(e)}>
            <input
              className="px-pj-input"
              data-testid="pj-ms-new-title"
              placeholder="+ Add milestone…"
              value={msTitle}
              onChange={(e) => setMsTitle(e.target.value)}
            />
            {msTitle.trim() !== '' && (
              <>
                <input
                  type="date"
                  aria-label="Milestone target date"
                  className="px-pj-input px-pj-ms-add-date"
                  value={msDate}
                  onChange={(e) => setMsDate(e.target.value)}
                />
                <button type="submit" className="px-btn px-btn--sm px-btn--primary" data-testid="pj-ms-new-submit">
                  Add
                </button>
              </>
            )}
          </form>
        </div>

        {/* Section: Dependencies */}
        <div className="px-pj-sec">
          <div className="px-pj-sec-head">
            <h3 className="px-pj-sec-title">Dependencies</h3>
            <span className="px-pj-sec-count">{inLinks.length + outLinks.length}</span>
          </div>
          {depError && <p className="px-vd-err" style={{ marginTop: 0 }}>{depError}</p>}

          <div className="px-pj-dep-group">
            <span className="px-pj-lbl">Waits on ({inLinks.length})</span>
            {inLinks.map((l) => {
              const target = portfolio.byId.get(l.from);
              if (!target) return null;
              return (
                <div key={`${l.from}>${l.to}`} className="px-pj-dep-row">
                  <button type="button" className="px-pj-dep-jump" onClick={() => onSelectProject(target.id)}>
                    <ProjectEmblem color={target.visionHex} pct={target.pct} standing={target.standing} size={16} />
                    <span>{target.node.title}</span>
                  </button>
                  {l.edge ? (
                    <>
                      <button
                        type="button"
                        className="px-rf-dep-kind"
                        title="Switch between finish → start and start together"
                        onClick={() => void handleToggleEdgeKind(l.edge!)}
                      >
                        {l.kind === 'SS' ? 'start together' : 'finish → start'}
                      </button>
                      <button
                        type="button"
                        className="px-btn px-btn--sm px-btn--ghost"
                        aria-label={`Remove link from ${target.node.title}`}
                        onClick={() => void commands.deleteEdge(l.edge!.id)}
                      >
                        <Ic name="x" />
                      </button>
                    </>
                  ) : (
                    <span className="px-rf-dep-kind px-rf-dep-kind--static">via tasks</span>
                  )}
                </div>
              );
            })}
            <select
              className="px-rf-add"
              aria-label="Add upstream project"
              data-testid="pj-dep-add-before"
              value=""
              onChange={(e) => {
                if (e.target.value) void handleAddEdge(e.target.value, project.id);
              }}
            >
              <option value="">+ Waits on project…</option>
              {addableBefore.map((q) => (
                <option key={q.id} value={q.id}>
                  {q.node.title}
                </option>
              ))}
            </select>
          </div>

          <div className="px-pj-dep-group">
            <span className="px-pj-lbl">Unlocks ({outLinks.length})</span>
            {outLinks.map((l) => {
              const target = portfolio.byId.get(l.to);
              if (!target) return null;
              return (
                <div key={`${l.from}>${l.to}`} className="px-pj-dep-row">
                  <button type="button" className="px-pj-dep-jump" onClick={() => onSelectProject(target.id)}>
                    <ProjectEmblem color={target.visionHex} pct={target.pct} standing={target.standing} size={16} />
                    <span>{target.node.title}</span>
                  </button>
                  {l.edge ? (
                    <>
                      <button
                        type="button"
                        className="px-rf-dep-kind"
                        title="Switch between finish → start and start together"
                        onClick={() => void handleToggleEdgeKind(l.edge!)}
                      >
                        {l.kind === 'SS' ? 'start together' : 'then starts'}
                      </button>
                      <button
                        type="button"
                        className="px-btn px-btn--sm px-btn--ghost"
                        aria-label={`Remove link to ${target.node.title}`}
                        onClick={() => void commands.deleteEdge(l.edge!.id)}
                      >
                        <Ic name="x" />
                      </button>
                    </>
                  ) : (
                    <span className="px-rf-dep-kind px-rf-dep-kind--static">via tasks</span>
                  )}
                </div>
              );
            })}
            <select
              className="px-rf-add"
              aria-label="Add downstream project"
              data-testid="pj-dep-add-after"
              value=""
              onChange={(e) => {
                if (e.target.value) void handleAddEdge(project.id, e.target.value);
              }}
            >
              <option value="">+ Unlocks project…</option>
              {addableAfter.map((q) => (
                <option key={q.id} value={q.id}>
                  {q.node.title}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Section: Tags & Links */}
        <div className="px-pj-sec">
          <h3 className="px-pj-sec-title">Tags &amp; links</h3>

          <div className="px-pj-tags-edit" data-testid="pj-detail-tags">
            {project.details.tags.map((tag) => (
              <span key={tag} className="px-pj-tag">
                <span>#{tag}</span>
                <button type="button" aria-label={`Remove tag ${tag}`} onClick={() => handleRemoveTag(tag)}>
                  <Ic name="x" />
                </button>
              </span>
            ))}
            <input
              className="px-pj-tag-in"
              data-testid="pj-detail-tag-input"
              placeholder="+ tag"
              value={tagDraft}
              onChange={(e) => setTagDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ',') {
                  e.preventDefault();
                  handleAddTag();
                }
              }}
              onBlur={handleAddTag}
            />
          </div>

          {project.details.links.length > 0 && (
            <div className="px-pj-links-list" data-testid="pj-detail-links">
              {project.details.links.map((l) => (
                <div key={l.id} className="px-pj-link-row">
                  <a href={l.url} target="_blank" rel="noopener noreferrer" className="px-pj-link-a">
                    <Ic name="ext" />
                    <span>{l.label}</span>
                  </a>
                  <button
                    type="button"
                    className="px-btn px-btn--sm px-btn--ghost"
                    aria-label={`Remove link ${l.label}`}
                    onClick={() => handleRemoveLink(l.id)}
                  >
                    <Ic name="x" />
                  </button>
                </div>
              ))}
            </div>
          )}

          {addingLink ? (
            <form className="px-pj-link-form" onSubmit={handleAddLink}>
              <input
                className="px-pj-input"
                data-testid="pj-link-label"
                placeholder="Label (e.g. Figma, Repo)"
                value={linkLabel}
                onChange={(e) => setLinkLabel(e.target.value)}
              />
              <input
                className="px-pj-input"
                data-testid="pj-link-url"
                placeholder="https://…"
                value={linkUrl}
                onChange={(e) => {
                  setLinkUrl(e.target.value);
                  setLinkErr(null);
                }}
              />
              {linkErr && <p className="px-vd-err" style={{ margin: 0 }}>{linkErr}</p>}
              <div className="px-pj-link-form-act">
                <button type="submit" className="px-btn px-btn--sm px-btn--primary" data-testid="pj-link-save">
                  Save link
                </button>
                <button
                  type="button"
                  className="px-btn px-btn--sm"
                  onClick={() => {
                    setAddingLink(false);
                    setLinkErr(null);
                  }}
                >
                  Cancel
                </button>
              </div>
            </form>
          ) : (
            <button
              type="button"
              className="px-btn px-btn--sm px-btn--ghost px-pj-add-link-btn"
              data-testid="pj-link-add"
              onClick={() => setAddingLink(true)}
            >
              <Ic name="link" /> Add resource link
            </button>
          )}
        </div>

        {/* Danger footer */}
        <div className="px-pj-insp-foot">
          <button
            type="button"
            className="px-btn px-btn--sm px-pj-btn-danger"
            data-testid="pj-detail-delete"
            onClick={handleDelete}
          >
            <Ic name="trash" /> Delete project
          </button>
        </div>
      </div>
    </aside>
  );
}
