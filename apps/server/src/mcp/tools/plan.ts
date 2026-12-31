/** The plan: visions, roadmaps (their outcomes, milestones and decisions), projects and task groups. */
import {
  decisionArchiver,
  decisionLosers,
  defaultRoadmapTerm,
  DURATION_UNITS,
  evaluateRoadmapMilestones,
  HORIZON_UNITS,
  isAsideProject,
  isArchivedProject,
  isPersonalVision,
  isProjectComplete,
  isVisionAchieved,
  MAX_ROADMAP_DECISIONS,
  MAX_ROADMAP_MILESTONES,
  nextAlternateTitle,
  outcomeMet,
  planRoadmapClone,
  PROJECT_REOPENED_AT,
  projectArchivedBy,
  readOutcomes,
  readProjectDetails,
  readRoadmapDecisions,
  readRoadmapMilestones,
  roadmapArchivedAt,
  roadmapExpiresOn,
  roadmapStanding,
  sanitizeProjectUrl,
  VISION_COLORS,
  firstFreeVisionColor,
  visionColorOf,
  withBudgetStrict,
  withCritical,
  withDurationEstimate,
  withOutcomes,
  withoutDecisionRef,
  withoutImplicitDefault,
  withProjectArchived,
  withProjectAside,
  withProjectDetails,
  withRoadmapDecisions,
  withRoadmapExpiry,
  withRoadmapMilestones,
  withTaskDefaults,
  wouldLoop,
  type FlowOutcome,
  type Node,
  type RoadmapDecision,
  type RoadmapMilestone,
  type VisionColor,
} from '@prisms/core';
import { diagram_layouts } from '@prisms/db';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';

import { archiveRoadmap, columnChanges, orderAfter, orderBetween, projectLinks, restoreRoadmap, roadmapFor, sameBag, setAttributes, stopTimersUnder, switchRoadmap } from '../actions';
import { defineTool, type ToolContext } from '../tool';
import { DAY, daySchema, ITEM, itemRef, page, parseDay, ToolError, without } from '../values';
import { wordFor, type World } from '../world';
import type { Command } from '../writer';
import { getItem, projectDetails } from './overview';

const title = z.string().trim().min(1).max(500);
const text = z.string().max(20_000);
const dayOrNull = daySchema.nullable().optional();
const day = (w: World, v: string | null | undefined): string | null | undefined => (v == null ? v : parseDay(v, w.today));
const count = (n: number, what: string): string => `${n} ${what}${n === 1 ? '' : 's'}`;
const answer = async (c: ToolContext, id: string) => getItem.run({ item: id }, { ...c, world: await c.fresh() });

// --- reading the plan ---------------------------------------------------------------------

export const getPlan = defineTool({
  name: 'get_plan',
  title: 'The whole plan',
  description: 'The plan as an outline: every vision, its roadmaps and their projects, with progress. Start here to see how things fit together or to find where something new belongs.',
  access: 'read',
  input: z.strictObject({
    vision: itemRef.optional().describe('Only this vision.'),
    include_tasks: z.boolean().default(false).describe('Also each project\'s open tasks.'),
    include_archived: z.boolean().default(false).describe('Also archived roadmaps and projects.'),
  }),
  async run({ vision, include_tasks, include_archived }, { world: w }) {
    const visions = vision ? [w.item(vision, ['vision'])] : w.visions();
    const project = (p: Node) => {
      // the outline already shows where it sits
      return { ...without(w.project(p), 'path'), tasks: include_tasks ? w.tasksUnder(p.id).filter((t) => t.completed_at === null).map((t) => ({ ref: w.short(t), title: t.title, status: w.status(t), due: t.due_date })) : null };
    };
    const roadmaps = visions.flatMap((v) => w.children(v.id, true));
    const archived = { roadmaps: roadmaps.filter((r) => roadmapArchivedAt(r) !== null).length, projects: roadmaps.flatMap((r) => w.children(r.id, true)).filter((p) => isArchivedProject(p)).length };
    return {
      // said either way: that nothing is archived is an answer too
      archived: include_archived ? archived : null,
      left_out: !include_archived && archived.roadmaps + archived.projects > 0 ? `${count(archived.roadmaps, 'archived roadmap')} and ${count(archived.projects, 'archived project')}: include_archived shows them` : null,
      visions: visions.map((v) => ({
        id: v.id,
        title: v.title,
        personal: isPersonalVision(v) || null,
        percent_done: w.percent(v.id),
        achieved: isVisionAchieved(w.full, v.id) || null,
        roadmaps: w
          .children(v.id, true)
          .filter((r) => include_archived || roadmapArchivedAt(r) === null)
          .map((r) => ({
            id: r.id,
            title: w.title(r),
            standing: roadmapStanding(w.full, r),
            expires_on: roadmapExpiresOn(r),
            percent_done: w.percent(r.id),
            projects: w.children(r.id, include_archived).filter((p) => p.node_type === 'project').map(project),
          })),
        habits: w.habits.filter((h) => h.vision_id === v.id).map((h) => h.title),
      })),
    };
  },
});

