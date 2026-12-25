/** Every session clocked on a task, newest first. Tap one to put its times right. */
import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';

import { useFactContext, useTaskTimeEntries, type TaskTimeEntry } from '@prisms/ui';
import { useClockFormatPref } from '@prisms/ui/model/clock-format';
import { hm } from '@prisms/ui/model/habit-board';
import { clockTimeOf, crossesMidnight, endAfterStart, logEditError, startFromClockTime } from '@prisms/ui/model/time-log-edit';
import { tr } from '@prisms/ui/model/terms';

import { useCmd } from '../lib/app';
import { C } from '../theme';
import { dateOf, spanText } from '../today/time';
import { useMinute } from '../lib/clock';
import { Btn, Press } from '../ui/controls';
import { haptic } from '../ui/haptics';
import { Card, Empty, FactRow } from '../ui/layout';
import { openSheet, Sheet, SheetHead, SheetScroll, showToast, useSheet, type SheetHandle } from '../ui/overlay';
import { askFirst, TimeSheet } from '../ui/pickers';
import { Txt } from '../ui/text';
import { attempt, dayWord, spent } from './parts';

export const openTimeLog = (taskId: string): void => {
  openSheet((p) => <TimeLogSheet {...p} taskId={taskId} />);
};

function TimeLogSheet({ taskId, ...p }: SheetHandle & { taskId: string }) {
  return (
    <Sheet {...p} label="Time on this" testID="time-log">
      <LogBody taskId={taskId} />
    </Sheet>
  );
}

const startOf = (e: TaskTimeEntry): number => Date.parse(e.started_at);
const endOf = (e: TaskTimeEntry): number | null => (e.ended_at === null ? null : Date.parse(e.ended_at));

/** What a session counts for: its share when timers overlapped, times its focus. A running one is as long as it has been. */
const countedOf = (e: TaskTimeEntry, now: number): number => (e.countedMinutes !== null ? Math.round(e.countedMinutes) : Math.max(0, Math.round((now - startOf(e)) / 60_000)));

function LogBody({ taskId }: { taskId: string }) {
  const entries = useTaskTimeEntries(taskId);
  const tz = useFactContext().timezone;
  const format = useClockFormatPref();
  const now = useMinute();
  const today = dateOf(now, tz);
  const total = entries.reduce((sum, e) => sum + countedOf(e, now), 0);
  return (
    <>
      <SheetHead title="Time on this" right={entries.length > 0 ? <Txt v="mono">{spent(total)}</Txt> : undefined} />
      <SheetScroll>
        {entries.length === 0 ? (
          <Empty title="Nothing logged yet" text="Start the clock and the time you spend shows up here." icon="clock" />
        ) : (
          <Card style={s.list}>
            {entries.map((e, i) => {
              const [start, end] = [startOf(e), endOf(e)];
              const notes = [e.edited && 'changed', e.split && 'shared', e.focus_factor !== null && e.focus_factor !== 1 && `focus ×${e.focus_factor}`].filter(Boolean).join(' · ');
              return (
                <Press
                  key={e.id}
                  style={[s.row, i < entries.length - 1 && s.line]}
                  onPress={() => openSheet((p) => <EntrySheet {...p} taskId={taskId} entryId={e.id} />)}
                  testID={`log-${e.id}`}
                  accessibilityLabel={`${dayWord(dateOf(start, tz), today)}, ${hm(countedOf(e, now))}`}
                >
                  <View style={s.grow}>
                    <Txt v="body">{dayWord(dateOf(start, tz), today)}</Txt>
                    <Txt v="small">
                      {end === null ? 'Running now' : spanText(start, end, tz, format)}
                      {notes !== '' ? ` · ${notes}` : ''}
                    </Txt>
                  </View>
                  <Txt v="mono" color={end === null ? C.accent : C.ink}>
                    {hm(countedOf(e, now))}
                  </Txt>
                </Press>
              );
            })}
          </Card>
        )}
      </SheetScroll>
    </>
  );
}

// ── one session ──────────────────────────────────────────────────────────────

