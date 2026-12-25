/**
 * The + from anywhere: say the task, and it is written down. What the words
 * already say (a day, a time, a length, a #project) shows up as chips; anything
 * else can wait.
 */
import { useMemo, useRef, useState } from 'react';
import { StyleSheet, View, type TextInput } from 'react-native';

import { ancestorsOf, localInstant, MAX_TITLE_LENGTH, type TreeIndex } from '@prisms/core';
import { DEFAULT_DRAG_MINUTES, useActivityInbox, type PromoteTarget } from '@prisms/ui';
import { formatClock, useClockFormatPref } from '@prisms/ui/model/clock-format';
import { hm } from '@prisms/ui/model/habit-board';
import { projectVisionHex } from '@prisms/ui/model/project-mark';
import { useCaptureTargets } from '@prisms/ui/model/recent-projects';
import { tr, useTerms } from '@prisms/ui/model/terms';

import { useCmd } from '../lib/app';
import { askToNotifyOnce } from '../lib/notify';
import { boolPref } from '../lib/prefs';
import { nav } from '../nav';
import { C, GUTTER, R } from '../theme';
import { useTimers } from '../timers/timers';
import { Btn, Chip, Press } from '../ui/controls';
import { haptic } from '../ui/haptics';
import { Ic } from '../ui/icon';
import { ProjectMark } from '../ui/marks';
import { openSheet, Sheet, showToast, useSheet, type SheetHandle } from '../ui/overlay';
import { DateSheet, DurationSheet, TimeSheet } from '../ui/pickers';
import { Input, Txt } from '../ui/text';
import { attempt, dayWord, lastOrder, orderAfter, useTaskFacts } from './parts';
import { openProjectPick } from './project-pick';
import { parseQuickAdd, type QuickPart } from './quick-add';
import { openTask } from './sheet';

interface CaptureSpec {
  text?: string;
  /** Set for you: the page you came from says where it belongs. */
  projectId?: string | null;
  due?: string | null;
}

/** Kept between captures: starting on what you write down is a habit, not a one-off. */
const startNow = boolPref('prisms.capture.clock-in', false);

export function openCapture(spec: CaptureSpec = {}): void {
  const route = nav.isReady() ? nav.getCurrentRoute() : undefined;
  const params = route?.params as { id?: string } | undefined;
  // on a project's page the task is for that project; on Today it is for today
  const projectId = spec.projectId ?? (route?.name === 'project' ? params?.id : undefined) ?? null;
  const forToday = spec.due === undefined && route?.name === 'Today';
  openSheet((p) => <CaptureSheet {...p} {...spec} projectId={projectId} forToday={forToday} />);
}

function CaptureSheet({ text, projectId, due, forToday, ...p }: SheetHandle & CaptureSpec & { forToday: boolean }) {
  return (
    <Sheet {...p} label={tr('Add a task')} testID="capture">
      <CaptureBody text={text} projectId={projectId ?? null} due={due ?? null} forToday={forToday} />
    </Sheet>
  );
}

/** The project a `#word` means: the first whose name starts with it, else holds it. */
export function findProject(targets: readonly PromoteTarget[], tree: TreeIndex, words: string): PromoteTarget | null {
  const q = words.toLowerCase();
  const name = (t: PromoteTarget) => t.title.toLowerCase();
  const projects = targets.filter((t) => t.type === 'project');
  return (
    projects.find((t) => name(t) === q) ??
    projects.find((t) => name(t).startsWith(q)) ??
    projects.find((t) => name(t).split(/\s+/).some((w) => w.startsWith(q))) ??
    projects.find((t) => name(t).includes(q)) ??
    // a vision's name points at its projects too
    projects.find((t) => ancestorsOf(tree, t.id).some((a) => a.node_type === 'vision' && a.title.toLowerCase().includes(q))) ??
    null
  );
}

