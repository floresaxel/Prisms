/** One habit: do it, see how it is going, plan a session, and change what it asks. */
import { useRef, useState } from 'react';
import { StyleSheet, View, type TextInput } from 'react-native';
import Svg, { Line } from 'react-native-svg';

import { addDays, HABIT_STARTS_MIN } from '@prisms/core';
import { useFactContext, useHabitsHydrated } from '@prisms/ui';
import { cadenceOf, hm, isDailyMode, leftBehind, minutesBetween, modeOf, PERIOD_NOUN, PERIOD_THIS, rateBetween, ratio, rruleFor } from '@prisms/ui/model/habit-board';
import { tr, useTerms } from '@prisms/ui/model/terms';
import { useHabitBoard, type BoardEntry } from '@prisms/ui/model/use-habit-board';

import { Elapsed } from '../dock';
import { useCmd } from '../lib/app';
import { go, goBack, type PageProps } from '../nav';
import { attempt, dayWord, finishTask, useTaskFacts } from '../tasks/parts';
import { CheckPent, PlayBtn } from '../tasks/row';
import { openTask } from '../tasks/sheet';
import { C, F, hexOf } from '../theme';
import { Bar, Btn, Chip, IconBtn, Press } from '../ui/controls';
import { Fact, Facts, TitleField, Value } from '../ui/facts';
import { Ic } from '../ui/icon';
import { Card, Empty, SectionHead, Unfold } from '../ui/layout';
import { BandPent, VisionMark } from '../ui/marks';
import { PushedPage } from '../ui/page';
import { openSheet } from '../ui/overlay';
import { askFirst, DateSheet } from '../ui/pickers';
import { Input, Txt } from '../ui/text';
import { askText, metByClock, skillOf, slotsOf, standText } from './logic';
import { HabitMap } from './map';
import { RuleFields, type Rules } from './rules';
import { HabitPent, isTimed } from './tile';
import { useHabitActs, type HabitActs } from './use-habits';

export function HabitScreen({ route }: PageProps<'habit'>) {
  const commands = useCmd();
  const { now } = useTaskFacts();
  const { entries, today } = useHabitBoard(now, '4w');
  const hydrated = useHabitsHydrated();
  const e = entries.find((x) => x.id === route.params.id);
  if (!e) {
    return (
      <PushedPage onBack={goBack} testID="habit-page">
        {hydrated && <Empty title="It isn't here any more" text="This habit was deleted." />}
      </PushedPage>
    );
  }
  return (
    <PushedPage
      onBack={goBack}
      testID="habit-page"
      right={
        <IconBtn
          name="trash"
          label="Delete this habit"
          size={20}
          onPress={() =>
            askFirst({
              title: `Delete ${e.view.habit.title}?`,
              text: 'Its history goes with it.',
              yes: 'Delete',
              danger: true,
              onYes: () => {
                goBack();
                void attempt(() => commands.deleteHabit(e.id));
              },
            })
          }
          testID="habit-delete"
        />
      }
    >
      <Body entry={e} entries={entries} today={today} />
    </PushedPage>
  );
}

