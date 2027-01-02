/**
 * RichJournalEditor (J7): the web/desktop WYSIWYG surface for a day's note.
 *
 * TipTap (ProseMirror) bound to the SAME markdown `content` field via
 * `tiptap-markdown` — markdown in (parsed on mount), markdown out (serialized on
 * every edit). The storage format is UNCHANGED (still CommonMark in one LWW
 * field), so this is a pure editing-surface swap: no schema, sync, or server
 * change, and it interops byte-for-byte with the mobile toolbar editor and the
 * `.md` export.
 *
 * Sanitization (D2) is preserved: `Markdown({ html: false })` never renders raw
 * HTML (it's dropped on parse), and links are scheme-allowlisted through the
 * StarterKit `link` config (anything but http/https/mailto is refused). Task-list
 * checkboxes are INTERACTIVE — clicking one toggles `- [ ]`⇄`- [x]` in the stored
 * markdown, the headline J7 affordance.
 *
 * Rendered in a browser only; the jsdom component tests mock this module (TipTap
 * needs a real DOM), and Playwright e2e exercises the live editor.
 */
import { memo, useEffect, useMemo, useRef, type ReactNode } from 'react';

import { TaskItem, TaskList } from '@tiptap/extension-list';
import { Selection } from '@tiptap/pm/state';
import { EditorContent, Extension, InputRule, useEditor, useEditorState, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { Markdown, type MarkdownStorage } from 'tiptap-markdown';

import { Ic } from '@prisms/ui';

import { useStrayTyping } from '../type-to-capture';

import { followCaret, growDown, track, useGrow } from './editor-grow';
import { canMakeTask, lineRange, linkTask, TaskLink, taskTextEdit, unlinkTask, withoutTasksOf, type TaskTextEdit } from './task-link-mark';
import { tr } from '../terms';

/**
 * Which links a note may hold (matches MarkdownView's SAFE_URL, D2): http, https and mailto.
 *
 * V-25: TipTap's own `protocols` option adds to its list instead of being it, so ftp:, tel:,
 * sms: and the like went through, and so did addresses that take the page's own scheme or
 * place ("//evil.example", "/x"). This is asked instead. It is also asked about what is
 * being typed, before a scheme is put in front: "example.com" becomes http://example.com.
 */
export const isAllowedLink = (url: string): boolean => {
  const u = url.trim();
  return /^(https?:|mailto:)/i.test(u) || /^[a-z0-9][^\s:\\]*\.[a-z]{2,}([/?#][^\s\\]*)?$/i.test(u);
};

// tiptap-markdown augments the editor's storage at runtime but doesn't type it.
const getMd = (editor: Editor): string =>
  (editor.storage as unknown as { markdown: MarkdownStorage }).markdown.getMarkdown();

interface ToolItem {
  key: string;
  /**
   * What the button shows. Plain text where a normal character carries the
   * meaning (B, H2, •, 1.) — those render in the button's own `color`. Anything
   * needing a pictogram uses the shared SVG sprite rather than a symbol
   * character: a glyph Inter lacks falls through the font stack to Segoe UI
   * Emoji, which paints a COLOUR emoji that `color` cannot touch.
   */
  label: ReactNode;
  title: string;
  run: (editor: Editor) => void;
}

/** WYSIWYG actions, run as TipTap chained commands (not text transforms). */
const TOOLBAR: ToolItem[] = [
  { key: 'bold', label: 'B', title: 'Bold', run: (e) => e.chain().focus().toggleBold().run() },
  { key: 'italic', label: 'I', title: 'Italic', run: (e) => e.chain().focus().toggleItalic().run() },
  { key: 'strike', label: 'S', title: 'Strikethrough', run: (e) => e.chain().focus().toggleStrike().run() },
  { key: 'h2', label: 'H2', title: 'Heading', run: (e) => e.chain().focus().toggleHeading({ level: 2 }).run() },
  { key: 'bullet', label: '•', title: 'Bullet list', run: (e) => e.chain().focus().toggleBulletList().run() },
  { key: 'ordered', label: '1.', title: 'Numbered list', run: (e) => e.chain().focus().toggleOrderedList().run() },
  { key: 'task', label: <Ic name="tasklist" />, get title() {
    return tr('Task list');
  }, run: (e) => e.chain().focus().toggleTaskList().run() },
  { key: 'quote', label: '❝', title: 'Quote', run: (e) => e.chain().focus().toggleBlockquote().run() },
  // StarterKit's horizontalRule; tiptap-markdown serializes it to `---`, so the
  // divider survives the round trip to storage, the .md export and every client.
  { key: 'divider', label: '—', title: 'Section divider', run: (e) => e.chain().focus().setHorizontalRule().run() },
  { key: 'code', label: '‹›', title: 'Inline code', run: (e) => e.chain().focus().toggleCode().run() },
  { key: 'codeBlock', label: '{ }', title: 'Code block', run: (e) => e.chain().focus().toggleCodeBlock().run() },
];

/** Which tools are on where the caret is, by toolbar key. */
const TOOL_STATE: Record<string, [string, object?]> = {
  bold: ['bold'],
  italic: ['italic'],
  strike: ['strike'],
  h2: ['heading', { level: 2 }],
  bullet: ['bulletList'],
  ordered: ['orderedList'],
  task: ['taskList'],
  quote: ['blockquote'],
  code: ['code'],
  codeBlock: ['codeBlock'],
};

/** What "Make a task" takes: the selected text, or the line the caret is on. */
function lineText(editor: Editor): string {
  const { from, to, empty, $from } = editor.state.selection;
  const text = empty ? $from.parent.textContent : editor.state.doc.textBetween(from, to, ' ');
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * `- [ ] ` as it is typed. The `- ` makes a bullet before the brackets arrive,
 * and TaskItem's own rule only fires at the start of a plain line, so the item
 * stayed a bullet with a literal "[ ]". Typing `[ ] ` or `[x] ` at the start of a
 * top-level bullet item takes THAT item out of its list and makes it a task item:
 * the bullets around it stay bullets (a new "- " joins the list above it, so
 * converting the whole list would tick-box items that were never meant as tasks).
 */
const BulletToTask = Extension.create({
  name: 'bulletToTask',
  addInputRules() {
    return [
      new InputRule({
        find: /^\s*\[([ xX])?\]\s$/,
        handler: ({ state, range, match, chain }) => {
          const $from = state.doc.resolve(range.from);
          // doc › bulletList › listItem › paragraph: a top-level bullet, nothing nested
          if ($from.depth !== 3) return null;
          if ($from.node(-1).type.name !== 'listItem' || $from.node(-2).type.name !== 'bulletList') return null;
          const checked = (match[1] ?? ' ').toLowerCase() === 'x';
          chain()
            // lifted out first: on a transaction that has taken text out already, the lift
            // counts wrong and does nothing, and the toggle would then turn the whole list
            .liftListItem('listItem')
            .command(({ tr }) => {
              const { $from: caret } = tr.selection;
              tr.delete(caret.start(), caret.pos); // the brackets: the rule only matches from the start of the line
              return true;
            })
            .toggleTaskList()
            .updateAttributes('taskItem', { checked })
            .run();
        },
      }),
    ];
  },
});

/**
 * Task lists are written with `*` bullets (`* [ ] item`), bullet lists with `-`.
 * In CommonMark a run of `-` items is ONE list even across a blank line, so a
 * checklist written right after a bullet list with the same `-` came back from a
 * reload merged into it (with a stray empty checkbox). A change of bullet
 * character starts a new list, so each list survives the round trip. Still GFM;
 * `- [ ]` already stored parses as before.
 */
interface ListSerializer {
  renderList: (node: unknown, delim: string, firstDelim: (index: number) => string) => void;
}
const StarTaskList = TaskList.extend({
  addStorage() {
    return {
      ...this.parent?.(),
      markdown: {
        serialize(state: ListSerializer, node: unknown) {
          state.renderList(node, '  ', () => '* ');
        },
      },
    };
  },
});

/**
 * The editor's schema and markdown bridge, shared with the task card's Details
 * (`MarkdownField`): StarterKit (whose input rules render `**bold**`, `_italic_`,
 * `# heading`, `- list`, `> quote`, `` `code` `` as they are typed), task lists,
 * and tiptap-markdown with raw HTML off and a link-scheme allowlist (D2).
 */
export function richMarkdownExtensions() {
  return [
    StarterKit.configure({
      link: {
        openOnClick: false, // clicking a link while editing shouldn't navigate
        autolink: true,
        isAllowedUri: isAllowedLink,
        HTMLAttributes: { rel: 'noopener noreferrer nofollow', target: '_blank' },
      },
    }),
    StarTaskList,
    TaskItem.configure({ nested: true }),
    BulletToTask,
    Markdown.configure({ html: false, linkify: false, breaks: false, transformPastedText: true, transformCopiedText: true }),
  ];
}

/** The editor's content as markdown (tiptap-markdown's serializer). */
export const editorMarkdown = (editor: Editor): string => getMd(editor);

/**
 * Controlled by markdown: `value` seeds the editor and `onChange` emits the
 * serialized markdown on every edit. External (synced) changes are adopted only
 * while the editor is UNFOCUSED, so a same-day update from another device can't
 * yank the caret mid-typing (parity with the textarea's `dirty` guard).
 */
export const RichJournalEditor = memo(function RichJournalEditor({
  value,
  onChange,
  onBlur,
  locked = false,
  animate = false,
  typeAnywhere = false,
  renderLocked,
  onMakeTask,
  onOpenTask,
  hasTask,
  onTaskText,
  onTaskSettle,
}: {
  value: string;
  onChange: (markdown: string) => void;
  onBlur?: (markdown: string) => void;
  /**
   * Read-only. The toolbar STAYS MOUNTED and merely goes inert — it used to
   * unmount with the editor, which made it vanish the instant a note locked.
   * Keeping it lets it animate out, and lets it animate back.
   */
  locked?: boolean;
  /**
   * Whether a change of `locked` should animate. False on arrival, so a note that
   * loads already locked is simply drawn locked rather than folding itself shut
   * in front of the reader — the same reasoning as the padlock's own gate.
   */
  animate?: boolean;
  /**
   * Typing on the screen with no field focused goes to the end of the note (the
   * Agenda). A locked note takes none.
   */
  typeAnywhere?: boolean;
  /**
   * The read-only body. Injected rather than imported so the SANITIZED renderer
   * (D2 — no raw HTML, href allowlist) stays in DayJournal and this module keeps
   * no opinion about how locked markdown is drawn.
   */
  renderLocked?: (markdown: string) => ReactNode;
  /**
   * The Journal screen: a "Make a task" button at the end of the tools, there while
   * text is highlighted or the caret is on a checkbox line, and given that text (''
   * for an empty line). With it the tools also show which of them are on at the caret. The id it answers with is
   * the task's: the line becomes a link to it, until `unlink` takes that back.
   */
  onMakeTask?: (text: string, unlink: (taskId: string) => void) => string | null;
  /** Open the task a link in the note names; false when that task is gone. */
  onOpenTask?: (taskId: string) => boolean;
  /** Whether a task the note names is still there. */
  hasTask?: (taskId: string) => boolean;
  /** The user changed, or took out, the words of tasks. `focus` puts the caret back in the note. */
  onTaskText?: (edit: TaskTextEdit, focus: () => void) => void;
  /** The caret left the words it was editing, or the note. */
  onTaskSettle?: () => void;
}) {
  // the note's box grows down as lines are added (editor-grow.ts)
  const grow = useGrow();
  const extensions = useMemo(() => [...richMarkdownExtensions(), TaskLink], []);
  const onChangeRef = useRef(onChange);
  const onBlurRef = useRef(onBlur);
  const onOpenTaskRef = useRef(onOpenTask);
  const lastEmittedRef = useRef(value);
  onChangeRef.current = onChange;
  onBlurRef.current = onBlur;
  onOpenTaskRef.current = onOpenTask;
  const tasksRef = useRef({ hasTask, onTaskText, onTaskSettle });
  tasksRef.current = { hasTask, onTaskText, onTaskSettle };

  const editor = useEditor({
    immediatelyRender: false, // client-only SPA; avoids any SSR-detection warning
    extensions,
    content: value, // tiptap-markdown parses a string as markdown
    editorProps: {
      attributes: {
        class: 'px-md px-journal-rich',
        'data-testid': 'journal-rich',
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': 'journal editor',
      },
      handleScrollToSelection: followCaret,
      // a click, not the end of a drag over the words; with a key held it is about the text
      handleClick: (_view, _pos, e) => {
        const link = e.target instanceof Element ? e.target.closest('[data-task-link]') : null;
        if (!link || e.button !== 0 || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return false;
        onOpenTaskRef.current?.(link.getAttribute('data-task-link')!);
        return true;
      },
      // (dragged within the note, they are the same words in another place)
      transformPasted: (slice, view) => (view.dragging?.move ? slice : withoutTasksOf(view.state.doc, slice)),
    },
    // Tracking starts as soon as the view exists, and again on focus in case the
    // view was rebuilt; `track` is a no-op for the element it already follows.
    onCreate: ({ editor }) => track(grow, editor.view.dom),
    onFocus: ({ editor }) => track(grow, editor.view.dom),
    onUpdate: ({ editor, transaction }) => {
      growDown(grow);
      const md = getMd(editor);
      lastEmittedRef.current = md;
      onChangeRef.current(md);
      const edit = taskTextEdit(transaction, editor.state.doc);
      if (edit) {
        tasksRef.current.onTaskText?.(edit, () => {
          if (!editor.isDestroyed) editor.view.focus();
        });
      }
    },
    onSelectionUpdate: ({ transaction }) => {
      if (!transaction.docChanged) tasksRef.current.onTaskSettle?.();
    },
    onBlur: ({ editor }) => {
      const fn = onBlurRef.current;
      if (fn) fn(getMd(editor));
      tasksRef.current.onTaskSettle?.();
    },
  });

  const marked = onMakeTask !== undefined;
  const toolsOn = useEditorState({
    editor,
    selector: ({ editor: e }) =>
      marked && e?.isFocused
        ? Object.keys(TOOL_STATE)
            .filter((k) => e.isActive(...TOOL_STATE[k]!))
            .join(' ')
        : '',
  });
  const isOn = (key: string) => (toolsOn ?? '').split(' ').includes(key);
  const offered = useEditorState({
    editor,
    // a caret left behind in an unfocused note is not "the line you are on"
    selector: ({ editor: e }) => marked && !!e?.isFocused && canMakeTask(e, (id) => tasksRef.current.hasTask?.(id) ?? true),
  });

  useEffect(() => {
    if (!editor || editor.isFocused || value === lastEmittedRef.current) return;
    if (getMd(editor) !== value) {
      lastEmittedRef.current = value;
      editor.commands.setContent(value, { emitUpdate: false });
    }
  }, [editor, value]);

  /**
   * Locking is a SYNCED fact, so the editor has to honour it even while mounted:
   * the toolbar going inert is not enough to stop typing into the note.
   *
   * The `false` is load-bearing. `setEditable(editable, emitUpdate = true)` emits
   * an `update` by DEFAULT, and this editor's update handler is the note's save
   * path — so the plain one-argument call cost every note its contents:
   *   - it fired on mount, while the editor still held the empty string it was
   *     created with (the synced text arrives a beat later),
   *   - which ran `onChange('')` → the panel marked the note dirty and scheduled
   *     a save of nothing,
   *   - the empty save soft-DELETED the row, and the dirty flag then blocked the
   *     panel from ever adopting the synced text, so the note did not come back.
   * Editability is not a content change and must never be announced as one.
   */
  useEffect(() => {
    if (!editor || editor.isEditable === !locked) return;
    editor.setEditable(!locked, false);
  }, [editor, locked]);

  useStrayTyping((e) => {
    // Space scrolls the page; nobody starts a note with one
    if (!typeAnywhere || locked || !editor || editor.isDestroyed || e.key === ' ') return;
    const { view } = editor;
    // not into a day still loading, nor the day fading out (NoteSwap)
    if (view.dom.closest('[inert], [data-note-ghost]')) return;
    view.dispatch(view.state.tr.setSelection(Selection.atEnd(view.state.doc)));
    // the view's own focus, not TipTap's `focus()` command: that one waits a
    // frame, and the key being typed would be lost
    view.focus();
  });

  const makeTask = () => {
    if (!editor || !onMakeTask) return;
    const range = lineRange(editor);
    const id = onMakeTask(lineText(editor), (taskId) => {
      if (!editor.isDestroyed) unlinkTask(editor, taskId);
    });
    if (id) linkTask(editor, range, id);
    editor.view.focus(); // (it was pressed from the keyboard)
  };

  const wrap =
    'px-journal-rich-wrap' +
    (locked ? ' px-journal-rich-wrap--locked' : '') +
    (animate ? ' px-journal-rich-wrap--anim' : '');

  return (
    <div className={wrap}>
      {/* The toolbar rides up under the title block (in the Agenda: down under the
          writing, by CSS `order`) and is clipped off there rather than unmounting. The clip is the grid; the row collapses to 0fr,
          which is the one way to animate to a CONTENT height — the toolbar wraps
          to two rows at narrow widths, so its height is not a number we know. */}
      <div className="px-md-toolbar-clip" aria-hidden={locked || undefined}>
        <div className="px-md-toolbar" role="toolbar" aria-label="formatting">
          {TOOLBAR.map((t) => (
            <button
              key={t.key}
              type="button"
              className="px-btn"
              data-testid={`rt-${t.key}`}
              title={t.title}
              aria-label={t.title}
              aria-pressed={marked && t.key in TOOL_STATE ? isOn(t.key) : undefined}
              // Inert while locked, in every sense: not clickable, not hoverable
              // (the clip drops pointer-events), and out of the tab order.
              disabled={!editor || locked}
              onMouseDown={(e) => e.preventDefault()} // keep the editor selection on click
              onClick={() => editor && t.run(editor)}
            >
              {t.label}
            </button>
          ))}
          {onMakeTask && (
            <button
              type="button"
              className="px-btn px-md-totask"
              data-testid="rt-make-task"
              data-on={offered || undefined}
              title={tr('Turn this into a task')}
              disabled={!editor || locked}
              onMouseDown={(e) => e.preventDefault()}
              onClick={makeTask}
            >
              <Ic name="plus" />
              {tr('Make a task')}
            </button>
          )}
        </div>
      </div>
      {/* The field's own min-height lives HERE, on the one element that survives
          the editor⇄read-only swap, so its bottom edge can animate up to the last
          line of text instead of jumping there. */}
      <div className="px-jn-field" data-testid="journal-field">
        {locked ? renderLocked?.(value) : <EditorContent editor={editor} className="px-jn-field-fill" />}
      </div>
    </div>
  );
});
