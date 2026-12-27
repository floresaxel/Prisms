/**
 * The note of one day: a title, tags, the words, and under them what the day
 * really held. It saves as you go; an empty note is never kept.
 */
import { useMemo, useRef, useState } from 'react';
import { Share, StyleSheet, View } from 'react-native';

import { composeDayMarkdown, isDayLogEmpty, MAX_JOURNAL_TAG_LENGTH, MAX_JOURNAL_TAGS, normalizeJournalTag, normalizeJournalTags, type IsoDate } from '@prisms/core';
import { isJournalContentEmpty, newId, useDayLog, useFactContext, useJournalDay, useJournalMonths } from '@prisms/ui';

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
import { DayLog } from './day-log';

export function DayNote({ date, autoFocus = false }: { date: IsoDate; autoFocus?: boolean }) {
  const commands = useCmd();
  const { today } = useTaskFacts();
  const { timezone } = useFactContext();
  const { entry, isLoading } = useJournalDay(date);
  const log = useDayLog(date);
  /** The id a day's first words were stored under, until the row itself is back: one note, not one per keystroke. */
  const minted = useRef<string | null>(null);
  const text = entry?.content ?? '';
  const title = (entry?.title ?? '').trim();
  const tags = entry?.tags ?? [];
  const hasNote = entry !== null && !isJournalContentEmpty(text);
  const locked = hasNote && entry.locked;
  // a day something happened on is a note even without words
  const active = !isDayLogEmpty(log);
  const titled = hasNote || active || title !== '' || date === today;

  const rowId = () => entry?.id ?? (minted.current ??= newId());
  const known = () => entry?.id ?? minted.current;
  const write = (content: string) => {
    if (locked) return;
    if (isJournalContentEmpty(content)) {
      const id = known();
      if (id === null) return;
      if (active || title !== '') {
        void attempt(() => commands.writeJournal({ existingId: id, entryDate: date, content: '' }));
      } else {
        minted.current = null;
        void attempt(() => commands.deleteJournal(id));
      }
      return;
    }
    void attempt(() => commands.writeJournal({ existingId: rowId(), entryDate: date, content }));
  };
  const rename = (next: string) => {
    const id = known();
    void attempt(async () => {
      if (id === null) await commands.writeJournal({ existingId: rowId(), entryDate: date, content: text });
      await commands.setJournalTitle(rowId(), next);
    });
  };
  const setTags = (next: string[]) => {
    void attempt(async () => {
      if (known() === null) await commands.writeJournal({ existingId: rowId(), entryDate: date, content: text });
      await commands.setJournalTags(rowId(), next);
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
        if (what === 'lock' && entry) void attempt(() => commands.setJournalLocked(entry.id, !locked));
        else if (what === 'untitle' && entry) void attempt(() => commands.setJournalTitle(entry.id, ''));
        else if (what === 'share') void Share.share({ message: composeDayMarkdown(text, log, { timezone }), title: title || date }, { subject: title || date }).catch(() => undefined);
        else if (what === 'delete' && entry) {
          askFirst({
            title: 'Delete this note?',
            text: active ? 'Its words, title and tags go. What the day held stays.' : 'Its words, title and tags go.',
            yes: 'Delete',
            danger: true,
            onYes: () => {
              minted.current = null;
              void attempt(() => commands.deleteJournal(entry.id)).then((ok) => ok && showToast({ text: 'Note deleted', icon: 'trash' }));
            },
          });
        }
      },
    });

  if (isLoading && entry === null) return <Skeleton rows={3} />;
  return (
    <View style={s.note} testID={`note-${date}`}>
      <View style={s.head}>
        <View style={s.grow}>
          {titled ? (
            <TitleField key={`${date}-title`} title={title} v="h1" label="The note's title" placeholder={date === today ? 'How is today going?' : 'Give it a title'} editable={!locked} onSave={rename} testID="note-title" />
          ) : null}
        </View>
        {locked && <IconBtn name="lock" label="Unlock the note" size={19} onPress={() => entry && void attempt(() => commands.setJournalLocked(entry.id, false))} testID="note-unlock" style={s.headBtn} />}
        <IconBtn name="dots" label="More" onPress={more} testID="note-more" style={s.headBtn} />
      </View>
      {(titled || tags.length > 0) && (
        <View style={s.tags}>
          {tags.map((t) => (
            <Chip key={t} label={`#${t}`} onClear={locked ? undefined : () => setTags(tags.filter((x) => x !== t))} testID={`note-tag-${t}`} />
          ))}
          {!locked && tags.length < MAX_JOURNAL_TAGS && <Chip label="Tag" icon="tag" onPress={() => openSheet((p) => <TagSheet {...p} tags={tags} date={date} onChange={setTags} />)} testID="note-tag-add" />}
        </View>
      )}
      <Card style={s.paper}>
        <NoteField key={date} text={text} placeholder="Write anything. It saves as you go." editable={!locked} minHeight={150} autoFocus={autoFocus} onSave={write} testID="note-text" />
      </Card>
      <DayLog date={date} />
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
  const used = useMemo(() => {
    const n = new Map<string, number>();
    for (const e of entries) for (const t of e.tags) n.set(t, (n.get(t) ?? 0) + 1);
    return [...n].sort((a, b) => b[1] - a[1]).map(([t]) => t);
  }, [entries]);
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