function CaptureBody({ text: first = '', projectId: given, due: givenDue, forToday }: { text?: string; projectId: string | null; due: string | null; forToday: boolean }) {
  const { close } = useSheet();
  const terms = useTerms();
  const commands = useCmd();
  const { requestClockIn, activeBreak } = useTimers();
  const { facts, tree, today, now } = useTaskFacts();
  const targets = useCaptureTargets();
  const captures = useActivityInbox();
  const format = useClockFormatPref();
  const box = useRef<TextInput>(null);

  // a shared page or message: its first line is the task, the rest its notes
  const [line, notes] = useMemo(() => {
    const [head = '', ...rest] = first.trim().split(/\r?\n/);
    return head.length <= MAX_TITLE_LENGTH ? [head, rest.join('\n').trim()] : [`${head.slice(0, MAX_TITLE_LENGTH - 1)}…`, first.trim()];
  }, [first]);
  const [text, setText] = useState(line);
  const [ignore, setIgnore] = useState<ReadonlySet<QuickPart>>(new Set());
  const [projectId, setProjectId] = useState<string | null>(given);
  const [due, setDue] = useState<string | null>(givenDue ?? (forToday ? today : null));
  const [minutes, setMinutes] = useState<number | null>(null);
  const [time, setTime] = useState<string | null>(null);
  const start = startNow.use();
  const [added, setAdded] = useState<{ id: string; title: string } | null>(null);

  const read = useMemo(() => parseQuickAdd(text, today, ignore), [text, today, ignore]);
  const named = read.project === null ? null : findProject(targets, tree, read.project);
  const project = named ?? targets.find((t) => t.id === projectId) ?? null;
  const theDue = read.due ?? due;
  const theMinutes = read.minutes ?? minutes;
  const theTime = read.time ?? time;
  // a #word that is no project stays in the title
  const title = read.project !== null && named === null ? parseQuickAdd(text, today, new Set([...ignore, 'project'])).title : read.title;
  const tooLong = title.length > MAX_TITLE_LENGTH;
  const canStart = project !== null && activeBreak === null && theTime === null;
  const ready = title !== '' && !tooLong;

  /** Take a chip off: what was read from the words goes back into them, what was picked is unpicked. */
  const drop = (part: QuickPart, unset: () => void) => {
    haptic.tick();
    if (read[part] !== null) setIgnore((s) => new Set(s).add(part));
    else unset();
  };

  const add = async () => {
    if (!ready) return;
    let id = '';
    const day = theDue ?? (theTime ? today : null);
    const ok = await attempt(async () => {
      if (project) {
        id = await commands.createTask({
          parentId: project.id,
          title,
          sortOrder: lastOrder(tree, project.id),
          dueDate: day,
          ...(theMinutes ? { estimateMinutes: theMinutes } : {}),
          ...(notes !== '' ? { description: notes } : {}),
        });
      } else {
        id = await commands.createActivity({ title, sortOrder: orderAfter(captures.at(-1)?.sort_order), ...(day ? { dueDate: day } : {}) });
        if (theMinutes) await commands.setEstimate(id, theMinutes);
        if (notes !== '') await commands.setDescription(id, notes);
      }
      // a time of day is a promise: put it on the agenda
      if (theTime && day) {
        const [h, m] = theTime.split(':').map(Number) as [number, number];
        const at = localInstant(day, h, facts.timezone) + m * 60_000;
        await commands.createBlock({ taskId: id, startsAt: new Date(at).toISOString(), endsAt: new Date(at + (theMinutes ?? DEFAULT_DRAG_MINUTES) * 60_000).toISOString() });
        void askToNotifyOnce();
      }
    });
    if (!ok) return;
    haptic.done();
    if (canStart && start) {
      close();
      requestClockIn(id);
      return;
    }
    // stay for the next one: things to do rarely come alone
    setAdded({ id, title });
    setText('');
    setIgnore(new Set());
    setMinutes(null);
    setTime(null);
    if (first !== '') {
      close();
      showToast({ text: `Added: ${title}`, icon: 'check', tone: 'good', action: { label: 'Open', onPress: () => openTask(id) } });
    } else box.current?.focus();
  };

  return (
    <View style={s.body}>
      <View style={s.line}>
        <Input
          ref={box}
          v="h2"
          style={s.input}
          value={text}
          onChangeText={(t) => {
            // it wraps, so the whole line stays in sight; Return still means Add
            const one = t.replace(/\n/g, ' ');
            setText(one);
            if (one === '') setIgnore(new Set());
          }}
          placeholder={tr('What needs doing?')}
          autoFocus
          multiline
          scrollEnabled={false}
          returnKeyType="done"
          submitBehavior="submit"
          onSubmitEditing={() => void add()}
          testID="capture-text"
          accessibilityLabel={tr('What needs doing?')}
        />
        <Btn title="Add" kind="primary" small disabled={!ready} onPress={() => void add()} style={s.add} testID="capture-add" />
      </View>

      <View style={s.chips}>
        <Chip
          label={project?.title ?? terms.project.one}
          icon={project ? undefined : 'layers'}
          lead={project ? <ProjectMark hex={projectVisionHex(tree, project.id) ?? C.faint} percent={30} size={14} /> : undefined}
          on={project !== null}
          onPress={() =>
            openProjectPick({
              value: project?.id ?? null,
              none: tr('Unassigned. Decide later'),
              onPick: (id) => {
                if (read.project !== null) setIgnore((x) => new Set(x).add('project'));
                setProjectId(id);
              },
            })
          }
          onClear={project ? () => drop('project', () => setProjectId(null)) : undefined}
          testID="capture-project"
        />
        <Chip
          label={theDue ? dayWord(theDue, today) : 'Due'}
          icon="cal"
          on={theDue !== null}
          onPress={() =>
            openSheet((p) => (
              <DateSheet
                {...p}
                title="Due"
                value={theDue}
                today={today}
                none="No date"
                onPick={(d) => {
                  if (read.due !== null) setIgnore((x) => new Set(x).add('due'));
                  setDue(d);
                }}
              />
            ))
          }
          onClear={theDue ? () => drop('due', () => setDue(null)) : undefined}
          testID="capture-due"
        />
        <Chip
          label={theTime ? formatClock(theTime, format) : 'Time'}
          icon="bell"
          on={theTime !== null}
          onPress={() => openSheet((p) => <TimeSheet {...p} title="On the agenda at" value={theTime ?? nextHalfHour(now)} onPick={(t) => (read.time !== null && setIgnore((x) => new Set(x).add('time')), setTime(t))} />)}
          onClear={theTime ? () => drop('time', () => setTime(null)) : undefined}
          testID="capture-time"
        />
        <Chip
          label={theMinutes ? hm(theMinutes) : 'Takes'}
          icon="clock"
          on={theMinutes !== null}
          onPress={() => openSheet((p) => <DurationSheet {...p} title="How long it takes" minutes={theMinutes} none="Not sure" onPick={(m) => (read.minutes !== null && setIgnore((x) => new Set(x).add('minutes')), setMinutes(m))} />)}
          onClear={theMinutes ? () => drop('minutes', () => setMinutes(null)) : undefined}
          testID="capture-length"
        />
        {canStart && <Chip label="Start now" icon="play" on={start} onPress={() => (haptic.tick(), startNow.set(!start))} testID="capture-start" />}
      </View>

      {tooLong ? (
        <Txt v="small" color={C.red} testID="capture-too-long">
          {title.length - MAX_TITLE_LENGTH} letters too long for a title.
        </Txt>
      ) : added ? (
        <Press style={s.added} onPress={() => (close(), openTask(added.id))} testID="capture-added" accessibilityLabel={`Added ${added.title}. Open it`}>
          <Ic name="check" size={16} color={C.green} weight={2.6} />
          <Txt v="small" numberOfLines={1} style={s.grow}>
            Added: {added.title}
          </Txt>
          <Txt v="smallMedium" color={C.accent}>
            Open
          </Txt>
        </Press>
      ) : (
        <Txt v="small">{notes !== '' ? 'The rest goes into its notes.' : 'Try “Call the plumber tomorrow 2pm 30m #kitchen”.'}</Txt>
      )}
    </View>
  );
}

/** The next half hour, for a clock that has to start somewhere. */
function nextHalfHour(now: number): string {
  const d = new Date(now + 30 * 60_000);
  d.setMinutes(d.getMinutes() < 30 ? 0 : 30, 0, 0);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

const s = StyleSheet.create({
  body: { paddingHorizontal: GUTTER, paddingTop: 6, gap: 12 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  input: { flex: 1, paddingVertical: 8 },
  add: { minHeight: 42, paddingHorizontal: 18 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  added: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 36, borderRadius: R.sm },
  grow: { flex: 1 },
});
