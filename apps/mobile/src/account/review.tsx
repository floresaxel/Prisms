/**
 * Review: what waits for a look. Mostly sessions that were clocked out with
 * "Review later"; now and then something the server could not settle by itself.
 */
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { isoToEpochMillis } from '@prisms/core';
import { useLongSessions, useReviewInbox, useReviewInboxHydrated, useUserSettings, type LoggedSession, type LongSessionView, type ReviewItemView } from '@prisms/ui';
import { useClockFormatPref } from '@prisms/ui/model/clock-format';
import { hm } from '@prisms/ui/model/habit-board';
import { endError, endStepMinutes, stepEnd } from '@prisms/ui/model/long-session-edit';
import { usePendingSessionReviews } from '@prisms/ui/model/session-reviews';
import { plural } from '@prisms/ui/model/terms';

import { useCmd } from '../lib/app';
import { useMinute } from '../lib/clock';
import { reasonOf, refusedWhat } from '../lib/refused';
import { goBack } from '../nav';
import { attempt, dayWord, lasted, taskHex, useTaskFacts } from '../tasks/parts';
import { FocusCard } from '../timers/sheets';
import { clockOf, dateOf, shortClock } from '../today/time';
import { C, GUTTER } from '../theme';
import { Btn, HOLDS_OTHERS, IconBtn, Press, Stepper } from '../ui/controls';
import { haptic } from '../ui/haptics';
import { Ic } from '../ui/icon';
import { Card, Empty, SectionHead, Skeleton } from '../ui/layout';
import { Pent } from '../ui/marks';
import { openSheet, Sheet, SheetFoot, SheetHead, SheetScroll, showToast, useSheet, type SheetHandle } from '../ui/overlay';
import { PushedPage } from '../ui/page';
import { askFirst, DurationSheet } from '../ui/pickers';
import { Txt } from '../ui/text';

/** What a review saves when a session is simply right: every minute counts, and nothing gets finished by it. */
const asRecorded = (s: LoggedSession) => ({ entryId: s.entry.id, focusFactor: 1, completedSession: s.entry.completed_session === true && s.taskDone });

/** "Yesterday, 6:45pm". Inside a sentence the day is not capitalised by its caller. */
function useWhen(): (iso: string) => string {
  const { today } = useTaskFacts();
  const { timezone } = useUserSettings();
  const format = useClockFormatPref();
  return (iso) => {
    const ms = isoToEpochMillis(iso);
    return `${dayWord(dateOf(ms, timezone), today)}, ${shortClock(ms, timezone, format)}`;
  };
}

export function ReviewScreen() {
  const { focusFactorEnabled } = useUserSettings();
  const commands = useCmd();
  const items = useReviewInbox();
  const hydrated = useReviewInboxHydrated();
  const long = useLongSessions(items);
  const sessions = usePendingSessionReviews();
  const count = items.length + sessions.length;

  const clearAll = () =>
    askFirst({
      title: count === 1 ? 'Clear it?' : `Clear all ${count}?`,
      text: sessions.length > 0 ? 'Sessions are saved as they were recorded, with every minute counting. The rest is put away.' : 'They are put away.',
      yes: 'Clear',
      onYes: () =>
        void Promise.allSettled([...items.map((i) => commands.dismissReviewItem(i.id)), ...sessions.map((x) => commands.review(asRecorded(x)))]).then((all) => {
          const failed = all.filter((r) => r.status === 'rejected').length;
          if (failed > 0) showToast({ text: `${plural(failed, 'item')} could not be cleared. Try again.`, icon: 'alert', tone: 'bad' });
          else haptic.done();
        }),
    });

  return (
    <PushedPage title="Review" onBack={goBack} right={count > 1 ? <Btn title="Clear all" small kind="plain" onPress={clearAll} testID="review-clear" /> : undefined} testID="review-page">
      {count === 0 &&
        (hydrated ? (
          <Empty icon="check" title="Nothing to look at" text="Sessions you leave for later come here, and anything your computer could not settle by itself." testID="review-empty" />
        ) : (
          <Skeleton rows={4} />
        ))}
      {sessions.length > 0 && (
        <View>
          <SectionHead title={focusFactorEnabled ? 'How focused were these?' : 'Are these right?'} count={sessions.length} />
          {sessions.map((x) => (
            <SessionRow key={x.entry.id} session={x} />
          ))}
        </View>
      )}
      {items.length > 0 && (
        <View style={s.items}>
          <SectionHead title="From your computer" count={items.length} />
          {items.map((i) => {
            const session = long.get(i.id);
            return session ? <LongSession key={i.id} item={i} session={session} /> : <Item key={i.id} item={i} />;
          })}
        </View>
      )}
    </PushedPage>
  );
}

