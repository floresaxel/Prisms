/**
 * A project's details card (Plan › Projects). Clicking a project anywhere on the
 * tab — a Gallery card, a Landscape pentagon, a Timeline bar, a Decisions row —
 * opens it: the same centred card as a task's details (`TaskDetail`), with the
 * same kicker, title, property grid, sections and footer, so a project reads and
 * edits like everything else in Prisms. It opens with the modal rise, blurs the
 * page behind it, grows down from where it opened, and Escape (or Ok) closes it.
 *
 * Every field writes straight through Prisms' local-first commands, so a change
 * shows on the tab at once and syncs when it can.
 */
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';

import {
  childrenOf,
  initialSortOrder,
  sortOrderBetween,
  PROJECT_REOPENED_AT,
  type Edge,
  type Node,
  type TreeIndex,
} from '@prisms/core';
import {
  DURATION_MAX,
  DURATION_UNITS,
  durationEndDate,
  hasTaskDefaults,
  Ic,
  isDurationAmount,
  Modal,
  newId,
  readTaskDefaults,
  withBudgetStrict,
  withDurationEstimate,
  withTaskDefaults,
  type DurationUnit,
  type IconName,
  type PrismsCommands,
  type TaskDefaults,
} from '@prisms/ui';

import { formatMinutes } from '../format';
import {
  estimateBudgetPercent,
  formatShortDate,
  normalizeProjectTags,
  relativeDueText,
  sanitizeProjectUrl,
  STANDING_LABEL,
  withProjectDetails,
  type ProjectDetails,
  type ProjectLink,
  type ProjectOverview,
  type ProjectStanding,
  type ProjectsPortfolio,
} from '../projects-model';
import { PROJECT_SIZES, reaches, readOutcomes, type ProjectSize } from '../roadmap-flow';
import { ProjectEmblem } from './ProjectEmblem';
import { RunMark } from './RunMark';
import { fitHeight, usePinnedTop } from './detailCard';
import { VisionMark } from './VisionMark';

/** The kicker tag for each state — the tones a task card's status tag uses. */
const STANDING_TAG: Record<ProjectStanding, { tone: string; icon?: IconName }> = {
  active: { tone: 'blue' },
  blocked: { tone: 'red', icon: 'alert' },
  ready: { tone: 'teal' },
  empty: { tone: 'grey' },
  done: { tone: 'green', icon: 'check' },
};

/**
 * A text field that saves when it is left. It follows the stored value while it is
 * not being edited (a change from another device shows up) and never overwrites
 * what is being typed. Escape with unsaved text puts the stored value back and
 * keeps the card open; Escape on a clean field closes the card, as anywhere else.
 */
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
  const editing = useRef(false);
  useEffect(() => {
    if (!editing.current) setDraft(value);
  }, [value]);

  const commit = () => {
    editing.current = false;
    if (draft !== value) onCommit(draft);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !multiline) {
      e.preventDefault();
      e.currentTarget.blur();
    } else if (e.key === 'Escape' && draft !== value) {
      e.stopPropagation();
      setDraft(value);
    }
  };
  const common = {
    id,
    'data-testid': id,
    'aria-label': label,
    className,
    placeholder,
    value: draft,
    onFocus: () => {
      editing.current = true;
    },
    onBlur: commit,
    onKeyDown,
  };
  return multiline ? (
    <textarea {...common} rows={rows} onChange={(e) => setDraft(e.target.value)} />
  ) : (
    <input {...common} onChange={(e) => setDraft(e.target.value)} />
  );
}

/** One row of the property grid: an icon + label on the left, the field on the right. */
function Prop({ icon, label, htmlFor, children }: { icon: IconName; label: string; htmlFor?: string; children: ReactNode }) {
  return (
    <>
      <label className="px-td-k" htmlFor={htmlFor}>
        <Ic name={icon} />
        {label}
      </label>
      <div className="px-td-v">{children}</div>
    </>
  );
}

function nextSortOrder(tree: TreeIndex, parentId: string): string {
  const last = childrenOf(tree, parentId).at(-1)?.sort_order ?? null;
  return last === null ? initialSortOrder() : sortOrderBetween(last, null);
}

/** Minutes → the hours text the budget field shows (one decimal at most). */
function hoursText(minutes: number | null): string {
  return minutes === null ? '' : String(Math.round((minutes / 60) * 10) / 10);
}

export interface ProjectDetailPanelProps {
  /** The open project; null closes the card (it blurs out on the project it showed). */
  project: ProjectOverview | null;
  portfolio: ProjectsPortfolio;
  tree: TreeIndex;
  todayDate: string;
  commands: PrismsCommands;
  onSelectProject: (id: string) => void;
  onClose: () => void;
  onNavigate?: (href: string) => void;
}

export function ProjectDetailPanel(props: ProjectDetailPanelProps) {
  const { project, onClose } = props;
  return (
    <Modal
      open={project !== null}
      size="card"
      label={project ? `Project details: ${project.node.title}` : 'Project details'}
      onClose={onClose}
      className="px-td px-pjd"
    >
      {/* keyed by project: every draft starts over when the card moves to another project */}
      {project && <ProjectDetailBody key={project.id} {...props} project={project} />}
    </Modal>
  );
}

