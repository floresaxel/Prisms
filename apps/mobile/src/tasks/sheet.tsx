/**
 * One task, opened: start it or finish it, change anything about it, and see
 * what it is for. Every line is the web card's, with the same commands behind it.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, View, type TextInput } from 'react-native';
import Animated, { FadeOut, LinearTransition } from 'react-native-reanimated';

import { ancestorsOf, incomingEdges, isPersonalVision, MAX_TITLE_LENGTH, outgoingEdges, roadmapDisplayTitle, taskRef, taskStatus, type Edge, type FactContext, type Node, type TaskStep } from '@prisms/core';
import { useAgenda, useBlockedTasks, useTaskProgress, useTaskSteps, visionColorOf, visionHex } from '@prisms/ui';
import { useClockFormatPref } from '@prisms/ui/model/clock-format';
import { dayText } from '@prisms/ui/model/day-text';
import { isFocus, nextBlockOf } from '@prisms/ui/model/focus-session';
import { hm } from '@prisms/ui/model/habit-board';
import { isUniversallyPinned, withUniversalPin } from '@prisms/ui/model/myday-lists';
import { projectVisionHex } from '@prisms/ui/model/project-mark';
import { lower, tr, useTerms } from '@prisms/ui/model/terms';

import { Elapsed } from '../dock';
import { useCmd } from '../lib/app';
import { go } from '../nav';
import { C, F, GUTTER } from '../theme';
import { TickBox } from '../timers/sheets';
import { useTimers } from '../timers/timers';
import { openBlock } from '../today/block';
import { openSchedule } from '../today/schedule';
import { dateOf, shortClock } from '../today/time';
import { Btn, IconBtn, Press } from '../ui/controls';
import { haptic } from '../ui/haptics';
import { Fact, Facts, TitleField, Value } from '../ui/facts';
import { Ic, type IconName } from '../ui/icon';
import { Card, Notice, SectionHead } from '../ui/layout';
import { Pent, ProjectMark, VisionMark } from '../ui/marks';
import { NoteField } from '../ui/note';
import { openSheet, Sheet, SheetScroll, showToast, useSheet, type SheetHandle } from '../ui/overlay';
import { DateSheet, DurationSheet, openChoice, type Choice } from '../ui/pickers';
import { Input, Txt } from '../ui/text';
import { completeCapture } from './complete-capture';
import { openDependencyPick } from './dependency-pick';
import { attempt, dayWord, deleteTask, finishTask, holdingBack, isLate, projectOf, reopenTask, spent, taskFill, taskHex, useTaskFacts, lastOrder, orderAfter } from './parts';
import { openProjectPick } from './project-pick';
import { openTimeLog } from './time-log';

export const openTask = (id: string): void => {
  openSheet((p) => <TaskSheet {...p} id={id} />);
};

export function TaskSheet({ id, ...p }: SheetHandle & { id: string }) {
  return (
    <Sheet {...p} label={tr('Task details')} testID="task-sheet">
      <TaskBody id={id} />
    </Sheet>
  );
}

const locationOf = (task: Node): string => (typeof task.attributes['location'] === 'string' ? task.attributes['location'] : '');

function TaskBody({ id }: { id: string }) {
  const { close } = useSheet();
  const commands = useCmd();
  const terms = useTerms();
  const { now, facts, tree, today } = useTaskFacts();
  const task = tree.byId.get(id);
  const progress = useTaskProgress(id, now);
  const steps = useTaskSteps(id);
  const agenda = useAgenda(now);
  const blocked = useBlockedTasks(now).find((b) => b.task.id === id);
  const format = useClockFormatPref();
  const { timers, clockOut, requestClockIn } = useTimers();
  const running = timers.find((t) => t.entry.task_id === id);

  // deleted here or on another device while open
  const gone = task === undefined;
  useEffect(() => {
    if (gone) close();
  }, [gone, close]);

  const next = useMemo(
    () => nextBlockOf(agenda.blocks, id, now),
    [agenda.blocks, id, now],
  );
  if (!task) return <View style={s.gone} />;

  /** Its time is a focus session's: that is opened, not moved for one task. */
  const pooled = next !== undefined && isFocus(next);
  const plan = () => (pooled ? openBlock(next.id) : openSchedule({ task, block: next }));
  const isTask = task.node_type === 'task';
  const isHabit = task.habit_id !== null;
  const done = task.completed_at !== null;
  const project = projectOf(tree, id);
  const milestone = ancestorsOf(tree, id).find((a) => a.node_type === 'milestone');
  const hex = taskHex(tree, task);
  const logged = progress?.consumedMinutes ?? 0;
  const status = isTask ? taskStatus(task, facts, now) : null;
  const pinned = isUniversallyPinned(task);
  const place = locationOf(task);
  const tz = facts.timezone;

  const setPlace = (text: string) => {
    if (text === place) return;
    const attributes: Record<string, unknown> = { ...(tree.byId.get(id) ?? task).attributes };
    if (text === '') delete attributes['location'];
    else attributes['location'] = text;
    void attempt(() => commands.setNodeAttributes(id, attributes));
  };
  const pickProject = () =>
    openProjectPick({
      value: task.parent_id,
      onPick: (parentId) => {
        if (parentId === null || parentId === task.parent_id) return;
        void attempt(() => (isTask ? commands.moveNode(id, parentId, lastOrder(tree, parentId)) : commands.promoteActivity(id, { parentId })));
      },
    });
  const pickDate = (which: 'startDate' | 'dueDate', title: string, value: string | null) =>
    openSheet((p) => <DateSheet {...p} title={title} value={value} today={today} none="No date" onPick={(d) => void attempt(() => commands.setDates(id, { [which]: d }))} />);

  const more = () => {
    const options: Choice<string>[] = [
      { value: 'pin', label: pinned ? 'Unpin' : 'Pin to the top of every list', icon: 'pinned' },
      ...(isTask && !done ? [{ value: 'schedule', label: pooled ? 'Open its focus time' : next ? 'Move it on the agenda' : 'Put it on the agenda', icon: 'cal' as IconName }] : []),
      ...(isTask && task.start_date === null ? [{ value: 'start', label: 'Give it a start date', icon: 'play' as IconName }] : []),
      ...(place === '' ? [{ value: 'place', label: 'Add a place', icon: 'pin' as IconName }] : []),
      ...(isTask && !isHabit ? [{ value: 'template', label: tr('Save as a template'), icon: 'note' as IconName }] : []),
      ...(isTask && !done ? [{ value: 'obsolete', label: "It isn't needed any more", icon: 'archive' as IconName }] : []),
      { value: 'delete', label: 'Delete', icon: 'trash', danger: true },
    ];
    openChoice({
      title: task.title,
      options,
      onPick: (what) => {
        switch (what) {
          case 'pin':
            return void attempt(() => commands.setNodeAttributes(id, withUniversalPin(tree.byId.get(id) ?? task, !pinned)));
          case 'schedule':
            return plan();
          case 'start':
            return pickDate('startDate', 'Start', task.start_date);
          case 'place':
            return openPlace(place, setPlace);
          case 'template':
            return void attempt(() => commands.saveTaskAsTemplate(id)).then((ok) => ok && showToast({ text: tr('Saved as a template. Add it to any project from its page.'), icon: 'check', tone: 'good' }));
          case 'obsolete':
            close();
            return void attempt(() => commands.checkOff(id, { disposition: 'obsolete' }));
          case 'delete':
            close();
            return deleteTask(commands, task);
        }
      },
    });
  };

  const finish = () => {
    if (!isTask) {
      completeCapture(commands, task, close);
      return;
    }
    // a running clock stops through its review, which can finish the task too
    if (running) {
      clockOut([running]);
      return;
    }
    close();
    finishTask(commands, task, next && next.startsAt <= now ? next.id : null);
  };

  return (
    <>
      <View style={s.head}>
        {done ? (
          <Btn title="Reopen" icon="repeat" onPress={() => reopenTask(commands, task)} testID="task-reopen" />
        ) : (
          <>
            {running ? (
              <Press style={[s.big, { backgroundColor: C.door }]} onPress={() => clockOut([running])} accessibilityLabel="Stop the timer" testID="task-stop">
                <View style={s.stop} />
                <Elapsed since={Date.parse(running.entry.started_at)} />
              </Press>
            ) : (
              isTask && (
                <Btn
                  title={status === 'blocked' ? 'Start anyway' : 'Start'}
                  icon="play"
                  kind={status === 'blocked' ? 'danger' : 'ink'}
                  onPress={() => requestClockIn(id, status === 'blocked' ? { force: true } : undefined)}
                  testID="task-start"
                />
              )
            )}
            <Btn title="Done" icon="check" disabled={status === 'blocked' && !running} onPress={finish} testID="task-done" />
          </>
        )}
        <View style={s.grow} />
        <IconBtn name="dots" label="More" onPress={more} testID="task-more" />
        <IconBtn name="x" label="Close" onPress={close} testID="sheet-close" />
      </View>

      <SheetScroll>
        <TitleField title={task.title} dim={done} label={tr('Task title')} onSave={(t) => void attempt(() => commands.rename(id, t))} testID="task-title" />

        {blocked && !done && (
          <Notice
            tone="red"
            icon="lock"
            testID="task-blocked"
            text={blocked.blockedBy.length > 0 ? `Blocked: ${blocked.blockedBy.join(', ')}` : `Waiting for ${holdingBack(task, facts).map((t) => t.title).join(', ') || tr('another task')}.`}
          />
        )}

        <Facts>
          <Fact label={isHabit ? 'Habit' : terms.project.one} onPress={isHabit ? undefined : pickProject} testID="task-project">
            {project && <ProjectMark hex={hex} percent={35} size={15} />}
            {isHabit && <Ic name="repeat" size={16} color={C.accent} weight={2} />}
            <Value text={isHabit ? tr('Habit task') : project ? project.title : 'Choose one'} dim={project === null && !isHabit} />
          </Fact>
          {milestone && (
            <Fact label={terms.milestone.one} onPress={pickProject}>
              <Value text={milestone.title} />
            </Fact>
          )}
          <Fact label="Due" onPress={() => pickDate('dueDate', 'Due', task.due_date)} testID="task-due">
            <Value text={task.due_date ? dayWord(task.due_date, today) : 'No date'} dim={task.due_date === null} color={isLate(task, today) ? C.red : undefined} />
          </Fact>
          {task.start_date !== null && (
            <Fact label="Starts" onPress={() => pickDate('startDate', 'Start', task.start_date)} testID="task-startdate">
              <Value text={dayWord(task.start_date, today)} />
            </Fact>
          )}
          {isTask && (
            <Fact
              label="Takes"
              onPress={() => openSheet((p) => <DurationSheet {...p} title="How long it takes" minutes={task.estimate_minutes} max={200 * 60} none="Not sure" onPick={(m) => void attempt(() => commands.setEstimate(id, m))} />)}
              testID="task-takes"
            >
              <Value text={task.estimate_minutes === null ? 'Not sure' : hm(task.estimate_minutes)} dim={task.estimate_minutes === null} />
            </Fact>
          )}
          {(logged > 0 || running) && (
            <Fact label="So far" onPress={() => openTimeLog(id)} testID="task-logged">
              <Value text={spent(logged)} color={task.estimate_minutes !== null && logged > task.estimate_minutes ? C.red : undefined} />
            </Fact>
          )}
          {!done && (
            <Fact label="Planned" onPress={plan} testID="task-planned">
              <Value text={next ? `${dayWord(dateOf(next.startsAt, tz), dateOf(now, tz))}, ${next.allDay ? 'all day' : shortClock(next.startsAt, tz, format)}` : 'Give it an hour'} sub={pooled ? next.title : null} dim={!next} />
            </Fact>
          )}
          {place !== '' && (
            <Fact label="Place" onPress={() => openPlace(place, setPlace)} testID="task-place">
              <Value text={place} />
            </Fact>
          )}
        </Facts>

        {isTask && <Steps task={task} steps={steps} frozen={done} />}

        <View>
          <SectionHead title="Notes" />
          <Card>
            <NoteField text={task.description} placeholder={tr('What done looks like, links, anything to know.')} minHeight={52} onSave={(t) => void attempt(() => commands.setDescription(id, t))} testID="task-notes" />
          </Card>
        </View>

        {isTask && <Links task={task} facts={facts} done={done} />}
        <Why task={task} fill={taskFill(steps, progress?.ratio, logged)} />
        <Txt v="small" color={C.faint} center testID="task-ref">
          {[isTask ? taskRef(task) : null, `added ${dayText(dateOf(Date.parse(task.created_at), tz), today)}`].filter(Boolean).join('  ·  ')}
        </Txt>
      </SheetScroll>
    </>
  );
}

