/** The three questions timers ask: split or switch, how focused it was, and back from a break. */
import { useEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { MAX_OPEN_TIMERS } from '@prisms/core';
import { useNodeTree, useUserSettings } from '@prisms/ui';
import { BREAK_DEFAULT_MINUTES, BREAK_MAX_MINUTES, BREAK_MIN_MINUTES, BREAK_STEP_MINUTES, breakPhase, breakRemainingMs, formatCountdown, type ActiveBreak } from '@prisms/ui/model/break';
import { FOCUS_MAX, FOCUS_POPUP_MIN, FOCUS_STEP } from '@prisms/ui/model/focus-factor';
import { formatElapsed } from '@prisms/ui/model/format';
import { tr } from '@prisms/ui/model/terms';

import { useSecond } from '../lib/clock';
import { lasted } from '../tasks/parts';
import { C, F, GUTTER } from '../theme';
import { Btn, Chip, Press, Slider } from '../ui/controls';
import { haptic } from '../ui/haptics';
import { Ic } from '../ui/icon';
import { Card, Unfold } from '../ui/layout';
import { Sheet, SheetHead, SheetScroll, useSheet, type SheetHandle } from '../ui/overlay';
import { Ticking, Txt } from '../ui/text';
import { useReviews, useTimers } from './timers';

/** A tick box drawn like a step's. */
export function TickBox({ on, size = 24 }: { on: boolean; size?: number }) {
  return (
    <View style={[s.tick, { width: size, height: size, borderRadius: size * 0.3 }, on && s.tickOn]}>{on && <Ic name="check" size={size * 0.66} color="#fff" weight={2.6} />}</View>
  );
}

// ── clock in while something runs ────────────────────────────────────────────

export function ClockInSheet({ taskId, onPick, ...p }: SheetHandle & { taskId: string; onPick: (keep: ReadonlySet<string>) => Promise<void> }) {
  return (
    <Sheet {...p} label="Clock in" testID="clockin-dialog">
      <ClockInBody taskId={taskId} onPick={onPick} />
    </Sheet>
  );
}

function ClockInBody({ taskId, onPick }: { taskId: string; onPick: (keep: ReadonlySet<string>) => Promise<void> }) {
  const { close } = useSheet();
  const { timers } = useTimers();
  const title = useNodeTree().byId.get(taskId)?.title ?? tr('this task');
  const now = useSecond();
  const [keep, setKeep] = useState<ReadonlySet<string>>(() => new Set(timers.map((t) => t.entry.id)));
  const kept = timers.filter((t) => keep.has(t.entry.id)).length;
  const atLimit = kept >= MAX_OPEN_TIMERS;
  const go = (k: ReadonlySet<string>) => {
    close();
    void onPick(k);
  };
  return (
    <>
      <SheetHead title={`Start “${title}”?`} />
      <SheetScroll>
        <Txt v="body" color={C.dim}>
          {timers.length === 1 ? 'A timer is already running.' : `${timers.length} timers are already running.`} Ticked ones keep going and share the time equally with this one.
        </Txt>
        <Card style={s.list}>
          {timers.map((t, i) => (
            <Press
              key={t.entry.id}
              style={[s.row, i < timers.length - 1 && s.line]}
              testID={`clockin-keep-${t.entry.task_id}`}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: keep.has(t.entry.id) }}
              accessibilityLabel={t.task?.title ?? tr('Running task')}
              onPress={() => {
                haptic.tick();
                setKeep((old) => {
                  const next = new Set(old);
                  if (!next.delete(t.entry.id)) next.add(t.entry.id);
                  return next;
                });
              }}
            >
              <TickBox on={keep.has(t.entry.id)} />
              <Txt v="body" style={s.grow} numberOfLines={2}>
                {t.task?.title ?? tr('Running task')}
              </Txt>
              <Ticking v="mono">{formatElapsed(Math.max(0, now - Date.parse(t.entry.started_at)))}</Ticking>
            </Press>
          ))}
        </Card>
        {atLimit && <Txt v="small">{MAX_OPEN_TIMERS} timers are the most that can run at once. Untick at least one.</Txt>}
        <View style={s.actions}>
          <Btn title="Stop & switch" kind="primary" wide onPress={() => go(new Set())} testID="clockin-switch" />
          <Btn title={`Split ${kept + 1} ways`} wide disabled={atLimit || kept === 0} onPress={() => go(keep)} testID="clockin-split" />
        </View>
      </SheetScroll>
    </>
  );
}

