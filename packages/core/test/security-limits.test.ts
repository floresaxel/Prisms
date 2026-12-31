/**
 * The security audit of 2026-12-29, core side: input that is too deep, too wide or too
 * eager is turned down cleanly, and what real use sends still passes.
 *
 * V-04 deep JSON, V-05 regexes, V-06 cascades, V-16 command names, V-20 number ceilings.
 */
import { describe, expect, it } from 'vitest';

import {
  buildFactContext,
  COMMAND_SCHEMAS,
  EXPORT_FORMAT,
  EXPORT_FORMAT_VERSION,
  evalPredicate,
  exportManifestSchema,
  interpolate,
  isCommandName,
  isoToEpochMillis,
  jsonLimitViolation,
  MANIFEST_JSON_LIMITS,
  MAX_DESCRIPTION_LENGTH,
  MAX_JOURNAL_CONTENT_LENGTH,
  MAX_JSON_DEPTH,
  MAX_MATCHES_QUANTIFIERS,
  MAX_MATCHES_SUBJECT_LENGTH,
  MAX_RENORMALIZE_NODES,
  MAX_TITLE_LENGTH,
  MAX_TOTAL_SPAWNED_NODES,
  parsePredicate,
  runAutomations,
  settingsUpdateSchema,
  spawnTaskTemplateSchema,
  unsafeMatchesPatternReason,
  uploadRequestSchema,
  validateAutomationRule,
  validateBlockerRule,
  type AutomationRule,
  type RuleCandidate,
} from '../src/index';
import { idOf, makeAutomationRule, makeNode } from './helpers/fixtures';

const NOW = isoToEpochMillis('2026-06-12T16:00:00.000Z');
const HLC = '000000000001-0001-device';

/** `depth` levels of arrays or objects, built without recursing. */
const nested = (depth: number, wrap: (inner: unknown) => unknown): unknown => {
  let value: unknown = 1;
  for (let i = 0; i < depth; i += 1) value = wrap(value);
  return value;
};
const inArray = (v: unknown): unknown => [v];
const inObject = (v: unknown): unknown => ({ a: v });

const upload = (payload: unknown, name = 'node.rename') => ({ device_id: 'd', commands: [{ id: idOf(1), name, hlc: HLC, payload }] });
const manifest = (tables: unknown, history?: unknown) => ({
  format: EXPORT_FORMAT,
  format_version: EXPORT_FORMAT_VERSION,
  schema_version: 1,
  exported_at: '2026-06-27T00:00:00.000Z',
  device_id: 'web-1',
  hlc_high_water: HLC,
  tables,
  ...(history === undefined ? {} : { command_history: history }),
});