export const listProjects = defineTool({
  name: 'list_projects',
  title: 'List projects',
  description: 'Projects with their phase, progress, dates, hours budget and what is left, filtered and sorted. For one project in full use get_item.',
  access: 'read',
  input: z.strictObject({
    vision: itemRef.optional(),
    roadmap: itemRef.optional(),
    phase: z.array(z.enum(['idle', 'planned', 'executing', 'completed'])).optional().describe('Default: all but completed.'),
    tag: z.string().max(40).optional(),
    due_by: daySchema.optional().describe(`Due on or before this day. ${DAY}`),
    set_aside: z.boolean().optional().describe('true: only projects set aside; false: leave them out.'),
    include_archived: z.boolean().default(false),
    sort: z.enum(['plan', 'due', 'progress', 'title']).default('plan'),
    limit: z.number().int().min(1).max(200).default(50),
    offset: z.number().int().min(0).default(0),
  }),
  async run(a, { world: w }) {
    const vision = a.vision ? w.item(a.vision, ['vision']) : null;
    const roadmap = a.roadmap ? w.item(a.roadmap, ['roadmap']) : null;
    const by = a.due_by ? parseDay(a.due_by, w.today) : null;
    const phases = a.phase ?? ['idle', 'planned', 'executing'];
    const rows: { p: Node; v: Record<string, unknown> }[] = [];
    // what the defaults leave out is said: a list without them reads as all there is
    const leftOut = { completed: 0, archived: 0 };
    // in plan order: vision by vision, roadmap by roadmap
    for (const v of w.visions()) {
      if (vision && v.id !== vision.id) continue;
      for (const r of w.children(v.id, true)) {
        if (roadmap && r.id !== roadmap.id) continue;
        for (const p of w.children(r.id, true)) {
          if (p.node_type !== 'project') continue;
          if (by !== null && (p.due_date === null || p.due_date > by)) continue;
          const d = readProjectDetails(p.attributes);
          if (a.tag && !d.tags.includes(a.tag.trim().toLowerCase().replace(/^#/, ''))) continue;
          if (a.set_aside !== undefined && isAsideProject(p) !== a.set_aside) continue;
          const view = w.project(p);
          const wanted = (phases as string[]).includes(view['phase'] as string);
          if (!a.include_archived && (w.hidden.has(p.id) || roadmapArchivedAt(r) !== null)) {
            if (wanted) leftOut.archived += 1;
            continue;
          }
          if (!wanted) {
            if (!a.phase) leftOut.completed += 1;
            continue;
          }
          rows.push({ p, v: { ...view, status_note: d.statusNote, tags: d.tags, set_aside: isAsideProject(p) || null } });
        }
      }
    }
    const far = '9999';
    if (a.sort === 'due') rows.sort((x, y) => ((x.p.due_date ?? far) < (y.p.due_date ?? far) ? -1 : 1));
    if (a.sort === 'progress') rows.sort((x, y) => (y.v['percent_done'] as number) - (x.v['percent_done'] as number));
    if (a.sort === 'title') rows.sort((x, y) => x.p.title.localeCompare(y.p.title));
    const { items, ...rest } = page(rows, a.limit, a.offset);
    const more = [leftOut.completed > 0 ? `${leftOut.completed} completed (ask for them with phase)` : null, leftOut.archived > 0 ? `${leftOut.archived} archived (include_archived)` : null].filter(Boolean);
    return { projects: items.map((r) => r.v), ...rest, left_out: more.join(', ') };
  },
});

type Spots = ReadonlyMap<string, { x: number; y: number }>;

/** Where the user (or an assistant) put the cards of a roadmap's Free flow picture. */
async function cardSpots(c: Pick<ToolContext, 'db' | 'userId'>, roadmapId: string): Promise<Spots> {
  const rows = await c.db
    .select()
    .from(diagram_layouts)
    .where(and(eq(diagram_layouts.user_id, c.userId), eq(diagram_layouts.diagram_id, roadmapId), isNull(diagram_layouts.deleted_at)));
  return new Map(rows.map((l) => [l.node_id, { x: Math.round(l.x), y: Math.round(l.y) }]));
}

function roadmapView(w: World, r: Node, spots?: Spots): Record<string, unknown> {
  const projects = w.children(r.id, true).filter((p) => p.node_type === 'project' && !isArchivedProject(p));
  const name = (id: string) => {
    const n = w.full.byId.get(id);
    return n ? { id, title: n.title } : null;
  };
  const names = (ids: readonly string[]) => ids.map(name).filter(Boolean);
  const outcomes = readOutcomes(r.attributes);
  const milestones = readRoadmapMilestones(r.attributes);
  const evals = evaluateRoadmapMilestones(w.full, w.ctx.edgeIndex, r);
  const links = projectLinks(w, r.id);
  return {
    id: r.id,
    title: w.title(r),
    vision: name(r.parent_id ?? ''),
    standing: roadmapStanding(w.full, r),
    expires_on: roadmapExpiresOn(r),
    description: r.description,
    percent_done: w.percent(r.id),
    outcomes: outcomes.map((o) => {
      const by = projects.filter((p) => readProjectDetails(p.attributes).outcomeId === o.id);
      const done = by.filter((p) => isProjectComplete(w.full, p.id)).length;
      const vision = o.visionId ? w.full.byId.get(o.visionId) : undefined;
      const driver = vision ? { visionId: vision.id, title: vision.title, achieved: isVisionAchieved(w.full, vision.id) } : null;
      return { id: o.id, name: o.name, statement: o.statement, measure: o.measure, critical: o.critical || null, waits_on_vision: driver ? driver.title : null, delivered_by: names(by.map((p) => p.id)), true_now: outcomeMet(by.length, done, driver) };
    }),
    milestones: evals.milestones.map((m) => ({
      id: m.milestone.id,
      name: m.milestone.name,
      blocking: m.milestone.blocking,
      projects: names(m.memberProjectIds),
      reached: m.satisfied,
      then: m.milestone.afterIds.flatMap((id): unknown[] => {
        const next = milestones.find((x) => x.id === id);
        return next ? [{ id, milestone: next.name }] : names([id]);
      }),
      holding_up: m.currentlyBlocking ? names(m.downstreamProjectIds) : null,
    })),
    decisions: readRoadmapDecisions(r.attributes).map((d) => ({
      id: d.id,
      question: d.question,
      comes_after: names(d.fromIds),
      a: { label: d.a.label, projects: names(d.a.ids) },
      b: { label: d.b.label, projects: names(d.b.ids) },
      loops_back_from: names(d.backIds),
      chosen: d.chosen,
      decided_at: d.decidedAt ? w.time(d.decidedAt) : null,
      archived_by_it: names(d.archivedIds),
    })),
    projects: projects.map((p) => ({ ...w.project(p), path: null, comes_after: names(links.filter((l) => l.to === p.id).map((l) => l.from)), delivers: outcomes.find((o) => o.id === readProjectDetails(p.attributes).outcomeId)?.name, card_at: spots?.get(p.id) })),
  };
}

export const getRoadmap = defineTool({
  name: 'get_roadmap',
  title: 'One roadmap',
  description: 'A roadmap in full: its outcomes and what delivers them, its milestones and what they hold up, its open and taken decisions, and its projects in order with what each comes after and where its card was put on the picture (`card_at`; without one the app places it).',
  access: 'read',
  input: z.strictObject({ roadmap: itemRef.describe(`A roadmap, or a vision for its current one: ${ITEM}.`) }),
  async run({ roadmap }, c) {
    const { world: w } = c;
    const n = w.item(roadmap, ['roadmap', 'vision']);
    if (n.node_type === 'roadmap') return roadmapView(w, n, await cardSpots(c, n.id));
    const current = w.children(n.id, true).find((r) => roadmapStanding(w.full, r) === 'current');
    if (!current) throw new ToolError(`The vision "${n.title}" has no roadmap yet. Make one with save_roadmap.`);
    return roadmapView(w, current, await cardSpots(c, current.id));
  },
});

// --- visions -------------------------------------------------------------------------------

export const saveVision = defineTool({
  name: 'save_vision',
  title: 'Create or change a vision',
  description: 'Create a vision (a long-term direction, at most 10 besides Personal), or change one by giving `vision`. Only the fields given change.',
  access: 'write',
  commands: ['node.create', 'node.rename', 'node.set_description', 'node.set_attributes'],
  input: z.strictObject({
    vision: itemRef.optional().describe('The vision to change. Leave out to create one.'),
    title: title.optional(),
    description: text.optional(),
    color: z.enum(VISION_COLORS as unknown as [string, ...string[]]).optional().describe('Default for a new one: a color no other vision has.'),
    horizon: z
      .strictObject({ amount: z.number().int().min(1).max(10), unit: z.enum(HORIZON_UNITS) })
      .nullable()
      .optional()
      .describe('Roughly how far off it is, for example 3 years. No date.'),
  }),
  async run(a, c) {
    const { world: w, write } = c;
    const patch = (from: Readonly<Record<string, unknown>>): Record<string, unknown> => {
      const next = { ...from };
      if (a.color !== undefined) next['color'] = a.color;
      if (a.horizon !== undefined) {
        if (a.horizon === null) delete next['horizon'];
        else next['horizon'] = a.horizon;
      }
      return next;
    };
    if (a.vision === undefined) {
      if (!a.title) throw new ToolError('A new vision needs a title.');
      const others = w.visions().filter((v) => !isPersonalVision(v));
      const id = write.newId();
      const attributes = patch({ color: firstFreeVisionColor(others.map((v) => visionColorOf(v))) satisfies VisionColor });
      await write.run({ name: 'node.create', payload: { id, node_type: 'vision', title: a.title, sort_order: orderAfter(others), ...(a.description ? { description: a.description } : {}), attributes } });
      return answer(c, id);
    }
    const v = w.item(a.vision, ['vision']);
    if (a.color !== undefined && isPersonalVision(v)) throw new ToolError('The Personal vision is always gray.');
    const next = patch(v.attributes);
    await write.run(...columnChanges(v, a), ...(sameBag(next, v.attributes) ? [] : [setAttributes(v.id, next)]));
    return answer(c, v.id);
  },
});

// --- roadmaps ------------------------------------------------------------------------------

/** The roadmaps of its vision that making `id` current put away: it is the user's plan until then, so it is said. */
function putAway(before: World, now: World, id: string): string[] {
  const parent = now.full.byId.get(id)?.parent_id ?? null;
  return now
    .children(parent, true)
    .filter((r) => r.id !== id && roadmapArchivedAt(r) !== null && roadmapArchivedAt(before.full.byId.get(r.id)) === null)
    .map((r) => now.title(r));
}

export const saveRoadmap = defineTool({
  name: 'save_roadmap',
  title: 'Create or change a roadmap',
  description:
    'Create a roadmap under a vision, or change one by giving `roadmap`: its title, description, expiry, or standing. A vision has one current roadmap; making another current archives the one it replaces, and archived work leaves every list until it is restored. `copy_of` makes an alternate: a full copy of a roadmap (projects, tasks, links, outcomes) to plan another way there.',
  access: 'write',
  commands: ['node.create', 'node.rename', 'node.set_description', 'node.set_attributes', 'edge.create', 'step.add', 'timer.clock_out'],
  input: z.strictObject({
    roadmap: itemRef.optional().describe('The roadmap to change. Leave out to create one.'),
    vision: itemRef.optional().describe('For a new roadmap: the vision it is for.'),
    copy_of: itemRef.optional().describe('For a new roadmap: copy this one as an alternate under the same vision.'),
    title: title.optional(),
    description: text.optional(),
    expires_on: dayOrNull.describe('Its last day, for a temporary roadmap: it archives itself after. null makes it permanent.'),
    standing: z.enum(['current', 'archived', 'restored']).optional().describe('"current": switch the vision to it. "archived": file it away with everything in it. "restored": bring an archived one back.'),
  }),
  async run(a, c) {
    const { world: w, write } = c;
    const expires = day(w, a.expires_on);
    if (a.copy_of !== undefined) {
      if (a.roadmap || a.vision) throw new ToolError('copy_of makes a new roadmap under the same vision: leave out roadmap and vision.');
      const source = w.item(a.copy_of, ['roadmap']);
      const siblings = w.children(source.parent_id, true).filter((r) => r.node_type === 'roadmap');
      const plan = planRoadmapClone(w.full, w.edges, source.id, { title: a.title ?? nextAlternateTitle(w.title(source), siblings), sortOrder: orderAfter(siblings), mintId: () => write.newId() });
      if (!plan) throw new ToolError(`"${w.title(source)}" could not be copied.`);
      const commands: Command[] = plan.needsSourceGroupUpdate ? [setAttributes(source.id, plan.sourceUpdatedAttributes)] : [];
      for (const n of plan.nodes) {
        commands.push({
          name: 'node.create',
          payload: {
            id: n.id,
            parent_id: n.parentId,
            node_type: n.nodeType,
            title: n.title,
            sort_order: n.sortOrder,
            ...(n.description ? { description: n.description } : {}),
            ...(n.startDate ? { start_date: n.startDate } : {}),
            ...(n.dueDate ? { due_date: n.dueDate } : {}),
            ...(n.estimateMinutes ? { estimate_minutes: n.estimateMinutes } : {}),
            attributes: n.attributes,
          },
        });
        for (const s of w.steps.get(n.sourceId) ?? []) commands.push({ name: 'step.add', payload: { id: write.newId(), task_id: n.id, title: s.title, sort_order: s.sort_order } });
      }
      for (const e of plan.edges) commands.push({ name: 'edge.create', payload: { id: e.id, predecessor_id: e.predecessorId, successor_id: e.successorId, edge_type: e.edgeType, lag_minutes: e.lagMinutes } });
      await write.run(...commands);
      return { copied: plan.counts, roadmap: roadmapView(await c.fresh(), (await c.fresh()).item(plan.newRoadmapId)) };
    }
    if (a.roadmap === undefined) {
      if (!a.title || !a.vision) throw new ToolError('A new roadmap needs a title and the vision it is for.');
      const vision = w.item(a.vision, ['vision']);
      const id = write.newId();
      const until = expires === undefined ? defaultRoadmapTerm(vision, w.today) : expires;
      const attributes = withRoadmapExpiry({}, until);
      const siblings = w.children(vision.id, true);
      await write.run({
        name: 'node.create',
        payload: { id, parent_id: vision.id, node_type: 'roadmap', title: a.title, sort_order: orderAfter(siblings), ...(a.description ? { description: a.description } : {}), ...(until ? { attributes } : {}) },
      });
      if (a.standing === 'current') {
        const now = await c.fresh();
        await write.run(...switchRoadmap(now, now.item(id)));
      }
      const now = await c.fresh();
      return { ...roadmapView(now, now.item(id)), now_archived: putAway(w, now, id) };
    }
    const r = w.item(a.roadmap, ['roadmap']);
    let attributes: Readonly<Record<string, unknown>> = r.attributes;
    if (expires !== undefined) attributes = withRoadmapExpiry(attributes, expires);
    // a hidden default roadmap that is given a name becomes one of the user's own
    if (a.title !== undefined) attributes = withoutImplicitDefault(attributes);
    await write.run(...columnChanges(r, a), ...(sameBag(attributes, r.attributes) ? [] : [setAttributes(r.id, attributes)]));
    if (a.standing) {
      const now = await c.fresh();
      const at = now.item(r.id);
      const archived = roadmapArchivedAt(at) !== null;
      if (a.standing === 'current' && roadmapStanding(now.full, at) !== 'current') await write.run(...switchRoadmap(now, at));
      if (a.standing === 'archived' && !archived) await write.run(...archiveRoadmap(now, at));
      if (a.standing === 'restored' && archived) await write.run(...restoreRoadmap(now, at));
    }
    const now = await c.fresh();
    return { ...roadmapView(now, now.item(r.id)), now_archived: putAway(w, now, r.id) };
  },
});

const outcomeFields = {
  name: z.string().trim().min(1).max(80),
  statement: z.string().max(2000).describe('What has to be true.'),
  measure: z.string().max(2000).describe("How you'll know it is."),
  critical: z.boolean(),
};

export const editOutcomes = defineTool({
  name: 'edit_outcomes',
  title: 'Edit outcomes',
  description:
    "Add, change or remove the outcomes of a roadmap (what has to be true for its vision to come true) or of a project (what its tasks work toward). Set what delivers an outcome with save_project's `delivers_outcome`, or for a project's own with update_tasks' `outcome`.",
  access: 'write',
  commands: ['node.set_attributes'],
  input: z.strictObject({
    of: itemRef.describe('The roadmap or project.'),
    add: z
      .array(z.strictObject({ name: outcomeFields.name, statement: outcomeFields.statement.optional(), measure: outcomeFields.measure.optional(), critical: outcomeFields.critical.optional(), waits_on_vision: itemRef.optional().describe('It comes true once this other vision is achieved.') }))
      .max(24)
      .optional(),
    update: z
      .array(z.strictObject({ outcome: z.string().describe('Its id or name.'), name: outcomeFields.name.optional(), statement: outcomeFields.statement.optional(), measure: outcomeFields.measure.optional(), critical: outcomeFields.critical.optional(), waits_on_vision: itemRef.nullable().optional() }))
      .optional(),
    remove: z.array(z.string()).optional().describe('Ids or names. The projects that delivered them stay.'),
  }),
  async run(a, c) {
    const { world: w, write } = c;
    const n = w.item(a.of, ['roadmap', 'project']);
    const list: FlowOutcome[] = readOutcomes(n.attributes);
    const find = (key: string): number => {
      const i = list.findIndex((o) => o.id === key || o.name.toLowerCase() === key.trim().toLowerCase());
      if (i < 0) throw new ToolError(`"${w.title(n)}" has no outcome "${key}". It has: ${list.map((o) => o.name).join(', ') || 'none'}.`);
      return i;
    };
    const driver = (ref: string): string => {
      if (n.node_type !== 'roadmap') throw new ToolError("Only a roadmap's outcome can wait on another vision.");
      const v = w.item(ref, ['vision']);
      if (wouldLoop(w.full, n.parent_id, v.id)) throw new ToolError(`The outcome cannot wait on "${v.title}": the two would wait on each other.`);
      return v.id;
    };
    for (const u of a.update ?? []) {
      const i = find(u.outcome);
      const { visionId, ...o } = { ...list[i]!, ...(u.name !== undefined ? { name: u.name } : {}), ...(u.statement !== undefined ? { statement: u.statement } : {}), ...(u.measure !== undefined ? { measure: u.measure } : {}), ...(u.critical !== undefined ? { critical: u.critical } : {}) };
      const waits = u.waits_on_vision === undefined ? visionId : u.waits_on_vision === null ? undefined : driver(u.waits_on_vision);
      list[i] = { ...o, ...(waits ? { visionId: waits } : {}) };
    }
    for (const key of a.remove ?? []) list.splice(find(key), 1);
    for (const o of a.add ?? []) {
      list.push({ id: write.newId(), name: o.name, statement: o.statement ?? '', measure: o.measure ?? '', ...(o.critical ? { critical: true } : {}), ...(o.waits_on_vision ? { visionId: driver(o.waits_on_vision) } : {}) });
    }
    if (list.length > 24) throw new ToolError('At most 24 outcomes.');
    await write.run(setAttributes(n.id, withOutcomes(n.attributes, list)));
    const now = await c.fresh();
    return n.node_type === 'roadmap' ? roadmapView(now, now.item(n.id)) : answer(c, n.id);
  },
});

/** The live projects of `r` that `refs` name; anything else is refused. */
function projectsOf(w: World, r: Node, refs: readonly string[]): string[] {
  return refs.map((ref) => {
    const p = w.item(ref, ['project']);
    if (p.parent_id !== r.id) throw new ToolError(`"${p.title}" is not on the roadmap "${w.title(r)}".`);
    return p.id;
  });
}

export const editMilestones = defineTool({
  name: 'edit_milestones',
  title: 'Edit roadmap milestones',
  description: 'Add, change or remove the milestones of a roadmap: a set of its projects that has to be finished before what comes after. A blocking milestone keeps the tasks after it blocked until then; one that is not is only a checkpoint. In the picture of the roadmap it is a named box around its projects, so this is also how to group them there.',
  access: 'write',
  commands: ['node.set_attributes'],
  input: z.strictObject({
    roadmap: itemRef,
    add: z.array(z.strictObject({ name: z.string().trim().min(1).max(80), projects: z.array(itemRef).describe('The projects in it.'), then: z.array(itemRef).optional().describe('What comes after it: projects or other milestones.'), blocking: z.boolean().default(true) })).optional(),
    update: z.array(z.strictObject({ milestone: z.string().describe('Its id or name.'), name: z.string().trim().min(1).max(80).optional(), projects: z.array(itemRef).optional().describe('Replaces the list.'), then: z.array(itemRef).optional().describe('Replaces the list.'), blocking: z.boolean().optional() })).optional(),
    remove: z.array(z.string()).optional(),
  }),
  async run(a, c) {
    const { world: w, write } = c;
    const r = w.item(a.roadmap, ['roadmap']);
    let list: RoadmapMilestone[] = readRoadmapMilestones(r.attributes);
    const at = (key: string): number => list.findIndex((m) => m.id === key || m.name.toLowerCase() === key.trim().toLowerCase());
    const find = (key: string): number => {
      const i = at(key);
      if (i < 0) throw new ToolError(`The roadmap has no milestone "${key}". It has: ${list.map((m) => m.name).join(', ') || 'none'}.`);
      return i;
    };
    const next = (refs: readonly string[]): string[] => refs.map((ref) => (at(ref) >= 0 ? list[at(ref)]!.id : projectsOf(w, r, [ref])[0]!));
    for (const key of a.remove ?? []) {
      const gone = list.splice(find(key), 1)[0]!;
      list = list.map((m) => ({ ...m, afterIds: m.afterIds.filter((id) => id !== gone.id) }));
    }
    // made first and linked after, so one new milestone can come after another
    const made = (a.add ?? []).map((m) => ({ id: write.newId(), name: m.name, blocking: m.blocking, projectIds: projectsOf(w, r, m.projects), afterIds: [] as string[] }));
    list.push(...made);
    (a.add ?? []).forEach((m, i) => {
      const k = list.findIndex((x) => x.id === made[i]!.id);
      list[k] = { ...list[k]!, afterIds: next(m.then ?? []) };
    });
    for (const u of a.update ?? []) {
      const i = find(u.milestone);
      list[i] = {
        ...list[i]!,
        ...(u.name !== undefined ? { name: u.name } : {}),
        ...(u.blocking !== undefined ? { blocking: u.blocking } : {}),
        ...(u.projects !== undefined ? { projectIds: projectsOf(w, r, u.projects) } : {}),
        ...(u.then !== undefined ? { afterIds: next(u.then) } : {}),
      };
    }
    if (list.length > MAX_ROADMAP_MILESTONES) throw new ToolError(`At most ${MAX_ROADMAP_MILESTONES} milestones.`);
    await write.run(setAttributes(r.id, withRoadmapMilestones(r.attributes, list)));
    const now = await c.fresh();
    return roadmapView(now, now.item(r.id));
  },
});

export const arrangeRoadmap = defineTool({
  name: 'arrange_roadmap',
  title: "Arrange a roadmap's picture",
  description:
    "Put projects' cards where they should stand on a roadmap's picture, in its Free flow view (the Structured view lays itself out). x grows to the right and y downward from the top left; a card is 164 wide and 60 high, so columns about 224 apart and rows about 76 apart keep clear of each other. It changes no dates, order or links. Cards nobody has placed stand where the app puts them, so to be sure what is left or right of what, place them all. To group projects in a named box use edit_milestones; boxes and cards have no color to choose.",
  access: 'write',
  idempotent: true,
  commands: ['layout.set_position'],
  input: z.strictObject({
    roadmap: itemRef,
    cards: z.array(z.strictObject({ project: itemRef, x: z.number().min(0).max(50_000), y: z.number().min(0).max(50_000) })).min(1).max(200),
  }),
  async run(a, c) {
    const { world: w, write } = c;
    const r = w.item(a.roadmap, ['roadmap']);
    const ids = projectsOf(w, r, a.cards.map((x) => x.project));
    if (new Set(ids).size < ids.length) throw new ToolError('A project is given twice.');
    await write.run(...a.cards.map((x, i): Command => ({ name: 'layout.set_position', payload: { diagram_id: r.id, node_id: ids[i], x: Math.round(x.x), y: Math.round(x.y) } })));
    const spots = await cardSpots(c, r.id);
    const projects = w.children(r.id, true).filter((p) => p.node_type === 'project' && !isArchivedProject(p));
    const at = (p: Node) => spots.get(p.id)!;
    return {
      roadmap: w.title(r),
      cards: projects.filter((p) => spots.has(p.id)).sort((p, q) => at(p).x - at(q).x || at(p).y - at(q).y).map((p) => ({ project: p.title, ...at(p) })),
      placed_by_the_app: projects.filter((p) => !spots.has(p.id)).map((p) => p.title),
    };
  },
});

const pathSchema = z.strictObject({ label: z.string().trim().max(60), projects: z.array(itemRef).describe('The projects this path starts with.') });

export const editDecision = defineTool({
  name: 'edit_decision',
  title: 'Edit a roadmap decision',
  description:
    'A fork in a roadmap: a question with two paths, A and B, each starting with some of its projects. "save" adds one or changes the one given; "decide" goes with a path and archives the projects only the other path leads to; "reopen" brings exactly those back; "remove" takes the decision away.',
  access: 'write',
  commands: ['node.set_attributes', 'timer.clock_out'],
  input: z.strictObject({
    roadmap: itemRef,
    action: z.enum(['save', 'decide', 'reopen', 'remove']),
    decision: z.string().optional().describe('Its id or question. Leave out with "save" to add one.'),
    question: z.string().trim().min(1).max(160).optional(),
    a: pathSchema.optional(),
    b: pathSchema.optional(),
    comes_after: z.array(itemRef).optional().describe('The projects that lead into it.'),
    loops_back_from: z.array(itemRef).optional().describe('Projects further on that return to the question.'),
    choose: z.enum(['a', 'b']).optional().describe('For "decide".'),
  }),
  async run(a, c) {
    const { world: w, write } = c;
    const r = w.item(a.roadmap, ['roadmap']);
    const list: RoadmapDecision[] = readRoadmapDecisions(r.attributes);
    const i = a.decision === undefined ? -1 : list.findIndex((d) => d.id === a.decision || d.question.toLowerCase() === a.decision!.trim().toLowerCase());
    if (a.decision !== undefined && i < 0) throw new ToolError(`The roadmap has no decision "${a.decision}". It has: ${list.map((d) => d.question).join('; ') || 'none'}.`);
    if (a.action !== 'save' && i < 0) throw new ToolError(`Say which decision to ${a.action}.`);
    const commands: Command[] = [];
    if (a.action === 'save') {
      if (i < 0 && !a.question) throw new ToolError('A new decision needs its question.');
      if (i < 0 && list.length >= MAX_ROADMAP_DECISIONS) throw new ToolError(`At most ${MAX_ROADMAP_DECISIONS} decisions.`);
      const was: RoadmapDecision = i < 0 ? { id: write.newId(), question: '', fromIds: [], a: { label: '', ids: [] }, b: { label: '', ids: [] }, backIds: [], chosen: null, archivedIds: [] } : list[i]!;
      if (was.chosen !== null && (a.a || a.b)) throw new ToolError('The decision is made. Reopen it before changing its paths.');
      const side = (p: z.output<typeof pathSchema> | undefined, old: RoadmapDecision['a']) => (p ? { label: p.label, ids: projectsOf(w, r, p.projects) } : old);
      const now: RoadmapDecision = {
        ...was,
        question: a.question ?? was.question,
        a: side(a.a, was.a),
        b: side(a.b, was.b),
        fromIds: a.comes_after ? projectsOf(w, r, a.comes_after) : was.fromIds,
        backIds: a.loops_back_from ? projectsOf(w, r, a.loops_back_from) : was.backIds,
      };
      if (now.a.ids.some((id) => now.fromIds.includes(id)) || now.b.ids.some((id) => now.fromIds.includes(id))) throw new ToolError('A project cannot both lead into the decision and be on one of its paths.');
      if (i < 0) list.push(now);
      else list[i] = now;
      commands.push(setAttributes(r.id, withRoadmapDecisions(r.attributes, list)));
    } else if (a.action === 'decide') {
      if (!a.choose) throw new ToolError('Say which path to go with: choose "a" or "b".');
      const d = list[i]!;
      if (d.chosen !== null) throw new ToolError(`Path ${d.chosen.toUpperCase()} was already chosen. Reopen the decision first.`);
      const at = new Date(w.now).toISOString();
      const changed = new Map<string, Readonly<Record<string, unknown>>>();
      for (const id of decisionLosers(d, a.choose, projectLinks(w, r.id), list)) {
        const p = w.full.byId.get(id);
        if (!p || p.node_type !== 'project' || p.parent_id !== r.id || isArchivedProject(p)) continue;
        changed.set(id, withProjectArchived(p.attributes, at, decisionArchiver(d.id)));
      }
      for (const [id, attributes] of changed) commands.push(setAttributes(id, attributes));
      list[i] = { ...d, chosen: a.choose, decidedAt: at, archivedIds: [...changed.keys()] };
      commands.push(setAttributes(r.id, withRoadmapDecisions(r.attributes, list)), ...stopTimersUnder(w, changed));
    } else {
      const d = list[i]!;
      // either way what deciding archived comes back: without the decision nothing else would bring it
      for (const p of w.children(r.id, true)) if (projectArchivedBy(p) === decisionArchiver(d.id)) commands.push(setAttributes(p.id, withProjectArchived(p.attributes, null)));
      if (a.action === 'remove') list.splice(i, 1);
      else list[i] = { ...d, chosen: null, archivedIds: [] };
      commands.push(setAttributes(r.id, withRoadmapDecisions(r.attributes, list)));
    }
    await write.run(...commands);
    const now = await c.fresh();
    return roadmapView(now, now.item(r.id));
  },
});

// --- projects ------------------------------------------------------------------------------

export const saveProject = defineTool({
  name: 'save_project',
  title: 'Create or change a project',
  description:
    'Create a project on a roadmap (or straight under a vision, in its current roadmap), or change one by giving `project`. Only the fields given change. A project finishes by itself when all its tasks are done.',
  access: 'write',
  commands: ['node.create', 'node.rename', 'node.set_description', 'node.set_dates', 'node.set_estimate', 'node.set_attributes', 'node.move', 'timer.clock_out'],
  input: z.strictObject({
    project: itemRef.optional().describe('The project to change. Leave out to create one.'),
    roadmap: itemRef.optional().describe('Where it goes; for an existing project, moves it.'),
    vision: itemRef.optional().describe('Instead of a roadmap: goes in this vision\'s current one.'),
    title: title.optional(),
    description: text.optional(),
    starts: dayOrNull.describe(DAY),
    due: dayOrNull.describe(DAY),
    budget_hours: z.number().min(0).max(100_000).nullable().optional(),
    strict_budget: z.boolean().optional().describe('The budget is a ceiling: warn when the tasks are estimated past it.'),
    expected_duration: z.strictObject({ amount: z.number().int().min(1).max(999), unit: z.enum(DURATION_UNITS) }).nullable().optional(),
    status_note: z.string().max(240).optional().describe('Where it stands, in a line.'),
    why: z.string().max(240).optional().describe('Why it matters, in a line.'),
    done_when: z.string().max(2000).optional(),
    size: z.enum(['S', 'M', 'L']).nullable().optional(),
    tags: z.array(z.string().max(32)).max(12).optional().describe('Replaces the list.'),
    links: z.array(z.strictObject({ label: z.string().max(64).optional(), url: z.string().max(500) })).max(12).optional().describe('Replaces the list.'),
    delivers_outcome: z.string().nullable().optional().describe("The id or name of one of its roadmap's outcomes; null for none."),
    critical: z.boolean().optional(),
    task_defaults: z
      .strictObject({ estimate_minutes: z.number().int().positive().max(60_000).nullable().optional(), description: text.optional(), location: z.string().max(200).optional(), steps: z.array(z.string().trim().min(1).max(500)).max(100).optional() })
      .optional()
      .describe('What every new task in it starts with.'),
    set_aside: z
      .union([z.literal(false), z.strictObject({ until: daySchema.nullable().describe('The day it comes back; null: when brought back.') })])
      .optional()
      .describe('Its tasks leave the lists for now; the project stays on its roadmap. false brings it back.'),
    reopen: z.literal(true).optional().describe('Keep a finished project open until another of its tasks is done.'),
  }),
  async run(a, c) {
    const { world: w, write } = c;
    const p = a.project === undefined ? null : w.item(a.project, ['project']);
    const commands: Command[] = [];
    let home: string | null = null;
    if (a.roadmap !== undefined) home = w.item(a.roadmap, ['roadmap']).id;
    else if (a.vision !== undefined) {
      const at = roadmapFor(w, w.item(a.vision, ['vision']), write);
      home = at.id;
      commands.push(...at.commands);
    }
    if (!p && (!a.title || home === null)) throw new ToolError('A new project needs a title, and the roadmap or vision it belongs to.');

    const roadmap = w.full.byId.get(home ?? p?.parent_id ?? '');
    let attrs: Readonly<Record<string, unknown>> = p?.attributes ?? {};
    const links = a.links?.map((l) => {
      if (sanitizeProjectUrl(l.url) === null) throw new ToolError(`"${l.url}" is not a web address.`);
      return { id: write.newId(), label: l.label ?? '', url: l.url };
    });
    let outcomeId: string | null | undefined;
    if (a.delivers_outcome === null) outcomeId = null;
    else if (a.delivers_outcome !== undefined) {
      const all = readOutcomes(roadmap?.attributes);
      const o = all.find((x) => x.id === a.delivers_outcome || x.name.toLowerCase() === a.delivers_outcome!.trim().toLowerCase());
      if (!o) throw new ToolError(`Its roadmap has no outcome "${a.delivers_outcome}". It has: ${all.map((x) => x.name).join(', ') || 'none (add one with edit_outcomes)'}.`);
      outcomeId = o.id;
    }
    attrs = withProjectDetails(attrs, {
      ...(a.status_note !== undefined ? { statusNote: a.status_note } : {}),
      ...(a.why !== undefined ? { why: a.why } : {}),
      ...(a.done_when !== undefined ? { doneWhen: a.done_when } : {}),
      ...(a.size !== undefined ? { size: a.size } : {}),
      ...(a.tags !== undefined ? { tags: a.tags.map((t) => t.replace(/^#/, '')) } : {}),
      ...(links !== undefined ? { links } : {}),
      ...(outcomeId !== undefined ? { outcomeId } : {}),
    });
    if (a.critical !== undefined) attrs = withCritical(attrs, a.critical);
    if (a.strict_budget !== undefined) attrs = withBudgetStrict(attrs, a.strict_budget);
    if (a.expected_duration !== undefined) attrs = withDurationEstimate(attrs, a.expected_duration);
    if (a.task_defaults) {
      const d = a.task_defaults;
      attrs = withTaskDefaults(attrs, {
        ...(d.estimate_minutes !== undefined ? { estimateMinutes: d.estimate_minutes } : {}),
        ...(d.description !== undefined ? { description: d.description } : {}),
        ...(d.location !== undefined ? { location: d.location } : {}),
        ...(d.steps !== undefined ? { steps: d.steps } : {}),
      });
    }
    if (a.reopen) attrs = { ...attrs, [PROJECT_REOPENED_AT]: new Date(w.now).toISOString() };
    if (a.set_aside === false) attrs = withProjectAside(attrs, null);
    else if (a.set_aside) attrs = withProjectAside(attrs, new Date(w.now).toISOString(), day(w, a.set_aside.until) ?? null);

    const estimate = a.budget_hours === undefined ? undefined : a.budget_hours ? Math.round(a.budget_hours * 60) : null;
    const dates = { starts: day(w, a.starts), due: day(w, a.due) };
    if (!p) {
      const id = write.newId();
      commands.push({
        name: 'node.create',
        payload: {
          id,
          parent_id: home,
          node_type: 'project',
          title: a.title,
          sort_order: orderAfter(roadmap ? w.children(roadmap.id, true) : []),
          ...(a.description ? { description: a.description } : {}),
          ...(dates.starts ? { start_date: dates.starts } : {}),
          ...(dates.due ? { due_date: dates.due } : {}),
          ...(estimate ? { estimate_minutes: estimate } : {}),
          ...(Object.keys(attrs).length > 0 ? { attributes: attrs } : {}),
        },
      });
      await write.run(...commands);
      return answer(c, id);
    }
    if (home !== null && home !== p.parent_id) commands.push({ name: 'node.move', payload: { id: p.id, new_parent_id: home, sort_order: orderAfter(roadmap ? w.children(roadmap.id, true) : []) } });
    commands.push(...columnChanges(p, { title: a.title, description: a.description, ...dates, estimate }));
    if (!sameBag(attrs, p.attributes)) commands.push(setAttributes(p.id, attrs), ...(a.set_aside ? stopTimersUnder(w, new Map([[p.id, attrs]])) : []));
    await write.run(...commands);
    return answer(c, p.id);
  },
});

export const saveTaskGroup = defineTool({
  name: 'save_task_group',
  title: 'Create or change a task group',
  description: 'Create a group of tasks inside a project, or change one by giving `group`. (Not a roadmap milestone: those are edit_milestones.)',
  access: 'write',
  commands: ['node.create', 'node.rename', 'node.set_description', 'node.set_dates'],
  input: z.strictObject({ group: itemRef.optional(), project: itemRef.optional().describe('For a new group.'), title: title.optional(), description: text.optional(), starts: dayOrNull, due: dayOrNull }),
  async run(a, c) {
    const { world: w, write } = c;
    const dates = { starts: day(w, a.starts), due: day(w, a.due) };
    if (a.group === undefined) {
      if (!a.title || !a.project) throw new ToolError('A new task group needs a title and its project.');
      const project = w.item(a.project, ['project']);
      const id = write.newId();
      await write.run({
        name: 'node.create',
        payload: { id, parent_id: project.id, node_type: 'milestone', title: a.title, sort_order: orderAfter(w.children(project.id, true)), ...(a.description ? { description: a.description } : {}), ...(dates.starts ? { start_date: dates.starts } : {}), ...(dates.due ? { due_date: dates.due } : {}) },
      });
      return answer(c, id);
    }
    const g = w.item(a.group, ['milestone']);
    await write.run(...columnChanges(g, { title: a.title, description: a.description, ...dates }));
    return answer(c, g.id);
  },
});

// --- moving, deleting, bringing back -----------------------------------------------------------

export const moveItem = defineTool({
  name: 'move_item',
  title: 'Move or reorder an item',
  description: 'Move an item under another parent (a task to a project or task group, a project to a roadmap, a roadmap to a vision), or change its place among its siblings with `before` or `after`. Without either it goes last.',
  access: 'write',
  idempotent: true,
  commands: ['node.move', 'node.reorder', 'layout.renormalize_order'],
  input: z.strictObject({ item: itemRef, to: itemRef.optional().describe('The new parent. Leave out to only reorder.'), before: itemRef.optional(), after: itemRef.optional() }),
  async run(a, c) {
    const { world: w, write } = c;
    const n = w.item(a.item);
    if (a.before && a.after) throw new ToolError('Give before or after, not both.');
    const next = a.before ?? a.after;
    const beside = next ? w.item(next) : null;
    const parent = a.to ? w.item(a.to).id : beside ? beside.parent_id : n.parent_id;
    if (!a.to && !beside) throw new ToolError('Say where it goes: to, before or after.');
    if (beside && beside.parent_id !== parent) throw new ToolError(`"${w.title(beside)}" is not in the same place.`);
    const siblings = w.children(parent, true).filter((s) => s.id !== n.id && (parent !== null || s.node_type === n.node_type));
    const i = beside ? siblings.findIndex((s) => s.id === beside.id) + (a.after ? 1 : 0) : siblings.length;
    const order = orderBetween(siblings[i - 1], siblings[i]);
    const place = (sort: string): Command => (parent === n.parent_id ? { name: 'node.reorder', payload: { id: n.id, sort_order: sort } } : { name: 'node.move', payload: { id: n.id, new_parent_id: parent, sort_order: sort } });
    if (order !== null) await write.run(place(order));
    else {
      const ids = siblings.map((s) => s.id);
      ids.splice(i, 0, n.id);
      await write.run(...(parent === n.parent_id ? [] : [place(orderAfter(siblings))]), { name: 'layout.renormalize_order', payload: { parent_id: parent, node_ids: ids } });
    }
    const now = await c.fresh();
    const at = now.item(n.id);
    return { id: at.id, title: now.title(at), now_in: now.path(at) || 'the top level', order: now.children(at.parent_id, true).filter((s) => s.node_type === at.node_type).map((s) => now.title(s)).slice(0, 50) };
  },
});

export const deleteItem = defineTool({
  name: 'delete_item',
  title: 'Delete an item',
  description:
    'Delete a vision, roadmap, project, task group, task, capture or template, with everything under it. It can be brought back with restore_item for 30 days. To take work out of the way without deleting it, archive the roadmap, set the project aside, or complete the task as dropped.',
  access: 'write',
  destructive: true,
  commands: ['node.soft_delete', 'timer.clock_out', 'node.set_attributes'],
  input: z.strictObject({ item: itemRef.describe(ITEM), confirm_contents: z.boolean().default(false).describe('Needed when the item holds others: the first call says how many would go with it.') }),
  async run({ item, confirm_contents }, c) {
    const { world: w, write } = c;
    const n = w.item(item);
    const under: Node[] = [];
    const walk = (id: string): void => {
      for (const k of w.children(id, true)) {
        under.push(k);
        walk(k.id);
      }
    };
    walk(n.id);
    if (under.length > 0 && !confirm_contents) {
      const count = new Map<string, number>();
      for (const u of under) count.set(wordFor(u.node_type), (count.get(wordFor(u.node_type)) ?? 0) + 1);
      throw new ToolError(`Not deleted yet: the ${wordFor(n.node_type)} "${w.title(n)}" holds ${[...count].map(([k, v]) => `${v} ${k}${v === 1 ? '' : 's'}`).join(', ')}, which would be deleted too. If that is what the user wants, call again with confirm_contents: true.`);
    }
    const ids = new Set([n.id, ...under.map((u) => u.id)]);
    const commands: Command[] = w
      .running()
      .filter((e) => ids.has(e.task_id))
      .map((e) => ({ name: 'timer.clock_out', payload: { entry_id: e.id, ended_at: new Date(Math.max(w.now, Date.parse(e.started_at) + 1000)).toISOString() } }));
    // a decision keeps no reference to a project that is gone
    const roadmap = n.node_type === 'project' && n.parent_id ? w.full.byId.get(n.parent_id) : undefined;
    if (roadmap) {
      const before = readRoadmapDecisions(roadmap.attributes);
      const after = before.map((d) => withoutDecisionRef(d, n.id));
      if (JSON.stringify(before) !== JSON.stringify(after)) commands.push(setAttributes(roadmap.id, withRoadmapDecisions(roadmap.attributes, after)));
    }
    await write.run({ name: 'node.soft_delete', payload: { id: n.id } }, ...commands);
    return { deleted: w.title(n), type: wordFor(n.node_type), with_it: under.length || null, id: n.id, undo: 'restore_item with this id' };
  },
});

const DELETED_DAYS = 30;

export const listDeleted = defineTool({
  name: 'list_deleted',
  title: 'Recently deleted',
  description: `What was deleted in the last ${DELETED_DAYS} days and can still be restored, latest first. Items deleted along with their parent are counted under it.`,
  access: 'read',
  input: z.strictObject({ limit: z.number().int().min(1).max(200).default(50) }),
  async run({ limit }, { world: w }) {
    const since = new Date(w.now - DELETED_DAYS * 86_400_000).toISOString();
    const gone = w.allNodes.filter((n) => n.deleted_at !== null && n.deleted_at >= since);
    const byId = new Map(gone.map((n) => [n.id, n]));
    // one delete stamps everything it took with the same instant
    const taken = (n: Node): boolean => n.parent_id !== null && byId.get(n.parent_id)?.deleted_at === n.deleted_at;
    const roots = gone.filter((n) => !taken(n)).sort((a, b) => (a.deleted_at! < b.deleted_at! ? 1 : -1));
    const size = new Map<string, number>();
    for (const n of gone) {
      let at = n;
      while (taken(at)) at = byId.get(at.parent_id!)!;
      if (at.id !== n.id) size.set(at.id, (size.get(at.id) ?? 0) + 1);
    }
    return { deleted: roots.slice(0, limit).map((n) => ({ id: n.id, ref: w.short(n), type: wordFor(n.node_type), title: w.title(n), deleted_at: w.time(n.deleted_at!), with_it: size.get(n.id) ?? null })), total: roots.length };
  },
});

export const restoreItem = defineTool({
  name: 'restore_item',
  title: 'Bring back a deleted item',
  description: 'Bring back something that was deleted, with everything deleted along with it. list_deleted has the ids.',
  access: 'write',
  idempotent: true,
  commands: ['node.restore'],
  input: z.strictObject({ id: z.uuid() }),
  async run({ id }, c) {
    await c.write.run({ name: 'node.restore', payload: { id } });
    return answer(c, id);
  },
});

export { projectDetails };
export const planTools = [getPlan, listProjects, getRoadmap, saveVision, saveRoadmap, editOutcomes, editMilestones, editDecision, arrangeRoadmap, saveProject, saveTaskGroup, moveItem, deleteItem, listDeleted, restoreItem];