// ── the focus review ─────────────────────────────────────────────────────────

const FOCUS_WORDS: readonly [number, string][] = [
  [0.95, 'All of it'],
  [0.75, 'Most of it'],
  [0.55, 'About half'],
  [0, 'A little'],
];

export function FocusCard({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const word = FOCUS_WORDS.find(([at]) => value >= at)![1];
  return (
    <Card style={s.focusCard}>
      <View style={s.what}>
        <Txt v="body" style={s.grow} color={C.dim}>
          How focused?
        </Txt>
        <Txt v="bodySemi" testID="review-focus-label">
          {word} · ×{value.toFixed(1)}
        </Txt>
      </View>
      <Slider min={FOCUS_POPUP_MIN} max={FOCUS_MAX} step={FOCUS_STEP} value={value} onChange={onChange} label="Focus" testID="review-focus" />
    </Card>
  );
}

export function ReviewSheet(p: SheetHandle) {
  const { reviews, finish } = useReviews();
  const head = reviews[0];
  return (
    <Sheet
      {...p}
      label="Session review"
      testID="review-sheet"
      // putting it away backs out while the timer can still be kept; otherwise it is a Later
      onDismiss={() => {
        if (head) void finish(head.endedAt !== null ? 'cancel' : 'later', 1, false);
      }}
    >
      {head ? <ReviewBody key={head.entryId} /> : <CloseNow />}
    </Sheet>
  );
}

/** The last review is answered: the sheet goes. */
function CloseNow() {
  const { close } = useSheet();
  useEffect(close, [close]);
  return <View style={s.gone} />;
}

function ReviewBody() {
  const { reviews, finish, startBreak, breakTasks } = useReviews();
  const head = reviews[0]!;
  const { focusFactorEnabled } = useUserSettings();
  const [picked, setFocus] = useState(1);
  const focus = focusFactorEnabled ? picked : 1;
  const [completed, setCompleted] = useState(false);
  const [breaking, setBreaking] = useState(false);
  const [minutes, setMinutes] = useState(BREAK_DEFAULT_MINUTES);
  const [busy, setBusy] = useState(false);
  const now = useSecond();
  const length = (head.endedAt ? Date.parse(head.endedAt) : now) - head.startedAt;
  const act = (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    void work().finally(() => setBusy(false));
  };
  return (
    <>
      <SheetHead title={reviews.length > 1 ? `How did it go? 1 of ${reviews.length}` : 'How did it go?'} />
      <SheetScroll>
        <View style={s.what}>
          <Txt v="bodyMedium" style={s.grow} numberOfLines={2} testID="review-title">
            {head.taskTitle}
          </Txt>
          <Txt v="mono" testID="review-length">
            {lasted(length)}
          </Txt>
        </View>

        {focusFactorEnabled && <FocusCard value={focus} onChange={setFocus} />}

        <View style={s.chips}>
          <Chip label={tr('Finished this task')} icon="check" on={completed} tint={{ bg: C.greenBg, fg: '#15803d' }} onPress={() => (haptic.tick(), setCompleted((c) => !c))} testID="review-completed" />
          <Chip label="Take a break" icon="coffee" on={breaking} onPress={() => (haptic.tick(), setBreaking((b) => !b))} testID="review-break" />
        </View>

        <Unfold open={breaking}>
          <Card style={s.focusCard}>
            <View style={s.what}>
              <Txt v="body" style={s.grow} color={C.dim}>
                Break for
              </Txt>
              <Txt v="bodySemi" testID="break-minutes-label">
                {minutes} min
              </Txt>
            </View>
            <Slider min={BREAK_MIN_MINUTES} max={BREAK_MAX_MINUTES} step={BREAK_STEP_MINUTES} value={minutes} onChange={setMinutes} label="Break length" testID="break-minutes" />
            <Txt v="small">
              Stops {breakTasks.map((t) => `“${t.title}”`).join(', ')} and saves {breakTasks.length === 1 ? 'the session' : 'those sessions'} as reviewed. You'll be asked to pick {breakTasks.length === 1 ? 'it' : 'them'} back up.
            </Txt>
          </Card>
        </Unfold>

        {breaking ? (
          <Btn title={`Start ${minutes}-min break`} icon="coffee" kind="primary" busy={busy} onPress={() => act(() => startBreak(minutes, focus, completed))} testID="break-start" />
        ) : (
          <>
            <Btn title="Save" kind="primary" busy={busy} onPress={() => act(() => finish('save', focus, completed))} testID="review-save" />
            <View style={s.actions}>
              {head.endedAt !== null && <Btn title="Keep going" wide disabled={busy} onPress={() => act(() => finish('cancel', focus, false))} testID="review-cancel" />}
              <Btn title="Review later" wide disabled={busy} onPress={() => act(() => finish('later', focus, false))} testID="review-later" />
            </View>
          </>
        )}
      </SheetScroll>
    </>
  );
}

// ── the end of a break ───────────────────────────────────────────────────────

export function BreakPromptSheet({ brk, ...p }: SheetHandle & { brk: ActiveBreak }) {
  return (
    <Sheet {...p} label="Your break is almost over" testID="break-prompt">
      <BreakPromptBody brk={brk} />
    </Sheet>
  );
}

function BreakPromptBody({ brk }: { brk: ActiveBreak }) {
  const { close } = useSheet();
  const { activeBreak, resumeFromBreak, endBreak } = useTimers();
  const now = useSecond();
  const left = breakRemainingMs(brk, now);
  const over = left <= -1000;
  // answered elsewhere, or ran out: nothing left to ask
  const gone = activeBreak?.id !== brk.id || breakPhase(brk, now) === 'expired';
  useEffect(() => {
    if (gone) close();
  }, [gone, close]);
  return (
    <View style={s.pad}>
      <Txt v="h1" center>
        {over ? 'Your break is over' : 'Your break is almost over'}
      </Txt>
      <Ticking style={s.count} color={over ? C.red : C.ink} center testID="break-prompt-countdown">
        {formatCountdown(left)}
      </Ticking>
      <Card style={s.list}>
        {brk.tasks.map((t, i) => (
          <View key={t.taskId} style={[s.row, i < brk.tasks.length - 1 && s.line]}>
            <Ic name="play" size={16} color={C.accent} />
            <Txt v="body" style={s.grow} numberOfLines={2}>
              {t.title}
            </Txt>
          </View>
        ))}
      </Card>
      <Btn title="Clock back in" kind="primary" onPress={() => (close(), void resumeFromBreak())} testID="break-prompt-resume" />
      <Btn title="Stay clocked out" onPress={() => (close(), void endBreak())} testID="break-prompt-end" />
    </View>
  );
}

/** What is running, one line, for the pill and the notification. */
export function useTimerLine(): { title: string; more: number; startedAt: number } | null {
  const { timers } = useTimers();
  return useMemo(() => {
    // earliest first: the one started last is what you are doing now
    const first = timers[timers.length - 1];
    if (!first) return null;
    return { title: first.task?.title ?? tr('Running task'), more: timers.length - 1, startedAt: Date.parse(first.entry.started_at) };
  }, [timers]);
}

const s = StyleSheet.create({
  grow: { flex: 1 },
  gone: { height: 120 },
  pad: { paddingHorizontal: GUTTER, paddingTop: 10, gap: 14 },
  list: { paddingVertical: 2 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 13, minHeight: 54, paddingVertical: 9 },
  line: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: C.border2 },
  actions: { flexDirection: 'row', gap: 10 },
  tick: { borderWidth: 1.8, borderColor: C.focus, backgroundColor: C.surface, alignItems: 'center', justifyContent: 'center' },
  tickOn: { backgroundColor: C.ink, borderColor: C.ink },
  what: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  focusCard: { gap: 6 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  count: { fontFamily: F.monoSemi, fontSize: 44, lineHeight: 54 },
});
