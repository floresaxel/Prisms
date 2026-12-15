/**
 * A project's details card (Plan › Projects, and the roadmap's flow). Side by
 * side: the left column is the summary and the way in — the project's pentagon,
 * name, state and progress, then every section with a word on where it stands
 * (red when something is wrong there). The right side is an ordinary form with
 * room to breathe, one section at a time, so nothing competes and little scrolls.
 *
 * Every field writes straight through Prisms' local-first commands, so a change
 * shows on the tab at once and syncs when it can. Escape (or Ok) closes it.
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
  Ic,
  isDurationAmount,
  Modal,
  newId,
  readTaskDefaults,
  withBudgetStrict,
  withDurationEstimate,
  withTaskDefaults,
  type DurationUnit,
  type PrismsCommands,
  type TaskDefaults,
} from '@prisms/ui';

import { formatMinutes } from '../format';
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
import { AnchorPop } from './AnchorPop';
import { ProjectEmblem } from './ProjectEmblem';
import { dayText, monthCells, monthTitle, parseDay, shiftMonth } from './project-detail-dates';
import { RunMark } from './RunMark';
import { article, lower, useTerms, type Noun, type Terms, tr } from '../terms';
import { SearchPick, type SearchPickOption } from './SearchPick';
import { useScrollFade } from './useScrollFade';
import { VisionMark } from './VisionMark';

type SectionKey = 'about' | 'brief' | 'dates' | 'hours' | 'ms' | 'deps' | 'defs' | 'links';
const SECTION_KEYS: readonly SectionKey[] = ['about', 'brief', 'dates', 'hours', 'ms', 'deps', 'defs', 'links'];
/** Each section's name in the words of the language profile. */
function sectionName(key: SectionKey, t: Terms): string {
  switch (key) {
    case 'about':
      return t.pd.about;
    case 'brief':
      return t.pd.brief;
    case 'dates':
      return t.pd.dates;
    case 'hours':
      return t.pd.hours;
    case 'ms':
      return t.milestone.many;
    case 'deps':
      return t.pd.deps;
    case 'defs':
      return t.pd.taskDefaults;
    case 'links':
      return t.pd.linksTags;
  }
}
const SIZE_NAME: Record<ProjectSize, string> = { S: 'Small', M: 'Medium', L: 'Large' };

/** Does this browser grow a textarea to its text by itself (`field-sizing: content`)? */
const sizesItself = typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('field-sizing', 'content');
function fit(el: HTMLTextAreaElement | null) {
  if (!el || sizesItself || typeof CSS === 'undefined') return;
  el.style.height = 'auto';
  el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
}

const plural = (n: number, word: string) => tr(`${n} ${word}${n === 1 ? '' : 's'}`);
/** "3 stories": a count in the profile's own word for the thing. */
const count = (n: number, noun: Noun) => `${n} ${lower(n === 1 ? noun.one : noun.many)}`;

/** Minutes → the hours text an hours field shows (one decimal at most). */
function hoursText(minutes: number | null): string {
  return minutes === null ? '' : String(Math.round((minutes / 60) * 10) / 10);
}
/** What was typed into an hours field, as minutes: null for blank, undefined for nonsense. */
function readHours(text: string): number | null | undefined {
  const t = text.trim().replace(',', '.').replace(/\s*h(ours?)?$/i, '');
  if (t === '') return null;
  const h = Number(t);
  return Number.isFinite(h) && h > 0 ? Math.max(1, Math.round(h * 60)) : undefined;
}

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
  rows = 2,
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
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!editing.current) setDraft(value);
  }, [value]);
  useLayoutEffect(() => fit(area.current), [draft]);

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
    <textarea ref={area} {...common} rows={rows} onChange={(e) => setDraft(e.target.value)} />
  ) : (
    <input {...common} onChange={(e) => setDraft(e.target.value)} />
  );
}

/** A field with its label over it. */
function Field({ label, htmlFor, className, children }: { label: string; htmlFor?: string; className?: string; children: ReactNode }) {
  return (
    <div className={`px-pjf-fld${className ? ` ${className}` : ''}`}>
      {htmlFor ? (
        <label className="px-pjf-lab" htmlFor={htmlFor}>
          {label}
        </label>
      ) : (
        <span className="px-pjf-lab">{label}</span>
      )}
      {children}
    </div>
  );
}

/** An hours field ("12.5 hours") that saves when it is left; blank clears it. */
function HoursInput({
  id,
  minutes,
  label,
  placeholder = '–',
  onCommit,
}: {
  id: string;
  minutes: number | null;
  label: string;
  placeholder?: string;
  onCommit: (minutes: number | null) => void;
}) {
  const [text, setText] = useState(hoursText(minutes));
  const editing = useRef(false);
  useEffect(() => {
    if (!editing.current) setText(hoursText(minutes));
  }, [minutes]);
  const save = () => {
    editing.current = false;
    const m = readHours(text);
    if (m === undefined) {
      setText(hoursText(minutes));
      return;
    }
    if (m !== minutes) onCommit(m);
  };
  return (
    <div className="px-pjf-inp px-pjf-inp--num">
      <input
        id={id}
        data-testid={id}
        aria-label={label}
        inputMode="decimal"
        placeholder={placeholder}
        value={text}
        onFocus={() => (editing.current = true)}
        onChange={(e) => setText(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            e.currentTarget.blur();
          } else if (e.key === 'Escape' && text !== hoursText(minutes)) {
            e.stopPropagation();
            setText(hoursText(minutes));
          }
        }}
      />
      <span>hours</span>
    </div>
  );
}

/**
 * A date you can type ("22 Jan", "fri", "+2w") or pick. It shows the stored date
 * in words while it is not being edited, and reads what was typed when it is left.
 */
