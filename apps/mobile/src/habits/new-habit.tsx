/** A new habit, time goal or skill: its name, the vision it is for, and only the questions its kind needs. */
import { useMemo, useRef, useState } from 'react';
import { StyleSheet, View, type TextInput } from 'react-native';

import { HABIT_STARTS_MIN, isPersonalVision } from '@prisms/core';
import { useNodeTree, visionColorOf, visionHex } from '@prisms/ui';
import { modeOf, quotaTargetsOf, rruleFor, type HabitKind } from '@prisms/ui/model/habit-board';
import { lower, tr, useTerms } from '@prisms/ui/model/terms';

import { useCmd } from '../lib/app';
import { openNewVision } from '../plan/new-vision';
import { visionsOf } from '../plan/new-project';
import { attempt, dayWord, useTaskFacts } from '../tasks/parts';
import { C } from '../theme';
import { Btn, Chip, FieldBox, Segmented } from '../ui/controls';
import { haptic } from '../ui/haptics';
import { FactRow } from '../ui/layout';
import { VisionMark } from '../ui/marks';
import { useNeeds, type Need } from '../ui/needs';
import { openSheet, Sheet, SheetFoot, SheetHead, SheetScroll, useSheet, type SheetHandle } from '../ui/overlay';
import { DateSheet } from '../ui/pickers';
import { ChipStrip } from '../ui/strip';
import { Input, Txt } from '../ui/text';
import { RuleFields, ruleSentence, type Rules } from './rules';

export const openNewHabit = (kind: HabitKind = 'habit', visionId?: string): void => {
  openSheet((p) => <NewHabitSheet {...p} kind={kind} visionId={visionId} />);
};

function NewHabitSheet({ kind, visionId, ...p }: SheetHandle & { kind: HabitKind; visionId?: string }) {
  return (
    <Sheet {...p} label="New habit" testID="new-habit">
      <Body first={kind} visionId={visionId} />
    </Sheet>
  );
}

const BLURB: Record<HabitKind, string> = {
  habit: 'Something you do. Check it off, or let a few minutes of practice do it.',
  get time() {
    return tr('Hours you put in. The timer counts them on a vision or a project.');
  },
  skill: 'Practice hours that climb through levels toward mastery.',
};

const EXAMPLE: Record<HabitKind, string> = { habit: 'Read 20 pages', time: 'Deep work', skill: 'Playing the guitar' };

const blank = (kind: HabitKind): Rules => ({ cadence: kind === 'time' ? 'week' : 'day', strict: false, target: null, quota: { nodeId: null, minutes: 120 }, mastery: 100, levels: [5, 25, 50, 100] });

/** Somewhere to start from (the web's templates). */
const STARTS: readonly { label: string; title: string; kind: HabitKind; rules: Partial<Rules> }[] = [
  { label: 'Meditate 10 min a day', title: 'Meditate', kind: 'habit', rules: { target: 10 } },
  { label: 'Read every day', title: 'Read 20 pages', kind: 'habit', rules: {} },
  { label: 'Deep work 10h a week', title: 'Deep work', kind: 'time', rules: { cadence: 'week', quota: { nodeId: null, minutes: 600 } } },
  { label: 'Learn a language', title: 'Language practice', kind: 'skill', rules: { target: 20, mastery: 200, levels: [10, 50, 100, 200] } },
  { label: 'Weekly review', title: 'Weekly review', kind: 'habit', rules: { cadence: 'week' } },
];

