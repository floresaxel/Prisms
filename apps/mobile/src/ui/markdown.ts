/**
 * The Markdown the platform's notes are kept in, read into blocks for the phone
 * to draw (pure; unit-tested), and the small edits its toolbar makes to the text.
 *
 * It covers what the web's editor writes: headings, bold, italic, code, links,
 * lists, checklists, quotes and rules, and the words that are a task (a `prisms://task/…`
 * link, which the app opens itself). Anything else shows as it was typed.
 */

export interface Span {
  text: string;
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
  strike?: boolean;
  link?: string;
}

export type Block =
  | { kind: 'heading'; level: 1 | 2 | 3; spans: Span[] }
  | { kind: 'text'; spans: Span[] }
  | { kind: 'bullet'; depth: number; spans: Span[] }
  | { kind: 'number'; depth: number; n: number; spans: Span[] }
  /** `line` is where its box is in the text, so a tap can tick it. */
  | { kind: 'check'; depth: number; done: boolean; line: number; spans: Span[] }
  | { kind: 'quote'; spans: Span[] }
  | { kind: 'rule' };

const INLINE = /\*\*(\S(?:.*?\S)?)\*\*(?!\*)|__(\S(?:.*?\S)?)__(?!_)|~~([^~]+?)~~|`([^`]+?)`|\[([^\]]+?)\]\((https?:\/\/[^\s)]+|prisms:\/\/task\/[0-9a-f-]+)\)|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])|(?<![\w*])\*([^*\s](?:[^*]*?[^*\s])?)\*(?![\w*])|(?<![\w_])_([^_\s](?:[^_]*?[^_\s])?)_(?![\w_])/g;

const unescape = (t: string) => t.replace(/\\([\\`*_{}[\]()#+\-.!~>|])/g, '$1').replace(/&nbsp;| /g, ' ');

export function readSpans(text: string): Span[] {
  const out: Span[] = [];
  let at = 0;
  const plain = (to: number) => {
    if (to > at) out.push({ text: unescape(text.slice(at, to)) });
  };
  for (const m of text.matchAll(INLINE)) {
    plain(m.index);
    at = m.index + m[0].length;
    const [, b1, b2, strike, code, label, href, bare, i1, i2] = m;
    if (b1 ?? b2) out.push(...readSpans((b1 ?? b2)!).map((x) => ({ ...x, bold: true })));
    else if (strike) out.push(...readSpans(strike).map((x) => ({ ...x, strike: true })));
    else if (code) out.push({ text: code, code: true });
    else if (label && href) out.push(...readSpans(label).map((x) => ({ ...x, link: href })));
    else if (bare) out.push({ text: bare, link: bare });
    else out.push(...readSpans((i1 ?? i2)!).map((x) => ({ ...x, italic: true })));
  }
  plain(text.length);
  return out;
}

const ITEM = /^(\s*)(?:([-*+])|(\d{1,3})[.)])\s+(?:\[([ xX])\]\s+)?(.*)$/;

export function readMarkdown(text: string): Block[] {
  const out: Block[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length > 0) out.push({ kind: 'text', spans: readSpans(para.join('\n')) });
    para = [];
  };
  text.split(/\r?\n/).forEach((line, i) => {
    if (line.trim() === '') return flush();
    const h = /^(#{1,6})\s+(.*?)\s*#*$/.exec(line);
    if (h) {
      flush();
      out.push({ kind: 'heading', level: Math.min(3, h[1]!.length) as 1 | 2 | 3, spans: readSpans(h[2]!) });
      return;
    }
    if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
      flush();
      out.push({ kind: 'rule' });
      return;
    }
    const item = ITEM.exec(line);
    if (item) {
      flush();
      const depth = Math.min(4, Math.floor(item[1]!.replace(/\t/g, '  ').length / 2));
      const spans = readSpans(item[5]!);
      if (item[4] !== undefined) out.push({ kind: 'check', depth, done: item[4] !== ' ', line: i, spans });
      else if (item[3] !== undefined) out.push({ kind: 'number', depth, n: Number(item[3]), spans });
      else out.push({ kind: 'bullet', depth, spans });
      return;
    }
    const quote = /^\s*>\s?(.*)$/.exec(line);
    if (quote) {
      flush();
      out.push({ kind: 'quote', spans: readSpans(quote[1]!) });
      return;
    }
    para.push(line.replace(/\\$/, '').trimEnd());
  });
  flush();
  return out;
}

