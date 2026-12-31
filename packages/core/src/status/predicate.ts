/**
 * The shared predicate AST evaluator (§9.2) — used by blocker rules here and
 * by automation conditions in the rules engine (s07).
 *
 * Tri-state logic: a leaf whose fact cannot be resolved (absent weather row
 * offline, unknown fact path, malformed AST) evaluates `unknown`, and
 * `unknown` propagates through all/any/not unless short-circuited. Blocker
 * rules treat a top-level `unknown` as NOT blocked, surfaced to the UI as
 * "unverified" (§9.2 graceful degradation, principle 5).
 *
 * Fact registry (resolvers read only synced rows — identical on device and
 * server):
 * - node.title | node.type | node.description     string
 * - node.start_date | node.due_date               IsoDate (unknown when null)
 * - node.estimate_minutes                         number (unknown when null)
 * - node.completed                                boolean
 * - node.habit_id                                 string (unknown when null)
 * - ancestor.type                                 string[] (existential ops)
 * - project.phase                                 phase of the nearest
 *                                                 ancestor-or-self project
 * - graph.unfinished_predecessors                 number
 * - date.window                                   today (§7.2 bucketed date)
 * - weather.<field> (key: template)               payload field of the
 *                                                 matching external_facts row
 *
 * Key templates interpolate `{today}` and `{block_date}`; an unresolvable
 * variable makes the leaf `unknown`.
 */
import { RE2JS } from 're2js';
import { z } from 'zod';

import type { BlockerRule, Node, NodeType } from '../domain/entities';
import { nodeTypeSchema } from '../domain/entities';
import {
  jsonValueSchema,
  MAX_JSON_DEPTH,
  uuidSchema,
  withinJsonLimits,
  type IsoDate,
  type JsonValue,
} from '../domain/primitives';
import { incomingEdges } from '../graph/dag';
import { ancestorsOf, findAncestor, getNode } from '../graph/tree';
import type { Instant } from '../time/instant';

import type { FactContext } from './context';
import { projectPhase } from './phase';

// --- AST schemas -------------------------------------------------------------

export const predicateOpSchema = z.enum([
  'eq',
  'ne',
  'gt',
  'gte',
  'lt',
  'lte',
  'matches',
  'inside',
  'outside',
]);
export type PredicateOp = z.infer<typeof predicateOpSchema>;

const conditionSchema = z.strictObject({
  fact: z.string().min(1),
  op: predicateOpSchema,
  value: jsonValueSchema.optional(),
  key: z.string().optional(),
});
export type PredicateCondition = z.infer<typeof conditionSchema>;

export type PredicateNode =
  | { all: PredicateNode[] }
  | { any: PredicateNode[] }
  | { not: PredicateNode }
  | PredicateCondition;

// all([]) ≡ 'true' and any([]) ≡ 'false' (vacuous truth) — `{all: []}` is the
// canonical "always" predicate for automation rules that fire unconditionally.
const predicateNodeSchema: z.ZodType<PredicateNode> = z.lazy(() =>
  z.union([
    z.strictObject({ all: z.array(predicateNodeSchema) }),
    z.strictObject({ any: z.array(predicateNodeSchema) }),
    z.strictObject({ not: predicateNodeSchema }),
    conditionSchema,
  ]),
);
/**
 * V-04: size and depth first, then the shape. The shape check calls itself once per
 * level, so on a deep enough AST it would overflow the stack instead of refusing it.
 * What passes is what a command may carry anyway (boundedJsonSchema).
 */
export const predicateSchema: z.ZodType<PredicateNode> = withinJsonLimits().pipe(predicateNodeSchema);
/** No parsed predicate is nested past this; the walkers below stop there too, whoever hands them one. */
const MAX_PREDICATE_DEPTH = MAX_JSON_DEPTH;

/**
 * Fact namespaces whose values come from an external provider (weather today;
 * future providers add their prefix here). External-fact-derived state is
 * advisory display only (§10.3, R19/V10): it must never gate command acceptance
 * and must never change a convergent outcome.
 */
