/**
 * The engine indexes the account's rows only when a rule asks about more than the
 * task itself, and possibly late: after an earlier rule of the same wave has
 * already spawned something. A rule must still see the facts as they stood when
 * its wave began.
 */
import { describe, expect, it } from 'vitest';

import type { JsonValue } from '../../src/domain/primitives';
import { runAutomations } from '../../src/rules/engine';
import { validateAutomationRule } from '../../src/rules/validate';
import type { FactRows } from '../../src/status/context';
import { idOf, makeAutomationRule, makeNode } from '../helpers/fixtures';

const project = makeNode({ id: idOf(10), node_type: 'project' });
const task = makeNode({ id: idOf(20), node_type: 'task', parent_id: project.id, title: 'Lecture', completed_at: '2026-06-12T14:00:00.000Z', completion_disposition: 'completed' });
const spawn = (title: string, extra: Record<string, JsonValue> = {}): JsonValue => [{ action: 'spawn_task', slot: 0, template: { title, parent: 'same_as_trigger', ...extra } }];
const titled = (value: string): JsonValue => ({ fact: 'node.title', op: 'matches', value });
const phase = (value: string): JsonValue => ({ fact: 'project.phase', op: 'eq', value });
const completed = { kind: 'task_completed', node: task } as const;

describe('what a rule sees', () => {
  it('the facts as its wave began, however late it asks', () => {
    // the first rule reopens the project by spawning into it; the second asks about the project
    const rules = [
      makeAutomationRule({ id: idOf(1), trigger: 'task_completed', conditions: titled('lecture'), actions: spawn('Review') }),
      makeAutomationRule({ id: idOf(2), trigger: 'task_completed', conditions: phase('completed'), actions: spawn('Celebrate') }),
      makeAutomationRule({ id: idOf(3), trigger: 'task_completed', conditions: phase('executing'), actions: spawn('Never') }),
      // the next wave has both spawned tasks in it
      makeAutomationRule({ id: idOf(4), trigger: 'task_created', conditions: { all: [phase('executing'), titled('^review')] }, actions: spawn('Follow up') }),
    ];
    const out = runAutomations({ trigger: completed, rules, rows: { nodes: [project, task] } });
    expect(out.nodes.map((n) => n.title)).toEqual(['Review', 'Celebrate', 'Follow up']);
    expect(out.firedRuleIds).toEqual([idOf(1), idOf(2), idOf(4)]);
    expect(out.depthLimited).toBe(false);
  });

  it('reads no rows at all while no rule fires or asks about them', () => {
    const rows = { get nodes(): never { throw new Error('indexed the account'); } } as unknown as FactRows;
    const quiet = [
      makeAutomationRule({ id: idOf(1), trigger: 'task_completed', conditions: titled('exam'), actions: spawn('x') }),
      makeAutomationRule({ id: idOf(2), trigger: 'task_created', conditions: { all: [] }, actions: spawn('x') }),
    ];
    expect(runAutomations({ trigger: completed, rules: quiet, rows }).nodes).toEqual([]);
    const asking = [makeAutomationRule({ id: idOf(1), trigger: 'task_completed', conditions: phase('completed'), actions: spawn('x') })];
    expect(() => runAutomations({ trigger: completed, rules: asking, rows })).toThrow('indexed the account');
  });

  it('a rule with malformed actions or conditions fires nothing and stops nobody else', () => {
    const rules = [
      makeAutomationRule({ id: idOf(1), trigger: 'task_completed', actions: [{ action: 'launch_rocket' }] }),
      makeAutomationRule({ id: idOf(2), trigger: 'task_completed', conditions: { odd: true }, actions: spawn('x') }),
      makeAutomationRule({ id: idOf(3), trigger: 'task_completed', actions: spawn('Review') }),
    ];
    expect(runAutomations({ trigger: completed, rules, rows: { nodes: [project, task] } }).firedRuleIds).toEqual([idOf(3)]);
  });
});

describe('a rule that could set itself off', () => {
  const created = (id: number, when: string, title: string) => makeAutomationRule({ id: idOf(id), trigger: 'task_created', conditions: titled(when), actions: spawn(title) });

  it('through a chain of others is refused; the same chain without the way back is not', () => {
    const chain = [created(1, '^b', 'c'), created(2, '^c', 'd'), created(3, '^d', 'a'), created(4, '^c', 'b')];
    const candidate = { trigger: 'task_created' as const, conditions: titled('^a'), actions: spawn('b') };
    const refused = validateAutomationRule(candidate, chain);
    expect(refused.ok ? null : refused.error.code).toBe('E_RULE_SELF_TRIGGER');
    // the others may go round among themselves
    expect(validateAutomationRule(candidate, [chain[0]!, chain[1]!, chain[3]!]).ok).toBe(true);
  });

  it('is never one that waits for a completion: the engine completes nothing', () => {
    const candidate = { trigger: 'task_completed' as const, conditions: { all: [] }, actions: spawn('a') };
    expect(validateAutomationRule(candidate, [created(1, '^a', 'a')]).ok).toBe(true);
  });
});
