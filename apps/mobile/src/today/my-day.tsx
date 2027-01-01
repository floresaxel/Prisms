/**
 * My Day: what is next, the habits of the day, and the tasks that can be done
 * now. The dock says what is running, so this page never repeats it.
 */
import { useMemo, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { allDayDates, taskStatus, type Node } from '@prisms/core';
import {
  useActivityInbox,
  useAgenda,
  useBlockedTasks,
  useDayTimeLeft,
  useDoneToday,
  useIsHydrated,
  useJournalDay,
  useMyDayAvailable,
  useTaskStepsByTask,
  useTimeBlocksForDay,
  type AgendaBlock,
} from '@prisms/ui';
import { useClockFormatPref } from '@prisms/ui/model/clock-format';
import { focusCount, isFocus, stillFor, tasksOf } from '@prisms/ui/model/focus-session';
import { hm } from '@prisms/ui/model/habit-board';
import { buildMyDayLists, DEFAULT_MYDAY_LIST, emptyText, isPinnedIn, isUniversallyPinned, MYDAY_LIST_KEYS, pinnedFirst, pinnedNodesFirst, type MyDayListKey } from '@prisms/ui/model/myday-lists';
import { projectCompletion } from '@prisms/ui/model/project-mark';
import { useLastClockInByTask } from '@prisms/ui/model/recent-projects';
import { tr, useTerms } from '@prisms/ui/model/terms';
import { useHabitBoard } from '@prisms/ui/model/use-habit-board';

import { HabitChipTile } from '../habits/tile';
import { useHabitActs } from '../habits/use-habits';
import { boolPref, choicePref } from '../lib/prefs';
import { go, goTab } from '../nav';
import { useTaskRow } from '../tasks/actions';
import { openCapture } from '../tasks/capture';
import { homeOf, taskHex, useTaskFacts, waitsFor } from '../tasks/parts';
import { AddRow, PlayBtn } from '../tasks/row';
import { C, R } from '../theme';
import { useTimers } from '../timers/timers';
import { Btn, Chip, Press } from '../ui/controls';
import { haptic } from '../ui/haptics';
import { Ic } from '../ui/icon';
import { Empty, SectionHead, Skeleton } from '../ui/layout';
import { plainText } from '../ui/markdown';
import { ProjectMark } from '../ui/marks';
import { PageList } from '../ui/page';
import { openChoice } from '../ui/pickers';
import { ChipStrip } from '../ui/strip';
import { Txt } from '../ui/text';
import { NO_VISION } from './agenda-data';
import { openBlock } from './block';
import { openSlot } from './slot';
import { dateOf, shortClock, spanText } from './time';

const listPref = choicePref<MyDayListKey>('prisms.myday.list', MYDAY_LIST_KEYS, DEFAULT_MYDAY_LIST);
const doneOpen = boolPref('prisms.mobile.myday.done-open', false);

export function MyDayPage() {
  const terms = useTerms();
  const { now, facts, tree, today } = useTaskFacts();
  const hydrated = useIsHydrated();
  const row = useTaskRow();
  const { runningIds } = useTimers();
  const format = useClockFormatPref();
  const tz = facts.timezone;

  const available = useMyDayAvailable(now);
  const blocked = useBlockedTasks(now);
  const done = useDoneToday(now);
  const inbox = useActivityInbox();
  const left = useDayTimeLeft(now);
  const plan = useTimeBlocksForDay(now);
  const { blocks } = useAgenda(now);
  const lastClockIn = useLastClockInByTask();
  const titled = useTaskStepsByTask();
  const stepsDone = useMemo(() => new Set([...titled].filter(([, list]) => list.some((s) => s.done)).map(([id]) => id)), [titled]);

  const key = listPref.use();
  const lists = useMemo(
    () => buildMyDayLists({ available, blocked, running: runningIds, tree, edges: facts.edgeIndex, today, lastClockIn, stepsDone }),
    [available, blocked, runningIds, tree, facts.edgeIndex, today, lastClockIn, stepsDone],
  );
  const rows = useMemo(() => pinnedFirst(lists.rows(key), (t) => isPinnedIn(t, key)), [lists, key]);
  const captured = useMemo(() => pinnedNodesFirst(inbox.filter((a) => a.due_date !== null && a.due_date <= today), isUniversallyPinned), [inbox, today]);
  const showDone = doneOpen.use();

  /** When each task is on today's agenda, for the right end of its row. */
  const hours = useMemo(() => {
    const day = dateOf(now, tz);
    const out = new Map<string, string>();
    for (const b of [...blocks].sort((a, b) => a.startsAt - b.startsAt)) {
      if (b.status !== 'committed' || b.superseded || b.endsAt <= now || !(b.allDay ? allDayDates(b.startsAt, b.endsAt, tz).includes(day) : dateOf(b.startsAt, tz) === day)) continue;
      // (a task pooled in focus time is on at its hour)
      for (const id of tasksOf(b)) if (!out.has(id)) out.set(id, b.allDay ? 'today' : shortClock(b.startsAt, tz, format));
    }
    return out;
  }, [blocks, now, tz, format]);

  if (!hydrated && rows.length === 0) {
    return (
      <PageList>
        <Skeleton key="wait" rows={8} />
      </PageList>
    );
  }
  const planned = Math.round(plan.reduce((n, b) => n + (b.endsAt - b.startsAt) / 60_000, 0));
  const option = lists.options.find((o) => o.key === key);
  const facts_ = [`${hm(left)} left today`, planned > 0 ? `${hm(planned)} planned` : null, done.length > 0 ? `${done.length} done` : null]
    .filter(Boolean)
    // on a narrow screen the line breaks after a dot, never before one
    .join('\u00a0\u00a0·  ');

  const out: ReactNode[] = [
    <Txt key="facts" v="small" style={s.facts} testID="day-facts">
      {facts_}
    </Txt>,
    <Next key="next" />,
    <Habits key="habits" />,
  ];
  if (captured.length > 0) {
    out.push(<SectionHead key="h-captured" style={s.head} title={tr('For today, without a project')} count={captured.length} testID="day-captured" />);
    out.push(...captured.map((t: Node) => row(t, { home: false, ...(t.due_date === today ? { sub: '' } : null) })));
  }
  out.push(
    <SectionHead
      key="h-list"
      style={s.head}
      title={option?.label ?? ''}
      count={rows.length}
      open
      onPress={() =>
        openChoice({
          title: terms.task.many,
          value: key,
          options: lists.options.map((o) => ({ value: o.key, label: `${o.label}`, hint: o.count === 0 ? 'None' : String(o.count) })),
          onPick: listPref.set,
        })
      }
      right={blocked.length > 0 && key !== 'blocked' ? <Chip label={`${blocked.length} blocked`} icon="lock" onPress={() => (haptic.tick(), listPref.set('blocked'))} testID="day-blocked" /> : undefined}
      testID="day-list"
    />,
  );
  if (rows.length === 0) out.push(<Empty key="none" text={emptyText(key)} action={key === DEFAULT_MYDAY_LIST ? undefined : <Btn title={`Show ${lists.options[0]!.label.toLowerCase()}`} small onPress={() => listPref.set(DEFAULT_MYDAY_LIST)} />} />);
  for (const r of rows) {
    const hour = hours.get(r.task.id);
    out.push(
      row(r.task, {
        ratio: r.item?.progress.ratio ?? null,
        blocked: r.blocked !== null && r.blocked !== undefined,
        ...(r.blocked ? { warn: waitsFor(r.task, facts, r.blocked.blockedBy) } : null),
        ...(r.holdsUp !== undefined ? { side: `holds up ${r.holdsUp}` } : hour ? { side: hour } : null),
        pinned: isPinnedIn(r.task, key),
      }),
    );
  }
  out.push(<AddRow key="add" label="Add something for today" onPress={() => openCapture({ due: today })} testID="day-add" />);
  if (done.length > 0) {
    out.push(<SectionHead key="h-done" style={s.head} title="Done today" count={done.length} open={showDone} onPress={() => (haptic.tick(), doneOpen.set(!showDone))} testID="day-done" />);
    if (showDone) out.push(...done.map((d) => row(d.task, { side: d.consumedMinutes > 0 ? hm(d.consumedMinutes) : undefined })));
  }
  out.push(<Note key="note" today={today} />);
  return <PageList testID="my-day">{out}</PageList>;
}

/** The next thing on the agenda, ready to start; or the way to put something on it. */
function Next() {
  const { now, facts, tree, steps } = useTaskFacts();
  const { blocks } = useAgenda(now);
  const { runningIds, requestClockIn, timers, clockOut } = useTimers();
  const format = useClockFormatPref();
  const tz = facts.timezone;
  const day = dateOf(now, tz);
  const planned = blocks.filter((b) => b.status === 'committed' && !b.superseded && !b.allDay && b.blockKind !== 'break' && dateOf(b.startsAt, tz) === day);
  const next: AgendaBlock | undefined = planned
    .filter((b) => b.endsAt > now)
    .filter((b) => (isFocus(b) ? b.focusTasks.length === 0 || stillFor(b).length > 0 : b.taskId === null || (tree.byId.get(b.taskId)?.completed_at ?? null) === null))
    .sort((a, b) => a.startsAt - b.startsAt)[0];
  if (!next) {
    return (
      <Press style={[s.next, s.nextNone]} onPress={() => openSlot({ date: day })} accessibilityLabel="Put something on the agenda" testID="day-plan">
        <Ic name="cal" size={20} color={C.dim} />
        <View style={s.grow}>
          <Txt v="bodyMedium">{planned.length > 0 ? 'Nothing more on the agenda' : 'Nothing on the agenda yet'}</Txt>
          <Txt v="small">{tr('Give a task an hour of today')}</Txt>
        </View>
        <Ic name="chevr" size={16} color={C.faint} weight={2.2} />
      </Press>
    );
  }
  // focus time goes on with the task being clocked, else with the first unblocked open task
  const pool = isFocus(next) ? next.focusTasks : null;
  const left = stillFor(next);
  const lead = pool
    ? (left.find((id) => runningIds.has(id)) ??
      left.find((id) => {
        const n = tree.byId.get(id);
        return n?.node_type === 'task' && taskStatus(n, facts, now) !== 'blocked';
      }))
    : next.taskId;
  const task = lead == null ? null : (tree.byId.get(lead) ?? null);
  const on = next.startsAt <= now;
  const wait = Math.round((next.startsAt - now) / 60_000);
  const running = task !== null && runningIds.has(task.id);
  const hex = task ? taskHex(tree, task) : NO_VISION;
  const home = task === null ? '' : pool ? task.title : homeOf(tree, task);
  const project = task?.parent_id ?? null;
  return (
    <View style={s.next} testID="day-next">
      <Press style={s.nextBody} dim={0.6} onPress={() => openBlock(next.id)} accessibilityLabel={`${on ? 'Now' : 'Next'}: ${next.title}`}>
        <Txt v="smallMedium" color={on ? C.accent : C.dim}>
          {on ? 'Now' : wait <= 60 ? `In ${hm(Math.max(1, wait))}` : 'Next'}
          <Txt v="small">{`  ${spanText(next.startsAt, next.endsAt, tz, format)}`}</Txt>
        </Txt>
        <Txt v="h2" numberOfLines={2}>
          {next.title}
        </Txt>
        {pool && (
          <View style={s.home}>
            <Ic name="target" size={14} color={C.accent} weight={2} />
            <Txt v="small">{tr(focusCount(pool))}</Txt>
          </View>
        )}
        {home !== '' && (
          <View style={s.home}>
            {project !== null && <ProjectMark hex={hex} percent={projectCompletion(tree, steps, project)} size={13} />}
            <Txt v="small" numberOfLines={1} style={s.shrink}>
              {pool && !running ? `First: ${home}` : home}
            </Txt>
          </View>
        )}
      </Press>
      {task && (
        <PlayBtn
          running={running}
          label={running ? 'Stop the timer' : `Start ${pool ? task.title : next.title}`}
          onPress={() => (running ? clockOut(timers.filter((t) => t.entry.task_id === task.id)) : requestClockIn(task.id))}
          testID="day-next-start"
        />
      )}
    </View>
  );
}

function Habits() {
  const { now, today } = useTaskFacts();
  const { entries } = useHabitBoard(now, 'week');
  const acts = useHabitActs();
  if (entries.length === 0) return null;
  // what is still to do comes first, each in its own order
  const sorted = [...entries].sort((a, b) => Number(a.met) - Number(b.met));
  const done = entries.filter((e) => e.met).length;
  return (
    <View style={s.habits}>
      <SectionHead title="Habits" count={`${done} of ${entries.length}`} onPress={() => goTab('Habits')} testID="day-habits" />
      <ChipStrip style={s.strip}>
        {sorted.map((e) => (
          <HabitChipTile key={e.id} entry={e} today={today} running={acts.runningFor(e).length > 0} onPress={acts.press} onOpen={(x) => go('habit', { id: x.id })} />
        ))}
      </ChipStrip>
    </View>
  );
}

function Note({ today }: { today: string }) {
  const { entry } = useJournalDay(today);
  const words = entry ? plainText(entry.content) : '';
  const title = entry?.title.trim() ?? '';
  return (
    <View style={s.head}>
      <SectionHead title="Note" />
      <Press style={s.note} onPress={() => goTab('Journal', words === '' ? 'write' : 'today')} accessibilityLabel="Today's note" testID="day-note">
        <Txt v="body" color={title || words ? C.ink : C.faint} numberOfLines={3}>
          {title || words ? [title, words].filter(Boolean).join('. ') : 'How is today going?'}
        </Txt>
      </Press>
    </View>
  );
}

const s = StyleSheet.create({
  grow: { flex: 1 },
  shrink: { flexShrink: 1 },
  facts: { paddingBottom: 10 },
  head: { marginTop: 14 },
  next: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: C.surface, borderRadius: R.lg, paddingLeft: 16, paddingRight: 6, paddingVertical: 12, boxShadow: '0px 1px 2px rgba(16,24,40,0.05), 0px 1px 6px rgba(16,24,40,0.05)' },
  nextNone: { gap: 13, paddingRight: 14, minHeight: 64 },
  nextBody: { flex: 1, gap: 2 },
  home: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingTop: 1 },
  habits: { marginTop: 14 },
  strip: { paddingTop: 2 },
  note: { paddingVertical: 6, minHeight: 44 },
});
