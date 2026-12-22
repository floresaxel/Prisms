/**
 * Finding tasks by title, for Tasks' one bar (components/TaskFind.tsx). The bar asks
 * two different questions:
 *   • find — "where is the task called…": every word typed has to be in the title, in any
 *     order, anywhere in it. Open tasks first, then done, then recently deleted.
 *   • similar — "is this already on my list?", while a new task is being typed: a
 *     task has to share at least two of the telling words (one, when only one is typed)
 *     and at least half of them, and only the closest tasks are kept. Deleted tasks
 *     don't count: they are off the list.
 * Case and accents never matter ("cafe" finds "Café").
 *
 * Pure: every title is folded once, when the index is built from the node tree, so a
 * keystroke is a plain text check over what is already in memory.
 */
import type { TreeIndex } from '@prisms/core';

import { byDateRows, type ByDateRow, type DeletedLike } from './all-tasks';
import { newestFirst } from './myday-lists';

/** One folded character per character, so a match's place in the folded text is its place in the title. */
export function foldText(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    const bare = c.normalize('NFD')[0]!.toLowerCase();
    out += bare.length === 1 ? bare : c;
  }
  return out;
}

export interface SearchRow extends ByDateRow {
  /** The title as shown and searched (accents composed, so the two line up). */
  title: string;
  folded: string;
  /** The folded title's words, each with a space before it: `' ' + w` is "a word starting with w". */
  words: string;
}

const spaced = (folded: string): string => ` ${folded.replace(/[^\p{L}\p{N}]+/gu, ' ').trim()}`;

/** Every task and capture, folded and ready to search: pinned first, then newest first. */
export function searchIndex(tree: TreeIndex, deleted: readonly DeletedLike[]): SearchRow[] {
  return byDateRows(tree, deleted, 'all').map((row) => {
    const title = row.task.title.normalize('NFC');
    const folded = foldText(title);
    return { ...row, title, folded, words: spaced(folded) };
  });
}

export interface Matches {
  rows: SearchRow[];
  /** What to mark in the titles. */
  words: string[];
}

const NOTHING: Matches = { rows: [], words: [] };
const STATE_ORDER = { open: 0, done: 1, deleted: 2 } as const;

/** The words of a search, folded; the same word twice counts once. */
export function findWords(query: string): string[] {
  return [...new Set(foldText(query.normalize('NFC')).split(/\s+/).filter(Boolean))];
}

/** Tasks whose title holds every word: open, done, deleted; a title starting with the first word leads its group. */
export function findTasks(index: readonly SearchRow[], query: string): Matches {
  const words = findWords(query);
  const first = words[0];
  if (first === undefined) return NOTHING;
  const rank = (r: SearchRow) => (r.folded.startsWith(first) ? 0 : r.words.includes(` ${first}`) ? 1 : 2);
  const rows = index
    .filter((r) => words.every((w) => r.folded.includes(w)))
    .map((r) => ({ r, k: rank(r) }))
    .sort((a, b) => STATE_ORDER[a.r.state] - STATE_ORDER[b.r.state] || a.k - b.k)
    .map((x) => x.r);
  return { rows, words };
}

/** Too common to say two tasks are alike. */
const FILLER = new Set(['the', 'and', 'for', 'with', 'from', 'about', 'that', 'this', 'into', 'an', 'to', 'of', 'in', 'on', 'at', 'my', 'is', 'it', 'by', 'or']);

/** Tasks already there that read like the title being typed, closest first. */
export function similarTasks(index: readonly SearchRow[], title: string): Matches {
  const words = [...new Set(spaced(foldText(title.normalize('NFC'))).split(' '))].filter((w) => w.length > 1 && !FILLER.has(w));
  if (words.length === 0) return NOTHING;
  const enough = Math.max(Math.min(2, words.length), Math.ceil(words.length / 2));
  let best = enough;
  const scored: { r: SearchRow; n: number }[] = [];
  for (const r of index) {
    if (r.state === 'deleted') continue;
    let n = 0;
    for (const w of words) if (r.words.includes(` ${w}`)) n++;
    if (n < enough) continue;
    if (n > best) best = n;
    scored.push({ r, n });
  }
  // once a task shares three words, the ones sharing two are noise
  const rows = scored
    .filter((s) => s.n === best)
    .map((s) => s.r)
    .sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state]);
  return { rows, words };
}

/** The latest open tasks, for a search nothing has been typed into yet. */
export function newestOpen(index: readonly SearchRow[], count: number): SearchRow[] {
  return index
    .filter((r) => r.state === 'open')
    .sort((a, b) => newestFirst(a.task, b.task))
    .slice(0, count);
}

export interface TitlePart {
  text: string;
  hit: boolean;
}

/** A row's title cut into plain and matched pieces. `wordStarts` marks only where a word begins with the match. */
export function titleParts(row: Pick<SearchRow, 'title' | 'folded'>, words: readonly string[], wordStarts = false): TitlePart[] {
  const on = new Array<boolean>(row.title.length).fill(false);
  for (const w of words) {
    if (w === '') continue;
    for (let i = row.folded.indexOf(w); i >= 0; i = row.folded.indexOf(w, i + w.length)) {
      if (wordStarts && i > 0 && /[\p{L}\p{N}]/u.test(row.folded[i - 1]!)) continue;
      on.fill(true, i, i + w.length);
    }
  }
  const out: TitlePart[] = [];
  for (let i = 0; i < row.title.length; i++) {
    const last = out.at(-1);
    if (last && last.hit === on[i]) last.text += row.title[i];
    else out.push({ text: row.title[i]!, hit: on[i]! });
  }
  return out;
}
