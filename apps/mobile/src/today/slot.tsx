/**
 * What goes in this hour? Tap an empty time and pick a task for it, write down a
 * new one, or keep the time for something else. The same list, opened without a
 * time, is everything still waiting for one.
 */
import { memo, useMemo, useState } from 'react';
import { FlatList, StyleSheet, View } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';

import { addDays, MAX_TITLE_LENGTH, type Instant } from '@prisms/core';
import { DEFAULT_DRAG_MINUTES, useActivityInbox, useAgenda, useMyDayAvailable, type AgendaTask } from '@prisms/ui';
import { dayBounds } from '@prisms/ui/model/agenda-days';
import { buildAgendaLists, DEFAULT_AGENDA_LIST, emptyText, type AgendaListKey } from '@prisms/ui/model/agenda-lists';
import { useClockFormatPref } from '@prisms/ui/model/clock-format';
import { FOCUS_TITLE, MAX_FOCUS_TASKS } from '@prisms/ui/model/focus-session';
import { hm } from '@prisms/ui/model/habit-board';
import { tr } from '@prisms/ui/model/terms';

import { useCmd } from '../lib/app';
import { askToNotifyOnce } from '../lib/notify';
import { attempt, dayWord, dueWord, isLate, orderAfter, taskHex, useTaskFacts } from '../tasks/parts';
import { rank } from '../tasks/search';
import { C, GUTTER } from '../theme';
import { Chip, IconBtn, Press } from '../ui/controls';
import { haptic } from '../ui/haptics';
import { Ic, type IconName } from '../ui/icon';
import { Pent } from '../ui/marks';
import { openSheet, Sheet, SheetHead, showToast, useSheet, type SheetHandle } from '../ui/overlay';
import { DurationSheet } from '../ui/pickers';
import { ChipStrip } from '../ui/strip';
import { Input, Txt } from '../ui/text';
import { allDaySpan } from './block';
import { openFocus } from './focus';
import { openSchedule } from './schedule';
import { dateOf, shortClock } from './time';

interface SlotSpec {
  date: string;
  /** Minutes from midnight; `'all'` is the whole day. Left out: choose the time after the task. */
  minute?: number | 'all';
}

export const openSlot = (spec: SlotSpec): void => {
  openSheet((p) => <SlotSheet {...p} {...spec} />);
};

function SlotSheet({ date, minute, ...p }: SheetHandle & SlotSpec) {
  return (
    <Sheet {...p} label="What goes here?" testID="slot-sheet" tall>
      <Body date={date} minute={minute} />
    </Sheet>
  );
}

/** What time is kept for when it is not for a task (the web's quick reasons). */
const REASONS = ['Appointment', 'Commute', 'Lunch', 'Focus buffer'] as const;

