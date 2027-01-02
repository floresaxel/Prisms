// @vitest-environment jsdom
/** With the real editor (rich-editor.test.ts stubs TipTap): what it lets through (V-25), and that its parts fit together. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Editor } from '@tiptap/react';
import { describe, expect, it } from 'vitest';

import { editorMarkdown, isAllowedLink, richMarkdownExtensions } from '../src/components/RichJournalEditor';
import { canMakeTask, lineRange, linkTask, TaskLink, taskLinkIn, taskTextEdit, unlinkTask, withoutTasksOf, type TaskTextEdit } from '../src/components/task-link-mark';

describe('V-25 — which links a note may hold', () => {
  it.each(['https://example.com', 'http://example.com/x?y=1#z', 'mailto:nora@example.com', 'HTTPS://EXAMPLE.COM', ' https://example.com '])('%s', (url) => {
    expect(isAllowedLink(url)).toBe(true);
  });

  it.each(['ftp://example.com', 'ftps://example.com', 'tel:+15551234', 'callto:x', 'sms:+15551234', 'cid:x', 'xmpp:x@y.z', '//evil.example', '/settings', './x', '../x', '#top', '?q', 'javascript:alert(1)', 'java\nscript:alert(1)', 'data:text/html,x', 'vbscript:x', 'blob:https://x.y/z', 'file:///etc/passwd', '\\\\evil.example\\x', ''])('not %j', (url) => {
    expect(isAllowedLink(url)).toBe(false);
  });

  it('is asked by the editor, about what is pasted and what it draws', () => {
    const at = (markdown: string) => {
      const editor = new Editor({ extensions: richMarkdownExtensions(), content: markdown });
      const html = editor.getHTML();
      editor.destroy();
      return html;
    };
    expect(at('[a](https://example.com)')).toContain('href="https://example.com"');
    expect(at('[a](mailto:nora@example.com)')).toContain('href="mailto:nora@example.com"');
    for (const url of ['ftp://example.com/x', 'tel:+15551234', '//evil.example/x', 'javascript:alert(1)']) {
      expect(at(`[a](${url})`), url).not.toMatch(/href="[^"]/);
    }
  });
});

describe('words of a note that are a task', () => {
  const ID = '0190c0de-0000-7000-8000-000000000001';
  const OTHER = '0190c0de-0000-7000-8000-000000000002';
  const LINK = `(prisms://task/${ID})`;
  const edit = (content: string, at: number) => {
    const editor = new Editor({ extensions: [...richMarkdownExtensions(), TaskLink], content });
    editor.commands.setTextSelection(at);
    return editor;
  };
  const made = (content: string, at = 3) => {
    const editor = edit(content, at);
    linkTask(editor, lineRange(editor), ID);
    return editor;
  };

  it.each([
    ['a line, and only that one', 'call Ana\n\nrest', 3, `[call Ana]${LINK}\n\nrest`],
    ['a line with bold in it', '**call** Ana', 3, `[**call** Ana]${LINK}`],
    ['a checklist item, still a box to tick', '* [ ] call Ana', 5, `* [ ] [call Ana]${LINK}`],
    ['a web address in the line keeps its own link', 'read [this](https://a.test) now', 3, `[read]${LINK} [this](https://a.test) [now]${LINK}`],
  ])('%s', (_what, before, at, after) => {
    const editor = made(before, at);
    expect(editorMarkdown(editor)).toBe(after);
    // and the same again once it has been stored and read back
    const again = edit(after, at);
    expect(editorMarkdown(again)).toBe(after);
    expect(taskLinkIn(again, lineRange(again))).toBe(ID);
    expect(again.getHTML()).toContain(`data-task-link="${ID}"`);
    expect(again.getHTML()).not.toContain('href="prisms:');
    editor.destroy();
    again.destroy();
  });

  /** Keys as the browser sends them: text takes the marks of where it goes, as when typing. */
  const type = (editor: Editor, text: string) => editor.view.dispatch(editor.state.tr.insertText(text));
  const watch = (editor: Editor) => {
    const seen: TaskTextEdit[] = [];
    editor.on('update', ({ transaction }) => {
      const e = taskTextEdit(transaction, editor.state.doc);
      if (e) seen.push(e);
    });
    return seen;
  };

  it('what is typed at its end is part of it, a new line is not, and taking it back leaves the words', () => {
    const editor = made('call Ana');
    expect(editor.state.selection.empty && editor.state.selection.from).toBe(editor.state.doc.content.size - 1); // the caret is after it
    type(editor, '!');
    editor.commands.splitBlock();
    type(editor, 'rest');
    expect(editorMarkdown(editor)).toBe(`[call Ana!]${LINK}\n\nrest`);
    unlinkTask(editor, OTHER);
    expect(editorMarkdown(editor)).toContain(LINK);
    unlinkTask(editor, ID);
    expect(editorMarkdown(editor)).toBe('call Ana!\n\nrest');
    editor.destroy();
  });

  it('a new checkbox under one starts plain too', () => {
    const editor = made('* [ ] call Ana', 5);
    editor.commands.splitListItem('taskItem');
    type(editor, 'milk');
    expect(editorMarkdown(editor)).toBe(`* [ ] [call Ana]${LINK}\n\n* [ ] milk`);
    editor.destroy();
  });

  it('tells its words edited, gone and back, and nothing of the rest of the note', () => {
    const editor = edit(`[call Ana]${LINK} at home\n\nrest`, 9);
    const seen = watch(editor);
    type(editor, ' now');
    expect(seen.pop()).toEqual({ edited: [{ id: ID, was: 'call Ana', text: 'call Ana now' }], gone: [], back: [], cut: false });
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    type(editor, '!');
    expect(seen).toEqual([]);
    editor.commands.deleteRange({ from: 1, to: 13 });
    expect(seen.pop()).toMatchObject({ edited: [], gone: [ID], back: [] });
    editor.commands.undo();
    expect(seen.pop()).toMatchObject({ gone: [], back: [ID] });
    editor.view.dispatch(editor.state.tr.delete(1, 13).setMeta('uiEvent', 'cut'));
    expect(seen.pop()).toMatchObject({ gone: [ID], cut: true });
    editor.destroy();
  });

  it('what is written where its last word was is not it', () => {
    const editor = made('call Ana');
    // as the browser's Backspace does it: the marks of what goes are kept for the next key
    const back = (from: number, to: number) => {
      const { doc, tr } = editor.state;
      editor.view.dispatch(tr.delete(from, to).ensureMarks(doc.resolve(from).marksAcross(doc.resolve(to))!));
    };
    back(5, 9);
    type(editor, ' Bo');
    expect(editorMarkdown(editor)).toBe(`[call Bo]${LINK}`); // some were left: still it
    back(1, 8);
    type(editor, 'milk');
    expect(editorMarkdown(editor)).toBe('milk');
    editor.destroy();
  });

  it('making one, taking it back and a note arriving are not edits', () => {
    const editor = edit('call Ana', 3);
    const seen = watch(editor);
    linkTask(editor, lineRange(editor), ID);
    unlinkTask(editor, ID);
    linkTask(editor, lineRange(editor), ID);
    editor.commands.setContent('something else', { emitUpdate: false });
    expect(seen).toEqual([]);
    editor.destroy();
  });

  it('a web address among its words is part of its title', () => {
    const editor = edit(`[read]${LINK} [this](https://a.test) [now]${LINK}`, 1);
    const seen = watch(editor);
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    type(editor, ' or never');
    expect(seen.pop()!.edited).toEqual([{ id: ID, was: 'read this now', text: 'read this now or never' }]);
    editor.destroy();
  });

  it('a copy pasted beside it is plain; one that was cut is it again', () => {
    const editor = edit(`[call Ana]${LINK}\n\nrest`, 1);
    const copy = editor.state.doc.slice(0, 10);
    const marks = (s: typeof copy) => s.content.firstChild!.firstChild!.marks.length;
    expect(marks(copy)).toBe(1);
    expect(marks(withoutTasksOf(editor.state.doc, copy))).toBe(0);
    editor.commands.deleteRange({ from: 0, to: 10 });
    expect(marks(withoutTasksOf(editor.state.doc, copy))).toBe(1);
    editor.destroy();
  });

  it('a task is offered on a checkbox line and over highlighted text, unless it is one that is still there', () => {
    const offer = (content: string, at: number | { from: number; to: number }, there = true) => {
      const editor = new Editor({ extensions: [...richMarkdownExtensions(), TaskLink], content });
      editor.commands.setTextSelection(at);
      const is = canMakeTask(editor, () => there);
      editor.destroy();
      return is;
    };
    expect(offer('call Ana', 3)).toBe(false);
    expect(offer('- call Ana', 5)).toBe(false);
    expect(offer('* [ ] call Ana', 5)).toBe(true);
    expect(offer('call Ana', { from: 1, to: 5 })).toBe(true);
    expect(offer(`* [ ] [call Ana]${LINK}`, 5)).toBe(false);
    expect(offer(`* [ ] [call Ana]${LINK}`, 5, false)).toBe(true);
  });

  it('nothing but a task’s own address is one, and no other field takes it', () => {
    for (const url of ['prisms://task/x', 'prisms://clock-out', `prisms://task/${ID}/../add`, `https://task/${ID}`]) {
      const editor = edit(`[a](${url})`, 1);
      expect(taskLinkIn(editor, lineRange(editor)), url).toBeNull();
      editor.destroy();
    }
    expect(isAllowedLink(`prisms://task/${ID}`)).toBe(false);
  });
});

