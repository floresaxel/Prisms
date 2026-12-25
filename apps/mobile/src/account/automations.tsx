/** What Prisms does by itself, each with its switch. Writing a new rule is work for a keyboard, so that stays on the computer. */
import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { useBlockedTasks, useBlockers, useRules, useUserSettings } from '@prisms/ui';
import { plural, tr } from '@prisms/ui/model/terms';

import { useCmd } from '../lib/app';
import { useMinute } from '../lib/clock';
import { goBack } from '../nav';
import { attempt } from '../tasks/parts';
import { C } from '../theme';
import { Press, Toggle } from '../ui/controls';
import { haptic } from '../ui/haptics';
import { Card, SectionHead } from '../ui/layout';
import { PushedPage } from '../ui/page';
import { askFirst } from '../ui/pickers';
import { Txt } from '../ui/text';
import { conditionWords, thenWords, whenWords } from './rule-words';

export function AutomationsScreen() {
  const commands = useCmd();
  const { journalDayLog } = useUserSettings();
  const rules = useRules();
  const blockers = useBlockers();
  const blocked = useBlockedTasks(useMinute());
  const remove = (what: string, write: () => Promise<unknown>) => askFirst({ title: `Delete this ${what}?`, text: 'It stops doing its work. What it did already stays.', yes: 'Delete', danger: true, onYes: () => void attempt(write) });
  return (
    <PushedPage title="Automations" onBack={goBack} testID="automations-page">
      <View>
        <SectionHead title="Built in" />
        <Card>
          <Line title="Day log in the journal" text={tr('Every day page also lists what you clocked, finished and planned that day.')} on={journalDayLog} onChange={(on) => void attempt(() => commands.updateSettings({ journal_day_log: on }))} testID="auto-daylog" last />
        </Card>
      </View>
      <View>
        <SectionHead title="Your rules" count={rules.length || undefined} />
        {rules.length === 0 ? (
          <Nothing text={tr('None yet. A rule adds a task by itself when another one is added or done.')} />
        ) : (
          <Card>
            {rules.map((r, i) => (
              <Line
                key={r.id}
                title={tr(whenWords(r.trigger, r.conditions))}
                text={tr(thenWords(r.actions))}
                on={r.enabled}
                onChange={(on) => void attempt(() => commands.toggleRule(r.id, on))}
                onHold={() => remove('rule', () => commands.deleteRule(r.id))}
                testID={`rule-${r.id}`}
                last={i === rules.length - 1}
              />
            ))}
          </Card>
        )}
      </View>
      <View>
        <SectionHead title="What holds tasks back" count={blockers.length || undefined} />
        {blockers.length === 0 ? (
          <Nothing text={tr('None yet. A blocker keeps tasks out of your way while something is not right for them, like rain.')} />
        ) : (
          <Card>
            {blockers.map((b, i) => {
              const now = blocked.filter((t) => t.blockedBy.includes(b.label)).length;
              return (
                <Line
                  key={b.id}
                  title={b.label}
                  text={[tr(`Holds a task back while ${conditionWords(b.predicate) ?? 'it is switched on'}.`), b.enabled ? tr(now === 0 ? 'Nothing is held back now.' : `${plural(now, 'task')} held back now.`) : null].filter(Boolean).join(' ')}
                  on={b.enabled}
                  onChange={(on) => void attempt(() => commands.toggleBlocker(b.id, on))}
                  onHold={() => remove('blocker', () => commands.deleteBlocker(b.id))}
                  testID={`blocker-${b.id}`}
                  last={i === blockers.length - 1}
                />
              );
            })}
          </Card>
        )}
      </View>
      <Txt v="small" center>
        New rules and blockers are made on your computer, under Automations. Hold one here to delete it.
      </Txt>
    </PushedPage>
  );
}

const Nothing = ({ text }: { text: ReactNode }) => (
  <Txt v="body" color={C.dim}>
    {text}
  </Txt>
);

export function Line({ title, text, on, onChange, onHold, last = false, testID }: { title: string; text?: string; on: boolean; onChange: (on: boolean) => void; onHold?: () => void; last?: boolean; testID?: string }) {
  return (
    <Press style={[s.line, !last && s.rule]} dim={onHold ? 0.7 : 1} onPress={() => (haptic.tick(), onChange(!on))} onLongPress={onHold && (() => (haptic.bump(), onHold()))} accessibilityRole="switch" accessibilityState={{ checked: on }} accessibilityLabel={title} testID={testID && `${testID}-row`}>
      <View style={s.words}>
        <Txt v="body">{title}</Txt>
        {text && <Txt v="small">{text}</Txt>}
      </View>
      <Toggle value={on} onChange={onChange} label={title} testID={testID} />
    </Press>
  );
}

const s = StyleSheet.create({
  line: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 56, paddingVertical: 10 },
  rule: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: C.border2 },
  words: { flex: 1, gap: 2 },
});
