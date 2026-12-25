/**
 * A roadmap as a path, read downwards: what can be worked on first, what has to
 * wait for it, the decisions on the way, and the outcomes at the end that make
 * the vision true. The web draws the same thing as a board; a phone has room for
 * one thing after another.
 */
import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { decisionLosers, otherBranch, type DecisionBranch } from '@prisms/core';
import { capFrac, outcomeMet, readCritical, readExtras, readOutcomes, type FlowOutcome, type OutcomeDriver } from '@prisms/ui/model/roadmap-flow';
import type { RoadmapDecisionModel, RoadmapMilestoneModel, RoadmapModel, RoadmapProject } from '@prisms/ui/model/roadmap-model';
import { plural, tr } from '@prisms/ui/model/terms';

import { withAlpha } from '../color';
import { useCmd } from '../lib/app';
import { go } from '../nav';
import { attempt, dueWord } from '../tasks/parts';
import { C, GUTTER } from '../theme';
import { Btn, Press } from '../ui/controls';
import { Ic, type IconName } from '../ui/icon';
import { SectionHead } from '../ui/layout';
import { OutcomeMark, ProjectMark } from '../ui/marks';
import { showToast } from '../ui/overlay';
import { askFirst } from '../ui/pickers';
import { Txt } from '../ui/text';
import { openOutcome } from './outcome';

export function Path({ model, hex, today }: { model: RoadmapModel; hex: string; today: string }) {
  const phases = Math.max(0, ...model.projects.map((p) => (p.step === null ? 0 : p.step + 1)), ...model.decisions.map((d) => d.step + 1));
  /** A milestone stands after the last phase its projects are in. */
  const phaseOf = (m: RoadmapMilestoneModel) => Math.max(0, ...m.projectIds.map((id) => model.byId.get(id)?.step ?? 0));
  const titleOf = (id: string) => model.byId.get(id)?.node.title ?? '';

  const rows: { key: string; passed: boolean; mark: ReactNode; body: ReactNode }[] = [];
  for (let k = 0; k < phases; k++) {
    if (phases > 1) rows.push({ key: `phase-${k}`, passed: false, mark: null, body: <Txt v="section" style={s.phase}>{`Phase ${k + 1}`}</Txt> });
    for (const d of model.decisions.filter((x) => x.step === k)) {
      rows.push({ key: d.id, passed: d.chosen !== null, mark: <Glyph name="decision" color={d.chosen ? C.dim : C.amber} />, body: <Decision model={model} decision={d} /> });
    }
    for (const p of model.projects.filter((x) => x.step === k)) rows.push(projectRow(p, titleOf, hex, today));
    for (const m of model.milestones.filter((x) => x.projectIds.length > 0 && phaseOf(x) === k)) rows.push(milestoneRow(m, titleOf));
  }
  return (
    <View testID="path">
      {rows.map((r, i) => (
        <View key={r.key} style={s.row}>
          <View style={s.rail}>
            {i > 0 && <View style={[s.line, s.lineTop, { backgroundColor: rows[i - 1]!.passed ? withAlpha(hex, 0.5) : C.border2 }]} />}
            {i < rows.length - 1 && <View style={[s.line, s.lineEnd, { backgroundColor: r.passed ? withAlpha(hex, 0.5) : C.border2 }]} />}
            {r.mark !== null && <View style={s.mark}>{r.mark}</View>}
          </View>
          <View style={s.body}>{r.body}</View>
        </View>
      ))}
      {model.free.length > 0 && (
        <View style={rows.length > 0 && s.free}>
          {rows.length > 0 && <SectionHead title="Any time" count={model.free.length} />}
          {model.free.map((p) => {
            const r = projectRow(p, titleOf, hex, today);
            return (
              <View key={r.key} style={s.row}>
                <View style={s.rail}>
                  <View style={s.mark}>{r.mark}</View>
                </View>
                <View style={s.body}>{r.body}</View>
              </View>
            );
          })}
        </View>
      )}
    </View>
  );
}

const Glyph = ({ name, color }: { name: IconName; color: string }) => <Ic name={name} size={21} color={color} weight={2} />;