// ── the parts ────────────────────────────────────────────────────────────────

const openPlace = (value: string, onSave: (t: string) => void): void => {
  openSheet((p) => (
    <Sheet {...p} label="Place" testID="place-sheet">
      <PlaceBody value={value} onSave={onSave} />
    </Sheet>
  ));
};

function PlaceBody({ value, onSave }: { value: string; onSave: (t: string) => void }) {
  const { close } = useSheet();
  const [text, setText] = useState(value);
  const save = () => {
    onSave(text.trim());
    close();
  };
  return (
    <View style={s.place}>
      <Txt v="section">Place</Txt>
      <Input v="h2" value={text} onChangeText={setText} autoFocus placeholder="Desk, gym, a video link…" returnKeyType="done" onSubmitEditing={save} maxLength={200} testID="place-text" />
      <Btn title="Save" kind="primary" onPress={save} testID="place-save" />
    </View>
  );
}

function Steps({ task, steps, frozen }: { task: Node; steps: readonly TaskStep[]; frozen: boolean }) {
  const commands = useCmd();
  const [text, setText] = useState('');
  const box = useRef<TextInput>(null);
  const done = steps.filter((x) => x.done).length;
  const add = () => {
    const title = text.trim();
    if (title === '') return;
    setText('');
    void attempt(() => commands.addStep({ taskId: task.id, title, sortOrder: orderAfter(steps.at(-1)?.sort_order) }));
    // stay for the next one
    requestAnimationFrame(() => box.current?.focus());
  };
  if (frozen && steps.length === 0) return null;
  return (
    <View>
      <SectionHead title="Steps" count={steps.length > 0 ? `${done} of ${steps.length}` : undefined} />
      <Card style={s.list}>
        {steps.map((step) => (
          <StepRow key={step.id} step={step} frozen={frozen} />
        ))}
        {!frozen && (
          <View style={s.step}>
            <View style={s.stepHit}>
              <Ic name="plus" size={19} color={C.faint} weight={2} />
            </View>
            <Input ref={box} value={text} onChangeText={setText} placeholder="Add a step" style={s.stepInput} returnKeyType="next" submitBehavior="submit" onSubmitEditing={add} onBlur={add} maxLength={MAX_TITLE_LENGTH} testID="step-add" />
          </View>
        )}
      </Card>
    </View>
  );
}

