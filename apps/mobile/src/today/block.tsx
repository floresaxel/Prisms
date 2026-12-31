/**
 * One thing on the agenda, opened: when it is, what it is, and what to do with
 * it. The same card for a task's hour, for focus time (with its tasks), for time
 * kept free, and for a suggestion.
 */
import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { addDays, allDayDates, asEpochMillis, taskStatus } from '@prisms/core';
import { useAgenda, useBlockTags, useTagCatalog, type AgendaBlock, type BlockTagView, type PrismsCommands } from '@prisms/ui';
import { dayBounds } from '@prisms/ui/model/agenda-days';
import { agendaColorOf, withAgendaColor } from '@prisms/ui/model/agenda-color';
import { blockAgain } from '@prisms/ui/model/block-again';
import { breakTakenText } from '@prisms/ui/model/break';
import { useClockFormatPref } from '@prisms/ui/model/clock-format';
import { isFocus } from '@prisms/ui/model/focus-session';
import { hm } from '@prisms/ui/model/habit-board';
import { projectVisionHex } from '@prisms/ui/model/project-mark';
import { tr } from '@prisms/ui/model/terms';

import { Elapsed } from '../dock';
import { useCmd } from '../lib/app';
import { attempt, dayWord, finishTask, homeOf, useTaskFacts } from '../tasks/parts';
import { openTask } from '../tasks/sheet';
import { C, GUTTER } from '../theme';
import { useTimers } from '../timers/timers';
import { Btn, Chip, IconBtn, Press, Segmented, Toggle } from '../ui/controls';
import { Fact, Facts, TitleField, Value } from '../ui/facts';
import { haptic } from '../ui/haptics';
import { Card, FactRow, Notice, SectionHead } from '../ui/layout';
import { NoteField } from '../ui/note';
import { openSheet, Sheet, SheetHead, SheetScroll, showToast, useSheet, type SheetHandle } from '../ui/overlay';
import { openChoice, type Choice } from '../ui/pickers';
import { Swatches } from '../ui/swatches';
import { Input, Txt } from '../ui/text';
import type { IconName } from '../ui/icon';
import { blockHex, NO_VISION } from './agenda-data';
import { FocusPool } from './focus';
import { openSchedule } from './schedule';
import { dateOf, instantAt, spanText } from './time';

export const openBlock = (id: string): void => {
  openSheet((p) => <BlockSheet {...p} id={id} />);
};

const iso = (ms: number) => new Date(ms).toISOString();

/** Take it off the agenda, with a way back: everything it had, as a new block. */
export function removeBlock(commands: PrismsCommands, b: AgendaBlock): void {
  haptic.bump();
  const isTask = b.blockKind === 'task' && b.taskId !== null;
  void attempt(() => commands.deleteBlock(b.id)).then((ok) => {
    if (!ok) return;
    showToast({
      text: isTask ? `${b.title} is back on the list` : `Deleted: ${b.title}`,
      icon: isTask ? 'inbox' : 'trash',
      action: {
        label: 'Undo',
        onPress: () =>
          void attempt(() => commands.createBlock(blockAgain(b))),
      },
    });
  });
}

function BlockSheet({ id, ...p }: SheetHandle & { id: string }) {
  return (
    <Sheet {...p} label="On the agenda" testID="block-sheet">
      <Body id={id} />
    </Sheet>
  );
}