describe('the editor’s parts', () => {
  it('are there once each: two copies of one do not take each other’s documents, and Enter stops working', () => {
    const lock = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../pnpm-lock.yaml'), 'utf8');
    const packages = lock.slice(lock.indexOf('\npackages:'), lock.indexOf('\nsnapshots:'));
    const versions = new Map<string, string[]>();
    for (const m of packages.matchAll(/^ {2}'?(prosemirror-[\w-]+|@tiptap\/[\w-]+)@([\d.]+)'?:\r?$/gm)) versions.set(m[1]!, [...(versions.get(m[1]!) ?? []), m[2]!]);
    expect(versions.size).toBeGreaterThan(20);
    expect([...versions].filter(([, v]) => v.length > 1)).toEqual([]);
  });

  it.each([
    ['[ ] ', '- a\n- b\n\n* [ ] c'],
    ['[x] ', '- a\n- b\n\n* [x] c'],
  ])('turn the one line where %j is typed into a task, and leave the bullets above it', (typed, want) => {
    const editor = new Editor({ extensions: richMarkdownExtensions(), content: '- a\n- b\n- c' });
    editor.commands.setTextSelection(editor.state.doc.content.size - 4);
    expect(editor.state.selection.$from.parent.textContent + editor.state.selection.$from.parentOffset).toBe('c0');
    for (const c of typed) {
      const { from, to } = editor.state.selection;
      const insert = () => editor.state.tr.insertText(c, from, to);
      if (!editor.view.someProp('handleTextInput', (f) => f(editor.view, from, to, c, insert))) editor.view.dispatch(insert());
    }
    expect(editorMarkdown(editor)).toBe(want);
    editor.destroy();
  });

  it('split a paragraph and make a task list', () => {
    const editor = new Editor({ extensions: richMarkdownExtensions(), content: 'Hello **bold** there' });
    editor.chain().setTextSelection(6).splitBlock().toggleTaskList().run();
    expect(editorMarkdown(editor)).toMatch(/^Hello\n\n\* \[ \] +\*\*bold\*\* there$/);
    editor.destroy();
  });
});