function StepRow({ step, frozen }: { step: TaskStep; frozen: boolean }) {
  const commands = useCmd();
  const [draft, setDraft] = useState(step.title);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!editing) setDraft(step.title);
  }, [step.title, editing]);
  const save = () => {
    setEditing(false);
    const t = draft.trim();
    if (t === '') void attempt(() => commands.removeStep(step.id));
    else if (t !== step.title) void attempt(() => commands.renameStep(step.id, t));
  };
  return (
    <Animated.View style={s.step} layout={LinearTransition.duration(180)} exiting={FadeOut.duration(120)}>
      <Press
        style={s.stepHit}
        disabled={frozen}
        onPress={() => {
          haptic.tick();
          void attempt(() => commands.toggleStep(step.id, !step.done));
        }}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: step.done }}
        accessibilityLabel={step.title}
        testID={`step-${step.id}`}
      >
        <TickBox on={step.done} size={22} />
      </Press>
      <Input
        value={draft}
        onChangeText={(t) => setDraft(t.replace(/\n/g, ' '))}
        editable={!frozen}
        multiline
        scrollEnabled={false}
        submitBehavior="blurAndSubmit"
        returnKeyType="done"
        onFocus={() => setEditing(true)}
        onBlur={save}
        style={[s.stepInput, step.done && { color: C.faint, textDecorationLine: 'line-through' }]}
        testID={`step-text-${step.id}`}
      />
      {editing && <IconBtn name="x" label="Remove the step" size={18} color={C.faint} onPress={() => void attempt(() => commands.removeStep(step.id))} />}
    </Animated.View>
  );
}

