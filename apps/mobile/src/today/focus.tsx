/**
 * Focus time: one stretch of the day for up to five tasks. A sheet to tick them in,
 * for a new session or one that is there already, and the list a session's own sheet
 * works through. The rules are the web's (`@prisms/ui/model/focus-session`).
 */
import { memo, useMemo, useState, type ReactNode } from 'react';
import { FlatList, StyleSheet, View } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';

import { addDays, asEpochMillis, bucketDate, taskStatus } from '@prisms/core';
import { useAgenda, type AgendaBlock, type AgendaTask, type FocusTask } from '@prisms/ui';
import { firstFreeStart } from '@prisms/ui/model/agenda-days';
import { useSnapPref } from '@prisms/ui/model/agenda-snap';
import { useClockFormatPref } from '@prisms/ui/model/clock-format';
import { fitLength, FOCUS_TITLE, focusMinutes, focusOptions, MAX_FOCUS_TASKS, withFocusTask, withoutFocusTask } from '@prisms/ui/model/focus-session';
import { hm } from '@prisms/ui/model/habit-board';
import { lower, tr } from '@prisms/ui/model/terms';
import { clockTimeOf } from '@prisms/ui/model/time-log-edit';

import { useCmd } from '../lib/app';
import { askToNotifyOnce } from '../lib/notify';
import { useTaskActions } from '../tasks/actions';
import { attempt, dayWord, projectOf, taskFill, taskHex, useTaskFacts } from '../tasks/parts';
import { CheckPent, PlayBtn } from '../tasks/row';
import { rank } from '../tasks/search';
import { C, GUTTER } from '../theme';
import { TickBox } from '../timers/sheets';
import { useTimers } from '../timers/timers';
import { Btn, Chip, IconBtn, Press } from '../ui/controls';
import { haptic } from '../ui/haptics';
import { Ic } from '../ui/icon';
import { Card, SectionHead } from '../ui/layout';
import { Pent } from '../ui/marks';
import { openSheet, Sheet, SheetFoot, SheetHead, showToast, useSheet } from '../ui/overlay';
import { DurationSheet, TimeSheet } from '../ui/pickers';
import { ChipStrip } from '../ui/strip';
import { Input, Txt } from '../ui/text';
import { allDaySpan } from './block';
import { dateOf, instantAt, shortClock } from './time';

type FocusSpec =
  /** A new session: at this minute of the day, all day, or in its first free hour from `date` on. */
  | { date: string; minute?: number | 'all' }
  /** More tasks for one that is on the agenda. */
  | { block: AgendaBlock; tasks: readonly FocusTask[] };

export const openFocus = (spec: FocusSpec): void => {
  openSheet((p) => (
    <Sheet {...p} label={FOCUS_TITLE} testID="focus-sheet" tall>
      {'block' in spec ? <AddBody {...spec} /> : <NewBody {...spec} />}
    </Sheet>
  ));
};

const MIN = 60_000;
/** How long a session starts out. */
const FOCUS_MINUTES = 60;

// ── a new session ────────────────────────────────────────────────────────────