export const EXTERNAL_FACT_PREFIXES = ['weather.'] as const;

const isExternalFact = (fact: string): boolean =>
  EXTERNAL_FACT_PREFIXES.some((prefix) => fact.startsWith(prefix));

function walkForExternalFact(node: PredicateNode, depth = 1): boolean {
  if (depth > MAX_PREDICATE_DEPTH) return false; // never evaluated either (evalNode)
  const below = (child: PredicateNode): boolean => walkForExternalFact(child, depth + 1);
  if ('all' in node) return node.all.some(below);
  if ('any' in node) return node.any.some(below);
  if ('not' in node) return below(node.not);
  return isExternalFact(node.fact);
}

/**
 * True if any leaf condition in `predicate` reads an external-fact namespace
 * (§10.3). Used to (a) exclude weather-reading blocker rules from the
 * acceptance-safe gate (`isBlockedForAcceptance`, status.ts) and (b) reject
 * automation conditions that reference external facts (they can never fire
 * server-side — S5-F10 — since jobs never load `external_facts`). A malformed
 * predicate parses to nothing and returns false (it cannot fire regardless).
 */
export function referencesExternalFacts(predicate: unknown): boolean {
  const parsed = parsePredicate(predicate);
  return parsed !== null && walkForExternalFact(parsed);
}

/** The predicate an untrusted AST spells, or null when it is malformed. */
export function parsePredicate(predicate: unknown): PredicateNode | null {
  const parsed = predicateSchema.safeParse(predicate);
  return parsed.success ? parsed.data : null;
}

/**
 * Max length of a `matches` regex pattern (§9.2, S3-F7). The pattern is untrusted,
 * user-authored input. The cap is enforced in two places: when a rule is written
 * (rules/validate.ts, automation and blocker rules alike) and when it is evaluated
 * (the `matches` case fails safe to `unknown` above the cap), so any already-stored
 * pattern is covered too.
 */
export const MAX_MATCHES_PATTERN_LENGTH = 200;

/**
 * SEC-4/F2: the longest subject a `matches` pattern is tested against.
 *
 * Even a backtracking-free pattern costs O(subject); descriptions run to 20k
 * characters and a rule is re-evaluated for every task on every status pass.
 * Truncating bounds that per-evaluation cost. A rule matching beyond 4k of a
 * single field is not a use case we support.
 */
export const MAX_MATCHES_SUBJECT_LENGTH = 4_096;

/**
 * V-05: how much repeating one pattern may ask for. The engine is linear in the
 * subject, but its work for each character grows with the pattern once every `{n,m}`
 * is written out, so `x{1,900}` a few times over would still be slow.
 */
export const MAX_MATCHES_QUANTIFIERS = 20;
export const MAX_MATCHES_REPEAT_TOTAL = 200;

interface Quantifier {
  /** Index just past it. */
  end: number;
  /** How many copies of what it repeats the engine writes out. */
  copies: number;
}

/** The quantifier at `i`, or null when there isn't one. */
function quantifierAt(pattern: string, i: number): Quantifier | null {
  const ch = pattern[i];
  let end: number;
  let copies = 1;
  if (ch === '*' || ch === '+' || ch === '?') {
    end = i + 1;
  } else if (ch === '{') {
    const close = pattern.indexOf('}', i);
    if (close === -1) return null; // a literal '{', not a quantifier
    const counts = /^\{(\d+)(?:,(\d*))?\}$/.exec(pattern.slice(i, close + 1));
    if (counts === null) return null;
    copies = Math.max(Number(counts[1]), Number(counts[2] ?? 0));
    end = close + 1;
  } else {
    return null;
  }
  // absorb a lazy/possessive marker so it isn't re-read as another quantifier
  if (pattern[end] === '?' || pattern[end] === '+') end += 1;
  return { end, copies };
}