/** What has to come first, and what is waiting for this. */
function Links({ task, facts, done }: { task: Node; facts: FactContext; done: boolean }) {
  const before = incomingEdges(facts.edgeIndex, task.id);
  const after = outgoingEdges(facts.edgeIndex, task.id);
  if (done && before.length + after.length === 0) return null;
  return (
    <>
      <LinkList title="Comes after" empty="Nothing. It can start now." edges={before} other={(e) => e.predecessor_id} task={task} side="before" />
      {after.length > 0 && <LinkList title="Then it's time for" empty="" edges={after} other={(e) => e.successor_id} task={task} side="after" />}
    </>
  );
}

function LinkList({ title, empty, edges, other, task, side }: { title: string; empty: string; edges: readonly Edge[]; other: (e: Edge) => string; task: Node; side: 'before' | 'after' }) {
  const commands = useCmd();
  const { tree } = useTaskFacts();
  const rows = edges.flatMap((e) => {
    const t = tree.byId.get(other(e));
    return t ? [{ e, t }] : [];
  });
  return (
    <View>
      <SectionHead
        title={title}
        right={<IconBtn name="plus" label={side === 'before' ? tr('Add a task this comes after') : tr('Add a task that comes next')} size={20} onPress={() => openDependencyPick(task, side)} testID={`link-add-${side}`} style={s.sectionBtn} />}
      />
      <Card style={s.list}>
        {rows.length === 0 && (
          <Txt v="body" color={C.faint} style={s.none}>
            {empty}
          </Txt>
        )}
        {rows.map(({ e, t }) => (
          <View key={e.id} style={s.link}>
            <Press style={s.linkBody} onPress={() => openTask(t.id)} accessibilityLabel={t.title} testID={`link-${t.id}`}>
              <Pent state={t.completed_at !== null ? 1 : 0} hex={taskHex(tree, t)} size={20} />
              <Txt v="body" style={s.grow} numberOfLines={2} color={t.completed_at !== null ? C.faint : C.ink}>
                {t.title}
              </Txt>
            </Press>
            <IconBtn name="x" label={`Unlink ${t.title}`} size={17} color={C.faint} onPress={() => void attempt(() => commands.deleteEdge(e.id))} />
          </View>
        ))}
      </Card>
    </View>
  );
}