function NewBody({ date, minute }: { date: string; minute?: number | 'all' }) {
  const { close } = useSheet();
  const commands = useCmd();
  const { now, facts } = useTaskFacts();
  const agenda = useAgenda(now);
  const snap = useSnapPref();
  const format = useClockFormatPref();
  const tz = facts.timezone;
  const today = dateOf(now, tz);
  const [ids, setIds] = useState<string[]>([]);
  const [minutes, setMinutes] = useState(FOCUS_MINUTES);

  /** Where it opens: the hour tapped, else the first free one of the coming week. */
  const [start, setStart] = useState(() => {
    if (minute === 'all') return null;
    if (minute !== undefined) return { date, time: `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}` };
    const from = date < today ? today : date;
    const timed = agenda.blocks.filter((b) => !b.allDay);
    for (let i = 0; i < 7; i++) {
      const d = addDays(from, i);
      const at = firstFreeStart(d, FOCUS_MINUTES, timed, agenda.input.windows, tz, { snapMin: snap, ...(d === today ? { from: now } : null) });
      if (at !== null) return { date: d, time: clockTimeOf(at, tz) };
    }
    if (from === today) {
      const rounded = Math.ceil(now / (15 * MIN)) * 15 * MIN;
      return { date: bucketDate(asEpochMillis(rounded), 0, tz), time: clockTimeOf(rounded, tz) };
    }
    return { date: from, time: '09:00' };
  });
  const at = start && instantAt(start.date, start.time, tz);
  const day = start?.date ?? date;
  const said = dayWord(day, today);
  const hour = at === null ? 'all day' : shortClock(at, tz, format);
  const when = `${said}, ${hour}`;

  const place = () => {
    haptic.bump();
    close();
    const span = at === null ? { ...allDaySpan(date, tz), allDay: true } : { startsAt: new Date(at).toISOString(), endsAt: new Date(at + minutes * MIN).toISOString() };
    let id = '';
    void attempt(async () => {
      id = await commands.createBlock({ blockKind: 'timeblock', title: FOCUS_TITLE, blocksOthers: false, focusTasks: ids, ...span });
    }).then((ok) => {
      if (!ok) return;
      void askToNotifyOnce();
      showToast({ text: `${FOCUS_TITLE}: ${when}`, icon: 'target', tone: 'good', action: { label: 'Undo', onPress: () => void attempt(() => commands.deleteBlock(id)) } });
    });
  };

  const fitRaw = fitLength(agenda.allTasks, ids);
  const fit = fitRaw === null ? null : Math.min(12 * 60, fitRaw);
  return (
    <Picker
      title={FOCUS_TITLE}
      kept={0}
      ids={ids}
      onIds={setIds}
      all={agenda.allTasks}
      minutes={at === null ? null : minutes}
      options={focusOptions(agenda.allTasks, [])}
      strip={
        start && (
          <ChipStrip>
            <Chip label={when} icon="cal" onPress={() => openSheet((p) => <TimeSheet {...p} title={`${dayWord(start.date, today)}, what time?`} value={start.time} onPick={(time) => setStart({ ...start, time })} />)} testID="focus-when" />
            <Chip label={hm(minutes)} icon="clock" onPress={() => openSheet((p) => <DurationSheet {...p} title="How long" minutes={minutes} max={12 * 60} onPick={(m) => m && setMinutes(m)} />)} testID="focus-length" />
            {fit !== null && fit !== minutes && <Chip label={`${tr('Fit tasks')} · ${hm(fit)}`} onPress={() => (haptic.tick(), setMinutes(fit))} testID="focus-fit" />}
          </ChipStrip>
        )
      }
      action={<Btn title={`Plan it for ${said === 'Today' || said === 'Tomorrow' ? lower(said) : said}, ${hour}`} kind="primary" wide onPress={place} testID="focus-place" />}
    />
  );
}

// ── more tasks for one that is there ─────────────────────────────────────────

function AddBody({ block, tasks }: { block: AgendaBlock; tasks: readonly FocusTask[] }) {
  const { close } = useSheet();
  const commands = useCmd();
  const { now } = useTaskFacts();
  const agenda = useAgenda(now);
  const held = tasks.map((t) => t.id);
  const [ids, setIds] = useState<string[]>([]);
  // as it is now, not as it was when this opened: another device may have changed it
  const live = agenda.blocks.find((b) => b.id === block.id)?.focusTasks?.map((t) => t.id) ?? held;
  const chosen = ids.filter((id) => !live.includes(id));
  const add = () => {
    haptic.bump();
    close();
    if (chosen.length > 0) void attempt(() => commands.updateBlock({ id: block.id, focusTasks: chosen.reduce(withFocusTask, live) }));
  };
  return (
    <Picker
      title={tr('Add tasks')}
      kept={live.length}
      ids={chosen}
      onIds={setIds}
      all={agenda.allTasks}
      minutes={null}
      options={focusOptions(agenda.allTasks, live)}
      action={<Btn title={chosen.length === 0 ? 'Add' : tr(`Add ${chosen.length} ${chosen.length === 1 ? 'task' : 'tasks'}`)} kind="primary" wide disabled={chosen.length === 0} onPress={add} testID="focus-add-done" />}
    />
  );
}

// ── the list both tick in ────────────────────────────────────────────────────