function ProjectDetailBody({
  project,
  portfolio,
  tree,
  todayDate,
  commands,
  onSelectProject,
  onClose,
  onNavigate,
}: ProjectDetailPanelProps & { project: ProjectOverview }) {
  const pinned = usePinnedTop();
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  /** Run a write; a refusal shows in the card instead of vanishing. */
  const run = (write: () => Promise<unknown>) => {
    setError(null);
    write().catch((e: unknown) => {
      const msg = e instanceof Error ? e.message : String(e);
      setError(/E_CYCLE/.test(msg) ? 'That link would make a loop — one of them already waits on the other.' : msg);
    });
  };

  // `node.set_attributes` replaces the whole bag: keep the latest bag here across
  // quick edits so one never drops a sibling's change before sync catches up.
  const attrsRef = useRef<{ attrs: Record<string, unknown>; at: number } | null>(null);
  const patchAttrs = (change: (base: Record<string, unknown>) => Record<string, unknown>) => {
    const cached = attrsRef.current;
    const base = cached && Date.now() - cached.at < 8000 ? cached.attrs : { ...project.node.attributes };
    const next = change(base);
    attrsRef.current = { attrs: next, at: Date.now() };
    run(() => commands.setNodeAttributes(project.id, next));
  };
  const patchDetails = (patch: Partial<ProjectDetails>) => patchAttrs((base) => withProjectDetails(base, patch));
  /** A patch, or a function of the latest defaults (so quick edits — two steps added in a row — build on each other). */
  const patchTaskDefaults = (patch: TaskDefaultsPatch) =>
    patchAttrs((base) => withTaskDefaults(base, typeof patch === 'function' ? patch(readTaskDefaults(base)) : patch));

  // ── estimated duration: a whole number of days / weeks / months ──
  const [durAmount, setDurAmount] = useState(project.durationEstimate ? String(project.durationEstimate.amount) : '');
  const [durUnit, setDurUnit] = useState<DurationUnit>(project.durationEstimate?.unit ?? 'weeks');
  const durEditing = useRef(false);
  useEffect(() => {
    if (durEditing.current) return;
    setDurAmount(project.durationEstimate ? String(project.durationEstimate.amount) : '');
    if (project.durationEstimate) setDurUnit(project.durationEstimate.unit);
  }, [project.durationEstimate]);
  function saveDuration(amountText: string, unit: DurationUnit) {
    durEditing.current = false;
    const t = amountText.trim();
    const current = project.durationEstimate;
    if (t === '') {
      if (current) patchAttrs((base) => withDurationEstimate(base, null));
      return;
    }
    const amount = Number(t);
    if (!isDurationAmount(amount)) {
      setDurAmount(current ? String(current.amount) : '');
      return;
    }
    if (current && current.amount === amount && current.unit === unit) return;
    patchAttrs((base) => withDurationEstimate(base, { amount, unit }));
  }
  const durationEnd =
    project.durationEstimate && project.node.start_date ? durationEndDate(project.node.start_date, project.durationEstimate) : null;
  const durationPastTarget = durationEnd !== null && project.node.due_date !== null && durationEnd > project.node.due_date;

  // ── title: a one-row textarea that grows to as many lines as the name wraps to ──
  const [title, setTitle] = useState(project.node.title);
  const titleEditing = useRef(false);
  useEffect(() => {
    if (!titleEditing.current) setTitle(project.node.title);
  }, [project.node.title]);
  const titleBox = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    if (titleBox.current) fitHeight(titleBox.current);
  }, [title]);
  function saveTitle() {
    titleEditing.current = false;
    const t = title.trim();
    if (t === '' || t === project.node.title) {
      setTitle(project.node.title);
      return;
    }
    run(() => commands.rename(project.id, t));
  }

  // ── hours budget ──
  const [budget, setBudget] = useState(hoursText(project.budgetMinutes));
  const budgetEditing = useRef(false);
  useEffect(() => {
    if (!budgetEditing.current) setBudget(hoursText(project.budgetMinutes));
  }, [project.budgetMinutes]);
  function saveBudget() {
    budgetEditing.current = false;
    const t = budget.trim().replace(',', '.');
    if (t === '') {
      if (project.budgetMinutes !== null) run(() => commands.setEstimate(project.id, null));
      return;
    }
    const hours = Number(t);
    if (!Number.isFinite(hours) || hours <= 0) {
      setBudget(hoursText(project.budgetMinutes));
      return;
    }
    const minutes = Math.max(1, Math.round(hours * 60));
    if (minutes !== project.budgetMinutes) run(() => commands.setEstimate(project.id, minutes));
  }
  /** The one-click fix for a strict budget the tasks have outgrown: the budget becomes their estimate. */
  function matchBudgetToEstimate() {
    const minutes = Math.round(project.taskEstimateMinutes);
    if (minutes <= 0 || minutes === project.budgetMinutes) return;
    budgetEditing.current = false;
    setBudget(hoursText(minutes));
    run(() => commands.setEstimate(project.id, minutes));
  }

  // ── milestones ──
  const [msTitle, setMsTitle] = useState('');
  const [msDate, setMsDate] = useState('');
  const [confirmMs, setConfirmMs] = useState<string | null>(null);
  function addMilestone(e: FormEvent) {
    e.preventDefault();
    const t = msTitle.trim();
    if (!t) return;
    run(() =>
      commands.createMilestone({
        projectId: project.id,
        title: t,
        sortOrder: nextSortOrder(tree, project.id),
        dueDate: msDate || null,
      }),
    );
    setMsTitle('');
    setMsDate('');
  }

  // ── tags & links ──
  const [tagDraft, setTagDraft] = useState('');
  function addTag() {
    const raw = tagDraft.trim();
    if (!raw) return;
    patchDetails({ tags: normalizeProjectTags([...project.details.tags, ...raw.split(',')]) });
    setTagDraft('');
  }
  const [addingLink, setAddingLink] = useState(false);
  const [linkLabel, setLinkLabel] = useState('');
  const [linkUrl, setLinkUrl] = useState('');
  const [linkErr, setLinkErr] = useState<string | null>(null);
  function addLink(e: FormEvent) {
    e.preventDefault();
    const url = sanitizeProjectUrl(linkUrl);
    if (!url) {
      setLinkErr('Enter a web address (http or https).');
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

  // ── placement & dependencies ──
  const visionById = useMemo(() => new Map(portfolio.visions.map((v) => [v.id, v])), [portfolio.visions]);
  const roadmapGroups = useMemo(() => {
    const groups: { key: string; label: string; items: Node[] }[] = portfolio.visions
      .map((v) => ({ key: v.id, label: v.title, items: portfolio.roadmaps.filter((r) => r.parent_id === v.id) }))
      .filter((g) => g.items.length > 0);
    const orphan = portfolio.roadmaps.filter((r) => !r.parent_id || !visionById.has(r.parent_id));
    if (orphan.length > 0) groups.push({ key: '__none', label: 'No vision', items: orphan });
    return groups;
  }, [portfolio.visions, portfolio.roadmaps, visionById]);
  const outcomes = useMemo(() => (project.roadmap ? readOutcomes(project.roadmap.attributes) : []), [project.roadmap]);

  function moveToRoadmap(roadmapId: string) {
    if (!roadmapId || roadmapId === project.node.parent_id) return;
    run(() => commands.moveNode(project.id, roadmapId, nextSortOrder(tree, roadmapId)));
    // an outcome belongs to its roadmap: it does not come along
    if (project.details.outcomeId) patchDetails({ outcomeId: null });
  }

  const inLinks = useMemo(() => portfolio.links.filter((l) => l.to === project.id), [portfolio.links, project.id]);
  const outLinks = useMemo(() => portfolio.links.filter((l) => l.from === project.id), [portfolio.links, project.id]);
  // a project can wait on / unlock any other project that would not close a loop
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
  function toggleEdgeKind(edge: Edge) {
    const edgeType = edge.edge_type === 'SS' ? 'FS' : 'SS';
    run(async () => {
      await commands.deleteEdge(edge.id);
      await commands.createEdge({ predecessorId: edge.predecessor_id, successorId: edge.successor_id, edgeType });
    });
  }

  // Never completed by hand: done once every task is done (isProjectComplete).
  const done = project.standing === 'done';
  /** Reopen by hand: open again (and assignable) even at 100%, until a task is completed after this. */
  const reopen = () => {
    patchAttrs((base) => ({ ...base, [PROJECT_REOPENED_AT]: new Date().toISOString() }));
    // a project checked off by hand before completion was automatic
    if (project.node.completed_at !== null) run(() => commands.uncheck(project.id));
  };
  const tag = STANDING_TAG[project.standing];
  const dueRel = relativeDueText(project.span.end, todayDate, project.standing === 'done');
  const overdue = dueRel !== null && dueRel.endsWith('overdue');
  const budgetPct =
    project.budgetMinutes && project.budgetMinutes > 0 ? Math.round((project.loggedMinutes / project.budgetMinutes) * 100) : null;
  const estimatePct = estimateBudgetPercent(project.budgetMinutes, project.taskEstimateMinutes);
  const crumb = [project.vision?.title ?? 'No vision', project.roadmap?.title].filter(Boolean).join(' › ');
  const deleteParts: string[] = [];
  if (project.milestones.length > 0) deleteParts.push(`${project.milestones.length} milestone${project.milestones.length === 1 ? '' : 's'}`);
  if (project.tasks > 0) deleteParts.push(`${project.tasks} task${project.tasks === 1 ? '' : 's'}`);

  return (
    <div
      ref={pinned}
      className="px-td-body"
      data-testid="pj-detail-panel"
      data-project={project.id}
      style={{ ['--pj-c' as string]: project.visionHex }}
    >
      <div className="px-td-kicker">
        <span className="px-td-kind">Project</span>
        <span className="px-td-crumb" title={crumb}>
          <VisionMark hex={project.visionHex} />
          {crumb}
        </span>
        <span className={`px-tag px-tag--${tag.tone}`} data-testid="pj-detail-standing">
          {tag.icon && <Ic name={tag.icon} />}
          {STANDING_LABEL[project.standing]}
        </span>
        <span className="px-td-kicker-acts">
          <button type="button" className="px-td-x" data-testid="pj-detail-close" aria-label="Close project details" onClick={onClose}>
            <Ic name="x" />
          </button>
        </span>
      </div>

      <textarea
        ref={titleBox}
        className="px-td-title"
        data-testid="pj-detail-title"
        aria-label="Project name"
        placeholder="Untitled project"
        rows={1}
        value={title}
        onFocus={() => (titleEditing.current = true)}
        onChange={(e) => setTitle(e.target.value.replace(/\s*[\r\n]+\s*/g, ' '))}
        onBlur={saveTitle}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            e.currentTarget.blur();
          } else if (e.key === 'Escape' && title !== project.node.title) {
            e.stopPropagation();
            setTitle(project.node.title);
          }
        }}
      />

      <CommitField
        id="pj-detail-pulse"
        label="Where it stands"
        className="px-pjd-pulse"
        value={project.details.statusNote}
        placeholder="Where it stands right now — one line"
        onCommit={(v) => patchDetails({ statusNote: v.trim() })}
      />

      {/* completion: the project's pentagon, how much is done, and the time on it */}
      <div className="px-pjd-meter" data-testid="pj-detail-meter">
        <ProjectEmblem color={project.visionHex} pct={project.pct} standing={project.standing} size={30} />
        <div className="px-pjd-meter-main">
          <div className="px-pjd-meter-line">
            <b>{project.tasks === 0 && !done ? '—' : `${project.pct}%`}</b>
            <span>{project.tasks === 0 ? 'no tasks yet' : `${project.doneTasks} of ${project.tasks} tasks done`}</span>
            <span className="px-grow" />
            {project.loggedMinutes > 0 && <span>{formatMinutes(Math.round(project.loggedMinutes))} logged</span>}
            {project.openMinutes > 0 && <span>{formatMinutes(project.openMinutes)} left</span>}
          </div>
          <div className="px-pjd-track">
            <span style={{ width: `${done ? 100 : project.exactPct}%` }} />
          </div>
        </div>
      </div>

      <div className="px-td-props">
        <Prop icon="route" label="Roadmap" htmlFor="pj-detail-roadmap">
          <select
            id="pj-detail-roadmap"
            data-testid="pj-detail-roadmap"
            className="px-td-in px-td-in--grow"
            value={project.node.parent_id ?? ''}
            onChange={(e) => moveToRoadmap(e.target.value)}
          >
            {!project.node.parent_id && <option value="">No roadmap</option>}
            {roadmapGroups.map((g) => (
              <optgroup key={g.key} label={g.label}>
                {g.items.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.title}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </Prop>

        {outcomes.length > 0 && (
          <Prop icon="flag" label="Outcome" htmlFor="pj-detail-outcome">
            <select
              id="pj-detail-outcome"
              data-testid="pj-detail-outcome"
              className="px-td-in px-td-in--grow"
              value={project.details.outcomeId ?? ''}
              onChange={(e) => patchDetails({ outcomeId: e.target.value || null })}
            >
              <option value="">No particular outcome</option>
              {outcomes.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name || 'Outcome'}
                  {o.statement ? ` · ${o.statement}` : ''}
                </option>
              ))}
            </select>
          </Prop>
        )}

        <Prop icon="layers" label="Size">
          <div className="px-vd-units" role="group" aria-label="Rough size">
            {PROJECT_SIZES.map((s) => {
              const on = project.details.size === s.value;
              return (
                <button
                  key={s.value}
                  type="button"
                  className={`px-vd-unit${on ? ' px-vd-unit--on' : ''}`}
                  aria-pressed={on}
                  data-testid={`pj-detail-size-${s.value}`}
                  onClick={() => patchDetails({ size: on ? null : (s.value as ProjectSize) })}
                >
                  {s.label}
                </button>
              );
            })}
          </div>
        </Prop>

        <Prop icon="play" label="Start date" htmlFor="pj-detail-start">
          <input
            id="pj-detail-start"
            type="date"
            className="px-td-in"
            data-testid="pj-detail-start"
            value={project.node.start_date ?? ''}
            onChange={(e) => {
              const v = e.target.value;
              if (v) run(() => commands.setDates(project.id, { startDate: v }));
            }}
          />
          {project.node.start_date && (
            <button
              type="button"
              className="px-td-ib px-td-ib--danger"
              aria-label="Clear start date"
              title="Clear start date"
              onClick={() => run(() => commands.setDates(project.id, { startDate: null }))}
            >
              <Ic name="x" />
            </button>
          )}
        </Prop>

        <Prop icon="cal" label="Target date" htmlFor="pj-detail-due">
          <input
            id="pj-detail-due"
            type="date"
            className="px-td-in"
            data-testid="pj-detail-due"
            value={project.node.due_date ?? ''}
            onChange={(e) => {
              const v = e.target.value;
              if (v) run(() => commands.setDates(project.id, { dueDate: v }));
            }}
          />
          {project.node.due_date && (
            <button
              type="button"
              className="px-td-ib px-td-ib--danger"
              aria-label="Clear target date"
              title="Clear target date"
              onClick={() => run(() => commands.setDates(project.id, { dueDate: null }))}
            >
              <Ic name="x" />
            </button>
          )}
          {dueRel ? (
            <span className={`px-td-note${overdue ? ' px-td-note--over' : ''}`}>{dueRel}</span>
          ) : (
            !project.node.due_date &&
            project.span.end && <span className="px-td-note">its work ends {formatShortDate(project.span.end)}</span>
          )}
        </Prop>

        <Prop icon="gantt" label="Estimated duration" htmlFor="pj-detail-duration">
          <input
            id="pj-detail-duration"
            className="px-td-in px-td-hours"
            data-testid="pj-detail-duration"
            inputMode="numeric"
            placeholder="—"
            maxLength={String(DURATION_MAX).length}
            value={durAmount}
            onFocus={() => (durEditing.current = true)}
            onChange={(e) => setDurAmount(e.target.value.replace(/\D/g, ''))}
            onBlur={() => saveDuration(durAmount, durUnit)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                e.currentTarget.blur();
              } else if (e.key === 'Escape' && durAmount !== (project.durationEstimate ? String(project.durationEstimate.amount) : '')) {
                e.stopPropagation();
                setDurAmount(project.durationEstimate ? String(project.durationEstimate.amount) : '');
              }
            }}
          />
          <select
            className="px-td-in"
            data-testid="pj-detail-duration-unit"
            aria-label="Duration unit"
            value={durUnit}
            onChange={(e) => {
              const unit = e.target.value as DurationUnit;
              setDurUnit(unit);
              if (durAmount.trim() !== '') saveDuration(durAmount, unit);
            }}
          >
            {DURATION_UNITS.map((u) => (
              <option key={u} value={u}>
                {durAmount === '1' ? u.slice(0, -1) : u}
              </option>
            ))}
          </select>
          {project.durationEstimate &&
            (durationEnd ? (
              <span className={`px-td-note${durationPastTarget ? ' px-td-note--over' : ''}`} data-testid="pj-detail-duration-note">
                {durationPastTarget ? `ends ${formatShortDate(durationEnd)} — after the target date` : `ends ${formatShortDate(durationEnd)} from its start`}
              </span>
            ) : (
              <span className="px-td-note" data-testid="pj-detail-duration-note">
                from its start date
              </span>
            ))}
        </Prop>

        <Prop icon="clock" label="Hours budget" htmlFor="pj-detail-budget">
          <input
            id="pj-detail-budget"
            className="px-td-in px-td-hours"
            data-testid="pj-detail-budget"
            inputMode="decimal"
            placeholder="—"
            value={budget}
            onFocus={() => (budgetEditing.current = true)}
            onChange={(e) => setBudget(e.target.value)}
            onBlur={saveBudget}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                e.currentTarget.blur();
              } else if (e.key === 'Escape' && budget !== hoursText(project.budgetMinutes)) {
                e.stopPropagation();
                setBudget(hoursText(project.budgetMinutes));
              }
            }}
          />
          <span className="px-td-unit">hours</span>
          <label className="px-td-check" title="Strict: warn when the tasks are estimated past this budget">
            <input
              type="checkbox"
              data-testid="pj-detail-budget-strict"
              checked={project.budgetStrict}
              onChange={(e) => {
                const strict = e.target.checked;
                patchAttrs((base) => withBudgetStrict(base, strict));
              }}
            />
            Strict
          </label>
          {budgetPct !== null ? (
            <span className={`px-td-note${budgetPct > 100 ? ' px-td-note--over' : ''}`}>
              {formatMinutes(Math.round(project.loggedMinutes))} logged · {budgetPct}% of budget
            </span>
          ) : (
            project.loggedMinutes > 0 && <span className="px-td-note">{formatMinutes(Math.round(project.loggedMinutes))} logged</span>
          )}
          {estimatePct !== null ? (
            <span
              className={`px-td-note${project.overBudgetMinutes > 0 ? ' px-td-note--over' : ''}`}
              data-testid="pj-detail-budget-estimate"
              title="What the project's tasks are estimated at, as a share of the hours budget"
            >
              {formatMinutes(project.taskEstimateMinutes)} in task estimates · {estimatePct}% of budget
            </span>
          ) : (
            project.taskEstimateMinutes > 0 && (
              <span className="px-td-note" data-testid="pj-detail-budget-estimate">
                {formatMinutes(project.taskEstimateMinutes)} in task estimates
              </span>
            )
          )}
        </Prop>
        {project.overBudgetMinutes > 0 && project.budgetMinutes !== null && (
          <div className="px-td-warn" role="alert" data-testid="pj-detail-budget-warn">
            <Ic name="alert" />
            <span className="px-td-warn-t">
              The tasks are estimated at {formatMinutes(project.taskEstimateMinutes)} —{' '}
              {formatMinutes(project.overBudgetMinutes)} over the {formatMinutes(project.budgetMinutes)} budget.
            </span>
            <button
              type="button"
              className="px-btn px-btn--sm"
              data-testid="pj-detail-budget-match"
              onClick={matchBudgetToEstimate}
            >
              Set budget to {hoursText(project.taskEstimateMinutes)} h
            </button>
          </div>
        )}
      </div>

      <div className="px-td-sec">
        <label className="px-td-sec-h" htmlFor="pj-detail-done-when">
          <Ic name="check" />
          Done when
        </label>
        <CommitField
          id="pj-detail-done-when"
          label="Done when"
          multiline
          rows={2}
          className="px-td-in px-td-desc"
          value={project.details.doneWhen}
          placeholder="One sentence: what is true once this project is finished?"
          onCommit={(v) => patchDetails({ doneWhen: v.trim() })}
        />
      </div>

      <div className="px-td-sec">
        <label className="px-td-sec-h" htmlFor="pj-detail-desc">
          <Ic name="note" />
          Brief
        </label>
        <CommitField
          id="pj-detail-desc"
          label="Brief"
          multiline
          rows={Math.min(10, Math.max(3, project.node.description.split('\n').length + 1))}
          className="px-td-in px-td-desc"
          value={project.node.description}
          placeholder="Goals, context, decisions, boundaries, open questions…"
          onCommit={(v) => run(() => commands.setDescription(project.id, v.trimEnd()))}
        />
      </div>

      <TaskDefaultsSection defaults={project.taskDefaults} onPatch={patchTaskDefaults} />

      <div className="px-td-sec">
        <div className="px-td-sec-h">
          <Ic name="flag" />
          Milestones
          {project.milestones.length > 0 && (
            <span className="px-td-count">
              {project.milestones.filter((m) => m.done).length}/{project.milestones.length}
            </span>
          )}
        </div>
        {project.milestones.length > 0 && (
          <ul className="px-pjd-ms" data-testid="pj-detail-milestones">
            {project.milestones.map((m) => (
              <li key={m.id} className={`px-pjd-ms-row${m.done ? ' px-pjd-ms-row--done' : ''}`} data-testid={`pj-ms-${m.id}`}>
                <ProjectEmblem color={project.visionHex} pct={m.pct} standing={m.done ? 'done' : 'active'} size={12} />
                <CommitField
                  id={`pj-ms-title-${m.id}`}
                  label="Milestone name"
                  className="px-pjd-ms-title"
                  value={m.title}
                  onCommit={(t) => {
                    const clean = t.trim();
                    if (clean) run(() => commands.rename(m.id, clean));
                  }}
                />
                {confirmMs === m.id ? (
                  <span className="px-td-rm-confirm">
                    Delete with its {m.tasks} task{m.tasks === 1 ? '' : 's'}?
                    <button
                      type="button"
                      className="px-btn px-btn--sm px-btn--danger"
                      onClick={() => {
                        setConfirmMs(null);
                        run(() => commands.softDelete(m.id));
                      }}
                    >
                      Delete
                    </button>
                    <button type="button" className="px-btn px-btn--sm" onClick={() => setConfirmMs(null)}>
                      Keep
                    </button>
                  </span>
                ) : (
                  <>
                    <span className="px-td-note">{m.tasks === 0 ? 'checkpoint' : `${m.doneTasks}/${m.tasks}`}</span>
                    <input
                      type="date"
                      className="px-td-in px-pjd-ms-date"
                      aria-label={`Target date for ${m.title}`}
                      value={m.dueDate ?? ''}
                      onChange={(e) => run(() => commands.setDates(m.id, { dueDate: e.target.value || null }))}
                    />
                    <button
                      type="button"
                      className="px-td-ib px-td-ib--danger"
                      aria-label={`Delete milestone ${m.title}`}
                      title="Delete milestone"
                      onClick={() => (m.tasks > 0 ? setConfirmMs(m.id) : run(() => commands.softDelete(m.id)))}
                    >
                      <Ic name="x" />
                    </button>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
        <form className="px-addstep px-pjd-ms-add" onSubmit={addMilestone}>
          <input
            data-testid="pj-ms-new-title"
            aria-label="Add a milestone"
            placeholder="Add a milestone — Enter to save"
            value={msTitle}
            onChange={(e) => setMsTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && msTitle !== '') {
                e.stopPropagation();
                setMsTitle('');
              }
            }}
          />
          {msTitle.trim() !== '' && (
            <>
              <input
                type="date"
                className="px-td-in px-pjd-ms-date"
                aria-label="Milestone target date"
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

      <div className="px-td-sec">
        <div className="px-td-sec-h">
          <Ic name="net" />
          Dependencies
        </div>
        <div className="px-td-deps">
          {(
            [
              {
                heading: 'Waits on',
                hint: 'finishes first',
                links: inLinks,
                other: (l: (typeof inLinks)[number]) => l.from,
                testId: 'pj-dep-add-before',
                candidates: addableBefore,
                placeholder: '+ A project this waits on…',
                onAdd: (id: string) => run(() => commands.createEdge({ predecessorId: id, successorId: project.id, edgeType: 'FS' })),
              },
              {
                heading: 'Unlocks',
                hint: 'starts after this',
                links: outLinks,
                other: (l: (typeof outLinks)[number]) => l.to,
                testId: 'pj-dep-add-after',
                candidates: addableAfter,
                placeholder: '+ A project this unlocks…',
                onAdd: (id: string) => run(() => commands.createEdge({ predecessorId: project.id, successorId: id, edgeType: 'FS' })),
              },
            ] as const
          ).map((side) => (
            <div key={side.testId} className="px-td-dep">
              <div className="px-td-dep-h">
                {side.heading} <span className="px-td-note">— {side.hint}</span>
              </div>
              {side.links.length > 0 && (
                <ul className="px-td-dep-list">
                  {side.links.map((l) => {
                    const target = portfolio.byId.get(side.other(l));
                    if (!target) return null;
                    return (
                      <li key={`${l.from}>${l.to}`} className={`px-td-dep-row${target.standing === 'done' ? ' px-td-dep-row--done' : ''}`}>
                        <ProjectEmblem color={target.visionHex} pct={target.pct} standing={target.standing} size={12} />
                        <button type="button" className="px-td-dep-link" title="Open this project" onClick={() => onSelectProject(target.id)}>
                          {target.node.title}
                        </button>
                        {l.edge ? (
                          <>
                            <button
                              type="button"
                              className="px-tag px-tag--grey px-pjd-kind"
                              title="Switch between “finish, then start” and “start together”"
                              onClick={() => toggleEdgeKind(l.edge!)}
                            >
                              {l.kind === 'SS' ? 'together' : 'then'}
                            </button>
                            <button
                              type="button"
                              className="px-td-ib px-td-ib--danger"
                              aria-label={`Remove the link with ${target.node.title}`}
                              onClick={() => run(() => commands.deleteEdge(l.edge!.id))}
                            >
                              <Ic name="x" />
                            </button>
                          </>
                        ) : (
                          <span className="px-tag px-tag--grey" title="Linked through their tasks">via tasks</span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
              <select
                className="px-td-in px-td-dep-add"
                data-testid={side.testId}
                aria-label={side.placeholder.replace(/^\+ |…$/g, '')}
                value=""
                disabled={side.candidates.length === 0}
                onChange={(e) => {
                  if (e.target.value) side.onAdd(e.target.value);
                }}
              >
                <option value="">{side.candidates.length === 0 ? 'No other project to link' : side.placeholder}</option>
                {side.candidates.map((q) => (
                  <option key={q.id} value={q.id}>
                    {q.node.title}
                  </option>
                ))}
              </select>
            </div>
          ))}
        </div>
      </div>

      <div className="px-td-sec">
        <div className="px-td-sec-h">
          <Ic name="tag" />
          Tags &amp; links
        </div>
        <div className="px-pjd-tags" data-testid="pj-detail-tags">
          {project.details.tags.map((t) => (
            <span key={t} className="px-pjd-tag">
              #{t}
              <button type="button" aria-label={`Remove tag ${t}`} onClick={() => patchDetails({ tags: project.details.tags.filter((x) => x !== t) })}>
                <Ic name="x" />
              </button>
            </span>
          ))}
          <input
            className="px-pjd-tag-in"
            data-testid="pj-detail-tag-input"
            aria-label="Add a tag"
            placeholder="+ tag"
            value={tagDraft}
            onChange={(e) => setTagDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ',') {
                e.preventDefault();
                addTag();
              } else if (e.key === 'Escape' && tagDraft !== '') {
                e.stopPropagation();
                setTagDraft('');
              }
            }}
            onBlur={addTag}
          />
        </div>

        {project.details.links.length > 0 && (
          <ul className="px-pjd-links" data-testid="pj-detail-links">
            {project.details.links.map((l) => (
              <li key={l.id} className="px-pjd-link">
                <Ic name="ext" />
                <a href={l.url} target="_blank" rel="noopener noreferrer">
                  {l.label}
                </a>
                <span className="px-td-note">{hostOf(l.url)}</span>
                <button
                  type="button"
                  className="px-td-ib px-td-ib--danger"
                  aria-label={`Remove link ${l.label}`}
                  onClick={() => patchDetails({ links: project.details.links.filter((x) => x.id !== l.id) })}
                >
                  <Ic name="x" />
                </button>
              </li>
            ))}
          </ul>
        )}

        {addingLink ? (
          <form className="px-pjd-link-form" onSubmit={addLink}>
            <input
              className="px-td-in"
              data-testid="pj-link-label"
              aria-label="Link label"
              placeholder="Label — Figma, Repo…"
              value={linkLabel}
              onChange={(e) => setLinkLabel(e.target.value)}
            />
            <input
              className="px-td-in px-td-in--grow"
              data-testid="pj-link-url"
              aria-label="Link address"
              placeholder="https://…"
              value={linkUrl}
              onChange={(e) => {
                setLinkUrl(e.target.value);
                setLinkErr(null);
              }}
            />
            <button type="submit" className="px-btn px-btn--sm px-btn--primary" data-testid="pj-link-save">
              Save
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
            {linkErr && <span className="px-td-note px-td-note--over">{linkErr}</span>}
          </form>
        ) : (
          <div className="px-td-adds">
            <button type="button" className="px-td-add" data-testid="pj-link-add" onClick={() => setAddingLink(true)}>
              <Ic name="plus" />
              Link
            </button>
          </div>
        )}
      </div>

      {error && (
        <p className="px-error" role="alert" data-testid="pj-detail-error">
          {error}
        </p>
      )}

      <div className="px-td-foot">
        {confirmDelete ? (
          <span className="px-td-confirm">
            Delete “{project.node.title}”{deleteParts.length > 0 ? ` with its ${deleteParts.join(' and ')}` : ''}?
            <button
              type="button"
              className="px-btn px-btn--sm px-btn--danger"
              data-testid="pj-detail-delete-confirm"
              onClick={() => {
                run(() => commands.softDelete(project.id));
                onClose();
              }}
            >
              Delete
            </button>
            <button type="button" className="px-btn px-btn--sm" onClick={() => setConfirmDelete(false)}>
              Keep
            </button>
          </span>
        ) : (
          <button type="button" className="px-btn px-btn--sm px-td-del" data-testid="pj-detail-delete" onClick={() => setConfirmDelete(true)}>
            <Ic name="trash" /> Delete
          </button>
        )}
        <span className="px-grow" />
        {!confirmDelete && onNavigate && project.roadmap && (
          <button
            type="button"
            className="px-btn px-btn--sm px-btn--ghost"
            data-testid="pj-detail-roadmap-link"
            onClick={() => onNavigate(`/roadmap#${project.roadmap!.id}`)}
          >
            <Ic name="route" /> Roadmap
          </button>
        )}
        {!confirmDelete && onNavigate && (
          <button type="button" className="px-btn px-btn--sm px-btn--ghost" data-testid="pj-detail-tasks-link" onClick={() => onNavigate('/tasks')}>
            <Ic name="list" /> Tasks
          </button>
        )}
        {project.isRunning && !done && (
          <span className="px-td-running" data-testid="pj-detail-running">
            <RunMark tone="blue" size={10} wave={false} />
            Clocked in
          </span>
        )}
        {done && (
          <button
            type="button"
            className="px-btn"
            data-testid="pj-detail-reopen"
            title="Open it again so tasks can be assigned to it — it completes itself when its tasks are all done"
            onClick={reopen}
          >
            Reopen
          </button>
        )}
        <button type="button" className="px-btn px-btn--primary" data-testid="pj-detail-done" onClick={onClose}>
          Ok
        </button>
      </div>
    </div>
  );
}

/**
 * Task defaults: what every new task in the project starts with. Each field left
 * blank reads "per task" — tasks set it themselves, as before. A filled-in field
 * pre-fills new tasks (created here or assigned here from the Inbox); a task's
 * own value always wins, and existing tasks are not touched.
 */
type TaskDefaultsPatch = Partial<TaskDefaults> | ((current: TaskDefaults) => Partial<TaskDefaults>);

function TaskDefaultsSection({ defaults, onPatch }: { defaults: TaskDefaults; onPatch: (patch: TaskDefaultsPatch) => void }) {
  const [hours, setHours] = useState(hoursText(defaults.estimateMinutes));
  const hoursEditing = useRef(false);
  useEffect(() => {
    if (!hoursEditing.current) setHours(hoursText(defaults.estimateMinutes));
  }, [defaults.estimateMinutes]);
  function saveHours() {
    hoursEditing.current = false;
    const t = hours.trim().replace(',', '.');
    if (t === '') {
      if (defaults.estimateMinutes !== null) onPatch({ estimateMinutes: null });
      return;
    }
    const h = Number(t);
    if (!Number.isFinite(h) || h <= 0) {
      setHours(hoursText(defaults.estimateMinutes));
      return;
    }
    const minutes = Math.max(1, Math.round(h * 60));
    if (minutes !== defaults.estimateMinutes) onPatch({ estimateMinutes: minutes });
  }

  const [stepDraft, setStepDraft] = useState('');
  function addStep(e: FormEvent) {
    e.preventDefault();
    const t = stepDraft.trim();
    if (!t) return;
    onPatch((cur) => ({ steps: [...cur.steps, t] }));
    setStepDraft('');
  }
  const set = hasTaskDefaults(defaults);

  return (
    <div className="px-td-sec" data-testid="pj-task-defaults">
      <div className="px-td-sec-h">
        <Ic name="sliders" />
        Task defaults
        {set && <span className="px-td-count">new tasks start with these</span>}
      </div>
      <p className="px-td-hint px-pjd-defaults-hint">
        Fill a field in and every new task in this project starts with it. Leave it blank to set it per task.
      </p>
      <div className="px-td-props px-pjd-defaults">
        <Prop icon="clock" label="Duration" htmlFor="pj-default-hours">
          <input
            id="pj-default-hours"
            className="px-td-in px-td-hours"
            data-testid="pj-default-hours"
            inputMode="decimal"
            placeholder="per task"
            value={hours}
            onFocus={() => (hoursEditing.current = true)}
            onChange={(e) => setHours(e.target.value)}
            onBlur={saveHours}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                e.currentTarget.blur();
              } else if (e.key === 'Escape' && hours !== hoursText(defaults.estimateMinutes)) {
                e.stopPropagation();
                setHours(hoursText(defaults.estimateMinutes));
              }
            }}
          />
          <span className="px-td-unit">hours each</span>
        </Prop>

        <Prop icon="pin" label="Location" htmlFor="pj-default-location">
          <CommitField
            id="pj-default-location"
            label="Default location"
            className="px-td-in px-td-in--grow"
            value={defaults.location}
            placeholder="per task"
            onCommit={(v) => onPatch({ location: v.trim() })}
          />
        </Prop>

        <Prop icon="note" label="Details" htmlFor="pj-default-details">
          <CommitField
            id="pj-default-details"
            label="Default details"
            multiline
            rows={Math.min(8, Math.max(2, defaults.description.split('\n').length + 1))}
            className="px-td-in px-td-desc"
            value={defaults.description}
            placeholder="per task"
            onCommit={(v) => onPatch({ description: v.trimEnd() })}
          />
        </Prop>

        <Prop icon="tasklist" label="Steps" htmlFor="pj-default-step-new">
          <div className="px-pjd-defsteps">
            {defaults.steps.length > 0 && (
              <ol className="px-pjd-defsteps-list" data-testid="pj-default-steps">
                {defaults.steps.map((s, i) => (
                  <li key={`${i}:${s}`} className="px-pjd-ms-row">
                    <span className="px-pjd-defsteps-n">{i + 1}</span>
                    <CommitField
                      id={`pj-default-step-${i}`}
                      label={`Default step ${i + 1}`}
                      className="px-pjd-ms-title"
                      value={s}
                      onCommit={(t) => {
                        const clean = t.trim();
                        onPatch((cur) => ({ steps: clean ? cur.steps.map((x, j) => (j === i ? clean : x)) : cur.steps.filter((_, j) => j !== i) }));
                      }}
                    />
                    <button
                      type="button"
                      className="px-td-ib px-td-ib--danger"
                      aria-label={`Remove default step ${s}`}
                      onClick={() => onPatch((cur) => ({ steps: cur.steps.filter((_, j) => j !== i) }))}
                    >
                      <Ic name="x" />
                    </button>
                  </li>
                ))}
              </ol>
            )}
            <form className="px-addstep px-pjd-ms-add" onSubmit={addStep}>
              <input
                id="pj-default-step-new"
                data-testid="pj-default-step-new"
                aria-label="Add a default step"
                placeholder={defaults.steps.length === 0 ? 'per task' : 'Add a step — Enter to save'}
                value={stepDraft}
                onChange={(e) => setStepDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape' && stepDraft !== '') {
                    e.stopPropagation();
                    setStepDraft('');
                  }
                }}
              />
              {stepDraft.trim() !== '' && (
                <button type="submit" className="px-btn px-btn--sm px-btn--primary" data-testid="pj-default-step-add">
                  Add
                </button>
              )}
            </form>
          </div>
        </Prop>
      </div>
    </div>
  );
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}