/**
 * The regex engine a `matches` pattern runs on (V-05): RE2, which never backtracks.
 * JavaScript's own does, with NO timeout, so `(a+)+$` against a moderately long
 * subject runs effectively forever and pegs the single event loop every user on the
 * node shares; and `.*.*.*x`, which has no group to look suspicious, is nearly as bad.
 * No check of the pattern's shape catches every such pattern. An engine whose time is
 * linear in the subject does not have to.
 *
 * `\\uXXXX` is spelled `\\x{XXXX}` there. Throws on what it does not know.
 */
const compileMatches = (pattern: string): RE2JS =>
  RE2JS.compile(
    pattern.replace(/\\(?:u([0-9a-fA-F]{4})|[^])/g, (whole, hex: string | undefined) => (hex === undefined ? whole : `\\x{${hex}}`)),
    RE2JS.CASE_INSENSITIVE,
  );

/**
 * SEC-4/F2: why `pattern` is not safe to run, or null when it is.
 *
 * The first line of defence is the engine (compileMatches, above). This stays in
 * front of it, and admits only a conservative subset:
 *   - no backreference, by number or by name (no linear engine has them),
 *   - no lookaround (can hide a quantified sub-pattern),
 *   - no star height > 1: a quantifier inside a quantified group — `(a+)+`,
 *   - no alternation inside a quantified group — `(a|a)*`,
 *   - a bounded amount of repeating (MAX_MATCHES_QUANTIFIERS, MAX_MATCHES_REPEAT_TOTAL).
 *
 * Ordinary rule patterns (`^Deploy`, `urgent|important`, `\bfoo\b`, `[A-Z]+`,
 * `report-\d{4}`) are unaffected. False rejections are acceptable here; a false
 * ACCEPT is an outage.
 */
