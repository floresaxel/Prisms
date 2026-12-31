/** Projects › Decisions: what to work on first, by weighted criteria, and what that does to the dates. */
import {
  blockingMilestonesForProject,
  CRITERION_SOURCES,
  criterionScore,
  decisionFacts,
  DEFAULT_CRITERIA,
  DEFAULT_PLAN_HOURS,
  isCriterionSource,
  MAX_PLAN_HOURS,
  projectScores,
  readDecisionPlan,
  storeDecisionPlan,
  withBefore,
  withPinned,
  withUsedOrder,
  workOut,
  type DecisionPlan,
  type IsoDate,
  type ScoringInput,
} from '@prisms/core';
import { decision_boards, decision_criteria, decision_scores } from '@prisms/db';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';

import { defineTool, type ToolContext } from '../tool';
import { DAY, daySchema, hours, itemRef, parseDay, round, ToolError } from '../values';
import { isoRow, type World } from '../world';
import type { Command } from '../writer';

type Board = typeof decision_boards.$inferSelect;
type Criterion = typeof decision_criteria.$inferSelect;
type Score = typeof decision_scores.$inferSelect;
interface Boards {
  boards: Board[];
  criteria: Criterion[];
  scores: Score[];
}

async function load(c: ToolContext): Promise<Boards> {
  const mine = <T extends typeof decision_boards | typeof decision_criteria | typeof decision_scores>(t: T) => and(eq(t.user_id, c.userId), isNull(t.deleted_at));
  const [boards, criteria, scores] = await Promise.all([
    c.db.select().from(decision_boards).where(mine(decision_boards)),
    c.db.select().from(decision_criteria).where(mine(decision_criteria)),
    c.db.select().from(decision_scores).where(mine(decision_scores)),
  ]);
  const byAge = (a: { created_at: string; id: string }, b: { created_at: string; id: string }) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id < b.id ? -1 : 1);
  return { boards: boards.map(isoRow).sort(byAge), criteria: criteria.map(isoRow).sort(byAge), scores: scores.map(isoRow) };
}

/** The hours of a usual week: the last four, timers side by side counted once. */
function usualHours(w: World): number {
  const from = w.now - 28 * 86_400_000;
  const spans = w.entries.filter((e) => e.ended_at !== null && Date.parse(e.started_at) >= from).map((e) => [Date.parse(e.started_at), Date.parse(e.ended_at!)] as const).sort((a, b) => a[0] - b[0]);
  let worked = 0;
  let end = 0;
  for (const [a, b] of spans) {
    worked += Math.max(0, b - Math.max(a, end));
    end = Math.max(end, b);
  }
  const week = Math.round(worked / 3_600_000 / 4);
  return week >= 1 ? Math.min(MAX_PLAN_HOURS, week) : DEFAULT_PLAN_HOURS;
}

function scoring(w: World, all: Boards, board: Board): ScoringInput {
  const lastDayByTask = new Map<string, IsoDate>();
  for (const e of w.entries) {
    const d = w.dayOf(e.started_at);
    if (d > (lastDayByTask.get(e.task_id) ?? '')) lastDayByTask.set(e.task_id, d);
  }
  const criteria = all.criteria.filter((x) => x.board_id === board.id);
  const ids = new Set(criteria.map((x) => x.id));
  return {
    criteria: criteria.map((x) => ({ id: x.id, weight: x.weight, source: isCriterionSource(x.source) ? x.source : null })),
    given: new Map(all.scores.filter((s) => ids.has(s.criterion_id)).map((s) => [`${s.criterion_id}:${s.project_id}`, s.score])),
    facts: decisionFacts({ tree: w.tree, edges: w.edges, loggedByTask: w.logged, lastDayByTask, steps: w.stepsByTask, dayOf: (iso) => w.dayOf(iso) }),
    today: w.today,
    usualHours: usualHours(w),
  };
}

