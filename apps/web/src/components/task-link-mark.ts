/**
 * The mark on the words of a note that are a task ("Make a task"): drawn as a link,
 * stored as `[words](prisms://task/<id>)` (task-links.ts).
 *
 * A mark of its own rather than one more address the Link mark lets through: that
 * one keeps its http/https/mailto allowlist. Like it, this one grows with what is
 * typed at its end, for the words ARE the task's title (note-tasks.tsx); a new line
 * starts plain.
 */
import { Fragment, Slice, type Node as DocNode } from '@tiptap/pm/model';
import { Plugin, TextSelection, type Transaction } from '@tiptap/pm/state';
import { Mark, type Editor } from '@tiptap/react';

import { taskIdOfLink, taskLinkUrl } from '../task-links';
import { tr } from '../terms';

interface MarkWriter {
  open: string;
  close: (state: unknown, mark: { attrs: Record<string, unknown> }) => string;
  expelEnclosingWhitespace: boolean;
}

export const TaskLink = Mark.create({
  name: 'taskLink',
  priority: 1000, // around bold and the like, as the Link mark is: one link a line, not one a word
  keepOnSplit: false,
  excludes: 'link taskLink',
  addAttributes() {
    return { taskId: { default: null, rendered: false } };
  },
  parseHTML() {
    return [
      // as tiptap-markdown hands a stored note over; asked before the Link mark, which refuses it
      { tag: 'a[href]', priority: 60, getAttrs: (el) => {
        const taskId = taskIdOfLink(el.getAttribute('href'));
        return taskId === null ? false : { taskId };
      } },
      // as it is drawn below: copied within a note
      { tag: 'span[data-task-link]', getAttrs: (el) => {
        const taskId = taskIdOfLink(taskLinkUrl(el.getAttribute('data-task-link') ?? ''));
        return taskId === null ? false : { taskId };
      } },
    ];
  },
  renderHTML({ mark }) {
    // no href: the browser must never follow it itself, by a middle click say
    return ['span', { class: 'px-md-task', role: 'link', title: tr('Open task details'), 'data-task-link': String(mark.attrs['taskId']) }, 0];
  },
  addProseMirrorPlugins() {
    const { type } = this;
    return [
      new Plugin({
        // The editor keeps the marks of what was just deleted for the next key. With the last
        // of a task's words gone that would go on as the task, whatever is written there next.
        appendTransaction: (_transactions, _before, state) => {
          const kept = state.storedMarks?.find((m) => m.type === type);
          return kept && !taskTexts(state.doc).has(String(kept.attrs['taskId'])) ? state.tr.removeStoredMark(type) : null;
        },
      }),
    ];
  },
  addStorage(): { markdown: { serialize: MarkWriter } } {
    return {
      markdown: {
        serialize: {
          open: '[',
          close: (_state, mark) => `](${taskLinkUrl(String(mark.attrs['taskId']))})`,
          expelEnclosingWhitespace: true,
        },
      },
    };
  },
});

export interface NoteRange {
  from: number;
  to: number;
}

/** The selection, or the whole line the caret is on. */
export function lineRange(editor: Editor): NoteRange {
  const { from, to, empty, $from } = editor.state.selection;
  return empty ? { from: $from.start(), to: $from.end() } : { from, to };
}

/** The first task named in `range`, or null. */
export function taskLinkIn(editor: Editor, { from, to }: NoteRange): string | null {
  let found: string | null = null;
  editor.state.doc.nodesBetween(from, to, (node) => {
    found ??= (node.marks.find((m) => m.type.name === 'taskLink')?.attrs['taskId'] as string | undefined) ?? null;
    return found === null;
  });
  return found;
}

/**
 * Whether "Make a task" has something to take here: some highlighted text, or the
 * checkbox line the caret is on, and not what is a task already.
 */
export function canMakeTask(editor: Editor, hasTask: (taskId: string) => boolean): boolean {
  const { from, to, empty } = editor.state.selection;
  if (empty ? !editor.isActive('taskItem') : editor.state.doc.textBetween(from, to, ' ').trim() === '') return false;
  const already = taskLinkIn(editor, lineRange(editor));
  return already === null || !hasTask(already);
}

