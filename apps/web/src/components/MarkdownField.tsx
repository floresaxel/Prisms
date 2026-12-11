/**
 * A live markdown field: what is typed renders as it is typed. Closing `**bold**`
 * or `_italic_` turns it bold or italic at once, and `# `, `- `, `1. `, `- [ ] `,
 * `> ` start a heading, list, task list or quote. The value in and out is markdown
 * text, so storage and every other client are unchanged.
 *
 * The task card's Details. It is the journal's editor (TipTap + tiptap-markdown,
 * the same schema and sanitizing via `richMarkdownExtensions`), with a short bar
 * of editing tools of its own. Loaded on demand (`markdown-field-loader`): TipTap stays out of the
 * startup chunk. Browser only; the jsdom tests never load it.
 */
import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

import { EditorContent, useEditor, useEditorState, type Editor } from '@tiptap/react';

import { Ic } from '@prisms/ui';

import { followCaret, growDown, track, useGrow } from './editor-grow';
import { editorMarkdown, richMarkdownExtensions } from './RichJournalEditor';

export interface MarkdownFieldProps {
  /** The markdown shown. Adopted while the field is not focused (or on `revision`). */
  value: string;
  onChange: (markdown: string) => void;
  onFocus?: () => void;
  onBlur?: () => void;
  onKeyDown?: (e: KeyboardEvent<HTMLDivElement>) => void;
  /** Bump to put `value` into the field even while it is focused (Escape reverting an edit). */
  revision?: number;
  /** Where the editing tools go (an element outside the part that scrolls); none without it. */
  tools?: HTMLElement | null;
  id: string;
  testId: string;
  label: string;
  placeholder?: string;
}

export function MarkdownField({ value, onChange, onFocus, onBlur, onKeyDown, revision = 0, tools = null, id, testId, label, placeholder }: MarkdownFieldProps) {
  // TipTap keeps the callbacks it was created with: route them through refs.
  const handlers = useRef({ onChange, onFocus, onBlur });
  handlers.current = { onChange, onFocus, onBlur };

  /**
   * The box grows down as lines are added, like the day's note (editor-grow.ts),
   * and the card with it; once the page it is on is out of room, that scrolls.
   */
  const grow = useGrow();
  const box = useRef<HTMLDivElement>(null);

  const editor = useEditor({
    immediatelyRender: false,
    extensions: richMarkdownExtensions(),
    content: value,
    editorProps: {
      attributes: {
        id,
        class: 'px-md px-td-md',
        'data-testid': testId,
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': label,
        writingsuggestions: 'false',
      },
      // glide the page to the caret rather than snapping
      handleScrollToSelection: followCaret,
    },
    onUpdate: ({ editor: e }) => {
      // a page already scrolling has no edge to slide, and holding the text back would hide the new line
      const page = box.current?.parentElement;
      if (!page || page.scrollHeight <= page.clientHeight + 1) growDown(grow);
      handlers.current.onChange(editorMarkdown(e));
    },
    onFocus: () => {
      track(grow, box.current);
      handlers.current.onFocus?.();
    },
    onBlur: () => handlers.current.onBlur?.(),
  });

  // A change from elsewhere (another device, this card's own save) shows while the
  // field is not being typed in; it never moves the caret mid-sentence.
  useEffect(() => {
    if (!editor || editor.isFocused) return;
    if (editorMarkdown(editor) !== value) editor.commands.setContent(value, { emitUpdate: false });
  }, [editor, value]);
  // …except a revert, which is asked for while focused.
  const seen = useRef(revision);
  useEffect(() => {
    if (!editor || seen.current === revision) return;
    seen.current = revision;
    editor.commands.setContent(value, { emitUpdate: false });
  }, [editor, revision, value]);

  return (
    <>
      <div ref={box} className="px-td-in px-td-desc px-td-mdbox" data-testid={`${testId}-box`} onKeyDown={onKeyDown}>
        <EditorContent editor={editor} />
        {value.trim() === '' && placeholder && (
          <span className="px-td-mdbox-ph" aria-hidden="true">
            {placeholder}
          </span>
        )}
      </div>
      {editor && tools && createPortal(<EditTools editor={editor} />, tools)}
    </>
  );
}

interface Tool {
  key: string;
  icon: ReactNode;
  label: string;
  /** How to do the same from the keyboard, for the tooltip. */
  typed: string;
  on: (e: Editor) => boolean;
  run: (e: Editor) => void;
}

const TOOLS: readonly Tool[] = [
  {
    key: 'heading',
    icon: <b>H</b>,
    label: 'Heading',
    typed: '# then a space',
    on: (e) => e.isActive('heading'),
    run: (e) => (e.isActive('heading') ? e.chain().focus().setParagraph().run() : e.chain().focus().toggleHeading({ level: 2 }).run()),
  },
  { key: 'bold', icon: <b>B</b>, label: 'Bold', typed: '**bold**', on: (e) => e.isActive('bold'), run: (e) => e.chain().focus().toggleBold().run() },
  { key: 'italic', icon: <i>I</i>, label: 'Italic', typed: '_italic_', on: (e) => e.isActive('italic'), run: (e) => e.chain().focus().toggleItalic().run() },
  { key: 'list', icon: <Ic name="list" />, label: 'List', typed: '- then a space', on: (e) => e.isActive('bulletList'), run: (e) => e.chain().focus().toggleBulletList().run() },
  { key: 'checklist', icon: <Ic name="tasklist" />, label: 'Checklist', typed: '[ ] then a space', on: (e) => e.isActive('taskList'), run: (e) => e.chain().focus().toggleTaskList().run() },
  { key: 'quote', icon: <span className="px-td-tool-q">”</span>, label: 'Quote', typed: '> then a space', on: (e) => e.isActive('blockquote'), run: (e) => e.chain().focus().toggleBlockquote().run() },
];

/**
 * The floating bar under the text, there while the text is being written in
 * (theme.css). A press never takes the focus, so the caret and the selection stay
 * where they are and the text is not saved and reloaded under them. Out of the
 * tab order: Tab still goes from the text to the next field, and the keyboard has
 * its own way to each of these (the tooltip says which).
 */
function EditTools({ editor }: { editor: Editor }) {
  const on = useEditorState({ editor, selector: ({ editor: e }) => TOOLS.map((t) => t.on(e)) });
  return (
    <div className="px-td-toolbar" role="toolbar" aria-label="Text formatting" onMouseDown={(e) => e.preventDefault()}>
      {TOOLS.map((t, i) => (
        <button
          key={t.key}
          type="button"
          tabIndex={-1}
          className="px-td-tool"
          data-testid={`td-tool-${t.key}`}
          aria-pressed={on[i] ?? false}
          title={`${t.label} — or type ${t.typed}`}
          onClick={() => t.run(editor)}
        >
          <span className="px-td-tool-i" aria-hidden="true">{t.icon}</span>
          <span className="px-td-tool-l">{t.label}</span>
        </button>
      ))}
    </div>
  );
}