function Body({ entry: e, entries, today }: { entry: BoardEntry; entries: readonly BoardEntry[]; today: string }) {
  const commands = useCmd();
  const zone = useFactContext();
  const acts = useHabitActs();
  const h = e.view.habit;
  const noun = PERIOD_NOUN[e.mode];
  const running = acts.runningFor(e);
  const rate = ratio(rateBetween(e.marks, addDays(today, -27), today));
  const week = minutesBetween(e.history, addDays(today, -6), today);
  const slots = slotsOf(e, today, zone);
  const cur = e.marks.at(-1);
  const checkable = isTimed(e) && e.kind !== 'time' && !metByClock(e, today);
  return (
    <>
      <View style={s.top}>
        <HabitPent entry={e} running={running.length > 0} size={76} onPress={() => acts.press(e)} />
        <View style={s.grow}>
          <TitleField title={h.title} label="Name" onSave={(title) => void attempt(() => commands.updateHabit(e.id, { title }))} testID="habit-name" />
          <Txt v="small">{askText(e)}</Txt>
        </View>
      </View>

      <Card style={s.now}>
        <View style={s.nowLine}>
          <Txt v="bodySemi" style={s.grow} color={e.met ? C.green : C.ink} testID="habit-stand">
            {isDailyMode(e.mode) && !e.met && !isTimed(e) ? 'Not yet today' : standText(e, today)}
            {isTimed(e) && !e.met ? ` ${PERIOD_THIS[e.mode]}` : ''}
          </Txt>
          {running.length > 0 && <Elapsed since={Date.parse(running[0]!.entry.started_at)} color={C.door} />}
          {/* a practice can be checked off by hand too: some days have no timer */}
          {checkable && <Btn title={e.met ? 'Take it back' : 'Mark it done'} small onPress={() => acts.toggle(e, cur?.current ? cur : null, e.met ? (cur?.doneOn ?? today) : today, e.met)} testID="habit-mark" />}
        </View>
        {isTimed(e) && (e.target !== null || e.quota !== null) && <Bar fill={e.progress} color={e.met ? C.green : hexOf(e.hex)} height={7} />}
        <View style={s.slots}>
          {slots.map((x) => (
            <Press key={x.key} style={s.slot} disabled={false} dim={x.day ? 0.5 : 1} onPress={x.day ? () => acts.toggle(e, x.mark, x.day!, x.state === 1) : undefined} accessibilityLabel={x.said} testID={`habit-slot-${x.key}`}>
              <View>
                <BandPent state={x.state} hex={hexOf(e.hex)} size={25} today={x.current} />
                {x.late && <Txt style={s.late}>*</Txt>}
              </View>
              <Txt v="tiny" color={x.current ? C.ink : C.faint}>
                {x.label}
              </Txt>
            </Press>
          ))}
        </View>
      </Card>

      <View style={s.stats}>
        <Stat value={String(e.view.streak.current)} label={`${noun}s in a row`} />
        <Stat value={String(e.view.streak.longest)} label="best ever" />
        <Stat value={rate === null ? '–' : `${Math.round(rate * 100)}%`} label="in 4 weeks" />
        <Stat value={week > 0 ? hm(week) : '–'} label="in 7 days" />
      </View>

      {e.kind === 'skill' && <Levels entry={e} today={today} />}
      {e.kind === 'time' && e.quota !== null && <Periods entry={e} quota={e.quota} />}

      <Sessions entry={e} acts={acts} today={today} />

      <View>
        <SectionHead title="History" />
        <Card style={s.map}>
          <HabitMap entries={entries} pick={e} weeks={18} today={today} onToggle={e.kind === 'time' ? undefined : (date, done) => acts.toggle(e, null, date, done)} testID="habit-map" />
        </Card>
      </View>

      <RulesCard entry={e} today={today} />
    </>
  );
}

const Stat = ({ value, label }: { value: string; label: string }) => (
  <View style={s.stat}>
    <Txt v="h1">{value}</Txt>
    <Txt v="tiny" center numberOfLines={1}>
      {label}
    </Txt>
  </View>
);

function Levels({ entry: e, today }: { entry: BoardEntry; today: string }) {
  const k = skillOf(e, today);
  const levels = e.view.habit.level_thresholds_hours;
  const said =
    k.next === null
      ? levels.length > 0
        ? 'Every level is in.'
        : 'Add levels below to climb toward mastery.'
      : k.weeks !== null
        ? `At ${k.pace.toFixed(1)}h a week, level ${k.level + 1} comes in about ${k.weeks} week${k.weeks === 1 ? '' : 's'}.`
        : `Level ${k.level + 1} comes at ${k.next}h.`;
  return (
    <View>
      <SectionHead title="Levels" count={`${k.hours.toFixed(1)}h${k.mastery !== null ? `, ${Math.round(k.mastery * 100)}% to mastery` : ''}`} />
      <Card style={s.levels}>
        {levels.length > 0 && (
          <View style={s.ladder}>
            {levels.map((t, i) => {
              const from = i ? levels[i - 1]! : 0;
              const fill = t > from ? (k.hours - from) / (t - from) : k.hours >= t ? 1 : 0;
              return (
                <View key={t} style={s.rung}>
                  <View style={s.rungBar}>
                    <Bar fill={fill} color={C.gold} height={8} />
                  </View>
                  <Txt v="tiny" color={k.hours >= t ? C.amber : C.faint} numberOfLines={1}>
                    {i + 1}: {t}h
                  </Txt>
                </View>
              );
            })}
          </View>
        )}
        <Txt v="small">{said}</Txt>
      </Card>
    </View>
  );
}