function Body({ date, minute }: SlotSpec) {
  const { close, scrollY, native } = useSheet();
  const commands = useCmd();
  const { now, facts, tree, today: dayNow } = useTaskFacts();
  const agenda = useAgenda(now);
  const available = useMyDayAvailable(now);
  const inbox = useActivityInbox();
  const format = useClockFormatPref();
  const tz = facts.timezone;
  const today = dateOf(now, tz);
  const [list, setList] = useState<AgendaListKey>(DEFAULT_AGENDA_LIST);
  const [text, setText] = useState('');
  const start = typeof minute === 'number' ? dayBounds(date, tz).start + minute * 60_000 : null;
  const placed = minute !== undefined;

  // until the next thing on the day, an hour at most
  const room = useMemo(() => {
    if (start === null) return 60;
    const next = agenda.blocks.filter((b) => !b.allDay && !b.superseded && b.startsAt > start && b.startsAt < dayBounds(addDays(date, 1), tz).start).sort((a, b) => a.startsAt - b.startsAt)[0];
    return next ? Math.min(60, Math.max(15, Math.round((next.startsAt - start) / 60_000))) : 60;
  }, [agenda.blocks, start, date, tz]);
  const [own, setOwn] = useState<number | null>(null);
  const minutes = own ?? room;

  const lists = useMemo(() => buildAgendaLists(agenda.todo, agenda.allTasks, available.map((a) => a.task.id), tree), [agenda.todo, agenda.allTasks, available, tree]);
  const query = text.trim();
  const rows = useMemo(() => {
    if (query === '') return lists.rows(list);
    // looking for one by name looks at all of them
    return agenda.allTasks
      .map((t) => ({ t, r: rank(query, t.task.title, lists.projectOf(t.task.id)?.title ?? '') }))
      .filter((x) => x.r > 0)
      .sort((a, b) => b.r - a.r)
      .map((x) => x.t);
  }, [query, lists, list, agenda.allTasks]);

  const put = async (what: { taskId: string } | { newTask: string } | { reason: string }, length: number, name: string) => {
    haptic.bump();
    close();
    const span = start === null ? allDaySpan(date, tz) : { startsAt: new Date(start).toISOString(), endsAt: new Date(start + length * 60_000).toISOString() };
    const allDay = start === null ? { allDay: true } : null;
    let id = '';
    const ok = await attempt(async () => {
      if ('reason' in what) {
        id = await commands.createBlock({ blockKind: 'timeblock', title: what.reason, blocksOthers: true, ...span, ...allDay });
        return;
      }
      const taskId = 'taskId' in what ? what.taskId : await commands.createActivity({ title: what.newTask, sortOrder: orderAfter(inbox.at(-1)?.sort_order) });
      id = await commands.createBlock({ taskId, ...span, ...allDay });
    });
    if (!ok) return;
    void askToNotifyOnce();
    showToast({ text: `${name}: ${dayWord(date, today)}${start === null ? '' : `, ${shortClock(start, tz, format)}`}`, icon: 'cal', tone: 'good', action: { label: 'Undo', onPress: () => void attempt(() => commands.deleteBlock(id)) } });
  };
  const pick = (t: AgendaTask) => {
    if (!placed) {
      close();
      openSchedule({ task: t.task, date: date === today ? undefined : date });
      return;
    }
    void put({ taskId: t.task.id }, t.estimated ? t.schedulable.estimateMinutes : (own ?? Math.min(room, DEFAULT_DRAG_MINUTES)), t.task.title);
  };

  const exact = query !== '' && rows.some((t) => t.task.title.toLowerCase() === query.toLowerCase());
  const title = !placed ? 'Give it an hour' : `${dayWord(date, today)}${start === null ? ', all day' : `, ${shortClock(start, tz, format)}`}`;
  return (
    <>
      <SheetHead title={title} right={start !== null ? <Chip label={hm(minutes)} icon="clock" onPress={() => openSheet((q) => <DurationSheet {...q} title="How long" minutes={minutes} max={12 * 60} onPick={(m) => m && setOwn(m)} />)} testID="slot-length" /> : undefined} />
      <View style={s.find}>
        <Ic name={placed ? 'plus' : 'search'} size={18} color={C.dim} weight={2} />
        <Input value={text} onChangeText={setText} placeholder={placed ? tr('Find a task, or name something new') : tr('Find a task')} style={s.input} maxLength={MAX_TITLE_LENGTH} testID="slot-text" />
        {text !== '' && <IconBtn name="x" label="Clear" size={18} onPress={() => setText('')} style={s.clear} />}
      </View>
      {query === '' && (
        <View style={s.strips}>
          <ChipStrip>
            {lists.main.map((o) => (
              <Chip key={o.key} label={`${o.label} ${o.count}`} on={o.key === list} onPress={() => (haptic.tick(), setList(o.key))} testID={`slot-list-${o.key}`} />
            ))}
          </ChipStrip>
        </View>
      )}
      <GestureDetector gesture={native}>
        <FlatList
          data={rows}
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
          ListHeaderComponent={
            placed ? (
              <>
                {query !== '' && !exact && <Offer icon="plus" text={tr('New task')} name={query} onPress={() => void put({ newTask: query }, minutes, query)} testID="slot-new" />}
                {query !== '' && <Offer icon="lock" text="Keep the time for" name={query} onPress={() => void put({ reason: query }, minutes, query)} testID="slot-keep" />}
                {query === '' && (
                  <Press
                    style={s.row}
                    onPress={() => {
                      haptic.tick();
                      close();
                      openFocus({ date, minute });
                    }}
                    accessibilityLabel={FOCUS_TITLE}
                    testID="slot-focus"
                  >
                    <View style={s.offer}>
                      <Ic name="target" size={21} color={C.accent} weight={2} />
                    </View>
                    <View style={s.grow}>
                      <Txt v="bodyMedium">{FOCUS_TITLE}</Txt>
                      <Txt v="small">{tr(`One session for up to ${MAX_FOCUS_TASKS} tasks`)}</Txt>
                    </View>
                    <Ic name="chevr" size={16} color={C.faint} weight={2.2} />
                  </Press>
                )}
                {query === '' && (
                  <View style={s.reasons}>
                    <Txt v="section">Or keep it for</Txt>
                    <View style={s.chips}>
                      {REASONS.map((r) => (
                        <Chip key={r} label={r} icon="lock" onPress={() => void put({ reason: r }, minutes, r)} testID={`slot-${r.toLowerCase().replace(' ', '-')}`} />
                      ))}
                    </View>
                  </View>
                )}
              </>
            ) : null
          }
          ListEmptyComponent={
            <Txt v="body" color={C.dim} style={s.none}>
              {query === '' ? emptyText(list) : tr('No task has that in its name.')}
            </Txt>
          }
          renderItem={({ item }) => (
            <Row
              item={item}
              hex={taskHex(tree, item.task)}
              place={lists.projectOf(item.task.id)?.title ?? tr('Unassigned')}
              due={item.task.due_date !== null ? dueWord(item.task.due_date, dayNow) : null}
              late={isLate(item.task, dayNow)}
              onPick={pick}
            />
          )}
        />
      </GestureDetector>
    </>
  );
}

