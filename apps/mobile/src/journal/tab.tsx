/** The journal: today's note first, and every earlier day behind it. */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { dayLogRefs, filterDayLog, type DayLogEntries, type DayLogRef, type IsoDate, type JournalEntry } from '@prisms/core';
import { isJournalContentEmpty, useDayLogsByDate, useJournalMonths } from '@prisms/ui';
import { MONTHS, weekdayLongOf, weekdayOf } from '@prisms/ui/model/agenda-days';
import { dayText } from '@prisms/ui/model/day-text';
import { hm } from '@prisms/ui/model/habit-board';
import { isJournalFilterActive, toDayLogFilter, useJournalFilter } from '@prisms/ui/model/journal-filter';
import { useTerms } from '@prisms/ui/model/terms';

import { go, type TabProps } from '../nav';
import { useTaskFacts } from '../tasks/parts';
import { C, F } from '../theme';
import { Btn, Chip, IconBtn, Press } from '../ui/controls';
import { haptic } from '../ui/haptics';
import { Empty, SectionHead } from '../ui/layout';
import { plainText } from '../ui/markdown';
import { openSheet } from '../ui/overlay';
import { PagedScreen, PageList, PageScroll } from '../ui/page';
import { DateSheet, openChoice } from '../ui/pickers';
import { ChipStrip } from '../ui/strip';
import { Txt } from '../ui/text';
import { DayNote, monthsBack } from './note';

const PAGES = ['today', 'days'] as const;

export function JournalTab({ route, navigation }: TabProps<'Journal'>) {
  const { today } = useTaskFacts();
  const [page, setPage] = useState<string>('today');
  /** Bumped by a link that means "write": the note opens with the keyboard up. */
  const [write, setWrite] = useState(0);
  const asked = route.params?.page;
  useEffect(() => {
    if (asked === undefined) return;
    setPage((PAGES as readonly string[]).includes(asked) ? asked : 'today');
    if (asked === 'write') setWrite((n) => n + 1);
    navigation.setParams({ page: undefined });
  }, [asked, navigation]);
  return (
    <PagedScreen
      title="Journal"
      right={
        <IconBtn
          name="cal"
          label="Go to a day"
          color={C.ink}
          onPress={() => openSheet((p) => <DateSheet {...p} title="Which day?" value={null} today={today} onPick={(d) => d && go('day', { date: d })} />)}
          testID="journal-pick"
        />
      }
      page={page}
      onPage={setPage}
      pages={[
        {
          key: 'today',
          label: 'Today',
          render: () => (
            <PageScroll testID="journal-today">
              <DayNote key={`${today}-${write}`} date={today} autoFocus={write > 0} />
            </PageScroll>
          ),
        },
        { key: 'days', label: 'Days', render: () => <Days today={today} /> },
      ]}
      testID="journal"
    />
  );
}

const MONTHS_SHOWN = 12;

interface Day {
  date: IsoDate;
  entry: JournalEntry | null;
}

/** A row counts as a note on its own when it has text or a title. */
const isNote = (e: JournalEntry) => !isJournalContentEmpty(e.content) || e.title.trim() !== '';