/** A time goal's last periods, against the goal. */
function Periods({ entry: e, quota }: { entry: BoardEntry; quota: number }) {
  const list = e.marks.slice(-8);
  const most = Math.max(quota * 1.2, ...list.map((p) => p.minutes));
  const H = 84;
  return (
    <View>
      <SectionHead title={`Last ${list.length} ${PERIOD_NOUN[e.mode]}s`} count={`goal ${hm(quota)}`} />
      <Card>
        <View style={{ height: H }}>
          <View style={s.bars}>
            {list.map((p) => (
              <View key={p.start} style={s.barCol} accessibilityLabel={`${p.start}: ${hm(p.minutes)}`}>
                <View style={{ height: Math.max(3, (p.minutes / most) * H), borderRadius: 5, backgroundColor: p.met ? C.green : p.current ? hexOf(e.hex) : C.focus }} />
              </View>
            ))}
          </View>
          {/* drawn, for iOS makes no dashed border on one side only */}
          <Svg style={[s.goal, { bottom: (quota / most) * H }]} width="100%" height={2} pointerEvents="none">
            <Line x1="0" y1="1" x2="100%" y2="1" stroke={C.dim} strokeWidth={1.4} strokeDasharray="4.2 4.2" />
          </Svg>
        </View>
        <View style={s.barWords}>
          {list.map((p) => (
            <Txt key={p.start} v="tiny" center style={s.grow} numberOfLines={1}>
              {p.current ? 'Now' : `${Number(p.start.slice(8, 10))}/${Number(p.start.slice(5, 7))}`}
            </Txt>
          ))}
        </View>
      </Card>
    </View>
  );
}

const WHENS = [
  { key: 'today', label: 'Today', add: 0 },
  { key: 'tomorrow', label: 'Tomorrow', add: 1 },
  { key: 'none', label: 'No date', add: null },
] as const;

/** Its open tasks: the sessions of a habit, or what a time goal's clock can run on. */
function Sessions({ entry: e, acts, today }: { entry: BoardEntry; acts: HabitActs; today: string }) {
  const commands = useCmd();
  const terms = useTerms();
  const [text, setText] = useState('');
  const [when, setWhen] = useState<(typeof WHENS)[number]['key']>('today');
  const box = useRef<TextInput>(null);
  const tasks = acts.tasksFor(e);
  const running = new Set(acts.runningFor(e).map((t) => t.entry.task_id));
  const add = () => {
    const title = text.trim();
    if (title === '') return;
    setText('');
    const days = WHENS.find((w) => w.key === when)!.add;
    void attempt(() => commands.createHabitTask({ habitId: e.id, title, dueDate: days === null ? null : addDays(today, days) }));
    requestAnimationFrame(() => box.current?.focus());
  };
  const time = e.kind === 'time';
  return (
    <View>
      <SectionHead title={time ? `${terms.task.many} it can count` : 'Sessions'} count={tasks.length > 0 ? tasks.length : undefined} />
      <Card style={s.list}>
        {tasks.length === 0 && time && (
          <Txt v="body" color={C.faint} style={s.none}>
            {tr('Nothing open in it right now.')}
          </Txt>
        )}
        {tasks.slice(0, 10).map((t) => (
          <View key={t.task.id} style={s.session}>
            <View style={s.check}>
              <CheckPent task={t.task} hex={hexOf(e.hex)} fill={0} done={false} size={21} onCheck={(task) => finishTask(commands, task)} />
            </View>
            <Press style={s.grow} dim={0.6} onPress={() => openTask(t.task.id)} accessibilityLabel={t.task.title}>
              <Txt v="body" numberOfLines={2}>
                {t.task.title}
              </Txt>
            </Press>
            <PlayBtn running={running.has(t.task.id)} label={running.has(t.task.id) ? 'Stop' : `Start ${t.task.title}`} onPress={() => (running.has(t.task.id) ? acts.clock(e) : acts.start(t.task.id))} testID={`session-play-${t.task.id}`} />
          </View>
        ))}
        {!time && (
          <View style={s.session}>
            <View style={s.plus}>
              <Ic name="plus" size={19} color={C.faint} weight={2} />
            </View>
            <Input ref={box} value={text} onChangeText={setText} placeholder="Plan a session" style={s.grow} returnKeyType="done" submitBehavior="submit" onSubmitEditing={add} maxLength={200} testID="session-add" />
          </View>
        )}
        <Unfold open={text !== ''} style={s.whens}>
          {WHENS.map((w) => (
            <Chip key={w.key} label={w.label} on={w.key === when} onPress={() => setWhen(w.key)} testID={`session-${w.key}`} />
          ))}
          <View style={s.grow} />
          <Btn title="Add" small kind="primary" onPress={add} testID="session-save" />
        </Unfold>
      </Card>
    </View>
  );
}