function Offer({ icon, text, name, onPress, testID }: { icon: IconName; text: string; name: string; onPress: () => void; testID: string }) {
  return (
    <Press style={s.row} onPress={onPress} testID={testID} accessibilityLabel={`${text} ${name}`}>
      <View style={s.offer}>
        <Ic name={icon} size={17} color={C.accent} weight={2.2} />
      </View>
      <Txt v="body" style={s.grow} numberOfLines={2}>
        <Txt v="body" color={C.dim}>
          {text}{' '}
        </Txt>
        {name}
      </Txt>
    </Press>
  );
}

const Row = memo(function Row({ item, hex, place, due, late, onPick }: { item: AgendaTask; hex: string; place: string; due: string | null; late: boolean; onPick: (t: AgendaTask) => void }) {
  return (
    <Press style={s.row} onPress={() => onPick(item)} accessibilityLabel={item.task.title} testID={`slot-task-${item.task.id}`}>
      <Pent state={0} hex={hex} size={22} />
      <View style={s.grow}>
        <Txt v="bodyMedium" numberOfLines={2}>
          {item.task.title}
        </Txt>
        <Txt v="small" numberOfLines={1}>
          {place}
          {due !== null && (
            <Txt v="small" color={late ? C.red : C.dim}>
              {' · '}
              {due}
            </Txt>
          )}
          {item.scheduled ? ' · already planned' : ''}
        </Txt>
      </View>
      {item.estimated && <Txt v="small">{hm(item.schedulable.estimateMinutes)}</Txt>}
    </Press>
  );
});

/** How far an instant is into its day, in minutes. */
export const minuteOfDay = (at: Instant | number, tz: string): number => Math.round((at - dayBounds(dateOf(at, tz), tz).start) / 60_000);

const s = StyleSheet.create({
  grow: { flex: 1 },
  find: { flexDirection: 'row', alignItems: 'center', gap: 10, marginHorizontal: GUTTER, paddingLeft: 15, paddingRight: 4, minHeight: 48, borderRadius: 24, backgroundColor: C.surface },
  input: { flex: 1, minHeight: 46 },
  clear: { width: 40, height: 40 },
  strips: { paddingHorizontal: GUTTER, paddingTop: 10 },
  body: { paddingHorizontal: GUTTER, paddingTop: 6, paddingBottom: 24 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 13, minHeight: 58, paddingVertical: 8 },
  offer: { width: 23, alignItems: 'center' },
  reasons: { gap: 8, paddingTop: 6, paddingBottom: 12 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  none: { paddingVertical: 20 },
});