function Days({ today }: { today: IsoDate }) {
  const terms = useTerms();
  const month = today.slice(0, 7);
  const months = useMemo(() => monthsBack(month, MONTHS_SHOWN), [month]);
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set([month]));
  const { filter, patch, clear } = useJournalFilter();
  const narrowed = isJournalFilterActive(filter);
  // a month is only fetched once it is looked at; a filter looks at all of them
  const held = useMemo(() => (narrowed ? months : months.filter((m) => open.has(m))), [narrowed, months, open]);
  const { entries } = useJournalMonths(held);
  const logs = useDayLogsByDate();

  const refs = useMemo(() => {
    const [projects, visions] = [new Map<string, DayLogRef>(), new Map<string, DayLogRef>()];
    for (const log of logs.values()) {
      const r = dayLogRefs(log);
      for (const p of r.projects) projects.set(p.id, p);
      for (const v of r.visions) visions.set(v.id, v);
    }
    const byTitle = (a: DayLogRef, b: DayLogRef) => a.title.localeCompare(b.title);
    return { projects: [...projects.values()].sort(byTitle), visions: [...visions.values()].sort(byTitle) };
  }, [logs]);

  const { project_id, vision_id } = toDayLogFilter(filter);
  const byMonth = useMemo(() => {
    const inHeld = new Set(held);
    const rows = new Map(entries.map((e) => [e.entry_date, e] as const));
    const days = new Map<string, Day>();
    for (const e of entries) if (isNote(e)) days.set(e.entry_date, { date: e.entry_date, entry: e });
    // a day something happened on is there too, with or without words
    // (days still to come have a plan, not a story: they show once something is written on them)
    for (const date of logs.keys()) if (date <= today && !days.has(date) && inHeld.has(date.slice(0, 7))) days.set(date, { date, entry: rows.get(date) ?? null });
    const out = new Map<string, Day[]>();
    for (const d of [...days.values()].sort((a, b) => (a.date < b.date ? 1 : -1))) {
      if (filter.tag !== null && !(d.entry?.tags ?? []).includes(filter.tag)) continue;
      if ((project_id !== null || vision_id !== null) && filterDayLog(logs.get(d.date) ?? null, { project_id, vision_id }) === null) continue;
      const key = d.date.slice(0, 7);
      out.set(key, [...(out.get(key) ?? []), d]);
    }
    return out;
  }, [entries, logs, held, filter.tag, project_id, vision_id, today]);
  const tags = useMemo(() => {
    const all = new Set(entries.flatMap((e) => e.tags));
    if (filter.tag) all.add(filter.tag);
    return [...all].sort();
  }, [entries, filter.tag]);

  const pickRef = (title: string, list: readonly DayLogRef[], value: string | undefined, set: (r: DayLogRef | null) => void) =>
    openChoice<string>({
      title,
      value: value ?? '',
      options: [{ value: '', label: 'All of them' }, ...list.map((r) => ({ value: r.id, label: r.title || 'Untitled' }))],
      onPick: (id) => set(list.find((r) => r.id === id) ?? null),
    });

  const rows: ReactNode[] = [];
  rows.push(
    <ChipStrip key="filter">
      {narrowed && <Chip label="Show all" icon="x" onPress={() => (haptic.tick(), clear())} testID="journal-clear" />}
      {refs.visions.length > 0 && <Chip label={filter.vision?.title ?? terms.vision.many} on={filter.vision !== null} more onPress={() => pickRef(terms.vision.many, refs.visions, filter.vision?.id, (vision) => patch({ vision }))} testID="journal-vision" />}
      {refs.projects.length > 0 && <Chip label={filter.project?.title ?? terms.project.many} on={filter.project !== null} more onPress={() => pickRef(terms.project.many, refs.projects, filter.project?.id, (project) => patch({ project }))} testID="journal-project" />}
      {tags.map((t) => (
        <Chip key={t} label={`#${t}`} on={filter.tag === t} onPress={() => (haptic.tick(), patch({ tag: filter.tag === t ? null : t }))} testID={`journal-tag-${t}`} />
      ))}
    </ChipStrip>,
  );
  const found = [...byMonth.values()].reduce((n, d) => n + d.length, 0);
  if (narrowed && found === 0) rows.push(<Empty key="none" text="No day matches that." action={<Btn title="Show all days" small onPress={clear} />} />);
  for (const m of months) {
    const days = byMonth.get(m) ?? [];
    if (narrowed && days.length === 0) continue;
    const isOpen = narrowed || open.has(m);
    const name = `${MONTHS[Number(m.slice(5)) - 1]}${m.slice(0, 4) === today.slice(0, 4) ? '' : ` ${m.slice(0, 4)}`}`;
    rows.push(
      <SectionHead
        key={`h-${m}`}
        style={s.head}
        title={name}
        count={isOpen ? days.length : undefined}
        open={isOpen}
        onPress={() => {
          haptic.tick();
          setOpen((prev) => {
            const next = new Set(prev);
            if (!next.delete(m)) next.add(m);
            return next;
          });
        }}
        testID={`month-${m}`}
      />,
    );
    if (!isOpen) continue;
    if (days.length === 0) {
      rows.push(
        <Txt key={`none-${m}`} v="body" color={C.faint} style={s.quiet}>
          No notes this month.
        </Txt>,
      );
    }
    rows.push(...days.map((d) => <DayRow key={d.date} day={d} held={heldText(logs.get(d.date))} today={d.date === today} />));
  }
  return <PageList testID="journal-days">{rows}</PageList>;
}

/** "2h 14m clocked, 3 done": what a day without words has to show for itself. */
function heldText(log: DayLogEntries | undefined): string {
  if (!log) return 'Nothing written';
  const clocked = Math.round(log.clocked_minutes);
  const said = [clocked > 0 ? `${hm(clocked)} clocked` : null, log.completed.length > 0 ? `${log.completed.length} done` : null].filter(Boolean).join(', ');
  return said || (log.scheduled.length > 0 ? `${log.scheduled.length} planned` : 'Nothing written');
}

function DayRow({ day: { date, entry }, held, today }: { day: Day; held: string; today: boolean }) {
  const words = entry ? plainText(entry.content) : '';
  const title = entry?.title.trim() ?? '';
  const said = [`${weekdayLongOf(date)} ${dayText(date, date)}`, title, words.slice(0, 200) || held, entry && entry.tags.length > 0 ? `tagged ${entry.tags.join(', ')}` : ''].filter(Boolean).join('. ');
  return (
    <Press style={s.day} dim={0.6} onPress={() => go('day', { date })} accessibilityLabel={said} testID={`journal-day-${date}`}>
      <View style={s.date}>
        <Txt v="tiny" color={today ? C.accent : C.faint}>
          {weekdayOf(date)}
        </Txt>
        <Txt style={[s.number, today && { color: C.accent }]}>{Number(date.slice(8))}</Txt>
      </View>
      <View style={s.words}>
        {title !== '' && (
          <Txt v="bodyMedium" numberOfLines={1}>
            {title}
          </Txt>
        )}
        <Txt v={title === '' && words !== '' ? 'body' : 'small'} color={words === '' ? C.faint : title === '' ? C.ink : C.dim} numberOfLines={title === '' ? 2 : 1}>
          {words || held}
        </Txt>
        {entry && entry.tags.length > 0 && (
          <Txt v="small" color={C.accent} numberOfLines={1}>
            {entry.tags.map((t) => `#${t}`).join('  ')}
          </Txt>
        )}
      </View>
    </Press>
  );
}

const s = StyleSheet.create({
  head: { marginTop: 10 },
  quiet: { paddingVertical: 8 },
  day: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 62, paddingVertical: 9 },
  date: { width: 36, alignItems: 'center' },
  number: { fontFamily: F.display, fontSize: 21, lineHeight: 25, color: C.ink, includeFontPadding: false },
  words: { flex: 1, gap: 1.5 },
});
