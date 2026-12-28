// @vitest-environment jsdom
/**
 * Projects › Decisions on screen: the order and its dates, the line the hours reach, what
 * is worth a look and its ways out, comparing two, and that nothing is in use until it is
 * said to be. The figures themselves are core's (decision-plan.test.ts). It is Monday
 * 28 December 2026; a usual week is ten hours.
 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createElement, useEffect, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  buildTreeIndex,
  decisionFacts,
  projectScores,
  readDecisionPlan,
  storeDecisionPlan,
  SYNC_ROW_DEFAULTS,
  type CriterionSource,
  type DecisionPlan,
  type Edge,
  type Node,
  type ScoringInput,
} from '@prisms/core';
import type { CommandContext, DecisionBoardView } from '@prisms/ui';

const TODAY = '2026-12-28';
const uid = (n: number) => `01900000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
const STAMP = { created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', deleted_at: null, ...SYNC_ROW_DEFAULTS };

const node = (id: string, node_type: Node['node_type'], title: string, parent_id: string | null, x: Partial<Node> = {}): Node =>
  ({
    id, user_id: uid(1), parent_id, node_type, title, description: '', sort_order: id, start_date: null, due_date: null, estimate_minutes: null,
    completed_at: null, completion_disposition: null, completed_block_id: null, habit_id: null, attributes: {}, ref_number: null, template_number: null, template_id: null,
    ...STAMP, ...x,
  }) as unknown as Node;

const [VISION, ROADMAP, PORTAL, THESIS, NOTES, EXAM] = [2, 3, 11, 12, 13, 14].map(uid) as [string, string, string, string, string, string];
const [BOARD, IMPACT, DEADLINE] = [50, 51, 52].map(uid) as [string, string, string];

interface Store {
  nodes: Node[];
  edges: Edge[];
  criteria: { id: string; label: string; weight: number; source: CriterionSource | null }[];
  scores: Map<string, number>;
  plan: DecisionPlan;
  boards: boolean;
}
let store: Store;
let bump: (() => void)[] = [];
const changed = () => act(() => bump.forEach((f) => f()));

const view = (): DecisionBoardView => {
  const input: ScoringInput = {
    criteria: store.criteria.map(({ id, weight, source }) => ({ id, weight, source })),
    given: store.scores,
    facts: decisionFacts({ tree: buildTreeIndex(store.nodes), edges: store.edges, loggedByTask: new Map(), dayOf: (iso) => iso.slice(0, 10) }),
    today: TODAY,
    usualHours: 10,
  };
  return {
    board: { id: BOARD, title: 'Priorities', plan: storeDecisionPlan(store.plan) } as unknown as DecisionBoardView['board'],
    plan: store.plan,
    criteria: store.criteria as unknown as DecisionBoardView['criteria'],
    scores: new Map([...store.scores].map(([k, score]) => [k, { id: `s-${k}`, score }])),
    input,
    priorities: projectScores(input),
  };
};

const commands = {
  startBoard: vi.fn(async () => BOARD),
  setBoardPlan: vi.fn(async (_id: string, plan: DecisionPlan) => {
    store.plan = readDecisionPlan(JSON.parse(JSON.stringify(storeDecisionPlan(plan))));
    bump.forEach((f) => f());
  }),
  setScore: vi.fn(async (s: { criterionId: string; projectId: string; score: number }) => {
    store.scores = new Map([...store.scores, [`${s.criterionId}:${s.projectId}`, s.score]]);
    bump.forEach((f) => f());
  }),
  setCriterionWeight: vi.fn(async (id: string, weight: number) => {
    store.criteria = store.criteria.map((c) => (c.id === id ? { ...c, weight } : c));
    bump.forEach((f) => f());
  }),
  createCriterion: vi.fn(async () => uid(99)),
  deleteCriterion: vi.fn(async (id: string) => {
    store.criteria = store.criteria.filter((c) => c.id !== id);
    bump.forEach((f) => f());
  }),
  renameCriterion: vi.fn(async () => undefined),
  renameBoard: vi.fn(async () => undefined),
  setProjectAside: vi.fn(async () => undefined),
  bringProjectBack: vi.fn(async () => undefined),
  setNodeAttributes: vi.fn(async () => undefined),
};

vi.mock('@prisms/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@prisms/ui')>();
  const useBump = () => {
    const [, set] = useState(0);
    useEffect(() => {
      const f = () => set((n) => n + 1);
      bump.push(f);
      return () => {
        bump = bump.filter((x) => x !== f);
      };
    }, []);
  };
  return {
    ...actual,
    useCommands: () => commands,
    useDecisionsHydrated: () => true,
    useDecisionBoards: () => {
      useBump();
      return store.boards ? [view()] : [];
    },
    useNodeTree: () => buildTreeIndex(store.nodes),
    useFactContext: () => ({ dayResetHour: 4, timezone: 'UTC' }),
  };
});
vi.mock('../src/use-today-date', () => ({ useTodayDate: () => TODAY }));
vi.mock('../src/components/ProjectDot', () => ({ ProjectDot: () => null }));

import { DecisionBoard } from '../src/screens/DecisionBoard';
import { buildProjectsPortfolio } from '../src/projects-model';

const slot = document.createElement('div');
const onOpenProject = vi.fn();
function Harness() {
  const tree = buildTreeIndex(store.nodes);
  return createElement(DecisionBoard, {
    ctx: { userId: uid(1), deviceId: 'd' } as CommandContext,
    portfolio: buildProjectsPortfolio({ tree, edges: store.edges, todayDate: TODAY }),
    tree,
    toolSlot: slot,
    onOpenProject,
    blocked: false,
  });
}
const names = () => within(screen.getByTestId(`ranking-${BOARD}`)).getAllByRole('button', { pressed: false }).filter((b) => b.dataset.testid?.startsWith('dp-name-')).map((b) => b.textContent);
const end = (id: string) => screen.getByTestId(`dp-end-${id}`).textContent;

const task = (n: number, project: string, minutes: number | null) => node(uid(n), 'task', `task ${n}`, project, { estimate_minutes: minutes });

beforeEach(() => {
  document.body.append(slot);
  store = {
    boards: true,
    nodes: [
      node(VISION, 'vision', 'Studio', null),
      node(ROADMAP, 'roadmap', 'Year', VISION),
      node(PORTAL, 'project', 'Portal', ROADMAP, { due_date: '2027-01-22' }),
      node(THESIS, 'project', 'Thesis', ROADMAP, { due_date: '2027-01-29' }),
      node(NOTES, 'project', 'Notes', ROADMAP),
      node(EXAM, 'project', 'Exam', ROADMAP, { due_date: '2027-01-08' }),
      task(21, PORTAL, 20 * 60),
      task(22, THESIS, 20 * 60),
      task(23, NOTES, 2 * 60),
      task(24, EXAM, 5 * 60),
    ],
    edges: [{ id: uid(31), user_id: uid(1), predecessor_id: NOTES, successor_id: THESIS, edge_type: 'FS', lag_minutes: 0, ...STAMP } as unknown as Edge],
    criteria: [{ id: IMPACT, label: 'Impact', weight: 1, source: null }],
    scores: new Map([[`${IMPACT}:${PORTAL}`, 8], [`${IMPACT}:${THESIS}`, 9], [`${IMPACT}:${NOTES}`, 1], [`${IMPACT}:${EXAM}`, 5]]),
    plan: readDecisionPlan({}),
  };
});
afterEach(() => {
  cleanup();
  slot.remove();
  slot.innerHTML = '';
  bump = [];
  vi.clearAllMocks();
});

describe('the order and its dates', () => {
  it('ranks by score, moves up what the first one waits on, and dates each at a usual week', () => {
    render(createElement(Harness));
    expect(names()).toEqual(['Notes', 'Thesis', 'Portal', 'Exam']);
    expect(screen.getByTestId('dp-hours').textContent).toBe('10h');
    expect(end(NOTES)).toBe('29 Dec');
    expect(end(EXAM)).toBe('29 Jan21d late');
    expect(screen.getByTestId('dp-cut').textContent).toBe('2 projects done by 25 Jan at 10h a week');
  });

  it('reaches further with more hours, and stores only that', () => {
    render(createElement(Harness));
    fireEvent.click(screen.getByTestId('dp-hours-more'));
    fireEvent.click(screen.getByTestId('dp-hours-more'));
    expect(screen.getByTestId('dp-hours').textContent).toBe('12h'); // quick presses add up
    expect(storeDecisionPlan(store.plan)).toEqual({ hours: 12 });
    expect(screen.getByTestId('dp-cut').textContent).toBe('All of it done by 25 Jan at 12h a week');
  });

  it('says how many hours it takes when the line is moved past a project', () => {
    render(createElement(Harness));
    fireEvent.keyDown(screen.getByTestId('dp-cut'), { key: 'ArrowDown' });
    expect(screen.getByTestId('dp-hours').textContent).toBe('11h');
    expect(screen.getByTestId('dp-cut').getAttribute('aria-valuenow')).toBe('3');
  });

  it('reorders as a weight changes, and as a score is given from its menu', () => {
    store.criteria.push({ id: DEADLINE, label: 'Deadline', weight: 1, source: 'deadline' });
    render(createElement(Harness));
    expect(names()[0]).toBe('Portal');
    fireEvent.click(screen.getByTestId(`dp-crit-${DEADLINE}`));
    fireEvent.change(screen.getByTestId('dp-weight'), { target: { value: '6' } });
    expect(names()[0]).toBe('Exam');
    fireEvent.click(screen.getByTestId(`dp-score-${IMPACT}-${EXAM}`));
    fireEvent.click(screen.getByTestId('dp-give-0'));
    expect(commands.setScore).toHaveBeenCalledWith(expect.objectContaining({ criterionId: IMPACT, projectId: EXAM, score: 0 }));
  });
});

describe('worth a look', () => {
  it('offers what would hold the dates, and undoes it', () => {
    render(createElement(Harness));
    const dates = screen.getByTestId('dp-look-dates');
    expect(dates.textContent).toContain('2 projects would miss their date');
    fireEvent.click(within(dates).getByRole('button'));
    expect(names()).toEqual(['Exam', 'Portal', 'Notes', 'Thesis']);
    expect(screen.queryByTestId('dp-look-dates')).toBeNull();
    fireEvent.click(screen.getByTestId('dp-undo'));
    expect(names()).toEqual(['Notes', 'Thesis', 'Portal', 'Exam']);
  });

  it('keeps one on top, and says what that makes late', () => {
    render(createElement(Harness));
    const late = screen.getAllByTestId('dp-look-late')[0]!; // the one due soonest
    expect(late.textContent).toContain('Exam would end 21 days late');
    fireEvent.click(within(late).getByRole('button'));
    expect(names()[0]).toBe('Exam');
    expect(end(EXAM)).toBe('31 Dec');
  });

  it('asks for a missing score instead of reading it as zero', () => {
    store.scores.delete(`${IMPACT}:${EXAM}`);
    render(createElement(Harness));
    expect(screen.getByTestId(`dp-total-${EXAM}`).textContent).toBe('–');
    fireEvent.click(within(screen.getByTestId('dp-look-blank')).getByRole('button'));
    fireEvent.click(screen.getByTestId('dp-give-7'));
    expect(screen.getByTestId(`dp-total-${EXAM}`).textContent).toBe('7.0');
  });
});

describe('one project, and two', () => {
  it('says why it stands where it does and what would move it', () => {
    render(createElement(Harness));
    fireEvent.click(screen.getByTestId(`dp-name-${PORTAL}`));
    expect(screen.getByTestId('dp-lead').textContent).toBe('3rd, with a score of 8.0. Ends 26 Jan, 4 days late.');
    expect(screen.getByTestId('dp-move').textContent).toBe('Impact 10 instead of 8 would take it past Thesis.');
    fireEvent.click(screen.getByTestId('dp-open'));
    expect(onOpenProject).toHaveBeenCalledWith(PORTAL);
  });

  it('works by keyboard: next, score, compare, close', () => {
    render(createElement(Harness));
    fireEvent.click(screen.getByTestId(`dp-name-${THESIS}`));
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    expect(screen.getByTestId('dp-lead').textContent).toContain('3rd');
    fireEvent.keyDown(window, { key: '4' });
    expect(commands.setScore).toHaveBeenCalledWith(expect.objectContaining({ projectId: PORTAL, score: 4 }));
    fireEvent.keyDown(window, { key: 'c' });
    expect(screen.getByTestId('dp-versus')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('dp-versus')).toBeNull();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('dp-lead')).toBeNull();
  });

  it('puts one before the other, unless it waits on it', () => {
    render(createElement(Harness));
    fireEvent.click(screen.getByTestId(`dp-name-${PORTAL}`));
    fireEvent.click(screen.getByTestId('dp-compare')); // with the one above: Thesis
    fireEvent.click(screen.getByTestId('dp-put-first'));
    expect(store.plan.before).toEqual([[PORTAL, THESIS]]);
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(screen.getByTestId(`dp-name-${THESIS}`));
    fireEvent.click(screen.getByTestId('dp-compare'));
    expect(screen.queryByTestId('dp-put-first')).toBeNull();
    expect(screen.getByTestId('dp-panel').textContent).toContain('Thesis waits on Notes, so it cannot go first.');
  });

  it('sets one aside from the menu, with an Undo', () => {
    render(createElement(Harness));
    fireEvent.click(screen.getByTestId(`dp-name-${PORTAL}`));
    fireEvent.click(screen.getByTestId('dp-set-aside'));
    fireEvent.click(screen.getByTestId('dp-aside-month'));
    expect(commands.setProjectAside).toHaveBeenCalledWith(PORTAL, '2027-02-01');
    fireEvent.click(screen.getByTestId('dp-undo'));
    expect(commands.bringProjectBack).toHaveBeenCalledWith(PORTAL);
  });
});

describe('the order in use', () => {
  it('counts an order used after midnight, before the day resets, as today’s', () => {
    store.plan = { ...store.plan, used: { at: '2026-12-29T01:30:00.000Z', ids: [NOTES, THESIS, PORTAL, EXAM] } };
    render(createElement(Harness));
    expect(screen.getByTestId('dp-since').textContent).toBe('In use since today');
  });

  it('is a draft until it is used, then says how far it has moved', () => {
    render(createElement(Harness));
    expect(screen.getByTestId('dp-since').textContent).toBe('Not in use');
    fireEvent.click(screen.getByTestId('dp-use'));
    expect(store.plan.used!.ids).toEqual([NOTES, THESIS, PORTAL, EXAM]);
    expect((screen.getByTestId('dp-use') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId('dp-by-date'));
    expect(screen.getByTestId('dp-since').textContent).toContain('moved since');
    expect(screen.getByTestId(`dp-moved-${EXAM}`).textContent).toBe('▲3');
    expect(store.plan.used!.ids).toEqual([NOTES, THESIS, PORTAL, EXAM]); // still what it was
    changed();
  });

  it('starts a board with its criteria when there is none', () => {
    store.boards = false;
    render(createElement(Harness));
    expect(screen.getByText(/No boards yet/)).toBeTruthy();
    fireEvent.click(screen.getByTestId('new-board'));
    expect(commands.startBoard).toHaveBeenCalledWith('Priorities');
  });
});