function DateInput({
  id,
  value,
  todayDate,
  label,
  on,
  onFocus,
  onCommit,
  onBad,
}: {
  id: string;
  value: string | null;
  todayDate: string;
  label: string;
  /** Lit as the date the calendar under it is setting. */
  on?: boolean;
  onFocus?: () => void;
  onCommit: (iso: string | null) => void;
  onBad: () => void;
}) {
  const shown = value ? dayText(value, todayDate) : '';
  const [text, setText] = useState(shown);
  const editing = useRef(false);
  useEffect(() => {
    if (!editing.current) setText(shown);
  }, [shown]);
  const save = () => {
    editing.current = false;
    if (text === shown) return;
    if (text.trim() === '') {
      if (value !== null) onCommit(null);
      return;
    }
    const d = parseDay(text, todayDate);
    if (!d) {
      onBad();
      setText(shown);
      return;
    }
    setText(dayText(d, todayDate));
    if (d !== value) onCommit(d);
  };
  return (
    <div className={`px-pjf-inp px-pjf-inp--date${on ? ' px-pjf-inp--on' : ''}`}>
      <input
        id={id}
        data-testid={id}
        aria-label={label}
        placeholder="No date"
        autoComplete="off"
        value={text}
        onFocus={() => {
          editing.current = true;
          onFocus?.();
        }}
        onChange={(e) => setText(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            e.currentTarget.blur();
          } else if (e.key === 'Escape' && text !== shown) {
            e.stopPropagation();
            setText(shown);
          }
        }}
      />
      {value ? (
        <button type="button" className="px-pjf-ib" aria-label={`Clear ${label.toLowerCase()}`} onClick={() => onCommit(null)}>
          <Ic name="x" />
        </button>
      ) : (
        <Ic name="cal" />
      )}
    </div>
  );
}

