/**
 * A note: a title, tags, the words, and under them what was recorded for the same
 * dates. A day's has what the day really held; a week's, a month's and a quarter's
 * what was finished in it. It saves as you go; an empty note is never kept.
 */
import { useMemo, useRef, useState, type ReactNode } from 'react';
import { Share, StyleSheet, View } from 'react-native';

import {
  composeDayMarkdown,
  composePeriodMarkdown,
  computePeriodLog,
  isDayLogEmpty,
  MAX_JOURNAL_TAG_LENGTH,
  MAX_JOURNAL_TAGS,
  normalizeJournalTag,
  normalizeJournalTags,
  type IsoDate,
  type JournalEntry,
  type NotePeriod,
} from '@prisms/core';
import { isJournalContentEmpty, newId, useDayLog, useDayLogsByDate, useFactContext, useJournalDay, useJournalMonths, usePeriodNote, usePeriodNotes } from '@prisms/ui';
import { periodCaption, periodGroupLabel, weekFirstDay } from '@prisms/ui/model/journal-periods';
import { useWeekFormatPref } from '@prisms/ui/model/week-format';

import { useCmd } from '../lib/app';
import { attempt, useTaskFacts } from '../tasks/parts';
import { C } from '../theme';
import { Btn, Chip, IconBtn } from '../ui/controls';
import { TitleField } from '../ui/facts';
import { haptic } from '../ui/haptics';
import { Card, Skeleton } from '../ui/layout';
import { NoteField } from '../ui/note';
import { openSheet, Sheet, SheetHead, SheetScroll, showToast, useSheet, type SheetHandle } from '../ui/overlay';
import { askFirst, openChoice } from '../ui/pickers';
import { Input } from '../ui/text';
import { DayLog, PeriodLog } from './day-log';
import { noteStart, type NoteScale } from './scale';

/** The note of a day, or of the week, month or quarter that day is in. */
export function NoteOf({ scale, date, autoFocus }: { scale: NoteScale; date: IsoDate; autoFocus?: boolean }) {
  const start = noteStart(scale, date, useWeekFormatPref());
  return scale === 'day' ? <DayNote key={start} date={start} autoFocus={autoFocus} /> : <PeriodNote key={`${scale}:${start}`} period={scale} start={start} />;
}

function DayNote({ date, autoFocus }: { date: IsoDate; autoFocus?: boolean }) {
  const commands = useCmd();
  const { today } = useTaskFacts();
  const { timezone } = useFactContext();
  const { entry, isLoading } = useJournalDay(date);
  const log = useDayLog(date);
  return (
    <Note
      id={date}
      near={date}
      entry={entry}
      isLoading={isLoading}
      active={!isDayLogEmpty(log)}
      ask={date === today ? 'How is today going?' : null}
      name={date}
      held="What the day held stays."
      autoFocus={autoFocus}
      write={(id, content) => commands.writeJournal({ existingId: id, entryDate: date, content })}
      setTitle={(id, title) => commands.setJournalTitle(id, title)}
      setTags={(id, tags) => commands.setJournalTags(id, tags)}
      setLocked={(id, locked) => commands.setJournalLocked(id, locked)}
      remove={(id) => commands.deleteJournal(id)}
      share={(text) => composeDayMarkdown(text, log, { timezone })}
    >
      <DayLog date={date} />
    </Note>
  );
}

function PeriodNote({ period, start }: { period: NotePeriod; start: IsoDate }) {
  const commands = useCmd();
  const { today } = useTaskFacts();
  const { timezone } = useFactContext();
  const { entry, isLoading } = usePeriodNote(period, start);
  const format = useWeekFormatPref();
  const logs = useDayLogsByDate();
  const log = useMemo(() => computePeriodLog(logs, period, start, weekFirstDay(format)), [logs, period, start, format]);
  return (
    <Note
      id={`${period}:${start}`}
      near={start}
      entry={entry}
      isLoading={isLoading}
      active={log !== null}
      ask={noteStart(period, today, format) === start ? `How is this ${period} going?` : null}
      name={periodCaption(period, start, format, today)}
      held="What was done stays."
      write={(id, content) => commands.writePeriodNote({ existingId: id, period, startsOn: start, content })}
      setTitle={(id, title) => commands.updatePeriodNote(id, { title })}
      setTags={(id, tags) => commands.updatePeriodNote(id, { tags })}
      setLocked={(id, locked) => commands.updatePeriodNote(id, { locked })}
      remove={(id) => commands.deletePeriodNote(id)}
      share={(text) => composePeriodMarkdown(text, log, (g) => periodGroupLabel(g, format), { timezone })}
    >
      <PeriodLog period={period} start={start} />
    </Note>
  );
}