export function unsafeMatchesPatternReason(pattern: string): string | null {
  if (pattern.length > MAX_MATCHES_PATTERN_LENGTH) {
    return `it exceeds ${MAX_MATCHES_PATTERN_LENGTH} characters`;
  }

  interface Frame { quantified: boolean; alternation: boolean }
  const stack: Frame[] = [];
  let frame: Frame = { quantified: false, alternation: false };
  let i = 0;
  let quantifiers = 0;
  let copies = 0;
  const quantifierEnd = (at: number): number | null => {
    const q = quantifierAt(pattern, at);
    if (q === null) return null;
    quantifiers += 1;
    copies += q.copies > 1 ? q.copies : 0;
    return q.end;
  };

  while (i < pattern.length) {
    const ch = pattern[i]!;

    if (ch === '\\') {
      const next = pattern[i + 1];
      if (next !== undefined && next >= '1' && next <= '9') return 'it uses a backreference';
      if (next === 'k') return 'it uses a backreference';
      i += 2;
      continue;
    }

    // A character class is a single atom; a quantifier on it is harmless.
    if (ch === '[') {
      i += 1;
      while (i < pattern.length && pattern[i] !== ']') i += pattern[i] === '\\' ? 2 : 1;
      i += 1;
      const q = quantifierEnd(i);
      if (q !== null) { frame.quantified = true; i = q; }
      continue;
    }

    if (ch === '(') {
      if (/^\(\?<?[=!]/.test(pattern.slice(i, i + 4))) return 'it uses lookaround';
      stack.push(frame);
      frame = { quantified: false, alternation: false };
      i += 1;
      if (pattern.startsWith('?:', i)) i += 2;
      else if (pattern[i] === '?' && pattern[i + 1] === '<') {
        while (i < pattern.length && pattern[i] !== '>') i += 1;
        i += 1;
      }
      continue;
    }

    if (ch === ')') {
      const body = frame;
      const parent = stack.pop();
      if (parent === undefined) return 'its groups are unbalanced';
      const q = quantifierEnd(i + 1);
      if (q !== null) {
        // The dangerous shapes: a repeated group whose body can itself repeat,
        // or whose branches can match the same input.
        if (body.quantified) return 'it nests a quantifier inside a repeated group (e.g. "(a+)+")';
        if (body.alternation) return 'it puts an alternation inside a repeated group (e.g. "(a|a)*")';
        parent.quantified = true;
        i = q;
      } else {
        parent.quantified ||= body.quantified;
        parent.alternation ||= body.alternation;
        i += 1;
      }
      frame = parent;
      continue;
    }

    if (ch === '|') { frame.alternation = true; i += 1; continue; }

    const q = quantifierEnd(i);
    if (q !== null) { frame.quantified = true; i = q; continue; }

    i += 1;
  }

  if (stack.length > 0) return 'its groups are unbalanced';
  if (quantifiers > MAX_MATCHES_QUANTIFIERS) return `it repeats more than ${MAX_MATCHES_QUANTIFIERS} parts`;
  if (copies > MAX_MATCHES_REPEAT_TOTAL) return `its counted repeats add up to more than ${MAX_MATCHES_REPEAT_TOTAL}`;

  try {
    compileMatches(pattern);
  } catch {
    return 'it is not a valid regular expression';
  }
  return null;
}

/**
 * True if any `matches` leaf carries a pattern that is overlong or not
 * linear-time-safe (S3-F7 + SEC-4/F2). A malformed predicate parses to nothing →
 * false (it can't evaluate regardless).
 */
export function hasUnsafeMatchesPattern(predicate: unknown): boolean {
  return firstUnsafeMatchesReason(predicate) !== null;
}

function walkForReason(node: PredicateNode, depth = 1): string | null {
  if (depth > MAX_PREDICATE_DEPTH) return 'it is nested too deep';
  const first = (nodes: readonly PredicateNode[]): string | null => nodes.reduce<string | null>((found, n) => found ?? walkForReason(n, depth + 1), null);
  if ('all' in node) return first(node.all);
  if ('any' in node) return first(node.any);
  if ('not' in node) return walkForReason(node.not, depth + 1);
  if (node.op !== 'matches' || typeof node.value !== 'string') return null;
  return unsafeMatchesPatternReason(node.value);
}

/** Why the first unsafe `matches` leaf was rejected — for an actionable authoring error. */
export function firstUnsafeMatchesReason(predicate: unknown): string | null {
  const parsed = predicateSchema.safeParse(predicate);
  return parsed.success ? walkForReason(parsed.data) : null;
}

/**
 * blocker_rules.scope (§6.0): which nodes a rule applies to. All fields
 * optional; omitted node_types defaults to tasks only.
 */
export const blockerScopeSchema = z.strictObject({
  node_types: z.array(nodeTypeSchema).min(1).optional(),
  subtree_of: uuidSchema.optional(),
});
export type BlockerScope = z.infer<typeof blockerScopeSchema>;

// --- evaluation --------------------------------------------------------------

export type TriBool = 'true' | 'false' | 'unknown';

export interface PredicateInterpolation {
  /** Set when evaluating in a block context (scheduler, §9.2 example). */
  block_date?: IsoDate;
  /**
   * Facts to answer `unknown`, whatever the context says. For asking what COULD hold
   * of a node that is not in its place yet (rules/validate.ts).
   */
  unresolved?: ReadonlySet<string>;
}

type FactValue = string | number | boolean;
type ResolvedFact =
  | { kind: 'value'; value: FactValue }
  | { kind: 'multi'; values: FactValue[] }
  | { kind: 'unknown' };

const UNKNOWN: ResolvedFact = { kind: 'unknown' };
const value = (v: FactValue): ResolvedFact => ({ kind: 'value', value: v });

function interpolateKey(
  template: string,
  today: IsoDate,
  interp: PredicateInterpolation,
): string | undefined {
  if (template === '{today}') return today; // what nearly every rule asks for
  let unresolved = false;
  const out = template.replace(/\{(\w+)\}/g, (_, name: string) => {
    if (name === 'today') return today;
    if (name === 'block_date' && interp.block_date !== undefined) {
      return interp.block_date;
    }
    unresolved = true;
    return '';
  });
  return unresolved ? undefined : out;
}

function resolveFact(
  condition: PredicateCondition,
  subject: Node,
  ctx: FactContext,
  now: Instant,
  interp: PredicateInterpolation,
): ResolvedFact {
  const { fact } = condition;
  if (interp.unresolved?.has(fact)) return UNKNOWN;

  if (fact.startsWith('weather.')) {
    const field = fact.slice('weather.'.length);
    const keyTemplate = condition.key ?? '{today}';
    const key = interpolateKey(keyTemplate, ctx.today(now), interp);
    if (key === undefined) return UNKNOWN;
    const row = ctx.weatherFact(key);
    if (!row) return UNKNOWN;
    const payload = row.payload;
    if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
      return UNKNOWN;
    }
    const fieldValue: JsonValue | undefined = payload[field];
    if (
      typeof fieldValue === 'string' ||
      typeof fieldValue === 'number' ||
      typeof fieldValue === 'boolean'
    ) {
      return value(fieldValue);
    }
    return UNKNOWN;
  }

  switch (fact) {
    case 'node.title':
      return value(subject.title);
    case 'node.type':
      return value(subject.node_type);
    case 'node.description':
      return value(subject.description);
    case 'node.start_date':
      return subject.start_date === null ? UNKNOWN : value(subject.start_date);
    case 'node.due_date':
      return subject.due_date === null ? UNKNOWN : value(subject.due_date);
    case 'node.estimate_minutes':
      return subject.estimate_minutes === null
        ? UNKNOWN
        : value(subject.estimate_minutes);
    case 'node.completed':
      return value(subject.completed_at !== null);
    case 'node.habit_id':
      return subject.habit_id === null ? UNKNOWN : value(subject.habit_id);
    case 'ancestor.type':
      return {
        kind: 'multi',
        values: ancestorsOf(ctx.tree, subject.id).map((a) => a.node_type),
      };
    case 'project.phase': {
      const project =
        subject.node_type === 'project'
          ? subject
          : findAncestor(ctx.tree, subject.id, (a) => a.node_type === 'project');
      return project ? value(projectPhase(project.id, ctx, now)) : UNKNOWN;
    }
    case 'graph.unfinished_predecessors': {
      let count = 0;
      for (const edge of incomingEdges(ctx.edgeIndex, subject.id)) {
        const predecessor = getNode(ctx.tree, edge.predecessor_id);
        if (predecessor && predecessor.completed_at === null) count += 1;
      }
      return value(count);
    }
    case 'date.window':
      return value(ctx.today(now));
    default:
      return UNKNOWN;
  }
}