/** A month of days, Monday first. The project's run is tinted behind its days; today has a small pentagon under it. */
function MonthGrid({
  ym,
  value,
  start,
  due,
  todayDate,
  hideOther,
  prev = true,
  next = true,
  onMonth,
  onPick,
}: {
  ym: string;
  value: string | null;
  start: string | null;
  due: string | null;
  todayDate: string;
  /** Leave the days of the months either side blank (two months side by side). */
  hideOther?: boolean;
  prev?: boolean;
  next?: boolean;
  onMonth: (step: number) => void;
  onPick: (iso: string) => void;
}) {
  return (
    <div className="px-pjf-cal">
      <div className="px-pjf-cal-h">
        <button
          type="button"
          className="px-pjf-ib"
          aria-label="Previous month"
          style={prev ? undefined : { visibility: 'hidden' }}
          tabIndex={prev ? undefined : -1}
          onClick={() => onMonth(-1)}
        >
          <Ic name="chevl" />
        </button>
        <b>{monthTitle(ym)}</b>
        <button
          type="button"
          className="px-pjf-ib"
          aria-label="Next month"
          style={next ? undefined : { visibility: 'hidden' }}
          tabIndex={next ? undefined : -1}
          onClick={() => onMonth(1)}
        >
          <Ic name="chevr" />
        </button>
      </div>
      <div className="px-pjf-cal-g">
        {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d, i) => (
          <i key={i}>{d}</i>
        ))}
        {monthCells(ym).map(({ iso, inMonth }) => {
          const inRun = start !== null && due !== null && iso >= start && iso <= due;
          const cls = [
            'px-pjf-day',
            !inMonth && (hideOther ? 'px-pjf-day--gone' : 'px-pjf-day--off'),
            inRun && 'px-pjf-day--run',
            iso === start && 'px-pjf-day--a',
            iso === due && 'px-pjf-day--b',
            iso === value && 'px-pjf-day--on',
            iso === todayDate && 'px-pjf-day--now',
          ]
            .filter(Boolean)
            .join(' ');
          return (
            <button
              key={iso}
              type="button"
              className={cls}
              aria-label={dayText(iso, todayDate)}
              aria-pressed={iso === value}
              data-day={iso}
              tabIndex={!inMonth && hideOther ? -1 : undefined}
              onClick={() => onPick(iso)}
            >
              {Number(iso.slice(8))}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function nextSortOrder(tree: TreeIndex, parentId: string): string {
  const last = childrenOf(tree, parentId).at(-1)?.sort_order ?? null;
  return last === null ? initialSortOrder() : sortOrderBetween(last, null);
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
      label={project ? `${tr('Project details: ')}${project.node.title}` : tr('Project details')}
      onClose={onClose}
      className="px-pjf"
    >
      {/* keyed by project: every draft starts over when the card moves to another project */}
      {project && <ProjectDetailBody key={project.id} {...props} project={project} />}
    </Modal>
  );
}

type PopName = 'progress' | 'more' | 'roadmap' | 'outcome' | 'msdate' | 'link';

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
  const [sec, setSec] = useState<SectionKey>('about');
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const hex = project.visionHex;
  const t = useTerms();
  const pd = t.pd;
  const sections = SECTION_KEYS.map((key) => ({ key, name: sectionName(key, t) }));
  const projectWord = lower(t.project.one);
  const taskWord = lower(t.task.one);
  const tasksWord = lower(t.task.many);

  // ── the one popover open at a time, hung under the control that opened it ──
  const [pop, setPop] = useState<{ name: PopName; el: HTMLElement; arg?: string } | null>(null);
  const popAnchor = useMemo(() => ({ current: pop?.el ?? null }), [pop?.el]);
  const togglePop = (name: PopName, el: HTMLElement, arg?: string) => {
    setConfirmDelete(false);
    setPop((p) => (p && p.el === el && p.name === name ? null : { name, el, arg }));
  };
  const closePop = (refocus = false) => {
    const el = pop?.el;
    setPop(null);
    setConfirmDelete(false);
    if (refocus) el?.focus({ preventScroll: true });
  };
  const isOpen = (name: PopName, arg?: string) => pop?.name === name && pop.arg === arg;

  /** Run a write; a refusal shows in the card instead of vanishing. */
  const run = (write: () => Promise<unknown>) => {
    setError(null);
    write().catch((e: unknown) => {
      const msg = e instanceof Error ? e.message : String(e);
      setError(/E_CYCLE/.test(msg) ? 'That link would make a loop: one of them already waits on the other.' : msg);
    });
  };
  const badDate = () => setError('That is not a date I can read. Try “22 Jan”, “fri” or “+2w”.');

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
  const patchTaskDefaults = (patch: Partial<TaskDefaults> | ((current: TaskDefaults) => Partial<TaskDefaults>)) =>
    patchAttrs((base) => withTaskDefaults(base, typeof patch === 'function' ? patch(readTaskDefaults(base)) : patch));

  // ── the body scrolls without a bar, and starts at the top of each section ──
  const fadeHost = useRef<HTMLDivElement>(null);
  const scroller = useScrollFade<HTMLDivElement>(28, fadeHost);
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [sec, scroller]);
  const goTo = (key: SectionKey) => {
    if (key === sec) return;
    setPop(null);
    setConfirmDelete(false);
    setSec(key);
  };

  // ── dates ──
  const start = project.node.start_date;
  const due = project.node.due_date;
  const [calWhich, setCalWhich] = useState<'start' | 'due'>(start && !due ? 'due' : 'start');
  const [calYm, setCalYm] = useState((start ?? todayDate).slice(0, 7));
  /** Set the start or target; refused (with a word why) when it would put them the wrong way round. */
  function setDate(which: 'start' | 'due', d: string | null): boolean {
    if (which === 'start' && d && due && d > due) {
      setError(`That is after the target, ${dayText(due, todayDate)}. Move the target first.`);
      return false;
    }
    if (which === 'due' && d && start && d < start) {
      setError(`That is before it starts, ${dayText(start, todayDate)}. Move the start first.`);
      return false;
    }
    run(() => commands.setDates(project.id, which === 'start' ? { startDate: d } : { dueDate: d }));
    // a typed date out of sight brings the calendar to it
    if (d && d.slice(0, 7) !== calYm && d.slice(0, 7) !== shiftMonth(calYm)) setCalYm(d.slice(0, 7));
    return true;
  }
  function pickDay(d: string) {
    if (setDate(calWhich, d) && calWhich === 'start' && !due) setCalWhich('due');
  }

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
  const durationEnd = project.durationEstimate && start ? durationEndDate(start, project.durationEstimate) : null;
  const durationPastTarget = durationEnd !== null && due !== null && durationEnd > due;

  // ── hours budget ──
  const [budget, setBudget] = useState(hoursText(project.budgetMinutes));
  const budgetEditing = useRef(false);
  useEffect(() => {
    if (!budgetEditing.current) setBudget(hoursText(project.budgetMinutes));
  }, [project.budgetMinutes]);
  function saveBudget() {
    budgetEditing.current = false;
    const m = readHours(budget);
    if (m === undefined) {
      setBudget(hoursText(project.budgetMinutes));
      return;
    }
    if (m !== project.budgetMinutes) run(() => commands.setEstimate(project.id, m));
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
  const [msDate, setMsDate] = useState<string | null>(null);
  const [confirmMs, setConfirmMs] = useState<string | null>(null);
  function addMilestone(e?: FormEvent) {
    e?.preventDefault();
    const t = msTitle.trim();
    if (!t) return;
    run(() =>
      commands.createMilestone({ projectId: project.id, title: t, sortOrder: nextSortOrder(tree, project.id), dueDate: msDate }),
    );
    setMsTitle('');
    setMsDate(null);
  }
  const [msYm, setMsYm] = useState(todayDate.slice(0, 7));
  const msDue = (arg: string | undefined) => (arg === 'new' ? msDate : (project.milestones.find((m) => m.id === arg)?.dueDate ?? null));
  function setMsDue(arg: string, d: string | null) {
    if (arg === 'new') setMsDate(d);
    else run(() => commands.setDates(arg, { dueDate: d }));
  }

  // ── tags & links ──
  const [tagDraft, setTagDraft] = useState('');
  function addTag() {
    const raw = tagDraft.trim();
    if (!raw) return;
    patchDetails({ tags: normalizeProjectTags([...project.details.tags, ...raw.split(',')]) });
    setTagDraft('');
  }
  const [linkLabel, setLinkLabel] = useState('');
  const [linkUrl, setLinkUrl] = useState('');
  const [linkErr, setLinkErr] = useState<string | null>(null);
  function addLink(e: FormEvent) {
    e.preventDefault();
    const url = sanitizeProjectUrl(linkUrl);
    if (!url) {
      setLinkErr('Enter a web address, like figma.com/file/…');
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
    closePop(true);
  }

  // ── placement & dependencies ──
  const visionById = useMemo(() => new Map(portfolio.visions.map((v) => [v.id, v])), [portfolio.visions]);
  const roadmapGroups = useMemo(() => {
    const groups: { key: string; label: string; hex: string | null; items: Node[] }[] = portfolio.visions
      .map((v) => ({
        key: v.id,
        label: v.title,
        hex: portfolio.projects.find((p) => p.vision?.id === v.id)?.visionHex ?? null,
        items: portfolio.roadmaps.filter((r) => r.parent_id === v.id),
      }))
      .filter((g) => g.items.length > 0);
    const orphan = portfolio.roadmaps.filter((r) => !r.parent_id || !visionById.has(r.parent_id));
    if (orphan.length > 0) groups.push({ key: '__none', label: tr('No vision'), hex: null, items: orphan });
    return groups;
  }, [portfolio.visions, portfolio.roadmaps, portfolio.projects, visionById]);
  const outcomes = useMemo(() => (project.roadmap ? readOutcomes(project.roadmap.attributes) : []), [project.roadmap]);
  const outcome = outcomes.find((o) => o.id === project.details.outcomeId) ?? null;

  function moveToRoadmap(roadmapId: string) {
    closePop(true);
    if (!roadmapId || roadmapId === project.node.parent_id) return;
    run(() => commands.moveNode(project.id, roadmapId, nextSortOrder(tree, roadmapId)));
    // an outcome belongs to its roadmap: it does not come along
    if (project.details.outcomeId) patchDetails({ outcomeId: null });
  }

  const inLinks = useMemo(() => portfolio.links.filter((l) => l.to === project.id), [portfolio.links, project.id]);
  const outLinks = useMemo(() => portfolio.links.filter((l) => l.from === project.id), [portfolio.links, project.id]);
  // a project can wait on / unlock any other project that would not close a loop
  const pickable = (q: ProjectOverview): SearchPickOption => ({
    id: q.id,
    label: q.node.title,
    lead: <ProjectEmblem color={q.visionHex} pct={q.pct} standing={q.standing} size={12} />,
  });
  const addableBefore = useMemo(
    () =>
      portfolio.projects
        .filter((q) => q.id !== project.id && !project.waitsOn.includes(q.id) && !reaches(portfolio.links, project.id, q.id))
        .map(pickable),
    [portfolio.projects, portfolio.links, project.id, project.waitsOn],
  );
  const addableAfter = useMemo(
    () =>
      portfolio.projects
        .filter((q) => q.id !== project.id && !project.unblocks.includes(q.id) && !reaches(portfolio.links, q.id, project.id))
        .map(pickable),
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

  // ── what each section says in the list on the left ──
  const dueRel = relativeDueText(project.span.end, todayDate, done);
  const overdue = dueRel !== null && dueRel.endsWith('overdue');
  const msReached = project.milestones.filter((m) => m.done).length;
  const msLate = project.milestones.some((m) => m.dueDate !== null && m.dueDate < todayDate && !m.done);
  const blockers = project.blockedBy.length;
  const links = inLinks.length + outLinks.length;
  const d = project.taskDefaults;
  const defaultsSet = [d.estimateMinutes !== null, d.location, d.description, d.steps.length > 0].filter(Boolean).length;
  const briefWords = project.node.description.trim() ? project.node.description.trim().split(/\s+/).length : 0;
  const summary: Record<SectionKey, { text: string; bad?: boolean }> = {
    about: { text: project.details.size ? SIZE_NAME[project.details.size] : '' },
    brief: { text: briefWords ? plural(briefWords, 'word') : '' },
    dates: {
      text:
        dueRel ??
        (due
          ? dayText(due, todayDate, true)
          : start
            ? `from ${dayText(start, todayDate, true)}`
            : project.durationEstimate
              ? `${project.durationEstimate.amount} ${project.durationEstimate.amount === 1 ? project.durationEstimate.unit.slice(0, -1) : project.durationEstimate.unit}`
              : ''),
      bad: overdue || durationPastTarget,
    },
    hours: {
      text: project.budgetMinutes
        ? `${hoursText(Math.round(project.loggedMinutes))} of ${hoursText(project.budgetMinutes)} h`
        : project.loggedMinutes > 0
          ? `${formatMinutes(Math.round(project.loggedMinutes))} logged`
          : '',
      bad: project.overBudgetMinutes > 0,
    },
    ms: { text: project.milestones.length ? `${msReached} of ${project.milestones.length}` : '', bad: msLate },
    deps: { text: blockers ? pd.blocking(blockers) : links ? String(links) : '', bad: blockers > 0 },
    defs: { text: defaultsSet ? `${defaultsSet} set` : '' },
    links: {
      text: project.details.links.length + project.details.tags.length ? String(project.details.links.length + project.details.tags.length) : '',
    },
  };
  const deleteParts: string[] = [];
  if (project.milestones.length > 0) deleteParts.push(count(project.milestones.length, t.milestone));
  if (project.tasks > 0) deleteParts.push(count(project.tasks, t.task));

  function onNavKey(e: KeyboardEvent<HTMLElement>) {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const i = sections.findIndex((s) => s.key === sec);
    const to = sections[(i + (e.key === 'ArrowDown' ? 1 : sections.length - 1)) % sections.length]!;
    goTo(to.key);
    e.currentTarget.querySelector<HTMLElement>(`[data-sec="${to.key}"]`)?.focus();
  }

  // ═══════════════ the sections ═══════════════
  const about = (
    <>
      <Field label={pd.name} htmlFor="pj-detail-title">
        <CommitField
          id="pj-detail-title"
          label={tr('Project name')}
          className="px-pjf-inp"
          value={project.node.title}
          placeholder={`Untitled ${projectWord}`}
          onCommit={(v) => {
            const t = v.replace(/\s*[\r\n]+\s*/g, ' ').trim();
            if (t && t !== project.node.title) run(() => commands.rename(project.id, t));
          }}
        />
      </Field>
      <Field label={pd.statusNote} htmlFor="pj-detail-pulse">
        <CommitField
          id="pj-detail-pulse"
          label={pd.statusNote}
          className="px-pjf-inp"
          value={project.details.statusNote}
          placeholder={pd.statusNotePlaceholder}
          onCommit={(v) => patchDetails({ statusNote: v.trim() })}
        />
      </Field>
      <Field label={pd.doneWhen} htmlFor="pj-detail-done-when">
        <CommitField
          id="pj-detail-done-when"
          label={pd.doneWhen}
          multiline
          rows={2}
          className="px-pjf-inp px-pjf-inp--area"
          value={project.details.doneWhen}
          placeholder={pd.doneWhenPlaceholder}
          onCommit={(v) => patchDetails({ doneWhen: v.trim() })}
        />
      </Field>
      <div className="px-pjf-f2">
        <Field label={t.roadmap.one}>
          <button
            type="button"
            className="px-pjf-inp px-pjf-inp--pick"
            data-testid="pj-detail-roadmap"
            aria-label={tr('Roadmap')}
            aria-haspopup="dialog"
            aria-expanded={isOpen('roadmap')}
            onClick={(e) => togglePop('roadmap', e.currentTarget)}
          >
            <span className={project.roadmap ? '' : 'px-pjf-none'}>{project.roadmap?.title ?? `No ${lower(t.roadmap.one)}`}</span>
            <Ic name="chevd" />
          </button>
        </Field>
        <Field label={t.outcome.one}>
          {outcomes.length > 0 ? (
            <button
              type="button"
              className="px-pjf-inp px-pjf-inp--pick"
              data-testid="pj-detail-outcome"
              aria-label={tr('Outcome')}
              aria-haspopup="dialog"
              aria-expanded={isOpen('outcome')}
              onClick={(e) => togglePop('outcome', e.currentTarget)}
            >
              <span className={outcome ? '' : 'px-pjf-none'}>{outcome ? outcome.name || t.outcome.one : 'None in particular'}</span>
              <Ic name="chevd" />
            </button>
          ) : (
            <p className="px-pjf-hint px-pjf-hint--in">{project.roadmap ? `This ${lower(t.roadmap.one)} has none yet.` : `Pick ${article(lower(t.roadmap.one))} first.`}</p>
          )}
        </Field>
      </div>
      <Field label={pd.size}>
        <div className="px-pjf-seg" role="group" aria-label="Rough size">
          {PROJECT_SIZES.map((s) => {
            const on = project.details.size === s.value;
            return (
              <button
                key={s.value}
                type="button"
                aria-pressed={on}
                data-testid={`pj-detail-size-${s.value}`}
                onClick={() => patchDetails({ size: on ? null : s.value })}
              >
                {s.label}
              </button>
            );
          })}
        </div>
      </Field>
    </>
  );

  const brief = (
    <CommitField
      id="pj-detail-desc"
      label={pd.brief}
      multiline
      rows={8}
      className="px-pjf-brief"
      value={project.node.description}
      placeholder={pd.briefPlaceholder}
      onCommit={(v) => run(() => commands.setDescription(project.id, v.trimEnd()))}
    />
  );

  const dates = (
    <>
      <div className="px-pjf-f3">
        <Field label={pd.starts} htmlFor="pj-detail-start">
          <DateInput
            id="pj-detail-start"
            label="Start date"
            value={start}
            todayDate={todayDate}
            on={calWhich === 'start'}
            onFocus={() => setCalWhich('start')}
            onCommit={(v) => setDate('start', v)}
            onBad={badDate}
          />
        </Field>
        <Field label={pd.target} htmlFor="pj-detail-due">
          <DateInput
            id="pj-detail-due"
            label="Target date"
            value={due}
            todayDate={todayDate}
            on={calWhich === 'due'}
            onFocus={() => setCalWhich('due')}
            onCommit={(v) => setDate('due', v)}
            onBad={badDate}
          />
        </Field>
        <Field label={pd.shouldTake} htmlFor="pj-detail-duration">
          <div className="px-pjf-inp px-pjf-inp--dur">
            <input
              id="pj-detail-duration"
              data-testid="pj-detail-duration"
              aria-label="Estimated duration"
              inputMode="numeric"
              placeholder="–"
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
          </div>
        </Field>
      </div>
      {project.durationEstimate ? (
        <p className="px-pjf-hint" data-testid="pj-detail-duration-note">
          {durationEnd ? (
            <>
              From its start, the estimate ends{' '}
              <span className={durationPastTarget ? 'px-pjf-bad' : undefined}>
                {dayText(durationEnd, todayDate)}
                {durationPastTarget ? ', after the target' : ''}
              </span>
              .
            </>
          ) : (
            'The estimate is counted from the start date.'
          )}
        </p>
      ) : (
        !due &&
        project.span.end && <p className="px-pjf-hint">With no target, its {tasksWord} and {lower(t.milestone.many)} end {dayText(project.span.end, todayDate)}.</p>
      )}
      <div className="px-pjf-cals" data-testid="pj-detail-calendar">
        <MonthGrid
          ym={calYm}
          value={calWhich === 'start' ? start : due}
          start={start}
          due={due}
          todayDate={todayDate}
          hideOther
          next={false}
          onMonth={(n) => setCalYm(shiftMonth(calYm, n))}
          onPick={pickDay}
        />
        <MonthGrid
          ym={shiftMonth(calYm)}
          value={calWhich === 'start' ? start : due}
          start={start}
          due={due}
          todayDate={todayDate}
          hideOther
          prev={false}
          onMonth={(n) => setCalYm(shiftMonth(calYm, n))}
          onPick={pickDay}
        />
      </div>
    </>
  );

  const barTop = Math.max(project.budgetMinutes ?? 0, project.taskEstimateMinutes, project.loggedMinutes, 60);
  const bar = (name: string, minutes: number, kind: string, testId?: string) => (
    <div className={`px-pjf-bar px-pjf-bar--${kind}`} data-testid={testId}>
      <span>{name}</span>
      <i>
        <b style={{ width: `${Math.min(100, (minutes / barTop) * 100)}%` }} />
      </i>
      <em>{formatMinutes(Math.round(minutes))}</em>
    </div>
  );
  const hours = (
    <>
      <div className="px-pjf-f3 px-pjf-f3--end">
        <Field label={pd.budget} htmlFor="pj-detail-budget">
          <div className="px-pjf-inp px-pjf-inp--num">
            <input
              id="pj-detail-budget"
              data-testid="pj-detail-budget"
              aria-label="Hours budget"
              inputMode="decimal"
              placeholder="–"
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
            <span>hours</span>
          </div>
        </Field>
        <div className="px-pjf-f3-2">
          <button
            type="button"
            role="switch"
            className="px-pjf-sw"
            data-testid="pj-detail-budget-strict"
            aria-checked={project.budgetStrict}
            onClick={() => {
              const strict = !project.budgetStrict;
              patchAttrs((base) => withBudgetStrict(base, strict));
            }}
          >
            <i />
            {pd.strict}
          </button>
        </div>
      </div>
      {project.overBudgetMinutes > 0 && project.budgetMinutes !== null && (
        <div className="px-pjf-warn" role="alert" data-testid="pj-detail-budget-warn">
          <span>
            The {tasksWord} add up to {formatMinutes(project.taskEstimateMinutes)}, {formatMinutes(project.overBudgetMinutes)} over the{' '}
            {formatMinutes(project.budgetMinutes)} {lower(pd.budget)}.
          </span>
          <button type="button" className="px-btn px-btn--sm" data-testid="pj-detail-budget-match" onClick={matchBudgetToEstimate}>
            Set {lower(pd.budget)} to {hoursText(project.taskEstimateMinutes)} h
          </button>
        </div>
      )}
      <div className="px-pjf-bars">
        {project.budgetMinutes !== null && bar('Budget', project.budgetMinutes, 'b')}
        {bar(pd.estimated, project.taskEstimateMinutes, project.overBudgetMinutes > 0 ? 'over' : 'e', 'pj-detail-budget-estimate')}
        {bar(pd.logged, project.loggedMinutes, 'v', 'pj-detail-logged')}
        {bar(pd.left, project.openMinutes, 'e')}
      </div>
    </>
  );

  const milestones = (
    <>
      {project.milestones.length > 0 && (
        <ul className="px-pjf-lis" data-testid="pj-detail-milestones">
          {project.milestones.map((m) => {
            const late = m.dueDate !== null && m.dueDate < todayDate && !m.done;
            return (
              <li key={m.id} className="px-pjf-li" data-testid={`pj-ms-${m.id}`}>
                <ProjectEmblem color={hex} pct={m.pct} standing={m.done ? 'done' : 'active'} size={14} />
                <CommitField
                  id={`pj-ms-title-${m.id}`}
                  label={`${t.milestone.one} name`}
                  className={`px-pjf-bare${m.done ? ' px-pjf-struck' : ''}`}
                  value={m.title}
                  onCommit={(t) => {
                    const clean = t.trim();
                    if (clean) run(() => commands.rename(m.id, clean));
                  }}
                />
                {confirmMs === m.id ? (
                  <span className="px-pjf-ask">
                    Delete with its {count(m.tasks, t.task)}?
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
                    <span className="px-pjf-dim">{m.tasks ? `${m.doneTasks}/${m.tasks}` : ''}</span>
                    <button
                      type="button"
                      className={`px-pjf-dt${m.dueDate ? (late ? ' px-pjf-dt--bad' : '') : ' px-pjf-dt--none'}`}
                      aria-label={`Target date for ${m.title}`}
                      aria-expanded={isOpen('msdate', m.id)}
                      onClick={(e) => {
                        setMsYm((m.dueDate ?? todayDate).slice(0, 7));
                        togglePop('msdate', e.currentTarget, m.id);
                      }}
                    >
                      {m.dueDate ? dayText(m.dueDate, todayDate, true) : 'Set a date'}
                    </button>
                    <button
                      type="button"
                      className="px-pjf-ib px-pjf-rv"
                      aria-label={`${tr('Delete milestone ')}${m.title}`}
                      onClick={() => (m.tasks > 0 ? setConfirmMs(m.id) : run(() => commands.softDelete(m.id)))}
                    >
                      <Ic name="x" />
                    </button>
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <form className="px-pjf-li px-pjf-li--add" onSubmit={addMilestone}>
        <Ic name="plus" />
        <input
          className="px-pjf-bare"
          data-testid="pj-ms-new-title"
          aria-label={`Add ${article(lower(t.milestone.one))}`}
          placeholder={`Add ${article(lower(t.milestone.one))}`}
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
            <button
              type="button"
              className={`px-pjf-dt${msDate ? '' : ' px-pjf-dt--none'}`}
              aria-label={tr('Milestone target date')}
              aria-expanded={isOpen('msdate', 'new')}
              onClick={(e) => {
                setMsYm((msDate ?? todayDate).slice(0, 7));
                togglePop('msdate', e.currentTarget, 'new');
              }}
            >
              {msDate ? dayText(msDate, todayDate, true) : 'Set a date'}
            </button>
            <button type="submit" className="px-btn px-btn--sm px-btn--primary" data-testid="pj-ms-new-submit">
              Add
            </button>
          </>
        )}
      </form>
    </>
  );

  const depSide = (side: 'in' | 'out') => {
    const list = side === 'in' ? inLinks : outLinks;
    return (
      <>
        {list.length > 0 && (
          <ul className="px-pjf-lis">
            {list.map((l) => {
              const target = portfolio.byId.get(side === 'in' ? l.from : l.to);
              if (!target) return null;
              return (
                <li key={`${l.from}>${l.to}`} className="px-pjf-li">
                  <ProjectEmblem color={target.visionHex} pct={target.pct} standing={target.standing} size={14} />
                  <button
                    type="button"
                    className={`px-pjf-dep${target.standing === 'done' ? ' px-pjf-struck' : ''}`}
                    title={`Open this ${projectWord}`}
                    onClick={() => onSelectProject(target.id)}
                  >
                    {target.node.title}
                  </button>
                  {l.edge ? (
                    <>
                      <button
                        type="button"
                        className="px-pjf-kind"
                        title="Switch between one after the other, and side by side"
                        onClick={() => toggleEdgeKind(l.edge!)}
                      >
                        {l.kind === 'SS' ? pd.kindTogether : side === 'in' ? pd.kindFirst : pd.kindAfter}
                      </button>
                      <button
                        type="button"
                        className="px-pjf-ib px-pjf-rv"
                        aria-label={`Remove the link with ${target.node.title}`}
                        onClick={() => run(() => commands.deleteEdge(l.edge!.id))}
                      >
                        <Ic name="x" />
                      </button>
                    </>
                  ) : (
                    <span className="px-pjf-kind" title={tr('Linked through their tasks')}>
                      {tr('via tasks')}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        <div className="px-pjf-pick">
          <SearchPick
            options={side === 'in' ? addableBefore : addableAfter}
            placeholder={side === 'in' ? pd.addBefore : pd.addAfter}
            label={side === 'in' ? tr('Add a project this waits for') : tr('Add a project this unlocks')}
            testId={side === 'in' ? 'pj-dep-add-before' : 'pj-dep-add-after'}
            nothing={`No other ${projectWord} can be linked here`}
            onPick={(id) =>
              run(() =>
                commands.createEdge(
                  side === 'in'
                    ? { predecessorId: id, successorId: project.id, edgeType: 'FS' }
                    : { predecessorId: project.id, successorId: id, edgeType: 'FS' },
                ),
              )
            }
          />
        </div>
      </>
    );
  };
  const deps = (
    <>
      <Field label={pd.waitsFor}>{depSide('in')}</Field>
      <Field label={pd.unlocks}>{depSide('out')}</Field>
    </>
  );

  const [stepDraft, setStepDraft] = useState('');
  function addStep(e: FormEvent) {
    e.preventDefault();
    const t = stepDraft.trim();
    if (!t) return;
    patchTaskDefaults((cur) => ({ steps: [...cur.steps, t] }));
    setStepDraft('');
  }
  const defaults = (
    <div className="px-pjf-defs" data-testid="pj-task-defaults">
      <p className="px-pjf-hint px-pjf-hint--top">
        {pd.defaultsHint}
      </p>
      <div className="px-pjf-f3">
        <Field label={pd.timeEach} htmlFor="pj-default-hours">
          <HoursInput
            id="pj-default-hours"
            label="Default hours"
            minutes={d.estimateMinutes}
            onCommit={(m) => patchTaskDefaults({ estimateMinutes: m })}
          />
        </Field>
        <Field label={pd.place} htmlFor="pj-default-location" className="px-pjf-f3-2">
          <CommitField
            id="pj-default-location"
            label="Default location"
            className="px-pjf-inp"
            value={d.location}
            placeholder={tr('Set per task')}
            onCommit={(v) => patchTaskDefaults({ location: v.trim() })}
          />
        </Field>
      </div>
      <Field label={pd.defaultDetails} htmlFor="pj-default-details">
        <CommitField
          id="pj-default-details"
          label="Default details"
          multiline
          rows={2}
          className="px-pjf-inp px-pjf-inp--area"
          value={d.description}
          placeholder={tr('Set per task')}
          onCommit={(v) => patchTaskDefaults({ description: v.trimEnd() })}
        />
      </Field>
      <Field label={pd.steps}>
        {d.steps.length > 0 && (
          <ol className="px-pjf-lis" data-testid="pj-default-steps">
            {d.steps.map((s, i) => (
              <li key={`${i}:${s}`} className="px-pjf-li">
                <span className="px-pjf-num">{i + 1}</span>
                <CommitField
                  id={`pj-default-step-${i}`}
                  label={`Default step ${i + 1}`}
                  className="px-pjf-bare"
                  value={s}
                  onCommit={(t) => {
                    const clean = t.trim();
                    patchTaskDefaults((cur) => ({
                      steps: clean ? cur.steps.map((x, j) => (j === i ? clean : x)) : cur.steps.filter((_, j) => j !== i),
                    }));
                  }}
                />
                <button
                  type="button"
                  className="px-pjf-ib px-pjf-rv"
                  aria-label={`Remove default step ${s}`}
                  onClick={() => patchTaskDefaults((cur) => ({ steps: cur.steps.filter((_, j) => j !== i) }))}
                >
                  <Ic name="x" />
                </button>
              </li>
            ))}
          </ol>
        )}
        <form className="px-pjf-li px-pjf-li--add" onSubmit={addStep}>
          <Ic name="plus" />
          <input
            id="pj-default-step-new"
            className="px-pjf-bare"
            data-testid="pj-default-step-new"
            aria-label="Add a default step"
            placeholder={d.steps.length ? `Add to ${lower(pd.steps)}` : `${pd.steps}: set per ${taskWord}`}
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
      </Field>
    </div>
  );

  const linksAndTags = (
    <>
      <Field label={pd.links}>
        {project.details.links.length > 0 && (
          <ul className="px-pjf-lis" data-testid="pj-detail-links">
            {project.details.links.map((l) => (
              <li key={l.id} className="px-pjf-li">
                <Ic name="ext" />
                <a href={l.url} target="_blank" rel="noopener noreferrer">
                  {l.label}
                </a>
                <span className="px-pjf-dim px-pjf-host">{hostOf(l.url)}</span>
                <button
                  type="button"
                  className="px-pjf-ib px-pjf-rv"
                  aria-label={`Remove link ${l.label}`}
                  onClick={() => patchDetails({ links: project.details.links.filter((x) => x.id !== l.id) })}
                >
                  <Ic name="x" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <button
          type="button"
          className="px-pjf-li px-pjf-li--add"
          data-testid="pj-link-add"
          aria-expanded={isOpen('link')}
          onClick={(e) => togglePop('link', e.currentTarget)}
        >
          <Ic name="plus" />
          Add a link
        </button>
      </Field>
      <Field label={pd.tags}>
        <div className="px-pjf-tags" data-testid="pj-detail-tags">
          {project.details.tags.map((t) => (
            <span key={t} className="px-pjf-tag">
              #{t}
              <button type="button" aria-label={`Remove tag ${t}`} onClick={() => patchDetails({ tags: project.details.tags.filter((x) => x !== t) })}>
                <Ic name="x" />
              </button>
            </span>
          ))}
          <input
            className="px-pjf-tag-in"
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
      </Field>
    </>
  );

  const body: Record<SectionKey, ReactNode> = {
    about,
    brief,
    dates,
    hours,
    ms: milestones,
    deps,
    defs: defaults,
    links: linksAndTags,
  };

  // ═══════════════ the popovers ═══════════════
  const opt = (on: boolean, testId: string, onPick: () => void, main: ReactNode, sub?: string) => (
    <button key={testId} type="button" role="option" aria-selected={on} className="px-pjf-opt" data-testid={testId} onClick={onPick}>
      <span>
        <b>{main}</b>
        {sub && <em>{sub}</em>}
      </span>
      {on && <Ic name="check" />}
    </button>
  );
  function popBody(): ReactNode {
    if (!pop) return null;
    switch (pop.name) {
      case 'progress':
        return (
          <>
            <dl className="px-pjf-nums">
              <div>
                <dt>{t.task.many} done</dt>
                <dd>
                  {project.doneTasks} of {project.tasks}
                </dd>
              </div>
              <div>
                <dt>{pd.logged}</dt>
                <dd>{formatMinutes(Math.round(project.loggedMinutes))}</dd>
              </div>
              <div>
                <dt>{pd.left}</dt>
                <dd>{formatMinutes(project.openMinutes)}</dd>
              </div>
            </dl>
            {onNavigate && (
              <div className="px-pjf-pfoot">
                <span className="px-grow" />
                <button type="button" className="px-pjf-lnk" onClick={() => onNavigate('/tasks')}>
                  Open its {tasksWord}
                </button>
              </div>
            )}
          </>
        );
      case 'more':
        if (confirmDelete)
          return (
            <>
              <p className="px-pjf-pask">
                Delete “{project.node.title}”{deleteParts.length > 0 ? ` with its ${deleteParts.join(' and ')}` : ''}?
              </p>
              <div className="px-pjf-pfoot">
                <span className="px-grow" />
                <button type="button" className="px-btn px-btn--sm" onClick={() => setConfirmDelete(false)}>
                  Keep
                </button>
                <button
                  type="button"
                  className="px-btn px-btn--sm px-btn--danger"
                  data-testid="pj-detail-delete-confirm"
                  onClick={() => {
                    run(() => commands.softDelete(project.id));
                    setPop(null);
                    onClose();
                  }}
                >
                  Delete
                </button>
              </div>
            </>
          );
        return (
          <>
            {onNavigate && project.roadmap && (
              <button
                type="button"
                className="px-pjf-opt"
                data-testid="pj-detail-roadmap-link"
                onClick={() => onNavigate(`/roadmap#${project.roadmap!.id}`)}
              >
                <Ic name="route" />
                <span>
                  <b>See it on the {lower(t.roadmap.one)}</b>
                </span>
              </button>
            )}
            {onNavigate && (
              <button type="button" className="px-pjf-opt" data-testid="pj-detail-tasks-link" onClick={() => onNavigate('/tasks')}>
                <Ic name="list" />
                <span>
                  <b>Open its {tasksWord}</b>
                </span>
              </button>
            )}
            {onNavigate && <hr />}
            <button type="button" className="px-pjf-opt px-pjf-opt--red" data-testid="pj-detail-delete" onClick={() => setConfirmDelete(true)}>
              <Ic name="trash" />
              <span>
                <b>Delete {projectWord}</b>
              </span>
            </button>
          </>
        );
      case 'roadmap':
        return (
          <div role="listbox" aria-label={tr('Roadmap')}>
            {roadmapGroups.map((g) => (
              <div key={g.key} role="group" aria-label={g.label}>
                <div className="px-pjf-pgrp">
                  {g.hex && <VisionMark hex={g.hex} />}
                  {g.label}
                </div>
                {g.items.map((r) =>
                  opt(r.id === project.node.parent_id, `pj-detail-roadmap-opt-${r.id}`, () => moveToRoadmap(r.id), r.title),
                )}
              </div>
            ))}
          </div>
        );
      case 'outcome':
        return (
          <div role="listbox" aria-label={tr('Outcome')}>
            {outcomes.map((o) =>
              opt(
                o.id === project.details.outcomeId,
                `pj-detail-outcome-opt-${o.id}`,
                () => {
                  patchDetails({ outcomeId: o.id });
                  closePop(true);
                },
                o.name || t.outcome.one,
                o.statement || undefined,
              ),
            )}
            {opt(
              !project.details.outcomeId,
              'pj-detail-outcome-opt-none',
              () => {
                patchDetails({ outcomeId: null });
                closePop(true);
              },
              `No particular ${lower(t.outcome.one)}`,
            )}
          </div>
        );
      case 'msdate': {
        const arg = pop.arg!;
        const val = msDue(arg);
        return (
          <>
            {val && (
              <div className="px-pjf-pfoot px-pjf-pfoot--top">
                <span>{dayText(val, todayDate)}</span>
                <span className="px-grow" />
                <button
                  type="button"
                  className="px-pjf-lnk px-pjf-lnk--red"
                  onClick={() => {
                    setMsDue(arg, null);
                    closePop(true);
                  }}
                >
                  No date
                </button>
              </div>
            )}
            <MonthGrid
              ym={msYm}
              value={val}
              start={start}
              due={due}
              todayDate={todayDate}
              onMonth={(n) => setMsYm(shiftMonth(msYm, n))}
              onPick={(iso) => {
                setMsDue(arg, iso);
                closePop(true);
              }}
            />
          </>
        );
      }
      case 'link':
        return (
          <form onSubmit={addLink}>
            <input
              className="px-pjf-pin"
              data-first
              data-testid="pj-link-url"
              aria-label="Link address"
              placeholder="Paste a web address"
              value={linkUrl}
              onChange={(e) => {
                setLinkUrl(e.target.value);
                setLinkErr(null);
              }}
            />
            <input
              className="px-pjf-pin"
              data-testid="pj-link-label"
              aria-label="Link label"
              placeholder="Call it something (optional)"
              value={linkLabel}
              onChange={(e) => setLinkLabel(e.target.value)}
            />
            {linkErr && (
              <p className="px-pjf-perr" role="alert">
                {linkErr}
              </p>
            )}
            <div className="px-pjf-pfoot">
              <span className="px-grow" />
              <button type="submit" className="px-btn px-btn--sm px-btn--primary" data-testid="pj-link-save">
                Add link
              </button>
            </div>
          </form>
        );
    }
  }
  const POP_WIDTH: Record<PopName, number> = { progress: 280, more: 260, roadmap: 284, outcome: 300, msdate: 290, link: 320 };
  const POP_LABEL: Record<PopName, string> = {
    progress: 'Progress',
    more: 'More actions',
    roadmap: `Pick ${article(lower(t.roadmap.one))}`,
    outcome: tr('Pick an outcome'),
    msdate: tr('Milestone date'),
    link: 'Add a link',
  };

  const current = sections.find((s) => s.key === sec)!;
  return (
    <div className="px-pjf-grid" data-testid="pj-detail-panel" data-project={project.id} style={{ ['--pj-c' as string]: hex }}>
      <aside className="px-pjf-side">
        <div className="px-pjf-id">
          <ProjectEmblem color={hex} pct={project.pct} standing={project.standing} size={26} />
          <h2 title={project.node.title}>{project.node.title || `Untitled ${projectWord}`}</h2>
          <div className="px-pjf-sts">
            <span className={`px-pjf-st px-pjf-st--${project.standing}`} data-testid="pj-detail-standing">
              {STANDING_LABEL[project.standing]}
            </span>
            {project.isRunning && !done && (
              <span className="px-pjf-st px-pjf-st--now" data-testid="pj-detail-running">
                <RunMark tone="blue" size={9} shape="pentagon" />
                Clocked in
              </span>
            )}
          </div>
          {project.tasks > 0 && (
            <button
              type="button"
              className="px-pjf-prog"
              data-testid="pj-detail-meter"
              aria-expanded={isOpen('progress')}
              onClick={(e) => togglePop('progress', e.currentTarget)}
            >
              <i>
                <b style={{ width: `${done ? 100 : project.exactPct}%` }} />
              </i>
              <span>
                <b>{project.pct}%</b> {project.doneTasks} of {count(project.tasks, t.task)}
              </span>
            </button>
          )}
        </div>
        <nav aria-label="Sections" onKeyDown={onNavKey}>
          {sections.map((s) => (
            <button
              key={s.key}
              type="button"
              data-sec={s.key}
              data-testid={`pj-sec-${s.key}`}
              aria-current={s.key === sec ? 'page' : undefined}
              tabIndex={s.key === sec ? 0 : -1}
              onClick={() => goTo(s.key)}
            >
              <span>{s.name}</span>
              <em className={summary[s.key].bad ? 'px-pjf-bad' : undefined}>{summary[s.key].text}</em>
            </button>
          ))}
        </nav>
      </aside>

      <div className="px-pjf-main">
        <header className="px-pjf-k">
          <h3>{current.name}</h3>
          <span className="px-grow" />
          {done && (
            <button
              type="button"
              className="px-btn px-btn--sm"
              data-testid="pj-detail-reopen"
              title={`Open it again so ${tasksWord} can be assigned to it. It finishes by itself when its ${tasksWord} are all done.`}
              onClick={reopen}
            >
              Reopen
            </button>
          )}
          <button
            type="button"
            className="px-pjf-ib px-pjf-ib--l"
            data-testid="pj-detail-more"
            aria-label="More actions"
            aria-expanded={isOpen('more')}
            onClick={(e) => togglePop('more', e.currentTarget)}
          >
            <Ic name="dots" />
          </button>
          <button type="button" className="px-pjf-ib px-pjf-ib--l" data-testid="pj-detail-close" aria-label={`Close ${projectWord} details`} onClick={onClose}>
            <Ic name="x" />
          </button>
        </header>
        <div ref={fadeHost} className="px-td-fade px-pjf-body">
          <div ref={scroller} className="px-td-fade-in">
            <div key={sec} className={`px-pjf-in px-pjf-in--${sec}`} data-testid={`pj-detail-sec-${sec}`}>
              {body[sec]}
            </div>
          </div>
        </div>
        <footer className="px-pjf-foot">
          {error && (
            <p className="px-pjf-err" role="alert" data-testid="pj-detail-error">
              {error}
            </p>
          )}
          <span className="px-grow" />
          <button type="button" className="px-btn px-btn--primary" data-testid="pj-detail-done" onClick={onClose}>
            Ok
          </button>
        </footer>
      </div>

      {pop && (
        <AnchorPop
          key={`${pop.name}:${pop.arg ?? ''}`}
          anchor={popAnchor}
          hex={hex}
          width={POP_WIDTH[pop.name]}
          label={POP_LABEL[pop.name]}
          className={`px-pjf-pop px-pjf-pop--${pop.name}`}
          testId={`pj-pop-${pop.name}`}
          noFocus={pop.name === 'msdate'}
          onClose={closePop}
        >
          {popBody()}
        </AnchorPop>
      )}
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
