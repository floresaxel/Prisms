/**
 * Plan › Roadmap › Flow › Structured, without a DOM (roadmap-board): what folds, which links go
 * without saying, trays, and lines that never run behind a card, on the roadmap the layout was
 * drawn for and on a few hundred made-up ones.
 */
import { newDecision } from '@prisms/core';
import { describe, expect, it, vi } from 'vitest';

import { B, foldOf, impliedLinks, readFolded, squareLine, writeFolded, type Board } from '../src/roadmap-board';
import { S } from '../src/roadmap-flow';
import { OPEN } from '../src/roadmap-open';

import { LAUNCH, sketch, stretches, through, type Sketch } from './util/board-fixture';

const drawn = (b: Board) => b.lines.filter((l) => !l.implied);
/** Every line that runs behind something it neither leaves nor reaches. */
function behind(b: Board): string[] {
  const trayOf = (id: string) => b.byId.get(id)?.tray ?? id;
  const things = [
    ...b.cards.filter((c) => !c.tray).map((c) => ({ id: c.id, ...{ x: c.x, y: c.y, w: c.w, h: c.h } })),
    ...b.trays.map((t) => ({ id: t.key, x: t.x, y: t.y, w: t.w, h: t.h })),
    ...b.decisions.map((d) => ({ id: d.id, x: d.x, y: d.y, w: d.w, h: d.h })),
  ];
  const lines = [
    ...drawn(b).filter((l) => !l.d.includes('C')).map((l) => ({ key: l.key, d: l.d, ends: [trayOf(l.link.from), trayOf(l.link.to)] })),
    ...b.decor(0).filter((d) => d.from).map((d) => ({ key: d.key, d: d.d, ends: [trayOf(d.from!)] })),
    ...b.decisionLines.filter((l) => l.kind !== 'back' && !l.d.includes('C')).map((l) => ({ key: l.key, d: l.d, ends: [l.decisionId, trayOf(l.projectId)] })),
  ];
  return lines.flatMap((l) => things.filter((t) => !l.ends.includes(t.id) && stretches(l.d).some((s) => through(s, t))).map((t) => `${l.key} behind ${t.id}`));
}
/** Every two lines that run along one stretch though the links don't say what the shared line then does. */
function mixed(b: Board): string[] {
  const trayOf = (id: string) => b.byId.get(id)?.tray ?? id;
  const lines = [
    ...drawn(b).filter((l) => !l.d.includes('C')).map((l) => ({ from: trayOf(l.link.from), to: trayOf(l.link.to), d: l.d })),
    ...b.decor(0).filter((d) => d.from).map((d) => ({ from: trayOf(d.from!), to: `=${d.capId}`, d: d.d })),
    ...b.decisionLines.filter((l) => l.kind !== 'back' && !l.d.includes('C')).map((l) => (l.kind === 'from' ? { from: trayOf(l.projectId), to: l.decisionId, d: l.d } : { from: `${l.decisionId}:${l.kind}`, to: trayOf(l.projectId), d: l.d })),
  ].filter((l, i, all) => all.findIndex((q) => q.from === l.from && q.to === l.to) === i);
  const says = new Set(lines.map((l) => `${l.from}>${l.to}`));
  const parts = lines.map((l) => ({ ...l, s: stretches(l.d) }));
  const along = (p: ReturnType<typeof stretches>[number], q: ReturnType<typeof stretches>[number]) => {
    const flat = Math.abs(p.y0 - p.y1) < 0.5;
    if (flat !== Math.abs(q.y0 - q.y1) < 0.5) return false;
    if (Math.abs(flat ? p.y0 - q.y0 : p.x0 - q.x0) > 2) return false;
    const [a0, a1, b0, b1] = flat ? [p.x0, p.x1, q.x0, q.x1] : [p.y0, p.y1, q.y0, q.y1];
    return Math.min(Math.max(a0, a1), Math.max(b0, b1)) - Math.max(Math.min(a0, a1), Math.min(b0, b1)) > 4;
  };
  return parts.flatMap((p, i) =>
    parts
      .slice(i + 1)
      .filter((q) => p.from !== q.from && p.to !== q.to && !(says.has(`${p.from}>${q.to}`) && says.has(`${q.from}>${p.to}`)) && p.s.some((s) => q.s.some((r) => along(s, r))))
      .map((q) => `${p.from}>${p.to} along ${q.from}>${q.to}`),
  );
}
/** Every pair of cards, trays or diamonds that overlap. */
function overlaps(b: Board): string[] {
  const boxes = [...b.cards.map((c) => ({ id: c.id, x: c.x, y: c.y, w: c.w, h: c.h })), ...b.decisions.map((d) => ({ id: d.id, x: d.x, y: d.y, w: d.w, h: d.h }))];
  return boxes.flatMap((p, i) => boxes.slice(i + 1).filter((q) => p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h).map((q) => `${p.id} on ${q.id}`));
}