function projectRow(p: RoadmapProject, titleOf: (id: string) => string, hex: string, today: string) {
  const due = p.state === 'done' ? null : p.node.due_date;
  const late = due !== null && due < today;
  const waits = [...p.blockedBy.map(titleOf), ...p.blockedByMilestones.map((m) => m.name || tr('a milestone'))].filter(Boolean);
  const said =
    p.state === 'done'
      ? 'Done'
      : p.state === 'progress'
        ? `${p.pct}% done`
        : p.state === 'blocked'
          ? waits.length > 0
            ? `After ${waits[0]}${waits.length > 1 ? ` and ${waits.length - 1} more` : ''}`
            : 'Waits for the decision'
          : p.shape.tasks === 0
            ? tr('No tasks yet')
            : 'Ready to start';
  return {
    key: p.node.id,
    passed: p.state === 'done',
    mark: <ProjectMark hex={p.state === 'blocked' ? C.faint : hex} percent={p.pct} size={23} />,
    body: (
      <Press style={s.item} dim={0.6} onPress={() => go('project', { id: p.node.id })} accessibilityLabel={`${p.node.title}, ${said}`} testID={`path-${p.node.id}`}>
        <View style={s.titleLine}>
          <Txt v="bodyMedium" style={s.shrink} numberOfLines={2} color={p.state === 'done' || p.state === 'blocked' ? C.dim : C.ink}>
            {p.node.title}
          </Txt>
          {readCritical(p.node.attributes) && <Ic name="flame" size={14} color={C.amber} weight={2.2} />}
        </View>
        <Txt v="small" numberOfLines={1}>
          {late && (
            <Txt v="small" color={C.red}>
              {dueWord(due, today)}
              {' · '}
            </Txt>
          )}
          {said}
          {due !== null && !late ? ` · ${dueWord(due, today)}` : ''}
        </Txt>
      </Press>
    ),
  };
}

function milestoneRow(m: RoadmapMilestoneModel, titleOf: (id: string) => string) {
  const after = m.downstreamProjectIds.map(titleOf).filter(Boolean);
  const holds = m.currentlyBlocking && after.length > 0 ? `${after[0]}${after.length > 1 ? ` and ${after.length - 1} more` : ''} ${after.length > 1 ? 'wait' : 'waits'} for it` : null;
  return {
    key: m.id,
    passed: m.satisfied,
    mark: <Glyph name="flag" color={m.satisfied ? C.green : C.dim} />,
    body: (
      <View style={s.item} testID={`milestone-${m.id}`}>
        <Txt v="bodyMedium" color={m.satisfied ? C.dim : C.ink} numberOfLines={2}>
          {m.name || tr('Milestone')}
        </Txt>
        <Txt v="small" numberOfLines={2}>
          {[m.satisfied ? 'Reached' : `${m.completedCount} of ${m.totalCount} done`, holds].filter(Boolean).join(' · ')}
        </Txt>
      </View>
    ),
  };
}

// ── a decision ───────────────────────────────────────────────────────────────

function Decision({ model, decision: d }: { model: RoadmapModel; decision: RoadmapDecisionModel }) {
  const commands = useCmd();
  const name = (b: DecisionBranch) => d[b].label || model.byId.get(d[b].ids[0] ?? '')?.node.title || (b === 'a' ? 'The first way' : 'The other way');
  const choose = (b: DecisionBranch) => {
    const losing = decisionLosers(d.decision, b, model.links, model.decisions.map((x) => x.decision));
    const gone = losing.map((id) => model.byId.get(id)?.node.title).filter(Boolean);
    askFirst({
      title: `Go with “${name(b)}”?`,
      text:
        gone.length > 0
          ? `${gone.slice(0, 3).join(', ')}${gone.length > 3 ? ` and ${gone.length - 3} more` : ''} ${gone.length === 1 ? 'is' : 'are'} only needed for “${name(otherBranch(b))}”, so ${gone.length === 1 ? 'it goes' : 'they go'} to the archive. Changing your mind brings ${gone.length === 1 ? 'it' : 'them'} back.`
          : 'Nothing is archived by it, and you can change your mind.',
      yes: 'Decide',
      onYes: () => void attempt(() => commands.decideRoadmapDecision(model.roadmap.id, d.id, b, losing)).then((ok) => ok && showToast({ text: `Decided: ${name(b)}`, icon: 'check', tone: 'good' })),
    });
  };
  const reopen = () =>
    askFirst({
      title: 'Open the question again?',
      text: 'Both ways are open again, and what deciding archived comes back.',
      yes: 'Reopen',
      onYes: () => void attempt(() => commands.reopenRoadmapDecision(model.roadmap.id, d.id)),
    });
  if (d.chosen !== null) {
    return (
      <Press style={s.item} dim={0.6} onPress={reopen} accessibilityLabel={`${d.question}: decided, ${name(d.chosen)}`} accessibilityHint="Opens the question again" testID={`decision-${d.id}`}>
        <Txt v="bodyMedium" color={C.dim} numberOfLines={2}>
          {d.question || 'A decision'}
        </Txt>
        <Txt v="small">Went with {name(d.chosen)}</Txt>
      </Press>
    );
  }
  return (
    <View style={s.item} testID={`decision-${d.id}`}>
      <Txt v="bodyMedium" numberOfLines={3}>
        {d.question || 'A decision to make'}
      </Txt>
      <View style={s.ways}>
        <Btn title={name('a')} small onPress={() => choose('a')} style={s.way} testID={`decide-a-${d.id}`} />
        <Btn title={name('b')} small onPress={() => choose('b')} style={s.way} testID={`decide-b-${d.id}`} />
      </View>
    </View>
  );
}

