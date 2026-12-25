/** What you keep up: today's pentagons to press, and how it has been going. */
import { useEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { useHabitsHydrated } from '@prisms/ui';
import { attention, BOARD_RANGES, hm, isDailyMode, PERIOD_NOUN, type Attention, type BoardRange } from '@prisms/ui/model/habit-board';
import { mapWeeksFor, useHabitBoard, type BoardEntry } from '@prisms/ui/model/use-habit-board';

import { useCmd } from '../lib/app';
import { choicePref } from '../lib/prefs';
import { go, type TabProps } from '../nav';
import { attempt, useTaskFacts } from '../tasks/parts';
import { PlayBtn } from '../tasks/row';
import { C, F, hexOf } from '../theme';
import { Btn, Chip, IconBtn, Press, Segmented } from '../ui/controls';
import { haptic } from '../ui/haptics';
import { Ic } from '../ui/icon';
import { Card, Empty, SectionHead, Skeleton } from '../ui/layout';
import { LevelMark, Pent, VisionMark } from '../ui/marks';
import { PagedScreen, PageScroll } from '../ui/page';
import { ChipStrip } from '../ui/strip';
import { Txt } from '../ui/text';
import { skillOf } from './logic';
import { HabitMap } from './map';
import { openNewHabit } from './new-habit';
import { HabitTile } from './tile';
import { useHabitActs } from './use-habits';

const PAGES = ['today', 'progress'] as const;

export function HabitsTab({ route, navigation }: TabProps<'Habits'>) {
  const [page, setPage] = useState<string>('today');
  const asked = route.params?.page;
  useEffect(() => {
    if (asked === undefined) return;
    if ((PAGES as readonly string[]).includes(asked)) setPage(asked);
    navigation.setParams({ page: undefined });
  }, [asked, navigation]);
  return (
    <PagedScreen
      title="Habits"
      right={<IconBtn name="plus" label="New habit" color={C.ink} onPress={() => openNewHabit()} testID="habit-new" />}
      page={page}
      onPage={setPage}
      pages={[
        { key: 'today', label: 'Today', render: () => <TodayPage /> },
        { key: 'progress', label: 'Progress', render: () => <ProgressPage /> },
      ]}
      testID="habits"
    />
  );
}

const openHabit = (e: BoardEntry) => go('habit', { id: e.id });

function None() {
  return (
    <PageScroll>
      <Empty
        title="Nothing to keep up yet"
        text="Habits are things you do. Time goals count the hours you clock. Skills climb through levels as you practise."
        action={
          <View style={s.starts}>
            <Btn title="New habit" icon="plus" kind="primary" onPress={() => openNewHabit('habit')} testID="habits-empty-new" />
            <View style={s.pair}>
              <Btn title="Time goal" icon="clock" small onPress={() => openNewHabit('time')} />
              <Btn title="Skill" icon="ladder" small onPress={() => openNewHabit('skill')} />
            </View>
          </View>
        }
        testID="habits-empty"
      />
    </PageScroll>
  );
}

function TodayPage() {
  const { now, today } = useTaskFacts();
  const { entries } = useHabitBoard(now, 'week');
  const hydrated = useHabitsHydrated();
  const acts = useHabitActs();
  if (entries.length === 0) {
    return hydrated ? (
      <None />
    ) : (
      <PageScroll>
        <Skeleton rows={5} />
      </PageScroll>
    );
  }
  const habits = entries.filter((e) => e.kind !== 'skill');
  const daily = habits.filter((e) => isDailyMode(e.mode));
  const longer = habits.filter((e) => !isDailyMode(e.mode));
  const skills = entries.filter((e) => e.kind === 'skill');
  const grid = (list: readonly BoardEntry[], add = false) => (
    <View style={s.grid}>
      {list.map((e) => (
        <HabitTile key={e.id} entry={e} today={today} running={acts.runningFor(e).length > 0} onPress={acts.press} onOpen={openHabit} />
      ))}
      {add && (
        <Press style={s.newTile} onPress={() => (haptic.tick(), openNewHabit())} accessibilityLabel="New habit" testID="habit-new-tile">
          <Pent state={0} hex={C.border2} size={92}>
            <Ic name="plus" size={26} color={C.faint} />
          </Pent>
          <Txt v="bodyMedium" color={C.dim}>
            New habit
          </Txt>
        </Press>
      )}
    </View>
  );
  const done = daily.filter((e) => e.met).length;
  return (
    <PageScroll testID="habits-today">
      {daily.length > 0 && (
        <View>
          <SectionHead title="Every day" count={`${done} of ${daily.length}`} />
          {grid(daily, longer.length === 0)}
        </View>
      )}
      {longer.length > 0 && (
        <View>
          <SectionHead title="Over a longer time" count={`${longer.filter((e) => e.met).length} of ${longer.length}`} />
          {grid(longer, true)}
        </View>
      )}
      {(skills.length > 0 || habits.length === 0) && (
        <View>
          <SectionHead title="Skills" count={skills.length} right={<IconBtn name="plus" label="New skill" size={20} onPress={() => openNewHabit('skill')} style={s.headBtn} testID="skill-new" />} />
          {skills.map((e) => (
            <SkillRow key={e.id} entry={e} running={acts.runningFor(e).length > 0} onPlay={() => acts.clock(e)} />
          ))}
        </View>
      )}
    </PageScroll>
  );
}

function SkillRow({ entry: e, running, onPlay }: { entry: BoardEntry; running: boolean; onPlay: () => void }) {
  const { today } = useTaskFacts();
  const k = skillOf(e, today);
  const next = k.next === null ? (e.view.habit.level_thresholds_hours.length > 0 ? 'every level is in' : '') : k.weeks !== null ? `level ${k.level + 1} in about ${k.weeks} week${k.weeks === 1 ? '' : 's'}` : `level ${k.level + 1} at ${k.next}h`;
  return (
    <View style={s.skill} testID={`habit-${e.id}`}>
      <Press style={s.skillBody} dim={0.6} onPress={() => openHabit(e)} accessibilityLabel={`Open ${e.view.habit.title}`} testID={`habit-open-${e.id}`}>
        <LevelMark level={k.level} frac={k.frac} size={38} />
        <View style={s.grow}>
          <View style={s.line}>
            <VisionMark hex={hexOf(e.hex)} scale={0.8} />
            <Txt v="bodyMedium" numberOfLines={1} style={s.shrink}>
              {e.view.habit.title}
            </Txt>
          </View>
          <Txt v="small" numberOfLines={1}>
            {k.hours.toFixed(1)}h{next === '' ? '' : ` · ${next}`}
          </Txt>
        </View>
      </Press>
      <PlayBtn running={running} onPress={onPlay} label={running ? `Stop ${e.view.habit.title}` : `Practise ${e.view.habit.title}`} testID={`habit-play-${e.id}`} />
    </View>
  );
}

// ── how it has been going ────────────────────────────────────────────────────

const rangePref = choicePref<BoardRange>('prisms.mobile.habits.range', ['week', '4w', '3m', 'year'], '4w');
const pct = (r: number | null) => (r === null ? '–' : `${Math.round(r * 100)}%`);
const PER: Record<string, string> = { day: 'a day', week: 'a week', month: 'a month', quarter: 'a quarter', year: 'a year' };

function ProgressPage() {
  const { now } = useTaskFacts();
  const range = rangePref.use();
  const { entries, summary, today } = useHabitBoard(now, range);
  const hydrated = useHabitsHydrated();
  const acts = useHabitActs();
  const [pickId, setPick] = useState<string | null>(null);
  const pick = entries.find((e) => e.id === pickId) ?? null;
  const worth = useMemo(() => attention(entries.map((e) => ({ habitId: e.id, mode: e.mode, marks: e.marks, history: e.history, target: e.target, quota: e.quota })), today), [entries, today]);
  if (entries.length === 0) return hydrated ? <None /> : <PageScroll>{null}</PageScroll>;
  const top = summary.top && summary.top.view.streak.current > 0 ? summary.top : null;
  return (
    <PageScroll testID="habits-progress">
      <Segmented value={range} options={BOARD_RANGES.map((r) => ({ value: r.key, label: r.label }))} onChange={rangePref.set} testID="habit-range" />
      <View style={s.tiles}>
        <Card style={s.stat} testID="habit-rate">
          <Txt v="tiny">Goals met</Txt>
          <View style={s.line}>
            <Txt v="number">{pct(summary.rate)}</Txt>
            <Delta now={summary.rate} prev={summary.prevRate} />
          </View>
          <Txt v="small" numberOfLines={2}>
            {summary.due > 0 ? `${summary.met} of ${summary.due}` : 'None was due yet'}
          </Txt>
          {summary.due > 0 && <Spark values={summary.series} />}
        </Card>
        <View style={s.column}>
          <Card style={s.stat} testID="habit-streak">
            <Txt v="tiny">Longest running</Txt>
            <Txt v="h2">{top ? `${top.view.streak.current} ${PERIOD_NOUN[top.mode]}${top.view.streak.current === 1 ? '' : 's'}` : 'None yet'}</Txt>
            <Txt v="small" numberOfLines={1}>
              {top ? top.view.habit.title : `Best ever: ${summary.bestEver}`}
            </Txt>
          </Card>
          <Card style={s.stat} testID="habit-time">
            <Txt v="tiny">Time put in</Txt>
            <View style={s.line}>
              <Txt v="h2">{hm(summary.minutes)}</Txt>
              <Delta now={summary.minutes} prev={summary.prevMinutes} percent />
            </View>
            <Txt v="small" numberOfLines={1}>
              {summary.byHabit[0]?.entry.view.habit.title ?? 'Nothing clocked'}
            </Txt>
          </Card>
        </View>
      </View>

      <View>
        <SectionHead title="Consistency" />
        <ChipStrip>
          <Chip label="Every day ones" on={pick === null} onPress={() => (haptic.tick(), setPick(null))} testID="map-all" />
          {entries.map((e) => (
            <Chip key={e.id} label={e.view.habit.title} on={pick?.id === e.id} lead={<VisionMark hex={hexOf(e.hex)} scale={0.8} />} onPress={() => (haptic.tick(), setPick(e.id))} testID={`map-${e.id}`} />
          ))}
        </ChipStrip>
        <Card style={s.map}>
          <HabitMap entries={entries} pick={pick} weeks={range === 'year' ? mapWeeksFor(range) : 18} today={today} onToggle={pick && pick.kind !== 'time' ? (date, done) => acts.toggle(pick, null, date, done) : undefined} testID="habit-map" />
        </Card>
      </View>

      <View>
        <SectionHead title="Worth a look" />
        {worth.length === 0 ? (
          <View style={s.fine}>
            <Pent state={1} hex={C.green} size={22} />
            <Txt v="body" color={C.dim}>
              Everything is on track this month.
            </Txt>
          </View>
        ) : (
          <View style={s.worth}>
            {worth.map((a) => (
              <Worth key={a.habitId} item={a} entry={entries.find((e) => e.id === a.habitId)!} />
            ))}
          </View>
        )}
      </View>
    </PageScroll>
  );
}

function Worth({ item: a, entry: e }: { item: Attention; entry: BoardEntry }) {
  const commands = useCmd();
  const fix = a.fix;
  const label = fix.kind === 'quota' ? `Make it ${hm(fix.minutes)} ${PER[PERIOD_NOUN[e.mode]]}` : fix.kind === 'target' ? `Make it ${fix.minutes} min a day` : e.kind === 'time' ? 'Open it' : 'Plan a session';
  const act = () => {
    haptic.tick();
    const node = e.view.habit.quota_node_id;
    if (fix.kind === 'quota' && node) void attempt(() => commands.updateHabit(e.id, { quota: { nodeId: node, minutes: fix.minutes } }));
    else if (fix.kind === 'target') void attempt(() => commands.updateHabit(e.id, { dailyTargetMinutes: fix.minutes }));
    else openHabit(e);
  };
  return (
    <Card style={s.worthCard} testID={`worth-${e.id}`}>
      <Press style={s.line} dim={0.6} onPress={() => openHabit(e)}>
        <VisionMark hex={hexOf(e.hex)} />
        <Txt v="bodyMedium" style={s.grow} numberOfLines={1}>
          {e.view.habit.title}
        </Txt>
        <Txt v="bodySemi">{pct(a.rate)}</Txt>
      </Press>
      <Txt v="small">{a.why}</Txt>
      <Btn title={label} small onPress={act} style={s.fix} testID={`worth-fix-${e.id}`} />
    </Card>
  );
}

/** Against the same stretch just before. */
function Delta({ now, prev, percent = false }: { now: number | null; prev: number | null; percent?: boolean }) {
  if (now === null || prev === null || (percent && prev <= 0)) return null;
  const d = percent ? Math.round(((now - prev) / prev) * 100) : Math.round((now - prev) * 100);
  if (d === 0) return null;
  const text = percent && now >= prev * 3 ? `${Math.round(now / prev)}×` : `${d > 0 ? '+' : ''}${d}${percent ? '%' : ''}`;
  return (
    <Txt v="smallMedium" color={d > 0 ? C.green : C.amber}>
      {text}
    </Txt>
  );
}

function Spark({ values }: { values: readonly number[] }) {
  const v = values.length >= 2 ? values : [values[0] ?? 0, values[0] ?? 0];
  const [w, h] = [120, 34];
  const line = v.map((y, i) => `${i ? 'L' : 'M'}${((i / (v.length - 1)) * w).toFixed(1)} ${(h - 3 - Math.max(0, Math.min(1, y)) * (h - 6)).toFixed(1)}`).join('');
  return (
    <View style={s.spark}>
      <Svg width="100%" height={h} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none">
        <Path d={`${line}L${w} ${h}L0 ${h}Z`} fill={C.blueBg} />
        <Path d={line} fill="none" stroke={C.accent} strokeWidth={2} strokeLinejoin="round" />
      </Svg>
    </View>
  );
}

const s = StyleSheet.create({
  grow: { flex: 1 },
  shrink: { flexShrink: 1 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  starts: { gap: 10, alignItems: 'center' },
  pair: { flexDirection: 'row', gap: 10 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -6 },
  newTile: { width: '50%', alignItems: 'center', gap: 8, paddingVertical: 12 },
  headBtn: { marginRight: -8, marginVertical: -4 },
  skill: { flexDirection: 'row', alignItems: 'center', marginRight: -8 },
  skillBody: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 13, minHeight: 64 },
  tiles: { flexDirection: 'row', gap: 12 },
  column: { flex: 1, gap: 12 },
  stat: { flex: 1, gap: 2, padding: 14 },
  spark: { marginTop: 'auto', paddingTop: 10 },
  map: { marginTop: 8, paddingBottom: 6 },
  fine: { flexDirection: 'row', alignItems: 'center', gap: 11, minHeight: 48 },
  worth: { gap: 10 },
  worthCard: { gap: 6, padding: 14 },
  fix: { alignSelf: 'flex-start', marginTop: 4 },
  mono: { fontFamily: F.mono },
});
