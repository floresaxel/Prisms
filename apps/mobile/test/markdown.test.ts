import { describe, expect, it } from 'vitest';

import { continueList, plainText, readMarkdown, readSpans, threeDashes, toggleCheck, toolLine, toolWrap } from '../src/ui/markdown';

describe('reading Markdown', () => {
  it('reads the blocks the web editor writes', () => {
    const blocks = readMarkdown('# Day one\n\nSlept **well**, then *ran*.\n\n- milk\n- eggs\n  - six\n\n1. first\n2. second\n\n- [ ] call\n- [x] book\n\n> keep going\n\n---');
    expect(blocks.map((b) => b.kind)).toEqual(['heading', 'text', 'bullet', 'bullet', 'bullet', 'number', 'number', 'check', 'check', 'quote', 'rule']);
    expect(blocks[4]).toMatchObject({ depth: 1 });
    expect(blocks[8]).toMatchObject({ done: true, line: 12 });
  });

  it('reads the marks inside a line, and leaves loose ones alone', () => {
    expect(readSpans('a **b *c*** `d` [e](https://f.g) 2 * 3 * 4 snake_case_name')).toEqual([
      { text: 'a ' },
      { text: 'b ', bold: true },
      { text: 'c', italic: true, bold: true },
      { text: ' ' },
      { text: 'd', code: true },
      { text: ' ' },
      { text: 'e', link: 'https://f.g' },
      { text: ' 2 * 3 * 4 snake_case_name' },
    ]);
  });

  it('only http links become links', () => {
    expect(readSpans('[x](javascript:alert(1))')).toEqual([{ text: '[x](javascript:alert(1))' }]);
    expect(readSpans('see https://prisms.app/a.')).toEqual([{ text: 'see ' }, { text: 'https://prisms.app/a', link: 'https://prisms.app/a' }, { text: '.' }]);
  });

  it('words that are a task are a link to it; no other address of the app is', () => {
    const url = 'prisms://task/0190c0de-0000-7000-8000-000000000001';
    expect(readSpans(`[call Ana](${url}) now`)).toEqual([{ text: 'call Ana', link: url }, { text: ' now' }]);
    expect(plainText(`- [ ] [call Ana](${url})`)).toBe('call Ana');
    expect(readSpans(`[**call** Ana](${url})`)).toEqual([{ text: 'call', bold: true, link: url }, { text: ' Ana', link: url }]);
    expect(readSpans('[x](prisms://clock-out)')).toEqual([{ text: '[x](prisms://clock-out)' }]);
  });

  it('gives the words without the marks', () => {
    expect(plainText('## Plan\n- [ ] **call** Ana\n\nthen rest')).toBe('Plan call Ana then rest');
  });
});

describe('writing Markdown', () => {
  it('ticks a box by its line', () => {
    expect(toggleCheck('a\n- [ ] b\n- [x] c', 1)).toBe('a\n- [x] b\n- [x] c');
    expect(toggleCheck('a\n- [ ] b\n- [x] c', 2)).toBe('a\n- [ ] b\n- [ ] c');
    expect(toggleCheck('a', 4)).toBe('a');
  });

  it('turns a line into a list item and back', () => {
    expect(toolLine('one\ntwo', 5, 'list')).toEqual({ text: 'one\n- two', at: 7 });
    expect(toolLine('one\n- two', 7, 'list')).toEqual({ text: 'one\ntwo', at: 5 });
    expect(toolLine('- two', 5, 'checklist')).toEqual({ text: '- [ ] two', at: 9 });
    expect(toolLine('# two', 5, 'heading')).toEqual({ text: 'two', at: 3 });
  });

  it('wraps the selection, and unwraps it', () => {
    expect(toolWrap('a word here', 2, 6, '**')).toEqual({ text: 'a **word** here', at: 10 });
    expect(toolWrap('a **word** here', 4, 8, '**')).toEqual({ text: 'a word here', at: 6 });
    expect(toolWrap('', 0, 0, '*')).toEqual({ text: '**', at: 1 });
  });

  it('carries a list on, and ends it on an empty item', () => {
    expect(continueList('- a', '- a\n', 4)).toEqual({ text: '- a\n- ', at: 6 });
    expect(continueList('- [x] a', '- [x] a\n', 8)).toEqual({ text: '- [x] a\n- [ ] ', at: 14 });
    expect(continueList('2. a', '2. a\n', 5)).toEqual({ text: '2. a\n3. ', at: 8 });
    expect(continueList('- a\n- ', '- a\n- \n', 7)).toEqual({ text: '- a\n', at: 4 });
    expect(continueList('plain', 'plain\n', 6)).toBeNull();
    expect(continueList('- a', '- ab', 4)).toBeNull();
  });

  it('makes a rule of the dashes an iPhone joined', () => {
    expect(threeDashes('one\n—-', 6)).toEqual({ text: 'one\n---', at: 7 });
    expect(threeDashes('—-\ntwo', 2)).toEqual({ text: '---\ntwo', at: 3 });
    expect(readMarkdown(threeDashes('—-', 2)!.text)).toEqual([{ kind: 'rule' }]);
    // in a sentence, or not all there yet, they stay what they are
    for (const [text, at] of [['so —-', 5], ['—', 1], ['—- ', 3], ['a', 1], ['', 0]] as const) expect(threeDashes(text, at), text).toBeNull();
  });
});