function boardView(w: World, all: Boards, board: Board): Record<string, unknown> {
  const input = scoring(w, all, board);
  const plan = readDecisionPlan(board.plan);
  const scores = projectScores(input);
  const out = workOut(input, plan, scores);
  const labels = all.criteria.filter((x) => x.board_id === board.id);
  const name = (id: string): string => input.facts.get(id)?.title ?? w.full.byId.get(id)?.title ?? id;
  return {
    id: board.id,
    title: board.title,
    criteria: labels.map((x) => ({ id: x.id, label: x.label, weight: x.weight, scored_from: isCriterionSource(x.source) ? x.source : 'your scores' })),
    hours_a_week: out.hours,
    hours_are: plan.hours === null ? 'what is usually logged' : 'set by hand',
    looks_to: out.until,
    order_by: plan.by,
    done_by_then: `${out.fit} of ${out.ids.length}`,
    order_in_use_since: plan.used ? w.time(plan.used.at) : null,
    order: out.ids.map((id, i) => {
      const f = input.facts.get(id)!;
      const run = out.byId.get(id)!;
      return {
        place: i + 1,
        project_id: id,
        title: f.title,
        score: scores.get(id) == null ? null : round(scores.get(id)!, 1),
        scores: Object.fromEntries(labels.map((x) => [x.label, criterionScore({ id: x.id, weight: x.weight, source: isCriterionSource(x.source) ? x.source : null }, id, input)]).filter(([, v]) => v !== undefined)),
        hours_left: f.leftMinutes === null ? null : hours(f.leftMinutes),
        due: f.due,
        would_end: run.endsOn,
        days_late: run.late || null,
        waits_on: f.waitsOn.map(name),
        // the board's order goes by links between projects; a milestone holds a project back all the same
        held_back_by: blockingMilestonesForProject(w.tree, w.ctx.edgeIndex, id).map((m) => `roadmap milestone "${m.name}": cannot start before it is reached, whatever its place here`),
        pinned: plan.pins.includes(id) || null,
        moved_up_for: out.lifted.has(id) ? name(out.lifted.get(id)!) : null,
      };
    }),
  };
}

function find(all: Boards, ref: string | undefined): Board {
  if (ref === undefined) {
    if (all.boards.length === 1) return all.boards[0]!;
    throw new ToolError(all.boards.length ? `Say which board: ${all.boards.map((b) => b.title).join(', ')}.` : 'There is no decision board yet. Make one with save_decision_board.');
  }
  const wanted = ref.trim().toLowerCase();
  const b = all.boards.find((x) => x.id === wanted) ?? all.boards.find((x) => x.title.trim().toLowerCase() === wanted);
  if (!b) throw new ToolError(`There is no decision board "${ref}". ${all.boards.length > 0 ? `There are: ${all.boards.map((x) => x.title).join(', ')}.` : 'There are none yet.'} save_decision_board without \`board\` makes one.`);
  return b;
}

export const getDecisionBoard = defineTool({
  name: 'get_decision_board',
  title: 'What to work on first',
  description: 'The open projects in the order a decision board puts them: their weighted scores, the hours left, and the day each would end at so many hours a week, late ones marked.',
  access: 'read',
  input: z.strictObject({ board: itemRef.optional().describe('Id or title. Default: the only one, or all of them in short.') }),
  async run(a, c) {
    const all = await load(c);
    if (a.board === undefined && all.boards.length !== 1) return { boards: all.boards.map((b) => ({ id: b.id, title: b.title })) };
    return boardView(c.world, all, find(all, a.board));
  },
});

export const saveDecisionBoard = defineTool({
  name: 'save_decision_board',
  title: 'Create or change a decision board',
  description:
    'Create a decision board (it starts with the criteria Impact, Deadline, Unblocks and Quick), or change how one works things out: the hours a week, the day it looks to, what is kept on top, and what goes before what. `use_order` puts its present order to use: Tasks, My Day and Analytics follow it.',
  access: 'write',
  commands: ['board.create', 'criterion.create', 'board.update'],
  input: z.strictObject({
    board: itemRef.optional(),
    title: z.string().trim().min(1).max(500).optional(),
    hours_a_week: z.number().int().min(1).max(MAX_PLAN_HOURS).nullable().optional().describe('null: what is usually logged.'),
    looks_to: daySchema.nullable().optional().describe(`${DAY}; null: four weeks ahead.`),
    order_by: z.enum(['score', 'date']).optional(),
    pin: z.array(itemRef).optional().describe('Projects to keep on top, the first one first.'),
    unpin: z.array(itemRef).optional(),
    put_before: z.array(z.strictObject({ first: itemRef, then: itemRef })).optional().describe('One project before another, whatever their scores.'),
    clear_hand_order: z.boolean().optional().describe('Drop every pin and put_before.'),
    use_order: z.literal(true).optional(),
  }),
  async run(a, c) {
    const { world: w, write } = c;
    const before = await load(c);
    let board = a.board === undefined ? null : find(before, a.board);
    if (!board) {
      if (!a.title) throw new ToolError('A new board needs a title. To change one, say which with `board`.');
      const id = write.newId();
      await write.run({ name: 'board.create', payload: { id, title: a.title } }, ...DEFAULT_CRITERIA.map((x): Command => ({ name: 'criterion.create', payload: { id: write.newId(), board_id: id, label: x.label, weight: x.weight, ...(x.source ? { source: x.source } : {}) } })));
      board = find(await load(c), id);
    }
    const project = (ref: string): string => w.item(ref, ['project']).id;
    const was = readDecisionPlan(board.plan);
    let plan: DecisionPlan = was;
    if (a.clear_hand_order) plan = { ...plan, pins: [], before: [] };
    if (a.hours_a_week !== undefined) plan = { ...plan, hours: a.hours_a_week };
    if (a.looks_to !== undefined) {
      const until = a.looks_to === null ? null : parseDay(a.looks_to, w.today);
      if (until !== null && until <= w.today) throw new ToolError('The day it looks to has to be ahead.');
      plan = { ...plan, until };
    }
    if (a.order_by !== undefined) plan = { ...plan, by: a.order_by };
    for (const p of [...(a.pin ?? [])].reverse()) plan = withPinned(plan, project(p), true);
    for (const p of a.unpin ?? []) plan = withPinned(plan, project(p), false);
    for (const x of a.put_before ?? []) plan = withBefore(plan, project(x.first), project(x.then));
    if (a.use_order) plan = withUsedOrder(plan, workOut(scoring(w, await load(c), board), plan).ids, new Date(w.now).toISOString());
    const patch = { ...(a.title !== undefined && a.title !== board.title ? { title: a.title } : {}), ...(plan !== was ? { plan: storeDecisionPlan(plan) } : {}) };
    if (Object.keys(patch).length > 0) await write.run({ name: 'board.update', payload: { id: board.id, ...patch } });
    const after = await load(c);
    return boardView(w, after, find(after, board.id));
  },
});