/** The chain this hangs from, up to the vision. A task without one says so. */
function Why({ task, fill }: { task: Node; fill: number }) {
  const { tree } = useTaskFacts();
  const terms = useTerms();
  const above = ancestorsOf(tree, task.id).reverse();
  const vision = above.find((n) => n.node_type === 'vision');
  if (task.habit_id !== null) return null;
  if (!vision) {
    return (
      <View>
        <SectionHead title="Why this matters" />
        <Notice text={tr('This task is not part of a vision yet. Give it a project, and the time you spend on it will count towards something.')} tone="blue" icon="pentagon" testID="task-why-none" />
      </View>
    );
  }
  const hex = visionHex(visionColorOf(vision));
  return (
    <View testID="task-why">
      <SectionHead title="Why this matters" />
      <Card style={s.why}>
        {above.map((n) => {
          const page = n.node_type === 'vision' ? 'vision' : n.node_type === 'project' ? 'project' : null;
          const kind = n.node_type === 'vision' ? terms.vision.one : n.node_type === 'roadmap' ? terms.roadmap.one : n.node_type === 'project' ? terms.project.one : terms.milestone.one;
          const name = n.node_type === 'roadmap' ? roadmapDisplayTitle(n) : n.title;
          return (
            <Press key={n.id} style={s.whyRow} dim={page ? 0.55 : 1} onPress={page ? () => go(page, { id: n.id }) : undefined} accessibilityLabel={`${kind}: ${name}`} testID={`why-${n.node_type}`}>
              <View style={s.whyMark}>
                {n.node_type === 'vision' ? (
                  <VisionMark hex={hex} scale={1.1} />
                ) : n.node_type === 'project' ? (
                  <ProjectMark hex={projectVisionHex(tree, n.id) ?? hex} percent={40} size={17} />
                ) : (
                  <Ic name={n.node_type === 'roadmap' ? 'route' : 'flag'} size={17} color={hex} weight={2} />
                )}
              </View>
              <View style={s.grow}>
                <Txt v="tiny">{kind}</Txt>
                <Txt v="body" numberOfLines={2}>
                  {name}
                </Txt>
                {n.node_type === 'vision' && n.description !== '' && !isPersonalVision(n) && (
                  <Txt v="small" numberOfLines={3}>
                    {n.description}
                  </Txt>
                )}
              </View>
              {page && <Ic name="chevr" size={15} color={C.faint} weight={2.2} />}
            </Press>
          );
        })}
        <View style={s.whyRow}>
          <View style={s.whyMark}>
            <Pent state={task.completed_at !== null ? 1 : fill} hex={hex} size={18} />
          </View>
          <View style={s.grow}>
            <Txt v="tiny">This {lower(terms.task.one)}</Txt>
            <Txt v="body" numberOfLines={2}>
              {task.title}
            </Txt>
          </View>
        </View>
      </Card>
    </View>
  );
}

const s = StyleSheet.create({
  gone: { height: 160 },
  grow: { flex: 1 },
  shrink: { flexShrink: 1 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: GUTTER, paddingRight: 6, paddingBottom: 8 },
  big: { minHeight: 46, borderRadius: 23, paddingHorizontal: 18, flexDirection: 'row', alignItems: 'center', gap: 10 },
  stop: { width: 12, height: 12, borderRadius: 2.5, backgroundColor: '#fff' },
  place: { paddingHorizontal: GUTTER, paddingTop: 6, gap: 12 },
  list: { paddingVertical: 4 },
  step: { flexDirection: 'row', alignItems: 'center', minHeight: 46 },
  stepHit: { width: 38, height: 44, justifyContent: 'center' },
  stepInput: { flex: 1, paddingVertical: 8 },
  sectionBtn: { marginRight: -8, marginVertical: -4 },
  none: { paddingVertical: 11 },
  link: { flexDirection: 'row', alignItems: 'center', marginRight: -10 },
  linkBody: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48 },
  why: { paddingVertical: 6 },
  whyRow: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingVertical: 7 },
  whyMark: { width: 24, alignItems: 'center' },
  mono: { fontFamily: F.mono },
});