describe('V-04 — deeply nested JSON is refused, never a RangeError', () => {
  it.each([
    ['arrays', inArray],
    ['objects', inObject],
  ])('5,000 nested %s: an upload, a manifest and a predicate', (_, wrap) => {
    const deep = nested(5_000, wrap);
    expect(uploadRequestSchema.safeParse(upload(deep)).success).toBe(false);
    expect(exportManifestSchema.safeParse(manifest({ nodes: [{ id: idOf(1), attributes: deep }] })).success).toBe(false);
    expect(exportManifestSchema.safeParse(manifest({}, [{ id: idOf(1), payload: deep }])).success).toBe(false);
    expect(parsePredicate(deep)).toBeNull();
  });

  it('a predicate nested in itself 5,000 times evaluates to unknown', () => {
    const task = makeNode({ id: idOf(2), node_type: 'task' });
    const ctx = buildFactContext({ nodes: [task] });
    const deep = nested(5_000, (inner) => ({ not: inner === 1 ? { all: [] } : inner }));
    expect(evalPredicate(deep, task, ctx, NOW)).toBe('unknown');
    expect(validateBlockerRule({ predicate: deep }).ok).toBe(false);
  });

  it('a very wide value is refused before it is walked', () => {
    const wide = new Array<number>(20_000_000);
    const started = performance.now();
    expect(jsonLimitViolation(wide)).toMatch(/more than/);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it('what real use sends still passes', () => {
    // the longest note, the longest id list, and a rule with both its free-form fields as deep as they may be
    expect(uploadRequestSchema.safeParse(upload({ id: idOf(1), entry_date: '2026-06-12', content: 'x'.repeat(MAX_JOURNAL_CONTENT_LENGTH) }, 'journal.write')).success).toBe(true);
    expect(uploadRequestSchema.safeParse(upload({ parent_id: null, node_ids: Array.from({ length: MAX_RENORMALIZE_NODES }, (_, i) => idOf(i)) }, 'layout.renormalize_order')).success).toBe(true);
    const bag = nested(MAX_JSON_DEPTH - 1, inObject);
    expect(uploadRequestSchema.safeParse(upload({ id: idOf(1), conditions: bag, actions: bag }, 'rule.create')).success).toBe(true);
    // and what the server then keeps of them comes back in an export
    const row = { id: idOf(1), attributes: bag, detail: { winning_value: bag }, content: 'x'.repeat(MAX_JOURNAL_CONTENT_LENGTH) };
    expect(exportManifestSchema.safeParse(manifest({ nodes: [row] }, [{ id: idOf(1), payload: { conditions: bag } }])).success).toBe(true);
  });

  it('an overlong note fails its own verb, not the whole batch', () => {
    const payload = { id: idOf(1), entry_date: '2026-06-12', content: 'x'.repeat(MAX_JOURNAL_CONTENT_LENGTH + 1) };
    expect(uploadRequestSchema.safeParse(upload(payload, 'journal.write')).success).toBe(true);
    expect(COMMAND_SCHEMAS['journal.write'].safeParse(payload).success).toBe(false);
  });

  it('a manifest has a budget of values over all its rows', () => {
    expect(jsonLimitViolation([[1, 2], [3, 4]], { ...MANIFEST_JSON_LIMITS, nodes: 5 })).toMatch(/more than 5/);
  });
});

describe('V-05 — a `matches` pattern cannot hold up the event loop', () => {
  const titled = (title: string) => {
    const task = makeNode({ id: idOf(2), node_type: 'task', title });
    return { task, ctx: buildFactContext({ nodes: [task] }) };
  };
  const matching = (value: string) => ({ fact: 'node.title', op: 'matches', value });

  it.each(['a*a*a*a*b', '.*.*.*.*x$', '\\w+\\w+\\w+\\d$', '.*a.*b.*c$', '\\s*\\s*\\s*x', '[a-z]*[a-y]*[a-x]*[0-9]'])(
    'runs %s over the longest subject in linear time',
    (pattern) => {
      const { task, ctx } = titled('a'.repeat(MAX_MATCHES_SUBJECT_LENGTH));
      const started = performance.now();
      expect(evalPredicate(matching(pattern), task, ctx, NOW)).toBe('false');
      // a backtracking engine needs from a minute to years for these
      expect(performance.now() - started).toBeLessThan(1_000);
    },
  );

  it('refuses a backreference by name as well as by number', () => {
    expect(unsafeMatchesPatternReason('(?<x>a+)\\k<x>')).toMatch(/backreference/);
    expect(unsafeMatchesPatternReason('(a)\\1')).toMatch(/backreference/);
  });

  it('bounds how much a pattern may repeat', () => {
    expect(unsafeMatchesPatternReason('a?'.repeat(MAX_MATCHES_QUANTIFIERS))).toBeNull();
    expect(unsafeMatchesPatternReason('a?'.repeat(MAX_MATCHES_QUANTIFIERS + 1))).toMatch(/repeats more than/);
    expect(unsafeMatchesPatternReason('a{0,900}b')).toMatch(/counted repeats/);
    expect(unsafeMatchesPatternReason('a{100}b{100}c{100}')).toMatch(/counted repeats/);
  });

  it('reads patterns as JavaScript did', () => {
    const cases: [string, string, boolean][] = [
      ['^deploy', 'Deploy the site', true],
      ['urgent|important', 'An IMPORTANT one', true],
      ['\\bfoo\\b', 'food', false],
      ['report-\\d{4}', 'Report-2026', true],
      ['(?<kind>fix|feat): .+', 'feat: it', true],
      ['caf\\u00e9', 'Le café', true],
      ['a\\\\u0041', 'a\\u0041', true], // an escaped backslash, then the letters
      ['[\\d-]+$', '2026-06', true],
      ['é', 'CAFÉ', true],
    ];
    for (const [pattern, title, expected] of cases) {
      const { task, ctx } = titled(title);
      expect(new RegExp(pattern, 'i').test(title), pattern).toBe(expected);
      expect(evalPredicate(matching(pattern), task, ctx, NOW), pattern).toBe(expected ? 'true' : 'false');
    }
  });

  it('a blocker rule is checked when it is written', () => {
    const fine = { scope: { node_types: ['task'] }, predicate: { fact: 'weather.precip_prob', op: 'gt', value: 0.5 } };
    expect(validateBlockerRule(fine).ok).toBe(true);
    expect(validateBlockerRule({ scope: {}, predicate: { all: [] } }).ok).toBe(true);
    expect(validateBlockerRule({}).ok).toBe(true); // an update that changes neither
    const code = (candidate: Parameters<typeof validateBlockerRule>[0]) => {
      const result = validateBlockerRule(candidate);
      return result.ok ? null : result.error.code;
    };
    expect(code({ ...fine, predicate: { bogus: true } })).toBe('E_PARSE');
    expect(code({ ...fine, scope: { kind: 'all' } })).toBe('E_PARSE');
    expect(code({ predicate: matching('(a+)+$') })).toBe('E_PATTERN_TOO_LONG');
    expect(code({ predicate: { not: { any: [matching('(?<x>a)\\k<x>')] } } })).toBe('E_PATTERN_TOO_LONG');
  });
});

describe('V-06 — one trigger makes a bounded amount', () => {
  const FAN = 20;
  /** step-0 → 20 × step-1 → 400 × step-2 → … : no cycle, and 3.2 million tasks at depth 5. */
  const fanOut = (): AutomationRule[] =>
    Array.from({ length: 5 }, (_, level) =>
      makeAutomationRule({
        id: idOf(600 + level),
        trigger: level === 0 ? 'task_completed' : 'task_created',
        conditions: { fact: 'node.title', op: 'eq', value: `step-${level}` },
        actions: Array.from({ length: FAN }, (_action, slot) => ({ action: 'spawn_task', slot, template: { title: `step-${level + 1}` } })),
      }),
    );
  const seed = makeNode({ id: idOf(1), node_type: 'task', title: 'step-0', completed_at: '2026-06-12T14:00:00.000Z' });

  it('a fan-out stops at the cap, says so, and a re-run adds nothing', () => {
    const rules = fanOut();
    for (const rule of rules) expect(validateAutomationRule(rule, rules.filter((r) => r !== rule)).ok).toBe(true); // each is allowed
    const first = runAutomations({ trigger: { kind: 'task_completed', node: seed }, rules, rows: { nodes: [seed] } });
    expect(first.nodes).toHaveLength(MAX_TOTAL_SPAWNED_NODES);
    expect(first.limitReached).toBe(true);

    const again = runAutomations({ trigger: { kind: 'task_completed', node: seed }, rules, rows: { nodes: [seed, ...first.nodes], edges: first.edges } });
    expect(again.nodes).toHaveLength(0);
    expect(again.limitReached).toBe(true);
  });

  it('an ordinary run does not say it was cut', () => {
    const out = runAutomations({ trigger: { kind: 'task_completed', node: seed }, rules: fanOut().slice(0, 1), rows: { nodes: [seed] } });
    expect(out.nodes).toHaveLength(FAN);
    expect(out.limitReached).toBe(false);
  });

  const rule = (conditions: unknown, template: Record<string, unknown>): RuleCandidate => ({
    trigger: 'task_created',
    conditions,
    actions: [{ action: 'spawn_task', slot: 0, template: { title: 'made by a rule', ...template } }],
  });
  const codeOf = (candidate: RuleCandidate) => {
    const result = validateAutomationRule(candidate);
    return result.ok ? null : result.error.code;
  };

  it('a rule that copies the description it looks for triggers itself', () => {
    expect(codeOf(rule({ fact: 'node.description', op: 'eq', value: 'X' }, { description: '{trigger.description}' }))).toBe('E_RULE_SELF_TRIGGER');
    expect(codeOf(rule({ fact: 'node.description', op: 'eq', value: 'X' }, { description: 'Y' }))).toBeNull();
  });

  it.each([
    ['where the task sits', { fact: 'ancestor.type', op: 'eq', value: 'project' }],
    ['what it waits on', { fact: 'graph.unfinished_predecessors', op: 'gt', value: 0 }],
    ['the day', { fact: 'date.window', op: 'inside', value: { start: '2026-06-01', end: '2026-06-30' } }],
  ])('a condition on %s is not taken as unmet', (_, condition) => {
    expect(codeOf(rule(condition, {}))).toBe('E_RULE_SELF_TRIGGER');
    // and still allowed next to one the spawned task provably fails
    expect(codeOf(rule({ all: [condition, { fact: 'node.title', op: 'eq', value: 'something else' }] }, {}))).toBeNull();
  });

  it('repeating a placeholder cannot grow a text past its field', () => {
    const big = makeNode({ id: idOf(1), node_type: 'task', title: 't'.repeat(MAX_TITLE_LENGTH), description: 'd'.repeat(MAX_DESCRIPTION_LENGTH), completed_at: '2026-06-12T14:00:00.000Z' });
    const times = Math.floor(MAX_DESCRIPTION_LENGTH / '{trigger.description}'.length);
    expect(interpolate('{trigger.description}'.repeat(times), big)).toHaveLength(MAX_DESCRIPTION_LENGTH);
    const out = runAutomations({
      trigger: { kind: 'task_completed', node: big },
      rules: [
        makeAutomationRule({
          id: idOf(700),
          trigger: 'task_completed',
          conditions: { all: [] },
          actions: [{ action: 'spawn_task', slot: 0, template: { title: '{trigger.title}{trigger.description}', description: '{trigger.description}'.repeat(times) } }],
        }),
      ],
      rows: { nodes: [big] },
    });
    expect(out.nodes[0]!.title).toHaveLength(MAX_TITLE_LENGTH);
    expect(out.nodes[0]!.description).toHaveLength(MAX_DESCRIPTION_LENGTH);
  });

  it('a template is as bounded as the task it makes', () => {
    expect(spawnTaskTemplateSchema.safeParse({ title: 'x'.repeat(MAX_TITLE_LENGTH) }).success).toBe(true);
    for (const over of [{ title: 'x'.repeat(MAX_TITLE_LENGTH + 1) }, { title: 'x', description: 'x'.repeat(MAX_DESCRIPTION_LENGTH + 1) }, { title: 'x', due: 'x'.repeat(101) }, { title: 'x', lag_minutes: 2 ** 31 }]) {
      expect(spawnTaskTemplateSchema.safeParse(over).success).toBe(false);
    }
  });
});

describe('V-16 — a command name is one of ours, not something every object has', () => {
  it.each(['toString', 'constructor', 'valueOf', '__proto__', 'hasOwnProperty'])('%s is no command', (name) => {
    expect(isCommandName(name)).toBe(false);
  });
});

describe('V-20 — numbers and labels have ceilings', () => {
  const INT_MAX = 2_147_483_647;
  it.each([
    ['node.set_estimate', { id: idOf(1), estimate_minutes: 90 }, { estimate_minutes: INT_MAX + 1 }],
    ['edge.create', { id: idOf(1), predecessor_id: idOf(2), successor_id: idOf(3), lag_minutes: -60 }, { lag_minutes: -INT_MAX - 2 }],
    ['criterion.set_weight', { id: idOf(1), weight: 2.5 }, { weight: 1e308 }],
    ['habit.update', { id: idOf(1), daily_target_minutes: 120, mastery_target_hours: 10_000, level_thresholds_hours: [10, 100] }, { mastery_target_hours: INT_MAX + 1 }],
    ['habit.update', { id: idOf(1), level_thresholds_hours: [10] }, { level_thresholds_hours: Array.from({ length: 51 }, (_, i) => i) }],
    ['habit.update', { id: idOf(1), level_thresholds_hours: [10] }, { level_thresholds_hours: [100_001] }],
    ['layout.set_position', { diagram_id: idOf(1), node_id: idOf(2), x: -400.5, y: 12 }, { x: 1e300 }],
  ] as const)('%s', (name, fine, over) => {
    expect(COMMAND_SCHEMAS[name].safeParse(fine).success).toBe(true);
    expect(COMMAND_SCHEMAS[name].safeParse({ ...fine, ...over }).success).toBe(false);
  });

  it('a place has a short name, and so does a command', () => {
    expect(settingsUpdateSchema.safeParse({ weather_location: { lat: 1, lon: 2, label: 'x'.repeat(200) } }).success).toBe(true);
    expect(settingsUpdateSchema.safeParse({ weather_location: { lat: 1, lon: 2, label: 'x'.repeat(201) } }).success).toBe(false);
    expect(uploadRequestSchema.safeParse(upload({}, 'x'.repeat(101))).success).toBe(false);
  });
});