function Body({ first, visionId }: { first: HabitKind; visionId?: string }) {
  const { close } = useSheet();
  const terms = useTerms();
  const commands = useCmd();
  const tree = useNodeTree();
  const visions = useMemo(() => visionsOf(tree), [tree]);
  const [kind, setKind] = useState<HabitKind>(first);
  const [title, setTitle] = useState('');
  const [rules, setRules] = useState<Rules>(() => blank(first));
  const [picked, setPicked] = useState<string | null>(visionId ?? null);
  const [busy, setBusy] = useState(false);
  const { today } = useTaskFacts();
  /** The day it began, when it was kept before today; null = today. */
  const [startsOn, setStartsOn] = useState<string | null>(null);
  const vision = visions.find((v) => v.id === picked) ?? visions.find((v) => !isPersonalVision(v)) ?? visions[0];

  const switchKind = (k: HabitKind) => {
    setKind(k);
    // a time goal has no quarter or year
    setRules((r) => ({ ...r, cadence: k === 'time' && r.cadence !== 'month' ? 'week' : kind === 'time' && r.cadence === 'week' ? 'day' : r.cadence }));
  };
  const targets = vision ? quotaTargetsOf(tree, vision.id) : [];
  const node = targets.find((t) => t.id === rules.quota.nodeId) ?? targets[0];
  const nameBox = useRef<TextInput>(null);
  const name: Need = { ok: title.trim() !== '', say: 'It needs a name.', box: nameBox };
  const { ready, sayAt, check } = useNeeds([name]);
  const stuck = !vision || (kind === 'time' && !node);

  const create = async () => {
    if (busy || !vision || stuck || !check()) return;
    setBusy(true);
    const mode = modeOf(rules.cadence, kind === 'habit' && rules.strict);
    const base = { visionId: vision.id, title: title.trim(), streakMode: mode, rrule: rruleFor(mode), startsOn };
    const ok = await attempt(() =>
      kind === 'time'
        ? commands.createHabit({ ...base, quota: { nodeId: node!.id, minutes: rules.quota.minutes } })
        : commands.createHabit({ ...base, dailyTargetMinutes: rules.target, masteryTargetHours: kind === 'skill' ? rules.mastery : null, levelThresholdsHours: kind === 'skill' ? rules.levels : [] }),
    );
    setBusy(false);
    if (!ok) return;
    haptic.done();
    close();
  };

  return (
    <>
      <SheetHead title="Something to keep up" />
      <SheetScroll>
        <View style={s.group}>
          <Segmented
            value={kind}
            options={[
              { value: 'habit', label: 'Habit' },
              { value: 'time', label: 'Time goal' },
              { value: 'skill', label: 'Skill' },
            ]}
            onChange={switchKind}
            testID="habit-kind"
          />
          <Txt v="small">{BLURB[kind]}</Txt>
        </View>
        <FieldBox say={sayAt(name)}>
          <Input ref={nameBox} v="bodyMedium" value={title} onChangeText={setTitle} placeholder={`Name it, like “${EXAMPLE[kind]}”`} maxLength={80} returnKeyType="done" testID="habit-title" />
        </FieldBox>
        {title === '' && (
          <ChipStrip>
            {[...STARTS].sort((a, b) => Number(b.kind === kind) - Number(a.kind === kind)).map((t) => (
              <Chip
                key={t.label}
                label={t.label}
                icon="wand"
                onPress={() => {
                  haptic.tick();
                  setKind(t.kind);
                  setTitle(t.title);
                  setRules({ ...blank(t.kind), ...t.rules });
                }}
                testID={`habit-start-${t.title.toLowerCase().replace(/\W+/g, '-')}`}
              />
            ))}
          </ChipStrip>
        )}
        <View style={s.group}>
          <Txt v="section">{tr('Which vision is it for?')}</Txt>
          <View style={s.chips}>
            {visions.map((v) => (
              <Chip
                key={v.id}
                label={v.title}
                on={v.id === vision?.id}
                lead={<VisionMark hex={visionHex(visionColorOf(v))} scale={0.85} />}
                onPress={() => {
                  haptic.tick();
                  setPicked(v.id);
                  setRules((r) => ({ ...r, quota: { ...r.quota, nodeId: null } }));
                }}
                testID={`habit-vision-${v.id}`}
              />
            ))}
            <Chip label={`New ${lower(terms.vision.one)}`} icon="plus" onPress={() => openNewVision({ onCreated: setPicked })} />
          </View>
        </View>
        <RuleFields kind={kind} visionId={vision?.id ?? null} rules={rules} onChange={(p) => setRules((r) => ({ ...r, ...p }))} />
        <FactRow
          label="Started"
          value={dayWord(startsOn ?? today, today)}
          hint={startsOn === null ? undefined : kind === 'time' ? 'Time clocked since then counts.' : 'Mark the days you already kept in its history.'}
          last
          onPress={() => openSheet((q) => <DateSheet {...q} title="When did it start?" value={startsOn ?? today} today={today} min={HABIT_STARTS_MIN} max={today} onPick={(d) => setStartsOn(d === null || d === today ? null : d)} />)}
          testID="habit-start-day"
        />
        <Txt v="small" center color={C.dim} testID="habit-sentence">
          {ruleSentence(kind, title, rules, node?.whole ? tr('the whole vision') : (node?.title ?? tr('its vision')))}
        </Txt>
      </SheetScroll>
      <SheetFoot>
        <Btn title={kind === 'habit' ? 'Create habit' : kind === 'time' ? 'Create time goal' : 'Create skill'} kind="primary" disabled={stuck} faded={!ready} busy={busy} onPress={() => void create()} testID="habit-create" />
      </SheetFoot>
    </>
  );
}

const s = StyleSheet.create({
  group: { gap: 8 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