/**
 * The compiled regex of each `matches` leaf (null = not run: unsafe or invalid).
 * Keyed by the PARSED leaf, which nobody but this module holds.
 */
const patterns = new WeakMap<PredicateCondition, RE2JS | null>();

function patternOf(condition: PredicateCondition, expected: string): RE2JS | null {
  let pattern = patterns.get(condition);
  if (pattern === undefined) {
    // S3-F7 + SEC-4/F2: refuse to RUN a pattern outside the safe subset; fail safe
    // to 'unknown'. Rules are checked when they are written, but one stored before
    // that check existed still evaluates here.
    // (An invalid pattern is one of the reasons, so what is left compiles.)
    pattern = unsafeMatchesPatternReason(expected) === null ? compileMatches(expected) : null;
    patterns.set(condition, pattern);
  }
  return pattern;
}

const triNot = (v: TriBool): TriBool =>
  v === 'unknown' ? 'unknown' : v === 'true' ? 'false' : 'true';

function compareSingle(op: PredicateOp, fact: FactValue, condition: PredicateCondition): TriBool {
  const expected = condition.value;
  switch (op) {
    case 'eq':
    case 'ne': {
      if (expected === null || typeof expected === 'object') return 'unknown';
      if (expected === undefined) return 'unknown';
      const eq = fact === expected ? 'true' : 'false';
      return op === 'eq' ? eq : triNot(eq);
    }
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      const comparable =
        (typeof fact === 'number' && typeof expected === 'number') ||
        (typeof fact === 'string' && typeof expected === 'string');
      if (!comparable) return 'unknown';
      const f = fact as number | string;
      const e = expected as number | string;
      const result =
        op === 'gt' ? f > e : op === 'gte' ? f >= e : op === 'lt' ? f < e : f <= e;
      return result ? 'true' : 'false';
    }
    case 'matches': {
      if (typeof fact !== 'string' || typeof expected !== 'string') return 'unknown';
      const pattern = patternOf(condition, expected);
      if (pattern === null) return 'unknown';
      // Bound the subject too: even a safe pattern is O(subject), and this runs
      // per task per status pass.
      const subject = fact.length > MAX_MATCHES_SUBJECT_LENGTH ? fact.slice(0, MAX_MATCHES_SUBJECT_LENGTH) : fact;
      return pattern.test(subject) ? 'true' : 'false';
    }
    case 'inside':
    case 'outside': {
      if (typeof fact !== 'string') return 'unknown';
      if (expected === null || typeof expected !== 'object' || Array.isArray(expected)) {
        return 'unknown';
      }
      const start = expected['start'];
      const end = expected['end'];
      if (start !== undefined && typeof start !== 'string') return 'unknown';
      if (end !== undefined && typeof end !== 'string') return 'unknown';
      const inside =
        (start === undefined || fact >= start) && (end === undefined || fact <= end);
      const asTri: TriBool = inside ? 'true' : 'false';
      return op === 'inside' ? asTri : triNot(asTri);
    }
  }
}

