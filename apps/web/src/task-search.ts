/**
 * Finding tasks by title, for the search in Tasks' capture bar (components/TaskFind.tsx).
 * Every word typed has to be in the title, in any order, anywhere in it. Open tasks come
 * first, then done, then recently deleted. Case and accents never matter ("cafe" finds
 * "Café").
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

/** A row's title cut into plain and matched pieces. */
export function titleParts(row: Pick<SearchRow, 'title' | 'folded'>, words: readonly string[]): TitlePart[] {
  const on = new Array<boolean>(row.title.length).fill(false);
  for (const w of words) {
    if (w === '') continue;
    for (let i = row.folded.indexOf(w); i >= 0; i = row.folded.indexOf(w, i + w.length)) {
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