interface NoteProps {
  /** Names the note in this app: a day's date, 'week:2026-12-28'. */
  id: string;
  /** A day of it: tags used around then are offered. */
  near: IsoDate;
  entry: Pick<JournalEntry, 'id' | 'content' | 'title' | 'tags' | 'locked'> | null;
  isLoading: boolean;
  /** Something is recorded for it, so it is a note with no words too. */
  active: boolean;
  /** What its title asks, when it is about now: it can be titled before anything is written. */
  ask: string | null;
  /** What it is called when shared without a title. */
  name: string;
  /** What is left when it is deleted. */
  held: string;
  autoFocus?: boolean;
  write: (id: string, content: string) => Promise<void>;
  setTitle: (id: string, title: string) => Promise<void>;
  setTags: (id: string, tags: string[]) => Promise<void>;
  setLocked: (id: string, locked: boolean) => Promise<void>;
  remove: (id: string) => Promise<void>;
  share: (text: string) => string;
  children: ReactNode;
}

function Note({ id: noteId, near, entry, isLoading, active, ask, name, held, autoFocus = false, children, ...store }: NoteProps) {
  /** The id a note's first words were stored under, until the row itself is back: one note, not one per keystroke. */
  const minted = useRef<string | null>(null);
  const text = entry?.content ?? '';
  const title = (entry?.title ?? '').trim();
  const tags = entry?.tags ?? [];
  const hasNote = entry !== null && !isJournalContentEmpty(text);
  const locked = hasNote && entry.locked;
  const titled = hasNote || active || title !== '' || ask !== null;

  const rowId = () => entry?.id ?? (minted.current ??= newId());
  const known = () => entry?.id ?? minted.current;
  const write = (content: string) => {
    if (locked) return;
    if (isJournalContentEmpty(content)) {
      const id = known();
      if (id === null) return;
      if (active || title !== '') {
        void attempt(() => store.write(id, ''));
      } else {
        minted.current = null;
        void attempt(() => store.remove(id));
      }
      return;
    }
    void attempt(() => store.write(rowId(), content));
  };
  const rename = (next: string) => {
    const id = known();
    void attempt(async () => {
      if (id === null) await store.write(rowId(), text);
      await store.setTitle(rowId(), next);
    });
  };
  const setTags = (next: string[]) => {
    void attempt(async () => {
      if (known() === null) await store.write(rowId(), text);
      await store.setTags(rowId(), next);
    });
  };
  const more = () =>
    openChoice({
      title: title || 'This note',
      options: [
        ...(hasNote ? [{ value: 'lock' as const, label: locked ? 'Unlock it to write' : 'Lock it', icon: 'lock' as const }] : []),
        ...(title !== '' && !locked ? [{ value: 'untitle' as const, label: 'Remove its title', icon: 'x' as const }] : []),
        { value: 'share' as const, label: 'Share as text', icon: 'ext' as const },
        ...(entry !== null ? [{ value: 'delete' as const, label: 'Delete the note', icon: 'trash' as const, danger: true }] : []),
      ],
      onPick: (what) => {
        if (what === 'lock' && entry) void attempt(() => store.setLocked(entry.id, !locked));
        else if (what === 'untitle' && entry) void attempt(() => store.setTitle(entry.id, ''));
        else if (what === 'share') void Share.share({ message: store.share(text), title: title || name }, { subject: title || name }).catch(() => undefined);
        else if (what === 'delete' && entry) {
          askFirst({
            title: 'Delete this note?',
            text: active ? `Its words, title and tags go. ${held}` : 'Its words, title and tags go.',
            yes: 'Delete',
            danger: true,
            onYes: () => {
              minted.current = null;
              void attempt(() => store.remove(entry.id)).then((ok) => ok && showToast({ text: 'Note deleted', icon: 'trash' }));
            },
          });
        }
      },
    });

  if (isLoading && entry === null) return <Skeleton rows={3} />;
  return (
    <View style={s.note} testID={`note-${noteId}`}>
      <View style={s.head}>
        <View style={s.grow}>
          {titled ? (
            <TitleField key={`${noteId}-title`} title={title} v="h1" label="The note's title" placeholder={ask ?? 'Give it a title'} editable={!locked} onSave={rename} testID="note-title" />
          ) : null}
        </View>
        {locked && <IconBtn name="lock" label="Unlock the note" size={19} onPress={() => entry && void attempt(() => store.setLocked(entry.id, false))} testID="note-unlock" style={s.headBtn} />}
        <IconBtn name="dots" label="More" onPress={more} testID="note-more" style={s.headBtn} />
      </View>
      {(titled || tags.length > 0) && (
        <View style={s.tags}>
          {tags.map((t) => (
            <Chip key={t} label={`#${t}`} onClear={locked ? undefined : () => setTags(tags.filter((x) => x !== t))} testID={`note-tag-${t}`} />
          ))}
          {!locked && tags.length < MAX_JOURNAL_TAGS && <Chip label="Tag" icon="tag" onPress={() => openSheet((p) => <TagSheet {...p} tags={tags} date={near} onChange={setTags} />)} testID="note-tag-add" />}
        </View>
      )}
      <Card style={s.paper}>
        <NoteField key={noteId} text={text} placeholder="Write anything. It saves as you go." editable={!locked} minHeight={150} autoFocus={autoFocus} onSave={write} testID="note-text" />
      </Card>
      {children}
    </View>
  );
}