function Picker({
  title,
  kept,
  ids,
  onIds,
  all,
  minutes,
  options,
  strip,
  action,
}: {
  title: string;
  /** Places taken already. */
  kept: number;
  ids: readonly string[];
  onIds: (ids: string[]) => void;
  all: readonly AgendaTask[];
  /** How long the session is; null when that says nothing (all day, or set elsewhere). */
  minutes: number | null;
  options: readonly AgendaTask[];
  strip?: ReactNode;
  action: ReactNode;
}) {
  const { scrollY, native } = useSheet();
  const { tree } = useTaskFacts();
  const [text, setText] = useState('');
  const query = text.trim();
  const rows = useMemo(() => {
    if (query === '') return options;
    return options
      .map((t) => ({ t, r: rank(query, t.task.title, projectOf(tree, t.task.id)?.title ?? '') }))
      .filter((x) => x.r > 0)
      .sort((a, b) => b.r - a.r)
      .map((x) => x.t);
  }, [options, query, tree]);
  const room = MAX_FOCUS_TASKS - kept;
  const full = ids.length >= room;
  const need = focusMinutes(all, ids);
  const over = minutes === null ? 0 : need.minutes - minutes;
  const toggle = (id: string) => {
    if (ids.includes(id)) {
      haptic.tick();
      return onIds(withoutFocusTask(ids, id));
    }
    if (full) {
      haptic.no();
      return showToast({ text: tr(`One session holds ${MAX_FOCUS_TASKS} tasks.`), icon: 'info' });
    }
    haptic.tick();
    onIds([...ids, id]);
  };
  return (
    <>
      <SheetHead
        title={title}
        right={
          <Txt v="smallMedium" testID="focus-count">
            {kept + ids.length} of {MAX_FOCUS_TASKS}
          </Txt>
        }
      />
      <View style={s.find}>
        <Ic name="search" size={18} color={C.dim} weight={2} />
        <Input value={text} onChangeText={setText} placeholder={tr('Find a task')} style={s.input} autoCorrect={false} testID="focus-text" />
        {text !== '' && <IconBtn name="x" label="Clear" size={18} onPress={() => setText('')} style={s.clear} />}
      </View>
      {strip && <View style={s.strip}>{strip}</View>}
      <GestureDetector gesture={native}>
        <FlatList
          data={rows}
          extraData={ids}
          keyExtractor={(t) => t.task.id}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          overScrollMode="never"
          bounces={false}
          initialNumToRender={12}
          scrollEventThrottle={16}
          onScroll={(e) => {
            scrollY.value = e.nativeEvent.contentOffset.y;
          }}
          contentContainerStyle={s.body}
          ListEmptyComponent={
            <Txt v="body" color={C.dim} style={s.none}>
              {query === '' ? tr('No other task is open.') : tr('No task has that in its name.')}
            </Txt>
          }
          renderItem={({ item }) => {
            const on = ids.includes(item.task.id);
            return <PickRow item={item} hex={taskHex(tree, item.task)} place={projectOf(tree, item.task.id)?.title ?? tr('Unassigned')} on={on} off={full && !on} onPress={toggle} />;
          }}
        />
      </GestureDetector>
      <SheetFoot>
        {need.minutes > 0 && (
          <Txt v="small" center style={s.sum} testID="focus-sum">
            {hm(need.minutes)} {tr('of tasks')}
            {need.unknown > 0 ? ` + ${need.unknown} with no estimate` : ''}
            {over > 0 && (
              <Txt v="small" color="#8a4b05">
                {` · ${hm(over)} over`}
              </Txt>
            )}
          </Txt>
        )}
        <View style={s.act}>{action}</View>
      </SheetFoot>
    </>
  );
}

const PickRow = memo(
  function PickRow({ item, hex, place, on, off, onPress }: { item: AgendaTask; hex: string; place: string; on: boolean; off: boolean; onPress: (id: string) => void }) {
    return (
      <Press style={[s.row, off && s.off]} onPress={() => onPress(item.task.id)} accessibilityRole="checkbox" accessibilityState={{ checked: on }} accessibilityLabel={item.task.title} testID={`focus-pick-${item.task.id}`}>
        <Pent state={0} hex={hex} size={22} />
        <View style={s.grow}>
          <Txt v="bodyMedium" numberOfLines={2}>
            {item.task.title}
          </Txt>
          <Txt v="small" numberOfLines={1}>
            {place}
            {item.estimated ? ` · ${hm(item.schedulable.estimateMinutes)}` : ''}
            {item.scheduled ? ' · already planned' : ''}
          </Txt>
        </View>
        <TickBox on={on} />
      </Press>
    );
  },
  // (the handler is a new one each time, and only matters when what is ticked changed: then every row is drawn again)
  (a, b) => a.item === b.item && a.hex === b.hex && a.place === b.place && a.on === b.on && a.off === b.off && a.onPress === b.onPress,
);

// ── a session's tasks, on its own sheet ──────────────────────────────────────