/** Multi-valued facts (ancestor.type) quantify existentially; ne/outside are the negations. */
function compare(condition: PredicateCondition, fact: ResolvedFact): TriBool {
  const { op } = condition;
  if (fact.kind === 'unknown') return 'unknown';
  if (fact.kind === 'value') return compareSingle(op, fact.value, condition);

  const positiveOp: PredicateOp = op === 'ne' ? 'eq' : op === 'outside' ? 'inside' : op;
  let sawUnknown = false;
  for (const v of fact.values) {
    const r = compareSingle(positiveOp, v, condition);
    if (r === 'true') return op === 'ne' || op === 'outside' ? 'false' : 'true';
    if (r === 'unknown') sawUnknown = true;
  }
  if (sawUnknown) return 'unknown';
  return op === 'ne' || op === 'outside' ? 'true' : 'false';
}

function evalNode(
  node: PredicateNode,
  subject: Node,
  ctx: FactContext,
  now: Instant,
  interp: PredicateInterpolation,
  depth = 1,
): TriBool {
  if (depth > MAX_PREDICATE_DEPTH) return 'unknown';
  if ('all' in node) {
    let sawUnknown = false;
    for (const child of node.all) {
      const r = evalNode(child, subject, ctx, now, interp, depth + 1);
      if (r === 'false') return 'false';
      if (r === 'unknown') sawUnknown = true;
    }
    return sawUnknown ? 'unknown' : 'true';
  }
  if ('any' in node) {
    let sawUnknown = false;
    for (const child of node.any) {
      const r = evalNode(child, subject, ctx, now, interp, depth + 1);
      if (r === 'true') return 'true';
      if (r === 'unknown') sawUnknown = true;
    }
    return sawUnknown ? 'unknown' : 'false';
  }
  if ('not' in node) {
    return triNot(evalNode(node.not, subject, ctx, now, interp, depth + 1));
  }
  return compare(node, resolveFact(node, subject, ctx, now, interp));
}

/** Parses and evaluates an untrusted predicate AST; malformed → `unknown`. */
export function evalPredicate(
  predicate: unknown,
  subject: Node,
  ctx: FactContext,
  now: Instant,
  interp: PredicateInterpolation = {},
): TriBool {
  return evalParsedPredicate(parsePredicate(predicate), subject, ctx, now, interp);
}

/** `evalPredicate` for a predicate already parsed (`parsePredicate`; null = malformed → `unknown`). */
export function evalParsedPredicate(
  predicate: PredicateNode | null,
  subject: Node,
  ctx: FactContext,
  now: Instant,
  interp: PredicateInterpolation = {},
): TriBool {
  return predicate === null ? 'unknown' : evalNode(predicate, subject, ctx, now, interp);
}

const TASKS_ONLY: readonly NodeType[] = ['task'];