/** Its rules, changed in place: each change is saved as it is made. */
function RulesCard({ entry: e, today }: { entry: BoardEntry; today: string }) {
  const commands = useCmd();
  const terms = useTerms();
  const { tree } = useTaskFacts();
  const [open, setOpen] = useState(false);
  const h = e.view.habit;
  const vision = tree.byId.get(h.vision_id);
  const rules: Rules = {
    cadence: cadenceOf(e.mode),
    strict: h.streak_mode === 'perfect_planned',
    target: h.daily_target_minutes,
    quota: { nodeId: h.quota_node_id, minutes: h.quota_minutes ?? 60 },
    mastery: h.mastery_target_hours ?? 100,
    levels: h.level_thresholds_hours,
  };
  const change = (p: Partial<Rules>) => {
    const patch: Parameters<typeof commands.updateHabit>[1] = {};
    if (p.cadence !== undefined || p.strict !== undefined) {
      const mode = modeOf(p.cadence ?? rules.cadence, p.strict ?? rules.strict);
      if (mode !== h.streak_mode) Object.assign(patch, { streakMode: mode, rrule: rruleFor(mode) });
    }
    if (p.target !== undefined) patch.dailyTargetMinutes = p.target;
    if (p.quota !== undefined) patch.quota = { nodeId: p.quota.nodeId ?? h.vision_id, minutes: p.quota.minutes };
    if (p.mastery !== undefined) patch.masteryTargetHours = p.mastery;
    if (p.levels !== undefined) patch.levelThresholdsHours = p.levels;
    void attempt(() => commands.updateHabit(e.id, patch));
  };
  const start = e.view.startedOn;
  const pickStart = (day: string | null) => {
    if (day === null || day === start) return;
    const save = () => void attempt(() => commands.updateHabit(e.id, { startsOn: day === e.view.madeOn ? null : day }));
    const behind = leftBehind(e.view.checkedDays, start, day).length;
    if (behind === 0) return save();
    askFirst({
      title: 'Move its first day?',
      text: `${behind} check-off${behind === 1 ? '' : 's'} before then would stop counting. Moving the day back brings ${behind === 1 ? 'it' : 'them'} back.`,
      yes: 'Move it',
      onYes: save,
    });
  };
  return (
    <View>
      <SectionHead title="What it asks" open={open} onPress={() => setOpen((v) => !v)} testID="habit-rules" />
      <Facts>
        <Fact label={terms.vision.one} onPress={vision ? () => go('vision', { id: vision.id }) : undefined} testID="habit-vision">
          <VisionMark hex={hexOf(e.hex)} />
          <Value text={vision?.title ?? ''} />
        </Fact>
        <Fact label="Started" onPress={() => openSheet((p) => <DateSheet {...p} title="When did it start?" value={start} today={today} min={HABIT_STARTS_MIN} max={today} onPick={pickStart} />)} testID="habit-started">
          <Value text={dayWord(start, today)} />
        </Fact>
        <Fact label="Asks" onPress={() => setOpen((v) => !v)}>
          <Value text={askText(e)} />
        </Fact>
        <Unfold open={open} style={s.rules}>
          <RuleFields kind={e.kind} visionId={h.vision_id} rules={rules} onChange={change} />
        </Unfold>
      </Facts>
    </View>
  );
}

const s = StyleSheet.create({
  grow: { flex: 1 },
  top: { flexDirection: 'row', alignItems: 'center', gap: 18 },
  now: { gap: 12 },
  nowLine: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 36 },
  slots: { flexDirection: 'row', marginHorizontal: -6 },
  slot: { flex: 1, alignItems: 'center', gap: 4, paddingVertical: 6 },
  late: { position: 'absolute', right: -7, top: -6, fontFamily: F.bold, fontSize: 14, lineHeight: 16, color: C.dim },
  stats: { flexDirection: 'row' },
  stat: { flex: 1, alignItems: 'center', gap: 1 },
  levels: { gap: 12 },
  ladder: { flexDirection: 'row', gap: 6 },
  rung: { flex: 1, gap: 5 },
  rungBar: { flexDirection: 'row' },
  bars: { flex: 1, flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  barCol: { flex: 1 },
  goal: { position: 'absolute', left: 0, right: 0 },
  barWords: { flexDirection: 'row', gap: 8, paddingTop: 6 },
  list: { paddingVertical: 4 },
  none: { paddingVertical: 11 },
  session: { flexDirection: 'row', alignItems: 'center', minHeight: 50, marginLeft: -10, marginRight: -10, gap: 4 },
  check: { width: 42, alignItems: 'center' },
  plus: { width: 42, height: 44, alignItems: 'center', justifyContent: 'center' },
  whens: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingTop: 4, paddingBottom: 10 },
  map: { paddingBottom: 6 },
  rules: { paddingTop: 8, paddingBottom: 14 },
});