export function FocusPool({ block, tasks }: { block: AgendaBlock; tasks: readonly FocusTask[] }) {
  const commands = useCmd();
  const { now, facts, tree, steps } = useTaskFacts();
  const agenda = useAgenda(now);
  const { runningIds } = useTimers();
  const act = useTaskActions();
  const ids = tasks.map((t) => t.id);
  const minutes = block.allDay ? null : Math.round((block.endsAt - block.startsAt) / MIN);
  const fitRaw = fitLength(agenda.allTasks, ids);
  const fit = fitRaw === null ? null : Math.min(12 * 60, fitRaw);
  const need = focusMinutes(agenda.allTasks, ids);
  const over = minutes === null ? 0 : need.minutes - minutes;
  const add = () => openFocus({ block, tasks });
  return (
    <View testID="focus-pool">
      <SectionHead title={tr('Tasks')} count={`${tasks.length} of ${MAX_FOCUS_TASKS}`} right={tasks.length < MAX_FOCUS_TASKS ? <IconBtn name="plus" label={tr('Add a task')} size={20} onPress={add} style={s.plus} testID="focus-add" /> : undefined} />
      <Card style={s.pool}>
        {tasks.map((t) => {
          const node = tree.byId.get(t.id);
          if (!node) return null;
          return (
            <View key={t.id} style={s.held} testID={`focus-task-${t.id}`}>
              <CheckPent task={node} hex={taskHex(tree, node)} fill={taskFill(steps.get(t.id), null)} done={t.done} disabled={!t.done && node.node_type === 'task' && taskStatus(node, facts, now) === 'blocked'} onCheck={act.check} />
              <Press style={s.name} dim={0.6} onPress={() => act.open(node)} accessibilityLabel={t.title} accessibilityHint="Opens it" testID={`focus-open-${t.id}`}>
                <Txt v="body" numberOfLines={2} color={t.done ? C.dim : C.ink} style={t.done && s.struck}>
                  {t.title}
                </Txt>
              </Press>
              {!t.done && node.node_type === 'task' && <PlayBtn running={runningIds.has(t.id)} label={runningIds.has(t.id) ? 'Stop the timer' : `Start ${t.title}`} onPress={() => act.play(node)} testID={`focus-play-${t.id}`} />}
              <IconBtn name="x" label={`Take out ${t.title}`} size={16} color={C.faint} onPress={() => (haptic.tick(), void attempt(() => commands.updateBlock({ id: block.id, focusTasks: withoutFocusTask(ids, t.id) })))} style={s.out} testID={`focus-remove-${t.id}`} />
            </View>
          );
        })}
        {tasks.length === 0 && (
          <Press style={s.empty} onPress={add} accessibilityLabel={tr('Choose the tasks')} testID="focus-empty">
            <Ic name="plus" size={20} color={C.dim} weight={2} />
            <Txt v="body" color={C.dim}>
              {tr('Choose the tasks for it')}
            </Txt>
          </Press>
        )}
      </Card>
      {need.minutes > 0 && (
        <View style={s.need}>
          <Txt v="small" style={s.grow}>
            {hm(need.minutes)} {tr('of tasks left')}
            {over > 0 && (
              <Txt v="small" color="#8a4b05">
                {` · ${hm(over)} over`}
              </Txt>
            )}
          </Txt>
          {!block.anchored && minutes !== null && fit !== null && over > 0 && (
            <Chip label={`Make it ${hm(Math.min(12 * 60, fit))}`} icon="clock" onPress={() => (haptic.tick(), void attempt(() => commands.moveBlock(block.id, new Date(block.startsAt).toISOString(), new Date(block.startsAt + Math.min(12 * 60, fit) * MIN).toISOString())))} testID="focus-fit" />
          )}
        </View>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  grow: { flex: 1 },
  find: { flexDirection: 'row', alignItems: 'center', gap: 10, marginHorizontal: GUTTER, paddingLeft: 15, paddingRight: 4, minHeight: 48, borderRadius: 24, backgroundColor: C.surface },
  input: { flex: 1, minHeight: 46 },
  clear: { width: 40, height: 40 },
  strip: { paddingHorizontal: GUTTER, paddingTop: 10 },
  body: { paddingHorizontal: GUTTER, paddingTop: 6, paddingBottom: 28 },
  none: { paddingVertical: 20 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 13, minHeight: 60, paddingVertical: 8 },
  off: { opacity: 0.4 },
  sum: { paddingBottom: 8 },
  act: { flexDirection: 'row' },
  plus: { marginRight: -8, marginVertical: -4 },
  pool: { paddingVertical: 2, paddingHorizontal: 0 },
  held: { flexDirection: 'row', alignItems: 'center', minHeight: 56, paddingLeft: 4 },
  name: { flex: 1, minHeight: 50, justifyContent: 'center', paddingVertical: 6 },
  struck: { textDecorationLine: 'line-through' },
  out: { width: 40 },
  empty: { flexDirection: 'row', alignItems: 'center', gap: 13, minHeight: 56, paddingHorizontal: 16 },
  need: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 40, paddingTop: 6 },
});
