/** What a habit asks of you: the same questions when it is made and when it is changed. */
import { StyleSheet, View } from 'react-native';

import { useNodeTree } from '@prisms/ui';
import { CADENCE_SHORT, CADENCES, evenLadder, hm, quotaTargetsOf, type Cadence, type HabitKind } from '@prisms/ui/model/habit-board';
import { tr } from '@prisms/ui/model/terms';

import { C } from '../theme';
import { Chip, Segmented, Stepper, Toggle } from '../ui/controls';
import { FactRow } from '../ui/layout';
import { openChoice } from '../ui/pickers';
import { Txt } from '../ui/text';

export interface Rules {
  cadence: Cadence;
  /** Only days whose planned sessions happened count (daily habits). */
  strict: boolean;
  /** Minutes of practice that check it off; null when you check it off yourself. */
  target: number | null;
  /** A time goal: minutes a period, clocked on this vision or project (null: the whole vision). */
  quota: { nodeId: string | null; minutes: number };
  mastery: number;
  levels: number[];
}

const GOAL_CADENCES = ['day', 'week', 'month'] as const;
const PER: Record<Cadence, string> = { day: 'a day', week: 'a week', month: 'a month', quarter: 'a quarter', year: 'a year' };
const EVERY: Record<Cadence, string> = { day: 'every day', week: 'every week', month: 'every month', quarter: 'every quarter', year: 'every year' };

export function RuleFields({ kind, visionId, rules: r, onChange }: { kind: HabitKind; visionId: string | null; rules: Rules; onChange: (patch: Partial<Rules>) => void }) {
  const tree = useNodeTree();
  if (kind === 'time') {
    const targets = visionId === null ? [] : quotaTargetsOf(tree, visionId);
    const on = targets.find((t) => t.id === r.quota.nodeId) ?? targets[0];
    return (
      <View style={s.fields}>
        <View style={s.group}>
          <Txt v="section">How much time</Txt>
          <Stepper
            label="Hours"
            text={hm(r.quota.minutes)}
            canDown={r.quota.minutes > 30}
            onStep={(d) => onChange({ quota: { ...r.quota, minutes: Math.max(30, r.quota.minutes + d * 30) } })}
            testID="rule-hours"
          />
          <Segmented value={r.cadence as (typeof GOAL_CADENCES)[number]} options={GOAL_CADENCES.map((c) => ({ value: c, label: PER[c] }))} onChange={(cadence) => onChange({ cadence })} testID="rule-per" />
        </View>
        {on && (
          <FactRow
            label="Counted on"
            value={on.whole ? tr('The whole vision') : on.title}
            hint={tr('The timer counts them, on any task inside it.')}
            last
            onPress={
              targets.length > 1
                ? () =>
                    openChoice({
                      title: 'Which time counts?',
                      value: on.id,
                      options: targets.map((t) => ({ value: t.id, label: t.whole ? tr('The whole vision') : t.title, icon: t.whole ? ('pentagon' as const) : ('layers' as const) })),
                      onPick: (nodeId) => onChange({ quota: { ...r.quota, nodeId } }),
                    })
                : undefined
            }
            testID="rule-node"
          />
        )}
      </View>
    );
  }
  const levels = [...new Set(r.levels.filter((l) => l > 0))].sort((a, b) => a - b);
  return (
    <View style={s.fields}>
      <View style={s.group}>
        <Txt v="section">How often</Txt>
        <Segmented value={r.cadence} options={CADENCES.map((c) => ({ value: c, label: CADENCE_SHORT[c] }))} onChange={(cadence) => onChange({ cadence })} testID="rule-cadence" />
      </View>
      <View style={s.group}>
        <Txt v="section">{kind === 'skill' ? 'Each time' : 'Done when'}</Txt>
        <Segmented
          value={r.target === null ? 'check' : 'target'}
          options={[
            { value: 'check', label: kind === 'skill' ? 'Any practice' : 'I check it off' },
            { value: 'target', label: kind === 'skill' ? 'At least…' : 'I practised for…' },
          ]}
          onChange={(v) => onChange({ target: v === 'target' ? 10 : null })}
          testID="rule-done"
        />
        {r.target !== null && (
          <Stepper label="Minutes" text={hm(r.target)} canDown={r.target > 5} canUp={r.target < 600} onStep={(d) => onChange({ target: Math.max(5, (r.target ?? 10) + d * (r.target! >= 60 && (d > 0 || r.target! > 60) ? 15 : 5)) })} testID="rule-target" />
        )}
      </View>
      {kind === 'skill' && (
        <View style={s.group}>
          <Txt v="section">Mastery at</Txt>
          <Stepper label="Mastery hours" text={`${r.mastery}h`} canDown={r.mastery > 10} onStep={(d) => {
            const mastery = Math.max(10, r.mastery + d * (r.mastery >= 200 && (d > 0 || r.mastery > 200) ? 50 : 10));
            onChange({ mastery, levels: [...new Set(levels.map((l) => Math.min(l, mastery)))] });
          }} testID="rule-mastery" />
          <Txt v="section" style={s.more}>
            Levels
          </Txt>
          <View style={s.chips}>
            {levels.map((l, i) => (
              <Chip key={l} label={`${i + 1}: ${l}h`} on tint={{ bg: C.amberBg, fg: '#8a4b05' }} onClear={() => onChange({ levels: levels.filter((x) => x !== l) })} testID={`rule-level-${i}`} />
            ))}
            <Chip label="Level" icon="plus" onPress={() => onChange({ levels: [...new Set([...levels, Math.min(r.mastery, (levels.at(-1) ?? 2.5) * 2)])].sort((a, b) => a - b) })} testID="rule-level-add" />
            <Chip label="Spread them evenly" icon="ladder" onPress={() => onChange({ levels: evenLadder(r.mastery) })} testID="rule-level-even" />
          </View>
        </View>
      )}
      {kind === 'habit' && r.cadence === 'day' && (
        <FactRow label="Only planned days count" hint="A day without a planned session is left out" last>
          <Toggle label="Only planned days count" value={r.strict} onChange={(strict) => onChange({ strict })} testID="rule-strict" />
        </FactRow>
      )}
    </View>
  );
}

/** What it will do, in one plain sentence. */
export function ruleSentence(kind: HabitKind, title: string, r: Rules, on: string): string {
  const name = title.trim() === '' ? 'It' : title.trim();
  if (kind === 'time') return `${name} is met when ${hm(r.quota.minutes)} ${PER[r.cadence]} is clocked on ${on}.`;
  const when = r.target !== null ? `after ${hm(r.target)} of practice` : kind === 'skill' ? 'whenever you practise' : 'when you check it off';
  if (kind === 'skill') return `${name} counts ${EVERY[r.cadence]} ${when}, and climbs ${r.levels.length} level${r.levels.length === 1 ? '' : 's'} to mastery at ${r.mastery}h.`;
  return `${name} is done ${EVERY[r.cadence]} ${when}${r.cadence === 'day' && r.strict ? ', if its planned sessions happened' : ''}.`;
}

const s = StyleSheet.create({
  fields: { gap: 14 },
  group: { gap: 8, alignItems: 'stretch' },
  more: { marginTop: 4 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