/** The text with the box on `line` ticked, or unticked. */
export function toggleCheck(text: string, line: number): string {
  const lines = text.split('\n');
  const at = lines[line];
  if (at === undefined) return text;
  lines[line] = at.replace(/^(\s*(?:[-*+]|\d{1,3}[.)])\s+\[)([ xX])(\])/, (_, a: string, x: string, b: string) => `${a}${x === ' ' ? 'x' : ' '}${b}`);
  return lines.join('\n');
}

/** The first words of a note, for a list of notes. */
export function plainText(text: string): string {
  return readMarkdown(text)
    .filter((b): b is Exclude<Block, { kind: 'rule' }> => b.kind !== 'rule')
    .map((b) => b.spans.map((x) => x.text).join(''))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// ── writing ──────────────────────────────────────────────────────────────────

export interface Edit {
  text: string;
  /** Where the caret goes afterwards. */
  at: number;
}

export type LineTool = 'heading' | 'list' | 'checklist' | 'quote';
const MARK: Record<LineTool, string> = { heading: '## ', list: '- ', checklist: '- [ ] ', quote: '> ' };
const ANY_MARK = /^(\s*)(?:#{1,6}\s+|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d{1,3}[.)]\s+|>\s?)/;

/** Turn the caret's line into a heading, a list item… or back into plain text. */
export function toolLine(text: string, at: number, tool: LineTool): Edit {
  const start = text.lastIndexOf('\n', at - 1) + 1;
  const endAt = text.indexOf('\n', start);
  const end = endAt === -1 ? text.length : endAt;
  const line = text.slice(start, end);
  const mark = MARK[tool];
  const bare = line.replace(ANY_MARK, '$1');
  const had = line.startsWith(mark) || (tool === 'checklist' && /^\s*[-*+]\s+\[[xX]\]\s/.test(line)) || (tool === 'heading' && /^#{1,6}\s/.test(line)) || (tool === 'list' && /^\s*[-*+]\s+(?!\[)/.test(line));
  const next = had ? bare : mark + bare.trimStart();
  return { text: text.slice(0, start) + next + text.slice(end), at: Math.max(start, at + next.length - line.length) };
}

/** Make the selection bold or italic (or, with nothing selected, open a pair to write in). */
export function toolWrap(text: string, from: number, to: number, mark: '**' | '*'): Edit {
  const inside = text.slice(from, to);
  const n = mark.length;
  if (from >= n && text.slice(from - n, from) === mark && text.slice(to, to + n) === mark) {
    return { text: text.slice(0, from - n) + inside + text.slice(to + n), at: to - n };
  }
  return { text: text.slice(0, from) + mark + inside + mark + text.slice(to), at: inside === '' ? from + n : to + 2 * n };
}

/** An iPhone turns the first two of three dashes into a long one. On a line of their own they were meant as a rule. */
export function threeDashes(text: string, caret: number): Edit | null {
  const start = text.lastIndexOf('\n', caret - 1) + 1;
  if (!/^[ \t]*—-$/.test(text.slice(start, caret))) return null;
  return { text: `${text.slice(0, caret - 2)}---${text.slice(caret)}`, at: caret + 1 };
}

/**
 * Return pressed inside a list carries the list on; on an empty item it ends it.
 * `before` is the text as it was; returns null when there is nothing to do.
 */
export function continueList(before: string, after: string, caret: number): Edit | null {
  if (after.length !== before.length + 1 || after[caret - 1] !== '\n') return null;
  const lineStart = after.lastIndexOf('\n', caret - 2) + 1;
  const line = after.slice(lineStart, caret - 1);
  const m = /^(\s*)(?:([-*+])(\s+\[[ xX]\])?|(\d{1,3})([.)]))\s+(.*)$/.exec(line);
  if (!m) return null;
  const [, indent, bullet, box, n, dot, rest] = m;
  if (rest === '') return { text: after.slice(0, lineStart) + after.slice(caret), at: lineStart };
  const mark = bullet ? `${indent}${bullet}${box ? ' [ ]' : ''} ` : `${indent}${Number(n) + 1}${dot} `;
  return { text: after.slice(0, caret) + mark + after.slice(caret), at: caret + mark.length };
}