/** Make the words of `range` a link to the task, the caret after them. A web address in them keeps its own link. */
export function linkTask(editor: Editor, { from, to }: NoteRange, taskId: string): void {
  const type = editor.schema.marks['taskLink'];
  if (!type) return;
  const tx = editor.state.tr;
  editor.state.doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isText || node.marks.some((m) => m.type.name === 'link')) return;
    tx.addMark(Math.max(from, pos), Math.min(to, pos + node.nodeSize), type.create({ taskId }));
  });
  if (!tx.docChanged) return;
  // not left highlighted: the next key would replace the words, and with them the title
  editor.view.dispatch(tx.setSelection(TextSelection.near(tx.doc.resolve(to), -1)).setMeta(OWN, true));
}

/** The words stay, and are plain again: the task was not made after all. */
export function unlinkTask(editor: Editor, taskId: string): void {
  const tx = editor.state.tr;
  editor.state.doc.descendants((node, pos) => {
    const mark = node.marks.find((m) => m.type.name === 'taskLink' && m.attrs['taskId'] === taskId);
    if (mark) tx.removeMark(pos, pos + node.nodeSize, mark);
  });
  // (not a step Ctrl+Z goes back over, to a link to nothing)
  if (tx.docChanged) editor.view.dispatch(tx.setMeta(OWN, true).setMeta('addToHistory', false));
}

// --- what an edit did ----------------------------------------------------------------

/** On the changes made here, which are not the user editing a task's words. */
const OWN = 'taskLink';
const idOf = (node: DocNode): string | null => (node.marks.find((m) => m.type.name === 'taskLink')?.attrs['taskId'] as string | undefined) ?? null;

const read = new WeakMap<DocNode, ReadonlyMap<string, string>>();
/** The words of each task in the note, from its first to its last on a line (a web address between them counts). */
export function taskTexts(doc: DocNode): ReadonlyMap<string, string> {
  const known = read.get(doc);
  if (known) return known;
  const texts = new Map<string, string>();
  doc.descendants((block) => {
    if (!block.isTextblock) return true;
    const spans = new Map<string, { from: number; to: number }>();
    block.forEach((child, from) => {
      const id = idOf(child);
      if (id !== null) spans.set(id, { from: spans.get(id)?.from ?? from, to: from + child.nodeSize });
    });
    for (const [id, { from, to }] of spans) {
      const text = `${texts.get(id) ?? ''} ${block.textBetween(from, to, undefined, ' ')}`.replace(/\s+/g, ' ').trim();
      if (text !== '') texts.set(id, text);
    }
    return false;
  });
  read.set(doc, texts);
  return texts;
}

export interface TaskTextEdit {
  edited: { id: string; was: string; text: string }[];
  /** Not one word of them is left. */
  gone: string[];
  /** Here again, or for the first time. */
  back: string[];
  /** The words went to the clipboard. */
  cut: boolean;
}

/** What the user's `transaction` did to the words of tasks, or null when nothing. */
export function taskTextEdit(transaction: Transaction, after: DocNode): TaskTextEdit | null {
  if (transaction.getMeta(OWN)) return null;
  const was = taskTexts(transaction.before);
  const is = taskTexts(after);
  const edited = [...is].flatMap(([id, text]) => (was.has(id) && was.get(id) !== text ? [{ id, was: was.get(id)!, text }] : []));
  const gone = [...was.keys()].filter((id) => !is.has(id));
  const back = [...is.keys()].filter((id) => !was.has(id));
  return edited.length + gone.length + back.length === 0 ? null : { edited, gone, back, cut: transaction.getMeta('uiEvent') === 'cut' };
}

/** What is pasted, with the tasks the note names already as plain words: a copy of one is not it. */
export function withoutTasksOf(doc: DocNode, slice: Slice): Slice {
  const here = taskTexts(doc);
  if (here.size === 0) return slice;
  const plain = (node: DocNode): DocNode => {
    const id = idOf(node);
    if (node.isText) return id !== null && here.has(id) ? node.mark(node.marks.filter((m) => m.type.name !== 'taskLink')) : node;
    const kids: DocNode[] = [];
    node.forEach((kid) => void kids.push(plain(kid)));
    return node.copy(Fragment.fromArray(kids));
  };
  const top: DocNode[] = [];
  slice.content.forEach((node) => void top.push(plain(node)));
  return new Slice(Fragment.fromArray(top), slice.openStart, slice.openEnd);
}