function Body({ id }: { id: string }) {
  const { close } = useSheet();
  const commands = useCmd();
  const { now, facts, tree } = useTaskFacts();
  const agenda = useAgenda(now);
  const format = useClockFormatPref();
  const { timers, requestClockIn, clockOut } = useTimers();
  const [colours, setColours] = useState(false);
  const tags = useBlockTags(id);
  const b = agenda.blocks.find((x) => x.id === id);
  const gone = b === undefined;
  useEffect(() => {
    if (gone) close();
  }, [gone, close]);
  if (!b) return <View style={s.gone} />;

  const tz = facts.timezone;
  const today = dateOf(now, tz);
  const date = dateOf(b.startsAt, tz);
  const task = b.taskId === null ? null : (tree.byId.get(b.taskId) ?? null);
  const isTask = b.blockKind === 'task' && task !== null;
  const isBreak = b.blockKind === 'break';
  const suggested = b.status === 'suggested';
  const done = task !== null && task.completed_at !== null;
  /** Focus time: the tasks in it, those of them being clocked, and the first that can be started. */
  const pool = isFocus(b) ? b.focusTasks : null;
  const going = pool ? timers.filter((t) => pool.some((x) => x.id === t.entry.task_id)) : [];
  const first = pool?.find((x) => {
    const n = tree.byId.get(x.id);
    return !x.done && n?.node_type === 'task' && taskStatus(n, facts, now) !== 'blocked';
  });
  const running = task && timers.find((t) => t.entry.task_id === task.id);
  const held = task !== null && !done && taskStatus(task, facts, now) === 'blocked';
  const minutes = Math.round((b.endsAt - b.startsAt) / 60_000);
  // a break's times say when it was taken: shown, never rewritten
  const fixed = b.anchored || isBreak;
  const lastDate = b.allDay ? allDayDates(b.startsAt, b.endsAt, tz).at(-1)! : date;
  const when = b.allDay ? `${dayWord(date, today)}${lastDate === date ? '' : ` to ${dayWord(lastDate, today)}`}, all day` : `${dayWord(date, today)}, ${spanText(b.startsAt, b.endsAt, tz, format)}`;

  const setAllDay = (on: boolean) => {
    if (on) {
      const day = dayBounds(date, tz);
      return void attempt(() => commands.moveBlock(b.id, iso(day.start), iso(day.end), true));
    }
    // back on the clock: the morning, as long as its task says it takes
    const from = instantAt(date, '09:00', tz);
    void attempt(() => commands.moveBlock(b.id, iso(from), iso(from + (task?.estimate_minutes ?? 60) * 60_000), false));
  };
  const more = () => {
    const options: Choice<string>[] = [
      ...(isTask ? [{ value: 'free', label: tr('Keep the time, drop the task'), icon: 'swap' as IconName }] : []),
      { value: 'tag', label: 'Add a yes-or-no question', icon: 'tag', hint: tags.length === 0 ? 'Like “On time?”, answered after' : undefined },
      { value: 'remove', label: isTask ? 'Take it off the agenda' : 'Delete it', icon: 'trash', danger: true },
    ];
    openChoice({
      title: b.title,
      options,
      onPick: (what) => {
        if (what === 'free') void attempt(() => commands.updateBlock({ id: b.id, blockKind: 'timeblock', taskId: null, title: b.title || 'Kept free' }));
        else if (what === 'tag') openTagPick(b.id);
        else {
          close();
          removeBlock(commands, b);
        }
      },
    });
  };

  return (
    <>
      <View style={s.head}>
        {suggested ? (
          <>
            <Btn title="Take it" icon="check" kind="ink" onPress={() => (haptic.done(), close(), void attempt(() => commands.acceptSuggestion(b.id)))} testID="block-accept" />
            <Btn title="No" icon="x" onPress={() => (haptic.tick(), close(), void attempt(() => commands.rejectSuggestion(b.id)))} testID="block-reject" />
          </>
        ) : isTask && !done ? (
          <>
            {running ? (
              <Press style={s.stop} onPress={() => clockOut([running])} accessibilityLabel="Stop the timer" testID="block-stop">
                <View style={s.square} />
                <Elapsed since={Date.parse(running.entry.started_at)} />
              </Press>
            ) : (
              <Btn title={held ? 'Start anyway' : 'Start'} icon="play" kind={held ? 'danger' : 'ink'} onPress={() => (close(), requestClockIn(task.id, held ? { force: true } : undefined))} testID="block-start" />
            )}
            <Btn
              title="Done"
              icon="check"
              disabled={held}
              onPress={() => {
                if (running) return clockOut([running]);
                close();
                finishTask(commands, task, b.id);
              }}
              testID="block-done"
            />
          </>
        ) : going.length > 0 ? (
          <Press style={s.stop} onPress={() => clockOut(going)} accessibilityLabel="Stop the timer" testID="block-stop">
            <View style={s.square} />
            <Elapsed since={Date.parse(going.at(-1)!.entry.started_at)} />
          </Press>
        ) : first ? (
          <Btn title="Start" icon="play" kind="ink" onPress={() => (close(), requestClockIn(first.id))} testID="block-start" />
        ) : (
          <Txt v="section" style={s.kind}>
            {pool ? (pool.length > 0 && pool.every((x) => x.done) ? 'All done' : 'Focus time') : done ? 'Done' : isBreak ? 'Break' : b.blocksOthers ? 'Time kept free' : 'On the agenda'}
          </Txt>
        )}
        <View style={s.grow} />
        <IconBtn name="dots" label="More" onPress={more} testID="block-more" />
        <IconBtn name="x" label="Close" onPress={close} testID="sheet-close" />
      </View>
      <SheetScroll>
        {isTask ? (
          <View style={s.names}>
            <Txt v="h1" color={done ? C.dim : C.ink}>
              {b.title}
            </Txt>
          </View>
        ) : (
          <TitleField title={b.title} label="Name" onSave={(t) => void attempt(() => commands.updateBlock({ id: b.id, title: t }))} testID="block-title" />
        )}
        {suggested && b.suggestionReason && <Notice text={b.suggestionReason} icon="wand" />}
        {pool && <FocusPool block={b} tasks={pool} />}

        <Facts>
          <Fact label="When" onPress={fixed ? undefined : () => openSchedule({ task: task ?? undefined, block: b })} testID="block-when">
            <Value text={when} />
          </Fact>
          {!b.allDay && (
            <Fact label={isBreak ? 'Taken' : 'Takes'} onPress={fixed ? undefined : () => openSchedule({ task: task ?? undefined, block: b })}>
              <Value text={isBreak && b.plannedMinutes !== null ? `${breakTakenText(b.endsAt - b.startsAt)} of ${b.plannedMinutes} min` : hm(minutes)} />
            </Fact>
          )}
          {isTask && (
            <Fact label={tr('Task')} onPress={() => openTask(task.id)} testID="block-task">
              <Value text={homeOf(tree, task) || tr('Open it')} />
            </Fact>
          )}
          {isTask && (
            <Fact label="Colour" onPress={() => setColours((v) => !v)} testID="block-colour">
              <View style={[s.dot, { backgroundColor: blockHex(tree, b) ?? NO_VISION }]} />
              <Value text={agendaColorOf(task) ? 'Its own' : tr("Its vision's")} />
            </Fact>
          )}
          {colours && task && <Swatches value={agendaColorOf(task)} auto={projectVisionHex(tree, task.id) ?? NO_VISION} onPick={(c) => void attempt(() => commands.setNodeAttributes(task.id, withAgendaColor(task.attributes, c)))} testID="block-colour" />}
        </Facts>

        {!suggested && (
          <Card style={s.toggles}>
            {!isBreak && (
              <FactRow label="All day">
                <Toggle label="All day" value={b.allDay} onChange={(v) => !b.anchored && setAllDay(v)} testID="block-allday" />
              </FactRow>
            )}
            <FactRow label="Keep other things out" hint={b.blocksOthers ? 'Nothing is suggested at this time' : undefined}>
              <Toggle label="Keep other things out" value={b.blocksOthers} onChange={(v) => void attempt(() => commands.updateBlock({ id: b.id, blocksOthers: v }))} testID="block-blocks" />
            </FactRow>
            <FactRow label="Lock it in place" last>
              <Toggle label="Lock it in place" value={b.anchored} onChange={(v) => void attempt(() => commands.setBlockAnchor(b.id, v ? 'both' : 'none'))} testID="block-lock" />
            </FactRow>
          </Card>
        )}

        {tags.length > 0 && <Tags blockId={b.id} tags={tags} />}

        <View>
          <SectionHead title="Note" />
          <Card>
            <NoteField text={b.note} placeholder="Where, what to bring, why." minHeight={44} onSave={(t) => void attempt(() => commands.updateBlock({ id: b.id, note: t }))} testID="block-note" />
          </Card>
        </View>
      </SheetScroll>
    </>
  );
}

