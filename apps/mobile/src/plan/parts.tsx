/** What the plan's pages share: how this week's hours fell on the visions, and a project as a row. */
import { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';

import { addDays, type Node } from '@prisms/core';
import { useAgenda, useHabitHistory, useHabits, useLoggedTimeByDay, visionColorOf, visionHex } from '@prisms/ui';
import { weekStartOf } from '@prisms/ui/model/agenda-days';
import { stillFor } from '@prisms/ui/model/focus-session';
import { hm } from '@prisms/ui/model/habit-board';
import { completionLabel } from '@prisms/ui/model/project-mark';
import { standingText, type ProjectOverview } from '@prisms/ui/model/projects-model';
import { plural, tr } from '@prisms/ui/model/terms';
import { useWeekFormatPref } from '@prisms/ui/model/week-format';

import { dateOf } from '../today/time';
import { dueWord, useTaskFacts } from '../tasks/parts';
import { C, GUTTER } from '../theme';
import { Press } from '../ui/controls';
import { haptic } from '../ui/haptics';
import { ProjectMark } from '../ui/marks';
import { Txt } from '../ui/text';
import { splitHours, visionOfNode, type HabitHours, type Hours } from './hours';

export const hexOfVision = (v: Node): string => visionHex(visionColorOf(v));

// ── this week ────────────────────────────────────────────────────────────────

export interface Share {
  /** Minutes on the clock since the week began. */
  logged: number;
  /** Minutes still ahead of it on this week's agenda. */
  planned: number;
}

export interface Week {
  logged: number;
  planned: number;
  byVision: ReadonlyMap<string, Share>;
}

const NOTHING: Share = { logged: 0, planned: 0 };
export const shareOf = (w: Week, visionId: string): Share => w.byVision.get(visionId) ?? NOTHING;

/** Splits any stretch between `from` and `to` over the visions its hours went to. */
export function useHoursBetween(from: string, to: string): (a: string, b: string) => Hours {
  const { now, tree } = useTaskFacts();
  const { days: logged } = useLoggedTimeByDay(now);
  const { histories } = useHabitHistory(now, from, to);
  return useMemo(() => {
    // a time goal counts hours that are in a project already
    const habits: HabitHours[] = histories.filter((h) => !h.view.habit.quota_node_id).map(({ view, history }) => ({ id: view.habit.id, title: view.habit.title, visionId: view.habit.vision_id, days: history.days }));
    return (a, b) => splitHours({ logged, habits, tree, from: a, to: b });
  }, [logged, histories, tree]);
}

/** Which vision each hour of this week went to, and which ones the rest of it is for. */
export function useWeek(): Week {
  const { now, tree, today, facts } = useTaskFacts();
  const format = useWeekFormatPref();
  const from = weekStartOf(today, format);
  const between = useHoursBetween(from, today);
  const habits = useHabits(now);
  const { blocks } = useAgenda(now);
  const tz = facts.timezone;
  return useMemo(() => {
    const hours = between(from, today);
    const by = new Map<string, { logged: number; planned: number }>();
    const at = (id: string) => by.get(id) ?? by.set(id, { logged: 0, planned: 0 }).get(id)!;
    for (const [vision, { minutes }] of hours.byVision) if (vision !== null) at(vision).logged = minutes;
    const visionOfHabit = new Map(habits.map((h) => [h.habit.id, h.habit.vision_id]));
    let planned = 0;
    const end = addDays(from, 7);
    for (const b of blocks) {
      const ids = stillFor(b);
      if (ids.length === 0 || b.status !== 'committed' || b.superseded || b.allDay || b.endsAt <= now || dateOf(b.startsAt, tz) >= end) continue;
      const minutes = (b.endsAt - Math.max(now, b.startsAt)) / 60_000;
      planned += minutes;
      // focus time is shared alike by the tasks left in it
      for (const id of ids) {
        const task = tree.byId.get(id);
        const vision = task?.habit_id ? visionOfHabit.get(task.habit_id) : visionOfNode(tree, id)?.id;
        if (vision) at(vision).planned += minutes / ids.length;
      }
    }
    return { logged: hours.total, planned, byVision: by };
  }, [between, habits, blocks, tree, from, today, now, tz]);
}

/** "2h 14m done, 1h 30m planned", or that it has had none. It stands under "This week". */
export function weekText({ logged, planned }: Share): string {
  const had = Math.round(logged);
  const ahead = Math.round(planned);
  if (had === 0 && ahead === 0) return 'No time for it this week';
  if (ahead === 0) return `${hm(had)} this week`;
  if (had === 0) return `${hm(ahead)} planned this week`;
  return `${hm(had)} done, ${hm(ahead)} planned`;
}

/** The week as one bar, a part for each vision; what belongs to none stays gray. */
export function WeekBar({ week, visions }: { week: Week; visions: readonly Node[] }) {
  const parts = visions.map((v) => ({ v, minutes: shareOf(week, v.id).logged })).filter((p) => p.minutes >= 1);
  const loose = Math.max(0, week.logged - parts.reduce((n, p) => n + p.minutes, 0));
  return (
    <View style={s.week} testID="week-bar" accessible accessibilityLabel={`This week: ${hm(Math.round(week.logged))} clocked`}>
      <View style={s.weekHead}>
        <Txt v="section">This week</Txt>
        <Txt v="small">
          {week.logged >= 1 ? hm(Math.round(week.logged)) : 'nothing clocked yet'}
          {week.planned >= 1 ? `, ${hm(Math.round(week.planned))} planned` : ''}
        </Txt>
      </View>
      <View style={s.bar}>
        {parts.map((p) => (
          <View key={p.v.id} style={{ flex: p.minutes, minWidth: 6, borderRadius: 3, backgroundColor: hexOfVision(p.v) }} />
        ))}
        {loose >= 1 && <View style={{ flex: loose, borderRadius: 3, backgroundColor: C.border2 }} />}
      </View>
    </View>
  );
}

// ── a project as a row ───────────────────────────────────────────────────────

/** Where a project stands, in a few words; `late` is said in red ahead of them. */
export function projectSays(p: ProjectOverview, titleOf: (id: string) => string | undefined, today: string): { late: string | null; text: string } {
  const due = p.standing !== 'done' ? p.node.due_date : null;
  const late = due !== null && due < today ? dueWord(due, today) : null;
  const parts: string[] = [];
  if (p.standing === 'done') parts.push('Finished');
  else if (p.standing === 'aside') parts.push(standingText(p));
  else if (p.standing === 'blocked') {
    const first = p.blockedBy.map(titleOf).find(Boolean);
    parts.push(first ? `After ${first}${p.blockedBy.length > 1 ? ` and ${p.blockedBy.length - 1} more` : ''}` : 'Blocked');
  } else if (p.tasks === 0) parts.push(tr('No tasks yet'));
  else parts.push(p.openTasks === 0 ? tr('Every task is done') : `${plural(p.openTasks, 'task')} left`);
  if (due !== null && late === null) parts.push(dueWord(due, today));
  return { late, text: parts.join(' · ') };
}

export function ProjectRow({ title, hex, percent, late, text, running = false, onPress, onLongPress, testID }: { title: string; hex: string; percent: number; late?: string | null; text: string; running?: boolean; onPress: () => void; onLongPress?: () => void; testID?: string }) {
  return (
    <Press style={s.row} dim={0.6} onPress={onPress} onLongPress={onLongPress && (() => (haptic.bump(), onLongPress()))} accessibilityLabel={`${title}, ${completionLabel(percent)}% done`} testID={testID}>
      <View style={s.mark}>
        <ProjectMark hex={hex} percent={percent} size={24} />
      </View>
      <View style={s.words}>
        <Txt v="bodyMedium" numberOfLines={2} color={percent >= 100 ? C.dim : C.ink}>
          {title}
        </Txt>
        <Txt v="small" numberOfLines={1}>
          {late && (
            <Txt v="small" color={C.red}>
              {late}
              {text ? ' · ' : ''}
            </Txt>
          )}
          {text}
        </Txt>
      </View>
      {running && <View style={s.live} />}
      <Txt v="small" color={C.dim}>{`${completionLabel(percent)}%`}</Txt>
    </Press>
  );
}

const s = StyleSheet.create({
  week: { gap: 9, paddingBottom: 16 },
  weekHead: { flexDirection: 'row', alignItems: 'baseline', gap: 8 },
  bar: { flexDirection: 'row', gap: 2.5, height: 9, borderRadius: 3, overflow: 'hidden', backgroundColor: C.fill },
  // the mark's column is the task rows' check column, so both kinds of row line up
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 62, marginLeft: -(GUTTER - 10), paddingVertical: 8, gap: 3 },
  mark: { width: 46, alignItems: 'center' },
  words: { flex: 1, gap: 2, paddingRight: 10 },
  live: { width: 9, height: 9, borderRadius: 5, backgroundColor: C.door, marginRight: 8 },
});