// ── a session left for later ─────────────────────────────────────────────────

function SessionRow({ session: x }: { session: LoggedSession }) {
  const commands = useCmd();
  const { tree } = useTaskFacts();
  const { focusFactorEnabled } = useUserSettings();
  const when = useWhen();
  const task = tree.byId.get(x.taskId);
  return (
    <Press
      style={s.row}
      dim={0.6}
      onPress={() => openSheet((p) => <SessionSheet {...p} session={x} />)}
      accessibilityLabel={`${x.taskTitle}, ${when(x.entry.started_at)}, ${hm(x.minutes)}`}
      accessibilityHint="Opens its review"
      {...HOLDS_OTHERS}
      testID={`session-${x.entry.id}`}
    >
      <View style={s.mark}>
        <Pent state={0} hex={task ? taskHex(tree, task) : C.faint} size={22} />
      </View>
      <View style={s.grow}>
        <Txt v="bodyMedium" numberOfLines={2}>
          {x.taskTitle}
        </Txt>
        <Txt v="small" numberOfLines={1}>
          {when(x.entry.started_at)} · {hm(x.minutes)}
          {x.split ? ', shared' : ''}
        </Txt>
      </View>
      <IconBtn
        name="check"
        label={focusFactorEnabled ? 'All of it was focused: save' : 'That is right: save'}
        filled
        color={C.ink}
        onPress={() =>
          void attempt(() => commands.review(asRecorded(x))).then((ok) => {
            if (!ok) return;
            haptic.done();
            showToast({ text: `Saved ${hm(x.minutes)} on ${x.taskTitle}`, icon: 'check', tone: 'good' });
          })
        }
        testID={`session-ok-${x.entry.id}`}
      />
    </Press>
  );
}

function SessionSheet({ session, ...p }: SheetHandle & { session: LoggedSession }) {
  return (
    <Sheet {...p} label="Session review" testID="session-sheet">
      <SessionBody session={session} />
    </Sheet>
  );
}

function SessionBody({ session: x }: { session: LoggedSession }) {
  const { close } = useSheet();
  const commands = useCmd();
  const when = useWhen();
  const { timezone, focusFactorEnabled } = useUserSettings();
  const format = useClockFormatPref();
  const [picked, setFocus] = useState(1);
  const focus = focusFactorEnabled ? picked : 1;
  const [busy, setBusy] = useState(false);

  // the end only ever trims: from the moment it started to the moment it was really clocked out
  const startMs = isoToEpochMillis(x.entry.started_at);
  const storedIso = x.entry.ended_at ?? new Date(startMs + x.minutes * 60_000).toISOString();
  const storedMs = isoToEpochMillis(storedIso);
  const recordedIso = x.entry.original_ended_at ?? storedIso;
  const maxMs = Math.max(storedMs, isoToEpochMillis(recordedIso));
  const [endMs, setEndMs] = useState<number>(storedMs);
  const step = endStepMinutes(maxMs - startMs);
  const move = (dir: 1 | -1) => stepEnd(endMs, startMs, maxMs, step, dir);
  // the recorded instants go back as they were written, not re-made from milliseconds
  const endIso = endMs === storedMs ? storedIso : endMs === startMs ? x.entry.started_at : endMs === maxMs ? recordedIso : new Date(endMs).toISOString();
  const minutes = endMs === storedMs ? x.minutes : (x.splitAtEnd?.(endIso).minutes ?? Math.round((endMs - startMs) / 60_000));

  const save = async () => {
    setBusy(true);
    const ok = await attempt(async () => {
      if (endMs !== storedMs) await commands.adjustEntryEnd(x.entry.id, endIso);
      await commands.review({ ...asRecorded(x), focusFactor: focus });
    });
    setBusy(false);
    if (!ok) return;
    haptic.done();
    close();
  };
  return (
    <>
      <SheetHead title="How did it go?" />
      <SheetScroll>
        <View>
          <Txt v="bodyMedium" numberOfLines={2}>
            {x.taskTitle}
          </Txt>
          <Txt v="small">{when(x.entry.started_at)}</Txt>
        </View>
        {focusFactorEnabled && <FocusCard value={focus} onChange={setFocus} />}
        <Card style={s.end}>
          <Txt v="body" color={C.dim} style={s.grow}>
            Stopped at
          </Txt>
          <Stepper text={clockOf(endMs, timezone, format)} onStep={(dir) => setEndMs(move(dir) ?? endMs)} canDown={move(-1) !== null} canUp={move(1) !== null} label="Stopped at" testID="session-end" />
        </Card>
      </SheetScroll>
      <SheetFoot>
        <Btn title={focusFactorEnabled ? `Save, ${hm(minutes * focus)} counted` : `Save ${hm(minutes)}`} kind="primary" busy={busy} onPress={() => void save()} testID="session-save" />
      </SheetFoot>
    </>
  );
}

