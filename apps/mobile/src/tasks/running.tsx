/** What the timer pill opens: the break, the task being timed, or the list when several run. */
import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';

import { useNodeTree } from '@prisms/ui';
import { breakRemainingMs, formatCountdown } from '@prisms/ui/model/break';
import { tr } from '@prisms/ui/model/terms';

import { Elapsed } from '../dock';
import { useSecond } from '../lib/clock';
import { C, F, GUTTER } from '../theme';
import { useTimers } from '../timers/timers';
import { Btn, Press } from '../ui/controls';
import { Ic } from '../ui/icon';
import { Card } from '../ui/layout';
import { Pent } from '../ui/marks';
import { openSheet, Sheet, SheetHead, SheetScroll, useSheet, type SheetHandle } from '../ui/overlay';
import { Ticking, Txt } from '../ui/text';
import { homeOf, taskHex } from './parts';
import { PlayBtn } from './row';
import { openTask } from './sheet';

export const openRunning = (): void => {
  openSheet((p) => <RunningSheet {...p} />);
};

function RunningSheet(p: SheetHandle) {
  const { activeBreak, timers } = useTimers();
  return (
    <Sheet {...p} label={activeBreak ? 'Break' : 'Running now'} testID="running-sheet">
      {activeBreak ? <BreakBody /> : timers.length > 0 ? <TimersBody /> : <Over />}
    </Sheet>
  );
}

/** Everything stopped while this was open. */
function Over() {
  const { close } = useSheet();
  useEffect(close, [close]);
  return <View style={s.gone} />;
}

function BreakBody() {
  const { close } = useSheet();
  const { activeBreak, resumeFromBreak, endBreak } = useTimers();
  const now = useSecond();
  if (!activeBreak) return <View style={s.gone} />;
  const left = breakRemainingMs(activeBreak, now);
  return (
    <View style={s.break}>
      <Ic name="coffee" size={30} color={C.dim} weight={1.7} />
      <Ticking style={s.count} center color={left < 0 ? C.red : C.ink} testID="break-left">
        {formatCountdown(left)}
      </Ticking>
      <Txt v="body" color={C.dim} center>
        {left < 0 ? 'Your break is over.' : 'left of your break.'} {activeBreak.tasks.length > 0 ? `Next: ${activeBreak.tasks.map((t) => t.title).join(', ')}` : ''}
      </Txt>
      <View style={s.wide}>
        <Btn title="Back to it" icon="play" kind="primary" onPress={() => (close(), void resumeFromBreak())} testID="running-resume" />
        <Btn title="End the break" onPress={() => (close(), void endBreak())} testID="running-end-break" />
      </View>
    </View>
  );
}

function TimersBody() {
  const { close } = useSheet();
  const { timers, clockOut } = useTimers();
  const tree = useNodeTree();
  return (
    <>
      <SheetHead title={timers.length === 1 ? 'Running now' : `${timers.length} running, sharing the time`} />
      <SheetScroll>
        <Card style={s.list}>
          {timers.map((t, i) => (
            <View key={t.entry.id} style={[s.row, i < timers.length - 1 && s.line]}>
              <Press
                style={s.body}
                onPress={() => {
                  close();
                  openTask(t.entry.task_id);
                }}
                accessibilityLabel={t.task?.title ?? tr('Running task')}
                testID={`running-${t.entry.task_id}`}
              >
                <Pent state={0.4} hex={t.task ? taskHex(tree, t.task) : C.faint} size={22} />
                <View style={s.grow}>
                  <Txt v="bodyMedium" numberOfLines={2}>
                    {t.task?.title ?? tr('Running task')}
                  </Txt>
                  {t.task && (
                    <Txt v="small" numberOfLines={1}>
                      {homeOf(tree, t.task)}
                    </Txt>
                  )}
                </View>
                <Elapsed since={Date.parse(t.entry.started_at)} color={C.ink} />
              </Press>
              <PlayBtn running onPress={() => clockOut([t])} label={`Stop ${t.task?.title ?? 'the timer'}`} testID={`running-stop-${t.entry.task_id}`} />
            </View>
          ))}
        </Card>
        {timers.length > 1 && <Btn title="Stop all" kind="ink" onPress={() => clockOut(timers)} testID="running-stop-all" />}
      </SheetScroll>
    </>
  );
}

const s = StyleSheet.create({
  gone: { height: 120 },
  grow: { flex: 1, gap: 1 },
  break: { alignItems: 'center', paddingHorizontal: GUTTER, paddingTop: 14, gap: 6 },
  count: { fontFamily: F.monoSemi, fontSize: 52, lineHeight: 64 },
  wide: { alignSelf: 'stretch', gap: 10, marginTop: 14 },
  list: { paddingVertical: 2, paddingRight: 8 },
  row: { flexDirection: 'row', alignItems: 'center' },
  body: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 62 },
  line: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: C.border2 },
});
