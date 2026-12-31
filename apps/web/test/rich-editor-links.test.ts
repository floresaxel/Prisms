// @vitest-environment jsdom
/** With the real editor (rich-editor.test.ts stubs TipTap): what it lets through (V-25), and that its parts fit together. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Editor } from '@tiptap/react';
import { describe, expect, it } from 'vitest';

import { editorMarkdown, isAllowedLink, richMarkdownExtensions } from '../src/components/RichJournalEditor';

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