/** Malformed scope applies to nothing (fail-safe); omitted node_types = tasks. */
export function inScope(scope: unknown, subject: Node, ctx: FactContext): boolean {
  const parsed = blockerScopeSchema.safeParse(scope);
  return parsed.success && inParsedScope(parsed.data, subject, ctx);
}

function inParsedScope(scope: BlockerScope, subject: Node, ctx: FactContext): boolean {
  if (!(scope.node_types ?? TASKS_ONLY).includes(subject.node_type)) return false;
  const root = scope.subtree_of;
  return (
    root === undefined ||
    subject.id === root ||
    findAncestor(ctx.tree, subject.id, (a) => a.id === root) !== undefined
  );
}

/**
 * A blocker rule read once. Its scope and predicate are untrusted JSON, and
 * parsing them (and compiling a `matches` regex) for every task on every status
 * pass was most of what a rule cost.
 */
interface ReadRule {
  /** The JSON this was read from: a row holding anything else is read again. */
  readonly from: { readonly scope: unknown; readonly predicate: unknown };
  /** null = malformed: applies to nothing. */
  readonly scope: BlockerScope | null;
  /** null = malformed: `unknown` for whatever is in scope. */
  readonly predicate: PredicateNode | null;
  /** Whether it reads an external fact (weather). */
  readonly external: boolean;
}
const readRules = new WeakMap<BlockerRule, ReadRule>();

function readRule(rule: BlockerRule): ReadRule {
  const kept = readRules.get(rule);
  if (kept !== undefined && kept.from.scope === rule.scope && kept.from.predicate === rule.predicate) return kept;
  const scope = blockerScopeSchema.safeParse(rule.scope);
  const predicate = parsePredicate(rule.predicate);
  const read: ReadRule = {
    from: { scope: rule.scope, predicate: rule.predicate },
    scope: scope.success ? scope.data : null,
    predicate,
    external: predicate !== null && walkForExternalFact(predicate),
  };
  readRules.set(rule, read);
  return read;
}

export interface BlockerEvaluation {
  blocked: boolean;
  /** Rules that evaluated `true`. */
  blockedBy: readonly BlockerRule[];
  /** In-scope rules that evaluated `unknown` — UI shows e.g. "weather unverified". */
  unverified: readonly BlockerRule[];
}

/** What a subject no rule applies to gets: one answer for all of them. */
const NO_RULES: readonly BlockerRule[] = Object.freeze([]) as readonly BlockerRule[];
const NOT_BLOCKED: BlockerEvaluation = Object.freeze({ blocked: false, blockedBy: NO_RULES, unverified: NO_RULES });

export function evaluateBlockerRules(
  subject: Node,
  ctx: FactContext,
  now: Instant,
  interp: PredicateInterpolation = {},
  opts: { excludeExternalFacts?: boolean } = {},
): BlockerEvaluation {
  const rules = ctx.enabledBlockerRules();
  if (rules.length === 0) return NOT_BLOCKED;
  let blockedBy: BlockerRule[] | null = null;
  let unverified: BlockerRule[] | null = null;
  for (const rule of rules) {
    const read = readRule(rule);
    if (read.scope === null || !inParsedScope(read.scope, subject, ctx)) continue;
    // §10.3/R19: on the acceptance-safe path, a rule that reads any external
    // fact (weather) is skipped entirely — external state must never gate a
    // command. The full evaluation (display path) still surfaces it as
    // blocked/unverified. Skipping the whole rule (not just the weather leaf)
    // guarantees weather can never contribute to a rejection.
    if (opts.excludeExternalFacts && read.external) continue;
    const result = evalParsedPredicate(read.predicate, subject, ctx, now, interp);
    if (result === 'true') (blockedBy ??= []).push(rule);
    else if (result === 'unknown') (unverified ??= []).push(rule);
  }
  if (blockedBy === null && unverified === null) return NOT_BLOCKED;
  return { blocked: blockedBy !== null, blockedBy: blockedBy ?? NO_RULES, unverified: unverified ?? NO_RULES };
}
