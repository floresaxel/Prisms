/**
 * The lists the Agenda's side panel offers in its title dropdown, and what each
 * one holds (apps/web/src/agenda-lists.ts).
 */
import type { Node } from '@prisms/core';
import type { AgendaTask } from '@prisms/ui';
import { describe, expect, it } from 'vitest';

import { buildAgendaLists, emptyText, isAgendaListKey } from '../src/agenda-lists';
import { shapeFixture } from './util/shape-fixture';

const { tree, ids } = shapeFixture();

const row = (n: Node, scheduled = false, kind: AgendaTask['kind'] = 'task'): AgendaTask => ({
  task: n,
  schedulable: { id: n.id, estimateMinutes: n.estimate_minutes ?? 30 },
  estimated: n.estimate_minutes !== null,
  scheduled,
  kind,
});

// an Unassigned capture: no parent, not in the tree's projects
const capture = { ...ids.t9, id: 'capture-1', parent_id: null, node_type: 'activity', title: 'Call the printer' } as Node;

// what useAgenda hands over: every open task (sorted by title) and the unplaced ones
const ALL = [row(ids.t6), row(ids.t2, true), row(ids.t3), row(ids.t4), row(ids.t7, true), row(ids.t9), row(capture, false, 'activity')].sort((a, b) =>
  a.task.title.localeCompare(b.task.title),
);
const TODO = ALL.filter((t) => !t.scheduled);
// My Day's Available now, in its own (priority) order — and one id the Agenda doesn't list
const AVAILABLE = [ids.t9.id, ids.t2.id, 'not-listed', ids.t7.id];

const lists = buildAgendaLists(TODO, ALL, AVAILABLE, tree);
const titles = (rows: AgendaTask[]) => rows.map((t) => t.task.title);

describe('buildAgendaLists', () => {
  it('always offers the four main lists, To schedule first, with their counts', () => {
    expect(lists.main.map((o) => [o.key, o.label, o.count])).toEqual([
      ['todo', 'To schedule', TODO.length],
      ['available', 'All Available', 3],
      ['all', 'All tasks', ALL.length],
      ['inbox', 'Unassigned', 1],
    ]);
  });

  it('offers one list per project with open tasks, by title — a milestone’s tasks count for its project', () => {
    expect(lists.projects.map((o) => [o.label, o.count])).toEqual([
      ['Draft act two', 3], // t2 t3 t4 (t1 is done)
      ['Newsletter', 1], // t9
      ['Revise act one', 2], // t6 under the Opening milestone, t7
    ]);
    expect(lists.projects.every((o) => o.key === `project:${o.projectId}`)).toBe(true);
  });

  it('lists what each choice holds', () => {
    expect(titles(lists.rows('todo'))).toEqual(titles(TODO));
    expect(titles(lists.rows('all'))).toEqual(titles(ALL));
    expect(titles(lists.rows('inbox'))).toEqual(['Call the printer']);
    // Available now keeps My Day's order, and skips what the Agenda does not list
    expect(titles(lists.rows('available'))).toEqual(['Write issue 2', 'Write ch. 11', 'Fix POV slips']);
    // a project's list keeps scheduled tasks too (they show as on the week)
    expect(titles(lists.rows(`project:${ids.p2.id}`))).toEqual(['Fix POV slips', 'Rewrite opening']);
  });

  it('falls back to To schedule for a project that has emptied or gone', () => {
    expect(lists.resolve(`project:${ids.p1.id}`)).toBe(`project:${ids.p1.id}`);
    expect(lists.resolve(`project:${ids.r3.id}`)).toBe('todo'); // a roadmap, not a project with tasks
    expect(lists.resolve('project:gone')).toBe('todo');
    expect(lists.option('project:gone').label).toBe('To schedule');
    expect(titles(lists.rows('project:gone'))).toEqual(titles(TODO));
  });

  it('knows the project each row sits under', () => {
    expect(lists.projectOf(ids.t6.id)?.title).toBe('Revise act one');
    expect(lists.projectOf(ids.t9.id)?.title).toBe('Newsletter');
    expect(lists.projectOf('capture-1')).toBeNull();
  });
});

describe('the saved choice', () => {
  it('accepts only list keys', () => {
    for (const k of ['todo', 'available', 'all', 'inbox', 'project:abc']) expect(isAgendaListKey(k)).toBe(true);
    for (const k of [null, '', 'project:', 'tasks', 42]) expect(isAgendaListKey(k)).toBe(false);
  });

  it('has an empty-state line for every list', () => {
    expect(emptyText('todo')).toBe('Nothing to place.');
    expect(emptyText('inbox')).toBe('Nothing unassigned.');
    expect(emptyText('project:abc')).toBe('No open tasks in this project.');
  });
});