// ── yes-or-no questions (the web's tags) ─────────────────────────────────────

function Tags({ blockId, tags }: { blockId: string; tags: readonly BlockTagView[] }) {
  const commands = useCmd();
  return (
    <View>
      <SectionHead title="Questions" right={<IconBtn name="plus" label="Add a question" size={20} onPress={() => openTagPick(blockId)} style={s.plus} />} />
      <Card style={s.toggles}>
        {tags.map((t) => (
          <View key={t.placementId} style={s.tag}>
            <Txt v="body" style={s.grow} numberOfLines={2}>
              {t.tag.label}
            </Txt>
            <View style={s.answer}>
              <Segmented
                value={t.answer}
                options={[
                  { value: 'no', label: 'No' },
                  { value: 'pending', label: '–' },
                  { value: 'yes', label: 'Yes' },
                ]}
                onChange={(v) =>
                  void attempt(async () => {
                    if (v !== 'pending') await commands.answerTag({ existingId: t.answerId ?? undefined, placementId: t.placementId, value: v });
                    else if (t.answerId) await commands.clearTagAnswer(t.answerId);
                  })
                }
                testID={`tag-${t.tag.id}`}
              />
            </View>
            <IconBtn name="x" label={`Remove ${t.tag.label}`} size={16} color={C.faint} onPress={() => void attempt(() => commands.unplaceTag(t.placementId))} />
          </View>
        ))}
      </Card>
    </View>
  );
}