function EntrySheet({ taskId, entryId, ...p }: SheetHandle & { taskId: string; entryId: string }) {
  return (
    <Sheet {...p} label="This session" testID="log-entry">
      <EntryBody taskId={taskId} entryId={entryId} />
    </Sheet>
  );
}

function EntryBody({ taskId, entryId }: { taskId: string; entryId: string }) {
  const { close } = useSheet();
  const commands = useCmd();
  const entry = useTaskTimeEntries(taskId).find((e) => e.id === entryId);
  const tz = useFactContext().timezone;
  const format = useClockFormatPref();
  const now = useMinute();
  const gone = entry === undefined;
  useEffect(() => {
    if (gone) close();
  }, [gone, close]);
  if (!entry) return <View style={s.gone} />;

  const start = startOf(entry);
  const end = endOf(entry);
  const save = (next: { start?: number; end?: number }) => {
    const problem = logEditError(next.start ?? start, next.end ?? end, Date.now());
    if (problem) {
      haptic.no();
      showToast({ text: problem, icon: 'alert', tone: 'bad' });
      return;
    }
    void attempt(() =>
      commands.adjustEntry(entry.id, {
        ...(next.start !== undefined ? { startedAt: new Date(next.start).toISOString() } : {}),
        ...(next.end !== undefined ? { endedAt: new Date(next.end).toISOString() } : {}),
      }),
    );
  };
  const show = (ms: number) => spanText(ms, ms, tz, format).split(' – ')[1]!;
  /** Whether an end at this time of day falls on the day after. As it is, it is where it was. */
  const nextDay = (t: string) => (end !== null && t === clockTimeOf(end, tz) ? crossesMidnight(start, end, tz) : t <= clockTimeOf(start, tz));
  const was = entry.original_started_at ?? entry.original_ended_at;

  return (
    <>
      <SheetHead title={dayWord(dateOf(start, tz), dateOf(now, tz))} />
      <SheetScroll>
        <Card style={s.list}>
          <FactRow
            label="Started"
            value={show(start)}
            testID="log-start"
            onPress={() =>
              openSheet((p) => (
                <TimeSheet
                  {...p}
                  title="Started"
                  value={clockTimeOf(start, tz)}
                  onPick={(t) => {
                    const next = startFromClockTime(start, t, tz);
                    if (next !== null && next !== start) save({ start: next });
                  }}
                />
              ))
            }
          />
          {end !== null ? (
            <FactRow
              label="Ended"
              value={`${show(end)}${crossesMidnight(start, end, tz) ? ', the next day' : ''}`}
              testID="log-end"
              onPress={() =>
                openSheet((p) => (
                  <TimeSheet
                    {...p}
                    title="Ended"
                    value={clockTimeOf(end, tz)}
                    hint={(t) => (nextDay(t) ? 'That is on the day after.' : null)}
                    onPick={(t) => {
                      const next = endAfterStart(start, t, tz);
                      if (next !== null && next !== end) save({ end: next });
                    }}
                  />
                ))
              }
            />
          ) : (
            <FactRow label="Ended" value="Still running" />
          )}
          <FactRow label="Counts for" value={hm(countedOf(entry, now))} last />
        </Card>
        {entry.split && <Txt v="small">{tr('Another task was running at the same time, so the time was shared between them.')}</Txt>}
        {entry.edited && was != null && (
          <Btn title="Put back the original times" icon="repeat" onPress={() => void attempt(() => commands.restoreEntry(entry.id))} testID="log-restore" />
        )}
        {end !== null && (
          <Btn
            title="Delete this session"
            icon="trash"
            kind="danger"
            onPress={() =>
              askFirst({
                title: 'Delete this session?',
                text: `${hm(countedOf(entry, now))} will no longer count. This can't be undone.`,
                yes: 'Delete',
                no: 'Keep it',
                danger: true,
                onYes: () => {
                  close();
                  void attempt(() => commands.deleteEntry(entry.id));
                },
              })
            }
            testID="log-delete"
          />
        )}
      </SheetScroll>
    </>
  );
}

const s = StyleSheet.create({
  grow: { flex: 1, gap: 2 },
  gone: { height: 120 },
  list: { paddingVertical: 2 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 58, paddingVertical: 9 },
  line: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: C.border2 },
});
