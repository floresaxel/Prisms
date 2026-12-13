/**
 * Habits & skills (§1.2, §7.2): create/edit/delete recurring practices tied to
 * a vision, check them off, and track streaks, the daily-target ring, and (for
 * skills) practice hours + levels + mastery progress. Every value is computed
 * live in core from local facts — the ring fills while a skill task's timer
 * runs — with the server aggregate's `computed_at` shown as a freshness label
 * over the live value (§7.2: live incremental, canonical overwrite). Below the
 * cards, the tracking review (calendar heatmap, range stats, per-habit table).
 */
import { useEffect, useMemo, useState } from 'react';

import { ancestorsOf, asEpochMillis, type Instant, type TreeIndex } from '@prisms/core';
import { Ic, List, ListItem, Modal, useCommands, useFactContext, useHabits, useHabitsHydrated, useHabitTasks, useIsHydrated, useNodeTree, usePrismsData, type CommandContext, type HabitView } from '@prisms/ui';
import { HabitReviewCard } from '../components/HabitReviewCard';
import { PageHead } from '../components/PageHead';

import { usePersistedText } from '../drafts';
import { formatMinutes } from '../format';

type StreakMode = 'perfect_planned' | 'daily' | 'weekly' | 'monthly' | 'quarterly' | 'yearly';
const STREAK_MODES: StreakMode[] = ['daily', 'perfect_planned', 'weekly', 'monthly', 'quarterly', 'yearly'];

/** Occurrence pattern aligned with the chosen streak period. */
function rruleFor(mode: StreakMode): string {
  switch (mode) {
    case 'weekly': return 'FREQ=WEEKLY';
    case 'monthly': return 'FREQ=MONTHLY';
    case 'quarterly': return 'FREQ=MONTHLY;INTERVAL=3';
    case 'yearly': return 'FREQ=YEARLY';
    default: return 'FREQ=DAILY';
  }
}

/** "1, 10, 100" → [1, 10, 100] (positive, ascending-as-typed). */
function parseLevels(text: string): number[] {
  return text.split(',').map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n > 0);
}

/** What a habit is measured by: check-offs, or clocked time under a vision / project. */
type HabitKind = 'check' | 'quota';
/** A quota needs a whole period, so `perfect_planned` (a check-off rule) is not offered. */
const QUOTA_MODES: StreakMode[] = ['daily', 'weekly', 'monthly', 'quarterly', 'yearly'];

/** The noun of a streak period: "2h / week". */
function periodNoun(mode: string): string {
  switch (mode) {
    case 'weekly': return 'week';
    case 'monthly': return 'month';
    case 'quarterly': return 'quarter';
    case 'yearly': return 'year';
    default: return 'day';
  }
}

/** "1.5" (hours) → 90 minutes; null when empty or not positive. */
function hoursToMinutes(text: string): number | null {
  const h = Number(text.replace(',', '.'));
  if (text.trim() === '' || !Number.isFinite(h) || h <= 0) return null;
  return Math.max(1, Math.round(h * 60));
}

/** 1h rather than 1h 0m for a round quota. */
function formatQuota(min: number): string {
  return formatMinutes(min).replace(/ 0m$/, '');
}

function minutesToHoursText(min: number): string {
  return String(Math.round((min / 60) * 100) / 100);
}

/** The vision itself, then every project inside it (indented under the vision). */
function useQuotaTargets(tree: TreeIndex, visionId: string): { id: string; label: string }[] {
  return useMemo(() => {
    const vision = tree.byId.get(visionId);
    if (!vision) return [];
    const projects = [...tree.byId.values()]
      .filter((n) => n.node_type === 'project' && ancestorsOf(tree, n.id).some((a) => a.id === visionId))
      .sort((a, b) => a.title.localeCompare(b.title));
    return [
      { id: vision.id, label: `${vision.title} (whole vision)` },
      ...projects.map((p) => ({ id: p.id, label: `— ${p.title}` })),
    ];
  }, [tree, visionId]);
}

function QuotaLine({ view }: { view: HabitView }) {
  const q = view.quota;
  if (!q) return null;
  const left = Math.max(0, q.quotaMinutes - q.minutes);
  return (
    <span data-testid={`quota-${view.habit.id}`}>
      {formatMinutes(q.minutes)} / {formatQuota(q.quotaMinutes)} this {periodNoun(view.habit.streak_mode)} on <b>{q.nodeTitle}</b>
      {q.met ? ' · met' : ` · ${formatMinutes(left)} to go`}
    </span>
  );
}