const openTagPick = (blockId: string): void => {
  openSheet((p) => (
    <Sheet {...p} label="A yes-or-no question" testID="tag-sheet">
      <TagPick blockId={blockId} />
    </Sheet>
  ));
};

function TagPick({ blockId }: { blockId: string }) {
  const { close } = useSheet();
  const commands = useCmd();
  const here = useBlockTags(blockId);
  const catalog = useTagCatalog().filter((t) => !here.some((x) => x.tag.id === t.id));
  const [text, setText] = useState('');
  const add = () => {
    const label = text.trim();
    if (label === '') return;
    close();
    void attempt(async () => {
      const tagId = await commands.createTag({ label });
      await commands.placeTag({ blockId, tagId });
    });
  };
  return (
    <>
      <SheetHead title="A yes-or-no question" />
      <SheetScroll>
        {catalog.length > 0 && (
          <View style={s.chips}>
            {catalog.map((t) => (
              <Chip key={t.id} label={t.label} icon="tag" onPress={() => (haptic.tick(), close(), void attempt(() => commands.placeTag({ blockId, tagId: t.id })))} testID={`tag-pick-${t.id}`} />
            ))}
          </View>
        )}
        <Card style={s.field}>
          <Input value={text} onChangeText={setText} placeholder="A new one, like “On time?”" autoFocus={catalog.length === 0} returnKeyType="done" onSubmitEditing={add} maxLength={80} testID="tag-new" />
        </Card>
        <Btn title="Add" kind="primary" disabled={text.trim() === ''} onPress={add} testID="tag-add" />
      </SheetScroll>
    </>
  );
}

/** The all-day span of a date, as the server keeps it: its midnight to the next. */
export const allDaySpan = (date: string, tz: string) => ({ startsAt: iso(asEpochMillis(dayBounds(date, tz).start)), endsAt: iso(asEpochMillis(dayBounds(addDays(date, 1), tz).start)) });

const s = StyleSheet.create({
  gone: { height: 140 },
  grow: { flex: 1 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: GUTTER, paddingRight: 6, paddingBottom: 8, minHeight: 54 },
  kind: { paddingTop: 2 },
  names: { gap: 2 },
  stop: { minHeight: 46, borderRadius: 23, paddingHorizontal: 18, flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: C.door },
  square: { width: 12, height: 12, borderRadius: 2.5, backgroundColor: '#fff' },
  dot: { width: 16, height: 16, borderRadius: 8 },
  toggles: { paddingVertical: 2 },
  tag: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 56, marginRight: -10 },
  answer: { width: 138 },
  plus: { marginRight: -8, marginVertical: -4 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  field: { paddingVertical: 4 },
});