const MONTHS_READ = 12;

/** Tags used lately, to pick from, or a new one. */
function TagSheet({ tags, date, onChange, ...p }: SheetHandle & { tags: readonly string[]; date: IsoDate; onChange: (t: string[]) => void }) {
  return (
    <Sheet {...p} label="Tags" testID="note-tags">
      <TagBody tags={tags} date={date} onChange={onChange} />
    </Sheet>
  );
}

/** `count` months back from this one, newest first. */
export function monthsBack(from: string, count: number): string[] {
  let [y, m] = from.split('-').map(Number) as [number, number];
  return Array.from({ length: count }, () => {
    const key = `${y}-${String(m).padStart(2, '0')}`;
    if (--m === 0) [y, m] = [y - 1, 12];
    return key;
  });
}

function TagBody({ tags, date, onChange }: { tags: readonly string[]; date: IsoDate; onChange: (t: string[]) => void }) {
  const { close } = useSheet();
  const [text, setText] = useState('');
  const { entries } = useJournalMonths(useMemo(() => monthsBack(date.slice(0, 7), MONTHS_READ), [date]));
  const { notes } = usePeriodNotes();
  const used = useMemo(() => {
    const n = new Map<string, number>();
    for (const e of [...entries, ...notes]) for (const t of e.tags) n.set(t, (n.get(t) ?? 0) + 1);
    return [...n].sort((a, b) => b[1] - a[1]).map(([t]) => t);
  }, [entries, notes]);
  const add = (raw: string) => {
    const more = raw.split(',').flatMap((x) => normalizeJournalTag(x) ?? []);
    if (more.length === 0) return;
    haptic.tick();
    onChange(normalizeJournalTags([...tags, ...more]));
    close();
  };
  const offered = used.filter((t) => !tags.includes(t)).slice(0, 24);
  return (
    <>
      <SheetHead title="Tag this note" />
      <SheetScroll>
        <Card style={s.field}>
          <Input value={text} onChangeText={setText} placeholder="A new tag" autoCapitalize="none" autoFocus={offered.length === 0} maxLength={MAX_JOURNAL_TAG_LENGTH} returnKeyType="done" onSubmitEditing={() => add(text)} testID="tag-text" />
        </Card>
        {offered.length > 0 && (
          <View style={s.tags}>
            {offered.map((t) => (
              <Chip key={t} label={`#${t}`} onPress={() => add(t)} testID={`tag-offer-${t}`} />
            ))}
          </View>
        )}
        <Btn title="Add" kind="primary" disabled={text.trim() === ''} onPress={() => add(text)} testID="tag-save" />
      </SheetScroll>
    </>
  );
}

const s = StyleSheet.create({
  grow: { flex: 1 },
  note: { gap: 12 },
  head: { flexDirection: 'row', alignItems: 'flex-start', gap: 2, marginRight: -10 },
  headBtn: { width: 40, height: 40, marginTop: -4 },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  paper: { paddingVertical: 14, backgroundColor: C.surface },
  field: { paddingVertical: 4 },
});