// ── the outcomes at the end ──────────────────────────────────────────────────

export interface OutcomeState {
  outcome: FlowOutcome;
  projects: readonly RoadmapProject[];
  done: number;
  driver: OutcomeDriver | null;
  met: boolean;
  frac: number;
}

export function outcomeStates(model: RoadmapModel, drivers: ReadonlyMap<string, OutcomeDriver>): OutcomeState[] {
  return readOutcomes(model.roadmap.attributes).map((outcome) => {
    const projects = model.projects.filter((p) => readExtras(p.node.attributes).outcomeId === outcome.id);
    const done = projects.filter((p) => p.state === 'done').length;
    const driver = outcome.visionId ? (drivers.get(outcome.visionId) ?? null) : null;
    return { outcome, projects, done, driver, met: outcomeMet(projects.length, done, driver), frac: capFrac({ count: projects.length, done, driver }) };
  });
}

export function OutcomeRow({ state: x, model }: { state: OutcomeState; model: RoadmapModel }) {
  const { outcome: o, projects, done, driver, met } = x;
  const says = met ? 'True now' : driver ? `Once “${driver.title}” is achieved` : projects.length === 0 ? tr('No project works towards it yet') : `${done} of ${plural(projects.length, 'project')} done`;
  return (
    <Press style={s.row} dim={0.6} onPress={() => openOutcome({ roadmap: model.roadmap, outcome: o, projects: projects.map((p) => p.node) })} accessibilityLabel={`${o.statement || o.name}: ${says}`} testID={`outcome-${o.id}`}>
      <View style={s.rail}>
        <OutcomeMark frac={met ? 1 : Math.min(0.99, x.frac)} warn={!met && !driver && projects.length === 0} size={24} />
      </View>
      <View style={[s.body, s.item]}>
        <Txt v="bodyMedium" color={met ? C.dim : C.ink} numberOfLines={3}>
          {o.statement || o.name || 'An outcome'}
        </Txt>
        <Txt v="small" numberOfLines={2} color={met ? C.green : C.dim}>
          {says}
          {o.measure && !met ? ` · ${o.measure}` : ''}
        </Txt>
      </View>
    </Press>
  );
}

const MARK = 32;

const s = StyleSheet.create({
  // the same columns as a task's row: mark in 46, words after it
  row: { flexDirection: 'row', marginLeft: -(GUTTER - 10) },
  rail: { width: 46, alignItems: 'center', justifyContent: 'center' },
  line: { position: 'absolute', width: 2, left: 22 },
  lineTop: { top: 0, bottom: '50%' },
  lineEnd: { top: '50%', bottom: 0 },
  mark: { width: MARK, height: MARK, borderRadius: MARK / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: C.bg },
  body: { flex: 1, paddingLeft: 3 },
  item: { minHeight: 60, justifyContent: 'center', paddingVertical: 8, gap: 2 },
  phase: { paddingTop: 10, paddingBottom: 4 },
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  shrink: { flexShrink: 1 },
  free: { marginTop: 14 },
  ways: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingTop: 6 },
  way: { flexShrink: 1 },
});