function Ring({ view }: { view: HabitView }) {
  const r = 26;
  const c = 2 * Math.PI * r;
  const fill = view.ringFill ?? 0;
  return (
    <div
      className="px-ring"
      data-testid={`ring-${view.habit.id}`}
      data-fill={fill.toFixed(3)}
      title={view.quota ? `${formatMinutes(view.quota.minutes)} this ${periodNoun(view.habit.streak_mode)}` : `${view.todayMinutes.toFixed(0)}m today`}
    >
      <svg width="64" height="64" viewBox="0 0 64 64">
        <circle cx="32" cy="32" r={r} className="px-ring-track" />
        <circle cx="32" cy="32" r={r} className="px-ring-fill" strokeDasharray={c} strokeDashoffset={c * (1 - fill)} transform="rotate(-90 32 32)" />
      </svg>
      <span className="px-ring-label">{view.dailyTargetMinutes || view.quota ? `${Math.round(fill * 100)}%` : '—'}</span>
    </div>
  );
}

function PracticeLine({ view }: { view: HabitView }) {
  const { practice, habit } = view;
  const hasLevels = habit.level_thresholds_hours.length > 0;
  const mastery = habit.mastery_target_hours;
  // A "skill" is a habit that accrues practice: it has a mastery target,
  // levels, or simply logged time. Plain check-off habits show no hours.
  if (!hasLevels && mastery == null && practice.minutes <= 0) return null;
  return (
    <span data-testid={`practice-${habit.id}`}>
      {' · '}{practice.hours.toFixed(1)}h
      {hasLevels && ` · L${practice.level}${practice.nextThresholdHours != null ? ` (next ${practice.nextThresholdHours}h)` : ' (max)'}`}
      {mastery != null && ` · ${Math.min(100, Math.round((practice.hours / mastery) * 100))}% to ${mastery}h`}
    </span>
  );
}

interface EditState {
  id: string;
  visionId: string;
  title: string;
  dailyTarget: string;
  mastery: string;
  levels: string;
  kind: HabitKind;
  mode: StreakMode;
  quotaNode: string;
  quotaHours: string;
}