describe('links that go without saying', () => {
  const links = (...ls: string[]) => ls.map((l) => ({ from: l.split(/[>~]/)[0]!, to: l.split(/[>~]/)[1]!, kind: l.includes('~') ? ('SS' as const) : ('FS' as const) }));

  it('drops a link a longer way round already says', () => {
    expect([...impliedLinks(links('a>b', 'b>c', 'a>c'))]).toEqual(['a>c']);
    expect([...impliedLinks(links('a>b', 'b>c', 'c>d', 'a>d', 'b>d'))].sort()).toEqual(['a>d', 'b>d']);
    expect([...impliedLinks(links('a>b', 'a>c', 'b>d', 'c>d'))]).toEqual([]); // a diamond says four things
  });

  it('knows that starting together does not say one finishes first', () => {
    // b may start as a does, and c waits on b: nothing says a is done before c
    expect([...impliedLinks(links('a~b', 'b>c', 'a>c'))]).toEqual([]);
    // but a finished before b started, and c starts with b
    expect([...impliedLinks(links('a>b', 'b~c', 'a>c'))]).toEqual(['a>c']);
    expect([...impliedLinks(links('a~b', 'b~c', 'a~c'))]).toEqual(['a>c']);
  });

  it('never cuts anything off, loops included', () => {
    const reach = (ls: ReturnType<typeof links>, from: string) => {
      const seen = new Set<string>();
      const stack = [from];
      while (stack.length) {
        const id = stack.pop()!;
        for (const l of ls) {
          if (l.from !== id || seen.has(l.to)) continue;
          seen.add(l.to);
          stack.push(l.to);
        }
      }
      return [...seen].sort();
    };
    const all = links('a>b', 'a>c', 'b>c', 'c>b', 'c>d', 'b>d', 'd>e', 'a>e');
    const gone = impliedLinks(all);
    expect(gone.size).toBeGreaterThan(0);
    const left = all.filter((l) => !gone.has(`${l.from}>${l.to}`));
    for (const id of ['a', 'b', 'c', 'd', 'e']) expect(reach(left, id)).toEqual(reach(all, id));
  });
});
describe('what folds', () => {
  it('folds the leading finished phases into ticks, and the rows of outcomes that are true', () => {
    const { fold, board } = sketch(LAUNCH);
    expect(fold!.first).toBe(7);
    expect([...fold!.thin].sort()).toEqual(['A', 'B', 'C']);
    expect(fold!.ticks.size).toBe(9);
    const b = board();
    expect(b.cards.filter((c) => c.tick).map((c) => c.w)).toEqual(Array(9).fill(B.TICK));
    expect(b.lanes.map((l) => l.thin)).toEqual([true, true, true, false, false, false]);
    for (const l of b.lanes.filter((q) => q.thin)) expect(l.h).toBeLessThan(40);
    expect(b.columns[7]!.x).toBeGreaterThanOrEqual(B.FOLD_W); // room for the button that unfolds them
    // unfolded, they are cards and rows like the others
    const wide = board({ folded: false });
    expect(wide.cards.every((c) => !c.tick && c.w === S.W)).toBe(true);
    expect(wide.first).toBe(0);
    expect(b.boardW).toBeLessThan(wide.boardW - 700);
  });

  it('has nothing to fold on a roadmap nobody has started, or one that is finished', () => {
    expect(sketch({ projects: [['a', '', 'todo'], ['b', '', 'now']], links: ['a>b'] }).fold).toBeNull();
    expect(sketch({ projects: [['a', 'X', 'done'], ['b', 'X', 'done']], links: ['a>b'] }).fold).toBeNull();
  });

  it('stops at the first phase with anything left in it, and at a decision still open', () => {
    expect(sketch({ projects: [['a', '', 'done'], ['b', '', 'done'], ['c', '', 'now'], ['d', '', 'done']], links: ['a>b', 'a>c', 'b>d'] }).fold).toEqual({ first: 1, thin: new Set(), ticks: new Set(['a']) });
    const decisions = [{ ...newDecision('q', ['a']), a: { label: 'A', ids: ['b'] }, b: { label: 'B', ids: ['c'] } }];
    expect(sketch({ projects: [['a', '', 'done'], ['b', '', 'todo'], ['c', '', 'todo']], links: [], decisions }).fold!.first).toBe(1);
  });

  it('keeps a project nothing links with the work under way, not behind the fold', () => {
    const { board } = sketch({ projects: [['a', '', 'done'], ['b', '', 'now'], ['any', '', 'todo']], links: ['a>b'] });
    expect(board().byId.get('any')!.col).toBe(1);
    expect(board({ folded: false }).byId.get('any')!.col).toBe(0);
  });

  it('remembers, per roadmap, that it was unfolded', () => {
    const kept = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
    try {
      expect(readFolded('r1')).toBe(true);
      writeFolded('r1', false);
      expect([readFolded('r1'), readFolded('r2')]).toEqual([false, true]);
      writeFolded('r1', true);
      expect(readFolded('r1')).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(readFolded('r1')).toBe(true); // no storage at all: folded
  });
});

describe('trays', () => {
  it('stand cards that share every link together, with one line in and one out', () => {
    const { board } = sketch(LAUNCH);
    const b = board();
    expect(b.trays.map((t) => t.ids.length)).toEqual([8, 2]); // not Accounts and Landing: they lead to different things
    const tabs = b.trays[0]!;
    const into = drawn(b).filter((l) => l.link.from === 'early' && tabs.ids.includes(l.link.to));
    expect(into).toHaveLength(8);
    expect(new Set(into.map((l) => l.d)).size).toBe(1);
    expect(new Set(drawn(b).filter((l) => tabs.ids.includes(l.link.from)).map((l) => l.d)).size).toBe(1);
    for (const id of tabs.ids) expect(through({ x0: tabs.x, y0: tabs.y, x1: tabs.x + tabs.w, y1: tabs.y + tabs.h }, b.byId.get(id)!)).toBe(true);
  });

  it('are as wide as lets the folded board fit the canvas, and as even as they come', () => {
    const { board } = sketch(LAUNCH);
    const across = (minW: number) => new Set(board({ minW }).cards.filter((c) => c.tray === board({ minW }).trays[0]!.key).map((c) => c.x)).size;
    expect([across(1000), across(1500), across(1900)]).toEqual([2, 3, 4]);
    const four = sketch({ projects: ['a', 'b', 'c', 'd'].map((x) => [x, 'X', 'todo'] as const), links: [] }).board({ minW: 1100 });
    expect(new Set(four.cards.map((c) => c.y)).size * new Set(four.cards.map((c) => c.x)).size).toBe(4); // 4 or 2 × 2, never 3 + 1
  });

  it('push only down when a card on one opens; the lines stay where they were', () => {
    const { board } = sketch(LAUNCH);
    const shut = board();
    const open = board({ open: ['tasks'] });
    const grew = OPEN.PAD + 2 * OPEN.ROW_H;
    expect(open.byId.get('tasks')!.h).toBe(S.H + grew);
    expect(open.cards.map((c) => c.x)).toEqual(shut.cards.map((c) => c.x));
    expect(open.byId.get('tasks')!.y).toBe(shut.byId.get('tasks')!.y);
    expect(open.byId.get('projects')!.y).toBe(shut.byId.get('projects')!.y + grew); // the next line of the tray
    expect(open.byId.get('ios')!.y).toBe(shut.byId.get('ios')!.y + grew);
    expect(open.boardH).toBe(shut.boardH + grew);
    expect(open.caps.find((c) => c.outcome.id === 'D')!.cy).toBe(shut.caps.find((c) => c.outcome.id === 'D')!.cy);
    // half way there, everything is half way there
    expect(board({ open: ['tasks'], t: 0.5 }).byId.get('ios')!.y).toBeCloseTo(shut.byId.get('ios')!.y + grew / 2, 5);
  });
});

describe('the lines', () => {
  it('on the roadmap this was drawn for: every link drawn or implied, and nothing behind a card', () => {
    const { board, flow } = sketch(LAUNCH);
    for (const folded of [true, false])
      for (const minW of [0, 1400, 1900]) {
        const b = board({ folded, minW });
        expect(b.lines.map((l) => l.key).sort()).toEqual(flow.links.map((l) => `${l.from}>${l.to}`).sort());
        expect(b.lines.filter((l) => l.implied)).toHaveLength(12);
        expect(new Set(drawn(b).map((l) => l.d)).size).toBeLessThan(24);
        expect(behind(b)).toEqual([]);
        expect(mixed(b)).toEqual([]);
        expect(overlaps(b)).toEqual([]);
        expect(b.boardW).toBeGreaterThanOrEqual(minW);
      }
  });

  it('put what is fed from above over what would be in its way', () => {
    const { board } = sketch(LAUNCH);
    const b = board();
    const row = (id: string) => b.byId.get(id)!.row;
    // Closed beta waits on the tabs and the phone apps, both in rows above: under Accounts or Landing their lines would cross both
    expect(row('closed')).toBeLessThan(row('accounts'));
    expect(row('closed')).toBeLessThan(row('landing'));
    expect(row('accounts')).toBe(row('security')); // still one straight line
  });

  it('leave a gap where one runs down over another', () => {
    const d = squareLine([{ x: 0, y: 0 }, { x: 100, y: 0 }], () => [50, 2, 99]);
    expect(d).toBe('M 0 0 L 46 0 M 54 0 L 100 0'); // not at the very ends, where it would eat the arrow
    expect(squareLine([{ x: 0, y: 0 }, { x: 100, y: 0 }], () => [40, 50])).toBe('M 0 0 L 36 0 M 54 0 L 100 0'); // two side by side: one gap
    expect(squareLine([{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 60 }, { x: 80, y: 60 }])).toBe('M 0 0 L 32 0 Q 40 0 40 8 L 40 52 Q 40 60 48 60 L 80 60');
  });

  it('keep a loop’s way back, on a line of its own', () => {
    const { board } = sketch({ projects: [['a', 'X', 'todo'], ['b', 'X', 'todo'], ['c', 'X', 'todo']], links: ['a>b', 'b>c', 'c>a'] });
    const b = board();
    expect(b.lines.map((l) => l.key).sort()).toEqual(['a>b', 'b>c', 'c>a']);
    for (const l of b.lines) expect(l.d).not.toMatch(/NaN|Infinity|undefined/);
  });

  it('bracket two that start together on their left', () => {
    const { board } = sketch({ projects: [['a', 'X', 'todo'], ['b', 'X', 'todo'], ['c', 'X', 'todo']], links: ['a~b', 'b>c'] });
    const b = board();
    const line = b.lines.find((l) => l.key === 'a>b')!;
    expect(b.byId.get('a')!.col).toBe(b.byId.get('b')!.col);
    expect(line.d.startsWith(`M ${b.byId.get('a')!.x} `)).toBe(true);
    expect(line.item.kind).toBe('SS');
    expect(behind(b)).toEqual([]);
  });

  it('leave from the row they belong to while a card is open', () => {
    const { model, flow } = sketch({ projects: [['a', 'X', 'todo'], ['b', 'X', 'todo']], links: ['a.2>b'] });
    expect(flow.links).toHaveLength(1);
    expect(model.byId.get('b')!.step).toBe(1);
    const b = sketch({ projects: [['a', 'X', 'todo'], ['b', 'X', 'todo']], links: ['a.2>b'] }).board({ open: ['a'] });
    const line = b.lines.find((l) => l.key === 'a.2>b')!;
    const a = b.byId.get('a')!;
    const row = a.rows.find((r) => r.id === 'a.2')!;
    expect(line.d.startsWith(`M ${a.x + S.W} ${a.y + row.y + OPEN.ROW_H / 2} `)).toBe(true);
  });

  it('follow the outcomes wherever they are pinned, and leave out a card they stand over', () => {
    const { board } = sketch(LAUNCH);
    const b = board({ minW: 1500 });
    const end = (d: string) => Number(d.match(/(-?[\d.]+) -?[\d.]+$/)![1]);
    const wide = b.decor(300);
    expect(wide.map((d) => d.key)).toEqual(b.decor(0).map((d) => d.key));
    expect(wide.map((d) => end(d.d))).toEqual(b.decor(0).map((d) => end(d.d) + 300));
    const over = b.decor(b.byId.get('launch')!.x - b.capX);
    expect(over.some((d) => d.from === 'launch')).toBe(false);
    expect(over.filter((d) => !d.from)).toHaveLength(6); // the arrows into the vision always show
    // chevrons ride the open columns only, one line of them per outcome
    expect(b.decor(0).filter((d) => d.from === 'brand')[0]!.chev!.match(/M/g)!.length).toBeLessThanOrEqual(4);
    expect(b.decor(0).filter((d) => !d.from).every((d) => d.chev === undefined)).toBe(true);
  });

  it('take a decision’s paths out of its own two sides', () => {
    const decisions = [{ ...newDecision('q', ['a']), a: { label: 'A', ids: ['b'] }, b: { label: 'B', ids: ['c'] }, backIds: ['d'] }];
    const b = sketch({ projects: [['a', 'X', 'done'], ['b', 'X', 'todo'], ['c', 'X', 'todo'], ['d', 'X', 'todo']], links: ['b>d'], decisions }).board();
    expect(b.decisionLines.map((l) => `${l.kind}:${l.projectId}`).sort()).toEqual(['a:b', 'b:c', 'back:d', 'from:a']);
    const q = b.decisionById.get('q')!;
    const start = (k: string) => b.decisionLines.find((l) => l.kind === k)!.d.split(' ').slice(1, 3).map(Number);
    expect(start('a')).toEqual([q.x + (S.W * 3) / 4, q.y + S.H / 4]);
    expect(start('b')).toEqual([q.x + (S.W * 3) / 4, q.y + (S.H * 3) / 4]);
    expect(behind(b)).toEqual([]);
  });
});

describe('any roadmap', () => {
  /** A small steady generator, so a failure can be run again. */
  const random = (seed: number) => () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  function made(seed: number): Sketch {
    const rnd = random(seed);
    const n = 2 + Math.floor(rnd() * 26);
    const lanes = Math.floor(rnd() * 6);
    const doneTo = rnd() * 1.1 - 0.1;
    const ids = Array.from({ length: n }, (_, i) => `p${i}`);
    const links = new Set<string>();
    for (let k = Math.floor(rnd() * n * 2); k > 0; k--) {
      const a = Math.floor(rnd() * n);
      const b = Math.floor(rnd() * n);
      if (a !== b) links.add(`p${Math.min(a, b)}${rnd() < 0.12 ? '~' : '>'}p${Math.max(a, b)}`);
    }
    const clean = [...links].filter((l) => !(l.includes('~') && links.has(l.replace('~', '>'))));
    const x = Math.floor(rnd() * n);
    const free = ids.filter((_, i) => i > x).slice(0, 2);
    const decisions = rnd() < 0.3 && free.length === 2 ? [{ ...newDecision('q', [`p${x}`]), a: { label: '', ids: [free[0]!] }, b: { label: '', ids: [free[1]!] } }] : [];
    return { projects: ids.map((id, i) => [id, lanes && rnd() < 0.9 ? `o${Math.floor(rnd() * lanes)}` : '', i / n < doneTo ? 'done' : rnd() < 0.5 ? 'now' : 'todo'] as const), links: clean, decisions };
  }

  it('stands every card in its own row and place, with no line behind another card', () => {
    const wrong: string[] = [];
    for (let seed = 1; seed <= 300; seed++) {
      const { board, flow } = sketch(made(seed));
      for (const o of [{}, { folded: false, minW: 1600 }, { open: ['p0', 'p3', 'p5'], minW: 1200 }] as const) {
        const b = board(o);
        const say = (what: string) => wrong.push(`#${seed} ${JSON.stringify(o)}: ${what}`);
        for (const x of overlaps(b)) say(x);
        if ('open' in o) {
          const was = board({ minW: o.minW });
          for (const c of b.cards) if (Math.abs(c.x - was.byId.get(c.id)!.x) > 14) say(`${c.id} moved sideways`);
        }
        for (const x of behind(b)) say(x);
        for (const x of mixed(b)) say(x);
        for (const c of b.cards) {
          const l = b.lanes.find((q) => q.id === c.lane)!;
          if (c.y < l.top || c.y + c.h > l.top + l.h) say(`${c.id} outside its row`);
        }
        for (const d of [...b.lines.map((l) => l.d), ...b.decor(0).map((x) => x.d), ...b.decisionLines.map((x) => x.d)]) if (/NaN|Infinity|undefined/.test(d)) say(d);
        if (b.cards.length !== flow.cards.length) say('a card is missing');
      }
    }
    expect([wrong.length, ...wrong.slice(0, 12)]).toEqual([0]);
  });

  it('keeps who stands where while a card opens: a frame only moves things down', () => {
    const { board } = sketch(LAUNCH);
    const at = (t: number) => board({ open: ['tasks', 'ios'], t, minW: 1500 });
    const xs = (b: Board) => b.cards.map((c) => [c.id, c.col, c.row, c.x]);
    for (const t of [0.2, 0.5, 0.8]) expect(xs(at(t))).toEqual(xs(at(1)));
  });
  it('comes out the same every time', () => {
    const s = sketch(LAUNCH);
    expect(s.board({ minW: 1500 }).lines).toEqual(s.board({ minW: 1500 }).lines);
    expect(foldOf(s.flow)).toEqual(s.fold);
  });
});