// ── a timer that ran very long ───────────────────────────────────────────────

function LongSession({ item, session }: { item: ReviewItemView; session: LongSessionView }) {
  const commands = useCmd();
  const when = useWhen();
  const now = useMinute();
  const { detail, entry, taskTitle } = session;
  const startIso = entry?.started_at ?? detail.started_at;
  const startMs = isoToEpochMillis(startIso);
  const running = entry !== null && entry.ended_at === null;
  const endedIso = entry ? entry.ended_at : detail.ended_at;
  const lengthMs = Math.max(0, (endedIso ? isoToEpochMillis(endedIso) : now) - startMs);

  const correct = () =>
    openSheet((p) => (
      <DurationSheet
        {...p}
        title="How long did you really work?"
        minutes={Math.max(1, Math.round(lengthMs / 60_000))}
        onPick={(min) => {
          if (entry === null || min === null) return;
          const endMs = startMs + min * 60_000;
          const wrong = endError(endMs, startMs, Date.now());
          if (wrong !== null) return showToast({ text: wrong, icon: 'alert', tone: 'bad' });
          const endedAt = new Date(endMs).toISOString();
          void attempt(async () => {
            if (running) await commands.clockOut(entry.id, endedAt);
            else await commands.adjustEntryEnd(entry.id, endedAt);
            await commands.resolveReviewItem(item.id);
          }).then((ok) => ok && haptic.done());
        }}
      />
    ));
  return (
    <Card style={s.card} testID={`long-${item.id}`}>
      <View style={s.cardHead}>
        <Ic name="clock" size={20} color={C.amber} weight={2} />
        <View style={s.grow}>
          <Txt v="bodyMedium">{running ? `Still working on ${taskTitle}?` : `A long session on ${taskTitle}`}</Txt>
          <Txt v="small">
            Started {when(startIso)}, {running ? `${lasted(lengthMs)} so far` : `ran ${lasted(lengthMs)}${detail.kind === 'auto_clock_out' ? ' and was then stopped for you' : ''}`}
          </Txt>
        </View>
      </View>
      <View style={s.actions}>
        <Btn title={running ? 'Yes, still on it' : 'That is right'} small kind="ink" onPress={() => void attempt(() => commands.resolveReviewItem(item.id))} testID={`long-ok-${item.id}`} />
        {entry !== null && <Btn title="It was less" small onPress={correct} testID={`long-fix-${item.id}`} />}
      </View>
    </Card>
  );
}

// ── anything else ────────────────────────────────────────────────────────────

const SAYS: Record<string, string> = {
  hlc_conflict: 'Changed in two places at once',
  stale_suggestion: 'A suggestion went out of date',
  automation_backstop: 'Added by one of your rules',
  automation_drift: 'A rule needs a look',
  schema_version_block: 'This app needs an update',
  import_warning: 'About your import',
  sync_warning: 'About syncing',
  long_session: 'A long session',
};

function Item({ item }: { item: ReviewItemView }) {
  const commands = useCmd();
  const when = useWhen();
  const refused = item.itemType === 'command_rejection' || item.itemType === 'dependency_rejection';
  const says = refused ? refusedWhat(item.title) : (SAYS[item.itemType] ?? 'Something to look at');
  const title = refused ? says : item.title || says;
  const reason = reasonOf(item.detail);
  const bad = item.severity === 'error' || item.severity === 'warning';
  return (
    <Card style={s.card} testID={`item-${item.id}`}>
      <View style={s.cardHead}>
        <Ic name={bad ? 'alert' : 'info'} size={20} color={item.severity === 'error' ? C.red : bad ? C.amber : C.accent} weight={2} />
        <View style={s.grow}>
          <Txt v="bodyMedium">{title}</Txt>
          {(title !== says || reason !== null) && <Txt v="small">{[title === says ? null : says, reason].filter(Boolean).join(' · ')}</Txt>}
          {item.createdAt !== '' && (
            <Txt v="small" color={C.faint}>
              {when(item.createdAt)}
            </Txt>
          )}
        </View>
      </View>
      <View style={s.actions}>
        <Btn title="Got it" small onPress={() => void attempt(() => commands.resolveReviewItem(item.id))} testID={`item-ok-${item.id}`} />
      </View>
    </Card>
  );
}

const s = StyleSheet.create({
  grow: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 64, marginLeft: -(GUTTER - 10), gap: 3, paddingVertical: 8 },
  mark: { width: 46, alignItems: 'center' },
  end: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  items: { gap: 10 },
  card: { gap: 12 },
  cardHead: { flexDirection: 'row', gap: 12 },
  actions: { flexDirection: 'row', gap: 8, paddingLeft: 32 },
});