export function Habits({ ctx }: { ctx: CommandContext }) {
  const { mappedTimeEntries } = usePrismsData();
  const hasRunningTimer = useMemo(
    () => mappedTimeEntries.some((e) => e.ended_at === null && e.deleted_at === null),
    [mappedTimeEntries],
  );
  const [now, setNow] = useState<Instant>(asEpochMillis(Date.now()));
  useEffect(() => {
    if (hasRunningTimer) {
      const t = setInterval(() => setNow(asEpochMillis(Date.now())), 15_000);
      return () => clearInterval(t);
    }
    let interval: ReturnType<typeof setInterval> | undefined;
    const tick = () => setNow(asEpochMillis(Date.now()));
    const first = setTimeout(() => {
      tick();
      interval = setInterval(tick, 60_000);
    }, 60_000 - (Date.now() % 60_000) + 50);
    return () => {
      clearTimeout(first);
      if (interval !== undefined) clearInterval(interval);
    };
  }, [hasRunningTimer]);

  const fact = useFactContext();
  const tree = useNodeTree();
  const habits = useHabits(now);
  const habitTasks = useHabitTasks(now);
  const commands = useCommands(ctx);
  // §7.15: gate the empty branch + the vision `<select>` placeholder on hydration
  // (the habits list on its own read, the vision picker on the shared base tables).
  const habitsHydrated = useHabitsHydrated();
  const hydrated = useIsHydrated();

  const visions = useMemo(
    () => [...tree.byId.values()].filter((n) => n.node_type === 'vision').sort((a, b) => (a.sort_order < b.sort_order ? -1 : 1)),
    [tree],
  );

  const [title, setTitle] = usePersistedText('habits.new-title');
  const [visionId, setVisionId] = useState('');
  const [mode, setMode] = useState<StreakMode>('daily');
  const [dailyTarget, setDailyTarget] = useState('');
  const [mastery, setMastery] = useState('');
  const [levels, setLevels] = useState('');
  const [kind, setKind] = useState<HabitKind>('check');
  const [quotaNode, setQuotaNode] = useState('');
  const [quotaHours, setQuotaHours] = useState('');
  const [edit, setEdit] = useState<EditState | null>(null);

  const selectedVision = visionId || visions[0]?.id || '';
  const quotaTargets = useQuotaTargets(tree, selectedVision);
  // the picked target must belong to the picked vision; default = the vision itself
  const selectedQuotaNode = quotaTargets.some((t) => t.id === quotaNode) ? quotaNode : selectedVision;
  const editTargets = useQuotaTargets(tree, edit?.visionId ?? '');
  const quotaMinutes = hoursToMinutes(quotaHours);
  const formModes = kind === 'quota' ? QUOTA_MODES : STREAK_MODES;
  const formMode: StreakMode = formModes.includes(mode) ? mode : 'daily';

  async function create(e: React.FormEvent) {
    e.preventDefault();
    if (title.trim() === '' || selectedVision === '') return;
    if (kind === 'quota') {
      if (quotaMinutes === null) return;
      await commands.createHabit({
        visionId: selectedVision,
        title: title.trim(),
        rrule: rruleFor(formMode),
        streakMode: formMode,
        quota: { nodeId: selectedQuotaNode, minutes: quotaMinutes },
      });
      setQuotaHours('');
    } else {
      await commands.createHabit({
        visionId: selectedVision,
        title: title.trim(),
        rrule: rruleFor(formMode),
        streakMode: formMode,
        dailyTargetMinutes: dailyTarget === '' ? null : Number(dailyTarget),
        masteryTargetHours: mastery === '' ? null : Number(mastery),
        levelThresholdsHours: parseLevels(levels),
      });
      setDailyTarget('');
      setMastery('');
      setLevels('');
    }
    setTitle('');
  }

  function openEdit(view: HabitView) {
    const h = view.habit;
    setEdit({
      id: h.id,
      visionId: h.vision_id,
      title: h.title,
      dailyTarget: h.daily_target_minutes?.toString() ?? '',
      mastery: h.mastery_target_hours?.toString() ?? '',
      levels: h.level_thresholds_hours.join(', '),
      kind: h.quota_node_id ? 'quota' : 'check',
      mode: h.streak_mode,
      quotaNode: h.quota_node_id ?? h.vision_id,
      quotaHours: h.quota_minutes ? minutesToHoursText(h.quota_minutes) : '',
    });
  }

  const editQuotaMinutes = edit ? hoursToMinutes(edit.quotaHours) : null;
  const editInvalid = !edit || edit.title.trim() === '' || (edit.kind === 'quota' && editQuotaMinutes === null);

  async function saveEdit() {
    if (!edit || editInvalid) return;
    const original = habits.find((v) => v.habit.id === edit.id)?.habit;
    const quotaMode = edit.kind === 'quota' && !QUOTA_MODES.includes(edit.mode) ? 'daily' : edit.mode;
    const nodeOk = editTargets.some((t) => t.id === edit.quotaNode) ? edit.quotaNode : edit.visionId;
    await commands.updateHabit(edit.id, {
      title: edit.title.trim(),
      dailyTargetMinutes: edit.kind === 'quota' ? null : edit.dailyTarget === '' ? null : Number(edit.dailyTarget),
      masteryTargetHours: edit.kind === 'quota' ? null : edit.mastery === '' ? null : Number(edit.mastery),
      levelThresholdsHours: edit.kind === 'quota' ? [] : parseLevels(edit.levels),
      ...(original && original.streak_mode !== quotaMode ? { streakMode: quotaMode, rrule: rruleFor(quotaMode) } : {}),
      quota: edit.kind === 'quota' ? { nodeId: nodeOk, minutes: editQuotaMinutes! } : null,
    });
    setEdit(null);
  }

  return (
    <section>
      <PageHead>
        <h1>Habits &amp; skills</h1>
      </PageHead>

      <form onSubmit={create} className="px-habit-form" data-testid="habit-form">
        <input className="px-input" placeholder="New habit…" value={title} data-testid="habit-title" onChange={(e) => setTitle(e.target.value)} />
        <select className="px-select" value={selectedVision} data-testid="habit-vision" onChange={(e) => setVisionId(e.target.value)} disabled={visions.length === 0}>
          {visions.length === 0 && <option value="">{hydrated ? 'Create a vision first' : 'Loading…'}</option>}
          {visions.map((v) => <option key={v.id} value={v.id}>{v.title}</option>)}
        </select>
        <select className="px-select" value={kind} data-testid="habit-kind" aria-label="Measured by" onChange={(e) => setKind(e.target.value as HabitKind)}>
          <option value="check">Check-off</option>
          <option value="quota">Clocked time</option>
        </select>
        <select className="px-select" value={formMode} data-testid="habit-mode" aria-label={kind === 'quota' ? 'Every' : 'Streak'} onChange={(e) => setMode(e.target.value as StreakMode)}>
          {formModes.map((m) => <option key={m} value={m}>{kind === 'quota' ? `per ${periodNoun(m)}` : m}</option>)}
        </select>
        {kind === 'quota' ? (
          <>
            <input
              className="px-input"
              placeholder={`hours / ${periodNoun(formMode)}`}
              inputMode="decimal"
              value={quotaHours}
              data-testid="habit-quota-hours"
              aria-label="Hours per period"
              onChange={(e) => setQuotaHours(e.target.value.replace(/[^0-9.,]/g, ''))}
              style={{ width: 120 }}
            />
            <span className="px-muted" style={{ fontSize: 12 }}>clocked on</span>
            <select className="px-select" value={selectedQuotaNode} data-testid="habit-quota-node" aria-label="Clocked on" onChange={(e) => setQuotaNode(e.target.value)} disabled={quotaTargets.length === 0}>
              {quotaTargets.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
            </select>
          </>
        ) : (
          <>
            <input className="px-input" placeholder="daily target (min)" value={dailyTarget} data-testid="habit-target" onChange={(e) => setDailyTarget(e.target.value.replace(/[^0-9]/g, ''))} style={{ width: 130 }} />
            <input className="px-input" placeholder="mastery (h)" value={mastery} data-testid="habit-mastery" onChange={(e) => setMastery(e.target.value.replace(/[^0-9]/g, ''))} style={{ width: 110 }} />
            <input className="px-input" placeholder="levels e.g. 1,10,100" value={levels} data-testid="habit-levels" onChange={(e) => setLevels(e.target.value)} style={{ width: 150 }} />
          </>
        )}
        <button className="px-btn px-btn--primary" type="submit" data-testid="habit-add" disabled={selectedVision === '' || (kind === 'quota' && quotaMinutes === null)}>Add</button>
      </form>

      <ul className="px-hb-grid" data-testid="habits">
        {habits.length === 0 && <li className="px-card px-hb-card px-muted">{habitsHydrated ? 'No habits yet.' : 'Loading…'}</li>}
        {habits.map((view) => {
          const mastery = view.habit.mastery_target_hours;
          const masteryPct = mastery ? Math.min(100, Math.round((view.practice.hours / mastery) * 100)) : 0;
          const conf = view.tagConfirmation;
          const confTotal = conf.yes + conf.no + conf.pending;
          return (
            <li className="px-card px-hb-card" key={view.habit.id}>
              <div className="px-hb-top">
                <Ring view={view} />
                <b>{view.habit.title}</b>
                <span className="px-streak" data-testid={`streak-${view.habit.id}`}><Ic name="flame" />{view.streak.current}</span>
              </div>
              <div className="px-hb-info" data-testid={`habit-stats-${view.habit.id}`}>
                <span>{view.quota ? `per ${periodNoun(view.habit.streak_mode)}` : view.habit.streak_mode} · best {view.streak.longest}</span>
                {view.quota ? (
                  <>
                    <br />
                    <QuotaLine view={view} />
                  </>
                ) : (
                  view.dailyTargetMinutes != null && <span> · {formatMinutes(view.todayMinutes)}/{view.dailyTargetMinutes}m today</span>
                )}
                <PracticeLine view={view} />
                {confTotal > 0 && (
                  <span data-testid={`tagconf-${view.habit.id}`}>
                    {' · '}✓ {conf.yes}/{confTotal}{conf.pending > 0 ? ` (${conf.pending} pending)` : ''}
                  </span>
                )}
                <span> · {view.serverComputedAt ? `synced ${new Date(view.serverComputedAt).toLocaleDateString()}` : 'live'}</span>
              </div>
              {mastery != null && (
                <div className="px-mastery">
                  <div className="px-cbar-lbl" style={{ fontSize: 11 }}><span>{view.practice.hours.toFixed(1)}h / {mastery}h mastery</span><span>{masteryPct}%</span></div>
                  <div className="px-mastery-trk"><div className="px-mastery-fil" style={{ width: `${masteryPct}%` }} /></div>
                </div>
              )}
              <div className="px-hb-foot">
                {view.quota ? (
                  // a quota is met by the clock, never by a check-off
                  <span className={`px-badge${view.quota.met ? ' px-badge--done' : ''}`} data-testid={`habit-quota-state-${view.habit.id}`}>
                    {view.quota.met ? 'Met ✓' : `${Math.round(view.quota.fill * 100)}% this ${periodNoun(view.habit.streak_mode)}`}
                  </span>
                ) : (
                  <button
                    className="px-btn px-btn--sm px-btn--primary"
                    data-testid={`habit-check-${view.habit.id}`}
                    disabled={view.doneToday}
                    onClick={() => void commands.checkOffHabit({ habitId: view.habit.id, occurrenceDate: fact.today(now) })}
                  >
                    {view.doneToday ? 'Done ✓' : 'Check off'}
                  </button>
                )}
                <button className="px-btn px-btn--sm" data-testid={`habit-edit-${view.habit.id}`} onClick={() => openEdit(view)}>Edit</button>
                <button className="px-btn px-btn--sm px-btn--danger" aria-label="delete" data-testid={`habit-delete-${view.habit.id}`} onClick={() => void commands.deleteHabit(view.habit.id)}>×</button>
              </div>
            </li>
          );
        })}
      </ul>

      {habits.length > 0 && (
        <div className="px-an-sec px-hb-review" aria-labelledby="hb-sec-tracking">
          <div className="px-an-sechead">
            <h2 id="hb-sec-tracking" className="px-an-sectitle">Tracking</h2>
            <span className="px-an-secsub">Calendar heatmap, completion rates, and streaks</span>
          </div>
          <HabitReviewCard now={now} habitsHydrated={habitsHydrated} />
        </div>
      )}

      {habitTasks.length > 0 && (
        <div data-testid="habit-tasks" style={{ marginTop: 24 }}>
          <h2>Recurring tasks</h2>
          {habitTasks.map(({ habit, tasks }) => (
            <div key={habit.id} data-testid={`habit-tasks-${habit.id}`} style={{ marginBottom: 12 }}>
              <h3 style={{ marginBottom: 4 }}>{habit.title}</h3>
              <List>
                {tasks.map((item) => (
                  <ListItem
                    key={item.task.id}
                    leading={<span className={`px-badge px-badge--${item.status}`}>{item.status}</span>}
                    trailing={
                      <button
                        className="px-btn px-btn--primary"
                        data-testid={`habit-task-check-${item.task.id}`}
                        onClick={() => void commands.checkOff(item.task.id)}
                      >
                        Done
                      </button>
                    }
                  >
                    {item.task.title}
                  </ListItem>
                ))}
              </List>
            </div>
          ))}
        </div>
      )}

      <Modal
        open={edit !== null}
        title="Edit habit"
        onClose={() => setEdit(null)}
        actions={
          <>
            <button className="px-btn" onClick={() => setEdit(null)}>Cancel</button>
            <button className="px-btn px-btn--primary" data-testid="edit-save" disabled={editInvalid} onClick={() => void saveEdit()}>Save</button>
          </>
        }
      >
        {edit && (
          <>
            <label className="px-field">Title<input className="px-input" value={edit.title} data-testid="edit-title" onChange={(e) => setEdit({ ...edit, title: e.target.value })} /></label>
            <label className="px-field">
              Measured by
              <select className="px-select" value={edit.kind} data-testid="edit-kind" onChange={(e) => setEdit({ ...edit, kind: e.target.value as HabitKind })}>
                <option value="check">Check-off</option>
                <option value="quota">Clocked time</option>
              </select>
            </label>
            {edit.kind === 'quota' ? (
              <>
                <label className="px-field">
                  Every
                  <select className="px-select" value={QUOTA_MODES.includes(edit.mode) ? edit.mode : 'daily'} data-testid="edit-mode" onChange={(e) => setEdit({ ...edit, mode: e.target.value as StreakMode })}>
                    {QUOTA_MODES.map((m) => <option key={m} value={m}>{periodNoun(m)}</option>)}
                  </select>
                </label>
                <label className="px-field">
                  Hours
                  <input className="px-input" inputMode="decimal" value={edit.quotaHours} data-testid="edit-quota-hours" onChange={(e) => setEdit({ ...edit, quotaHours: e.target.value.replace(/[^0-9.,]/g, '') })} />
                </label>
                <label className="px-field">
                  Clocked on
                  <select className="px-select" value={editTargets.some((t) => t.id === edit.quotaNode) ? edit.quotaNode : edit.visionId} data-testid="edit-quota-node" onChange={(e) => setEdit({ ...edit, quotaNode: e.target.value })}>
                    {editTargets.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
                  </select>
                </label>
              </>
            ) : (
              <>
                <label className="px-field">Daily target (min)<input className="px-input" value={edit.dailyTarget} data-testid="edit-target" onChange={(e) => setEdit({ ...edit, dailyTarget: e.target.value.replace(/[^0-9]/g, '') })} /></label>
                <label className="px-field">Mastery (h)<input className="px-input" value={edit.mastery} data-testid="edit-mastery" onChange={(e) => setEdit({ ...edit, mastery: e.target.value.replace(/[^0-9]/g, '') })} /></label>
                <label className="px-field">Levels (h)<input className="px-input" value={edit.levels} data-testid="edit-levels" onChange={(e) => setEdit({ ...edit, levels: e.target.value })} /></label>
              </>
            )}
          </>
        )}
      </Modal>
    </section>
  );
}
