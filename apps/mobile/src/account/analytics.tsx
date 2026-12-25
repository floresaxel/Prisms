/**
 * Analytics: where the hours went, and what is still ahead. The bars and the
 * list under them are the same numbers; tapping a bar narrows the list to it.
 */
import { useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { addDays, childrenOf } from '@prisms/core';
import { useDashboard, useLoggedTimeByDay, useProjectLoggedMinutes } from '@prisms/ui';
import { MONTHS_SHORT, weekdayLabels, weekdayLongOf } from '@prisms/ui/model/agenda-days';
import { buildHoursAnalytics, formatAxisMinutes, niceHourScale } from '@prisms/ui/model/analytics-hours';
import { dayText, daysBetween } from '@prisms/ui/model/day-text';
import { hm } from '@prisms/ui/model/habit-board';
import { plural, tr } from '@prisms/ui/model/terms';

import { useMinute } from '../lib/clock';
import { choicePref } from '../lib/prefs';
import { go, goBack } from '../nav';
import { barsOf, type HoursBar } from '../plan/hours';
import { hexOfVision, useHoursBetween } from '../plan/parts';
import { dayWord, useTaskFacts } from '../tasks/parts';
import { C, F } from '../theme';
import { Bar, Btn, Press, Segmented } from '../ui/controls';
import { Fact, Facts, Value } from '../ui/facts';
import { haptic } from '../ui/haptics';
import { Ic } from '../ui/icon';
import { Card, SectionHead, Turn, Unfold } from '../ui/layout';
import { ProjectMark, VisionMark } from '../ui/marks';
import { PushedPage } from '../ui/page';
import { Txt } from '../ui/text';

const RANGES = [
  { value: 'week', label: '7 days', days: 7, bar: 1 },
  { value: 'month', label: '30 days', days: 30, bar: 1 },
  { value: 'quarter', label: '12 weeks', days: 84, bar: 7 },
] as const;
type Range = (typeof RANGES)[number]['value'];
const rangePref = choicePref<Range>('prisms.phone.analytics-range', RANGES.map((r) => r.value), 'week');

const time = (minutes: number): string => hm(Math.round(minutes));

export function AnalyticsScreen() {
  return (
    <PushedPage title="Analytics" onBack={goBack} testID="analytics-page">
      <Hours />
      <Ahead />
      <AgainstPlan />
    </PushedPage>
  );
}

// ── where the hours went ─────────────────────────────────────────────────────

function Hours() {
  const { now, tree, today } = useTaskFacts();
  const range = rangePref.use();
  const spec = RANGES.find((r) => r.value === range)!;
  const from = addDays(today, 1 - spec.days);
  const between = useHoursBetween(from, today);
  const { days } = useLoggedTimeByDay(now);
  const all = useMemo(() => between(from, today), [between, from, today]);
  const bars = useMemo(() => barsOf(all.days, spec.bar), [all, spec.bar]);
  const [picked, setPicked] = useState<string | null>(null);
  const at = bars.find((b) => b.from === picked) ?? null;
  const shown = useMemo(() => (at ? between(at.from, at.to) : all), [at, between, all]);
  const [open, setOpen] = useState<string | null>(null);

  const visions = childrenOf(tree, null).filter((n) => n.node_type === 'vision');
  const rows = [
    ...visions.map((v) => ({ key: v.id, title: v.title, hex: hexOfVision(v), of: shown.byVision.get(v.id) })),
    { key: 'none', title: 'No vision', hex: C.faint, of: shown.byVision.get(null) },
  ].sort((a, b) => (b.of?.minutes ?? 0) - (a.of?.minutes ?? 0));

  // held against the same stretch before it, once there is one
  const before = days.reduce((n, d) => (d.date < from && d.date >= addDays(from, -spec.days) ? n + d.totalMinutes : n), 0);
  const change = all.total - before;
  const said = at
    ? barSays(at, today)
    : `in the last ${spec.label}${before >= 1 && Math.abs(change) >= 1 ? `, ${time(Math.abs(change))} ${change > 0 ? 'more' : 'less'} than before` : ''}`;

  return (
    <View style={s.block} testID="analytics-hours">
      <View>
        <Txt style={s.hero} testID="analytics-total">
          {time(shown.total)}
        </Txt>
        <Txt v="body" color={C.dim} testID="analytics-says">
          {said}
        </Txt>
      </View>
      <Segmented options={RANGES} value={range} onChange={(r) => (setPicked(null), rangePref.set(r))} testID="analytics-range" />
      <Chart bars={bars} order={[...visions.map((v) => ({ id: v.id as string | null, hex: hexOfVision(v) })), { id: null, hex: C.border2 }]} picked={at?.from ?? null} onPick={(b) => setPicked((p) => (p === b ? null : b))} today={today} weekly={spec.bar === 7} dense={spec.days === 30} />
      <View>
        {rows.map(({ key, title, hex, of }) => {
          const minutes = of?.minutes ?? 0;
          if (minutes < 1 && key === 'none') return null;
          const share = shown.total > 0 ? minutes / shown.total : 0;
          const unfolded = open === key && minutes >= 1;
          return (
            <View key={key}>
              <Press
                style={s.vision}
                dim={0.6}
                onPress={() => (minutes >= 1 ? (haptic.tick(), setOpen(unfolded ? null : key)) : go('vision', { id: key }))}
                accessibilityLabel={`${title}: ${minutes >= 1 ? time(minutes) : 'no time'}`}
                accessibilityState={{ expanded: unfolded }}
                testID={`hours-${key}`}
              >
                <View style={s.mark}>
                  <VisionMark hex={hex} />
                </View>
                <View style={s.grow}>
                  <View style={s.line}>
                    <Txt v="bodyMedium" style={s.grow} numberOfLines={1} color={minutes >= 1 ? C.ink : C.dim}>
                      {title}
                    </Txt>
                    <Txt v="bodyMedium" color={minutes >= 1 ? C.ink : C.faint}>
                      {minutes >= 1 ? time(minutes) : 'nothing'}
                    </Txt>
                  </View>
                  {minutes >= 1 && <Bar fill={share} color={hex} height={5} />}
                </View>
                {minutes >= 1 ? <Turn open={unfolded} /> : <Ic name="chevr" size={15} color={C.faint} weight={2.2} />}
              </Press>
              <Unfold open={unfolded} style={s.under}>
                {of?.rows.map((r) => (
                  <Press key={`${r.kind}-${r.id}`} style={s.part} dim={r.id === null || r.title === 'Archived' ? 1 : 0.6} onPress={r.id === null || r.title === 'Archived' ? undefined : () => go(r.kind === 'habit' ? 'habit' : 'project', { id: r.id! })} testID={`hours-part-${r.id ?? 'none'}`}>
                    <Ic name={r.kind === 'habit' ? 'repeat' : 'layers'} size={15} color={C.faint} weight={2} />
                    <Txt v="body" style={s.grow} numberOfLines={1}>
                      {r.title}
                    </Txt>
                    <Txt v="small">{time(r.minutes)}</Txt>
                  </Press>
                ))}
              </Unfold>
            </View>
          );
        })}
      </View>
    </View>
  );
}

const dayOf = (iso: string): number => Number(iso.slice(8, 10));
const monthOf = (iso: string): string => MONTHS_SHORT[Number(iso.slice(5, 7)) - 1]!;
const monthDay = (iso: string): string => `${dayOf(iso)} ${monthOf(iso)}`;

function barSays(b: HoursBar, today: string): string {
  if (b.from !== b.to) return `from ${monthDay(b.from)} to ${b.to === today ? 'today' : monthDay(b.to)}`;
  const d = daysBetween(b.from, today);
  return d === 0 ? 'so far today' : d === 1 ? 'yesterday' : `on ${weekdayLongOf(b.from)}, ${monthDay(b.from)}`;
}

const PLOT = 150;
const AXIS = 30;
const LETTERS = weekdayLabels('iso');

/** What stands under a bar: every weekday of a week, a date now and then in a month, the months of a quarter. */
function underBar(b: HoursBar, i: number, count: number, weekly: boolean, dense: boolean): string {
  if (weekly) return dayOf(b.from) <= 7 ? monthOf(b.from) : '';
  if (dense) return (count - 1 - i) % 7 === 0 ? String(dayOf(b.from)) : '';
  return LETTERS[(new Date(`${b.from}T00:00:00Z`).getUTCDay() + 6) % 7]!.slice(0, 2);
}

function Chart({ bars, order, picked, onPick, today, weekly, dense }: { bars: readonly HoursBar[]; order: readonly { id: string | null; hex: string }[]; picked: string | null; onPick: (from: string) => void; today: string; weekly: boolean; dense: boolean }) {
  const { ceilingMinutes, ticks } = niceHourScale(Math.max(...bars.map((b) => b.total)), 3);
  const y = (minutes: number) => (minutes / ceilingMinutes) * PLOT;
  const gap = dense ? 3 : 8;
  return (
    <View testID="analytics-chart">
      <View style={s.plot}>
        {ticks.map((t) => (
          <View key={t} style={[s.tick, { bottom: y(t) }]} pointerEvents="none">
            <View style={[s.grid, t === 0 && s.base]} />
            <Txt style={s.axis}>{formatAxisMinutes(t, ceilingMinutes)}</Txt>
          </View>
        ))}
        {/* made anew for another range: a bar kept from the last one would keep its width */}
        <View key={gap + String(weekly)} style={s.bars}>
          {bars.map((b) => {
            const parts = order.map((o) => ({ ...o, minutes: b.byVision.get(o.id) ?? 0 })).filter((p) => p.minutes >= 1);
            return (
              <Press key={b.from} style={[s.column, { paddingHorizontal: gap / 2, opacity: picked === null || picked === b.from ? 1 : 0.32 }]} onPress={() => (haptic.tick(), onPick(b.from))} accessibilityLabel={`${barSays(b, today)}: ${b.total >= 1 ? time(b.total) : 'nothing'}`} testID={`bar-${b.from}`}>
                {/* from the top down, so the last one stands on the baseline */}
                {[...parts].reverse().map((p, i) => (
                  <View key={p.id ?? 'none'} style={[s.part2, { height: Math.max(2, y(p.minutes) - (i < parts.length - 1 ? 2 : 0)), marginBottom: i < parts.length - 1 ? 2 : 0, backgroundColor: p.hex }, i === 0 && s.cap]} />
                ))}
              </Press>
            );
          })}
        </View>
      </View>
      <View style={s.under2}>
        {bars.map((b, i) => (
          <View key={b.from} style={s.labelBox}>
            <Txt style={[s.axisX, b.to === today && !weekly && { color: C.ink }]} numberOfLines={1}>
              {underBar(b, i, bars.length, weekly, dense)}
            </Txt>
          </View>
        ))}
      </View>
    </View>
  );
}

// ── what is ahead ────────────────────────────────────────────────────────────

function Ahead() {
  const now = useMinute();
  const { tree, today } = useTaskFacts();
  const { burndown } = useDashboard(now);
  const left = burndown.days.at(-1)?.remainingMinutes ?? 0;
  const { dailyVelocityMinutes: pace, projectedFinishDate: finish } = burndown.projection;
  const open = useMemo(() => {
    const tasks = [...tree.byId.values()].filter((n) => n.node_type === 'task' && n.completed_at === null);
    return { count: tasks.length, unsized: tasks.filter((t) => !t.estimate_minutes).length };
  }, [tree]);
  if (open.count === 0) return null;
  return (
    <View style={s.group}>
      <SectionHead title="Still ahead" />
      <Facts testID="analytics-ahead">
        <Fact label="To do">
          <Value text={`${time(left)} in ${plural(open.count, 'task')}`} sub={open.unsized > 0 ? tr(`${plural(open.unsized, 'task')} without a length`) : null} />
        </Fact>
        <Fact label="Pace">
          <Value text={pace >= 1 ? `${time(pace)} of it a day` : 'Too little finished lately to say'} dim={pace < 1} />
        </Fact>
        {finish !== null && (
          <Fact label="Done around">
            <Value text={dayText(finish, today, false)} sub="if the pace holds and nothing is added" />
          </Fact>
        )}
      </Facts>
    </View>
  );
}

const FEW = 5;

/** Projects against the hours they were given, the fullest first. */
function AgainstPlan() {
  const { tree, today } = useTaskFacts();
  const logged = useProjectLoggedMinutes(useMinute());
  const [more, setMore] = useState(false);
  const rows = useMemo(
    () =>
      buildHoursAnalytics(tree, logged)
        .projects.filter((p) => p.ratio !== null && p.loggedMinutes >= 1 && p.openEstimatedMinutes > 0)
        .sort((a, b) => b.ratio! - a.ratio!),
    [tree, logged],
  );
  if (rows.length === 0) return null;
  return (
    <View style={s.group}>
      <SectionHead title={tr('Projects against their hours')} />
      <Card style={s.plan} testID="analytics-plan">
        {(more ? rows : rows.slice(0, FEW)).map((p) => {
          const over = p.loggedMinutes - p.estimatedMinutes;
          const hex = p.vision ? hexOfVision(p.vision) : C.faint;
          return (
            <Press key={p.project.id} style={s.planRow} dim={0.6} onPress={() => go('project', { id: p.project.id })} testID={`plan-${p.project.id}`}>
              <View style={s.line}>
                <ProjectMark hex={hex} percent={Math.min(100, Math.round(p.ratio! * 100))} size={17} />
                <Txt v="bodyMedium" style={s.grow} numberOfLines={1}>
                  {p.project.title}
                </Txt>
                <Txt v="small">{`${time(p.loggedMinutes)} of ${time(p.estimatedMinutes)}`}</Txt>
              </View>
              <Bar fill={Math.min(1, p.ratio!)} color={over >= 1 ? C.red : hex} height={6} />
              {over >= 1 && (
                <Txt v="small" color={C.red}>
                  {time(over)} over{p.project.due_date ? `, due ${dayWord(p.project.due_date, today)}` : ''}
                </Txt>
              )}
            </Press>
          );
        })}
      </Card>
      {rows.length > FEW && <Btn title={more ? 'Show fewer' : `Show all ${rows.length}`} small kind="plain" onPress={() => setMore((x) => !x)} testID="plan-more" />}
    </View>
  );
}

const s = StyleSheet.create({
  grow: { flex: 1 },
  block: { gap: 16 },
  group: { gap: 6 },
  hero: { fontFamily: F.displaySemi, fontSize: 44, lineHeight: 52, letterSpacing: -1, color: C.ink },
  plot: { height: PLOT, marginTop: 12 },
  tick: { position: 'absolute', left: 0, right: 0, height: 0, flexDirection: 'row', alignItems: 'center' },
  grid: { flex: 1, height: StyleSheet.hairlineWidth, backgroundColor: C.border2 },
  base: { height: 1, backgroundColor: C.focus },
  axis: { width: AXIS, height: 14, fontFamily: F.text, fontSize: 11, lineHeight: 14, color: C.faint, textAlign: 'right' },
  bars: { position: 'absolute', left: 0, right: AXIS, top: 0, bottom: 0, flexDirection: 'row' },
  column: { flex: 1, height: '100%', justifyContent: 'flex-end', alignItems: 'center' },
  part2: { width: '100%', maxWidth: 24, borderRadius: 1 },
  cap: { borderTopLeftRadius: 4, borderTopRightRadius: 4 },
  under2: { flexDirection: 'row', paddingRight: AXIS, paddingTop: 6 },
  // wider than its bar when the word needs it: the empty neighbours leave the room
  labelBox: { flex: 1, height: 16, alignItems: 'center', overflow: 'visible' },
  axisX: { position: 'absolute', width: 40, textAlign: 'center', fontFamily: F.text, fontSize: 11, lineHeight: 15, color: C.faint },
  mark: { width: 21, alignItems: 'center' },
  vision: { flexDirection: 'row', alignItems: 'center', gap: 13, minHeight: 60, paddingVertical: 8 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingBottom: 6 },
  under: { paddingLeft: 34, paddingBottom: 6 },
  part: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 42, paddingRight: 28 },
  plan: { paddingVertical: 4 },
  planRow: { paddingVertical: 11, gap: 2 },
});