export const saveCriterion = defineTool({
  name: 'save_criterion',
  title: 'Add or change a criterion',
  description: 'Add a criterion to a decision board, or change the name or weight of one. Prisms can score it itself (`scored_from`), or it is scored by hand with set_scores. Remove one with delete_record.',
  access: 'write',
  commands: ['criterion.create', 'criterion.rename', 'criterion.set_weight'],
  input: z.strictObject({
    board: itemRef.optional(),
    criterion: z.string().max(200).optional().describe('Id or name of the one to change.'),
    label: z.string().trim().min(1).max(200).optional(),
    weight: z.number().positive().max(100).optional(),
    scored_from: z.enum(CRITERION_SOURCES).optional().describe('For a new one. Leave out to score it by hand.'),
  }),
  async run(a, c) {
    const { write } = c;
    const all = await load(c);
    const board = find(all, a.board);
    if (a.criterion === undefined) {
      if (!a.label) throw new ToolError('A new criterion needs a label.');
      await write.run({ name: 'criterion.create', payload: { id: write.newId(), board_id: board.id, label: a.label, weight: a.weight ?? 1, ...(a.scored_from ? { source: a.scored_from } : {}) } });
    } else {
      const x = criterionOf(all, board, a.criterion);
      if (a.scored_from !== undefined && a.scored_from !== x.source) throw new ToolError('What a criterion is scored from is set when it is made. Add a new one and delete this one.');
      const commands: Command[] = [];
      if (a.label !== undefined && a.label !== x.label) commands.push({ name: 'criterion.rename', payload: { id: x.id, label: a.label } });
      if (a.weight !== undefined && a.weight !== x.weight) commands.push({ name: 'criterion.set_weight', payload: { id: x.id, weight: a.weight } });
      if (commands.length === 0) throw new ToolError('Nothing to change.');
      await write.run(...commands);
    }
    const after = await load(c);
    return boardView(c.world, after, find(after, board.id));
  },
});

function criterionOf(all: Boards, board: Board, ref: string): Criterion {
  const own = all.criteria.filter((x) => x.board_id === board.id);
  const x = own.find((k) => k.id === ref.toLowerCase()) ?? own.find((k) => k.label.toLowerCase() === ref.trim().toLowerCase());
  if (!x) throw new ToolError(`"${board.title}" has no criterion "${ref}". It has: ${own.map((k) => k.label).join(', ')}.`);
  return x;
}

export const setScores = defineTool({
  name: 'set_scores',
  title: 'Score projects',
  description: 'Give projects a score from 0 to 10 on the criteria that are scored by hand (Impact, say).',
  access: 'write',
  idempotent: true,
  commands: ['score.set'],
  input: z.strictObject({ board: itemRef.optional(), scores: z.array(z.strictObject({ project: itemRef, criterion: z.string().max(200), score: z.number().min(0).max(10) })).min(1).max(100) }),
  async run(a, c) {
    const { world: w, write } = c;
    const all = await load(c);
    const board = find(all, a.board);
    const commands = a.scores.map((s): Command => {
      const x = criterionOf(all, board, s.criterion);
      if (isCriterionSource(x.source)) throw new ToolError(`"${x.label}" is scored by Prisms, not by hand.`);
      const project = w.item(s.project, ['project']);
      const had = all.scores.find((k) => k.criterion_id === x.id && k.project_id === project.id);
      return { name: 'score.set', payload: { id: had?.id ?? write.newId(), criterion_id: x.id, project_id: project.id, score: s.score } };
    });
    await write.run(...commands);
    const after = await load(c);
    return boardView(w, after, find(after, board.id));
  },
});

export const decideTools = [getDecisionBoard, saveDecisionBoard, saveCriterion, setScores];
