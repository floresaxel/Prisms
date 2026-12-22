import { buildTreeIndex, type Node } from '@prisms/core';
import { describe, expect, it } from 'vitest';

import { findTasks, foldText, newestOpen, searchIndex, similarTasks, titleParts } from '../src/task-search';
import { shapeFixture } from './util/shape-fixture';

const { ids } = shapeFixture();
let n = 0;
/** A task made after the ones before it; `done` / `deleted` by a timestamp. */
const make = (title: string, extra: Partial<Node> = {}): Node => ({
  ...ids.t2,
  id: `s-${++n}`,
  title,
  parent_id: ids.p1.id,
  completed_at: null,
  attributes: {},
  created_at: new Date(Date.UTC(2026, 0, 1) + n * 60_000).toISOString(),
  ...extra,
});
const DONE = { completed_at: '2026-02-01T10:00:00.000Z' };

function index(tasks: Node[], deleted: Node[] = []) {
  return searchIndex(
    buildTreeIndex([ids.v, ids.r1, ids.p1, ...tasks]),
    deleted.map((task) => ({ task, projectId: null, projectTitle: null })),
  );
}
const titles = (m: { rows: { title: string }[] }) => m.rows.map((r) => r.title);

describe('foldText', () => {
  it('drops case and accents and keeps every character in its place', () => {
    expect(foldText('Café LIST')).toBe('cafe list');
    for (const s of ['Größe İstanbul', 'ﬁn 👩‍🚀 x', '日本語 タスク']) expect(foldText(s)).toHaveLength(s.length);
  });
});

describe('findTasks', () => {
  it('needs every word, in any order, whatever the case or accents', () => {
    const ix = index([make('Review portal copy with Lena'), make('Review the budget'), make('Café list')]);
    expect(titles(findTasks(ix, 'lena REVIEW'))).toEqual(['Review portal copy with Lena']);
    expect(titles(findTasks(ix, 'cafe'))).toEqual(['Café list']);
    expect(titles(findTasks(ix, 'CAFÉ'))).toEqual(['Café list']);
    expect(titles(findTasks(ix, 'budget lena'))).toEqual([]);
  });

  it('finds a title whose accents are stored apart from their letters', () => {
    expect(titles(findTasks(index([make('Re\u0301sume\u0301 draft')]), 'resume'))).toEqual(['Résumé draft']);
  });

  it('lists open, then done, then deleted; a title starting with the word leads its group', () => {
    const ix = index([make('Send invoices'), make('Invoice Noor'), make('Old invoice', DONE)], [make('Invoice app')]);
    expect(titles(findTasks(ix, 'inv'))).toEqual(['Invoice Noor', 'Send invoices', 'Old invoice', 'Invoice app']);
  });

  it('finds nothing for an empty search', () => {
    expect(findTasks(index([make('A')]), '   ').rows).toEqual([]);
  });

  it('takes what was typed literally', () => {
    const ix = index([make('Fix a/b test (again)'), make('Fix ab test')]);
    expect(titles(findTasks(ix, 'a/b ('))).toEqual(['Fix a/b test (again)']);
  });
});

describe('similarTasks', () => {
  const ix = index([
    make('Call the plumber about the sink'),
    make('Call the dentist'),
    make('Recall the survey'),
    make('Send the December invoices'),
    make('Send the November invoices', DONE),
  ], [make('Call the plumber again')]);

  it('matches the start of words while one is still being typed', () => {
    expect(titles(similarTasks(ix, 'call the plumb'))).toEqual(['Call the plumber about the sink']);
  });

  it('one word is enough on its own, and not inside another word', () => {
    expect(titles(similarTasks(ix, 'call')).sort()).toEqual(['Call the dentist', 'Call the plumber about the sink']);
  });

  it('one shared word out of two is not a duplicate', () => {
    expect(similarTasks(ix, 'call the zoo').rows).toEqual([]);
  });

  it('lists done ones after open ones, and never deleted ones', () => {
    expect(titles(similarTasks(ix, 'send invoices'))).toEqual(['Send the December invoices', 'Send the November invoices']);
    expect(titles(similarTasks(ix, 'plumber again'))).toEqual([]);
  });

  it('says nothing for filler words alone', () => {
    expect(similarTasks(ix, 'the').rows).toEqual([]);
  });

  it('keeps only the closest', () => {
    const two = index([make('Book the big room'), make('Book the big room in May')]);
    expect(titles(similarTasks(two, 'book big room may'))).toEqual(['Book the big room in May']);
  });
});

describe('newestOpen', () => {
  it('leaves done ones out, newest first even past a pinned one', () => {
    const pinned = make('Pinned', { attributes: { tasks_pinned: true } });
    const ix = index([pinned, make('Middle'), make('Finished', DONE), make('Latest')]);
    expect(newestOpen(ix, 2).map((r) => r.title)).toEqual(['Latest', 'Middle']);
  });
});

describe('titleParts', () => {
  const parts = (title: string, words: string[], starts?: boolean) =>
    titleParts({ title, folded: foldText(title) }, words, starts).map((p) => (p.hit ? `[${p.text}]` : p.text)).join('');

  it('marks the letters as they are written, joining touching matches', () => {
    expect(parts('Café list for the CAFE', ['cafe'])).toBe('[Café] list for the [CAFE]');
    expect(parts('Invoices', ['inv', 'voi'])).toBe('[Invoi]ces');
    expect(parts('Plain', [])).toBe('Plain');
  });

  it('can mark only the starts of words', () => {
    expect(parts('Call to recall', ['call'], true)).toBe('[Call] to recall');
  });
});
