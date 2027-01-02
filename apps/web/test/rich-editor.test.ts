// @vitest-environment jsdom
/**
 * The REAL RichJournalEditor, with TipTap stubbed at the LIBRARY boundary rather
 * than the component one.
 *
 * Every other suite mocks this whole module away (ProseMirror cannot run in
 * jsdom), which left its own wiring untested — and that is exactly where locking
 * once cost every note its contents: `setEditable` announces an `update` unless
 * told not to, and this editor's update handler is the note's save path. The
 * stub below is faithful about that one detail on purpose, so the regression
 * cannot come back silently.
 */
import { createElement } from 'react';

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

/** What the component handed to `useEditor` on the last render. */
const captured: { onUpdate?: (p: { editor: unknown }) => void } = {};
const state = { content: '', editable: true };
const setContent = vi.fn((v: string) => { state.content = v; });

const setEditable = vi.fn((editable: boolean, emitUpdate = true) => {
  state.editable = editable;
  // TipTap's real default: flipping editability EMITS an update. Modelled here
  // so a call that forgets to opt out fails this suite instead of production.
  if (emitUpdate) captured.onUpdate?.({ editor: fakeEditor });
});

/** The view's element, put in the page by the tests that type. */
const dom = document.createElement('div');
dom.tabIndex = 0;
const dispatch = vi.fn();

/** What the caret is on: the line's text, or a selection; and the marks that are on there. */
const caret = { line: '', selected: '', on: [] as string[] };

const fakeEditor = {
  isDestroyed: false,
  isActive: (name: string) => caret.on.includes(name),
  get state() {
    return {
      selection: { from: 0, to: 1, empty: caret.selected === '', $from: { parent: { textContent: caret.line }, start: () => 0, end: () => 1 } },
      doc: { textBetween: () => caret.selected, nodesBetween: () => undefined }, // (links: rich-editor-links.test.ts)
    };
  },
  view: {
    dom,
    dispatch,
    focus: () => dom.focus(),
    state: { doc: 'doc', tr: { setSelection: (s: unknown) => s } },
  },
  get isEditable() { return state.editable; },
  isFocused: false,
  setEditable,
  storage: { markdown: { getMarkdown: () => state.content } },
  commands: { setContent },
  chain: () => ({ focus: () => ({ toggleBold: () => ({ run: () => true }) }) }),
};

vi.mock('@tiptap/react', async () => {
  const { createElement: h } = await import('react');
  return {
    useEditor: (options: { content?: string; onUpdate?: (p: { editor: unknown }) => void }) => {
      captured.onUpdate = options.onUpdate;
      return fakeEditor;
    },
    useEditorState: ({ editor, selector }: { editor: unknown; selector: (p: { editor: unknown }) => unknown }) => selector({ editor }),
    EditorContent: () => h('div', { 'data-testid': 'journal-rich' }),
    // the shared schema builds its own extensions (BulletToTask, TaskLink) at import
    Mark: { create: () => ({}) },
    Extension: { create: () => ({}) },
    InputRule: class {},
  };
});
vi.mock('@tiptap/pm/state', () => ({ Selection: { atEnd: (doc: unknown) => `end of ${doc}` } }));
vi.mock('@tiptap/starter-kit', () => ({ default: { configure: () => ({}) } }));
vi.mock('@tiptap/extension-list', () => ({ TaskList: { extend: () => ({}) }, TaskItem: { configure: () => ({}) } }));
vi.mock('tiptap-markdown', () => ({ Markdown: { configure: () => ({}) } }));

// Imported AFTER the mocks (vitest hoists vi.mock).
import { RichJournalEditor } from '../src/components/RichJournalEditor';

afterEach(() => {
  cleanup();
  setEditable.mockClear();
  setContent.mockClear();
  dispatch.mockClear();
  document.body.innerHTML = '';
  state.content = '';
  state.editable = true;
  fakeEditor.isFocused = false;
  Object.assign(caret, { line: '', selected: '', on: [] });
});

const view = (props: Record<string, unknown>) =>
  render(
    createElement(RichJournalEditor, {
      value: 'hello',
      onChange: () => undefined,
      renderLocked: (md: string) => createElement('div', { 'data-testid': 'journal-preview' }, md),
      ...props,
    } as never),
  );

describe('RichJournalEditor — locking must not touch the note', () => {
  it('never announces editability as a content change', () => {
    // The regression: the one-argument `setEditable(!locked)` fired the update
    // handler, which IS the save path — so locking wrote the editor's current
    // (still empty, on mount) text over the note and marked it dirty.
    const onChange = vi.fn();
    const { rerender } = view({ onChange, locked: false });
    onChange.mockClear();

    rerender(
      createElement(RichJournalEditor, {
        value: 'hello',
        onChange,
        locked: true,
        renderLocked: (md: string) => createElement('div', { 'data-testid': 'journal-preview' }, md),
      } as never),
    );

    expect(setEditable).toHaveBeenCalled();
    // every call must opt out of the update
    for (const call of setEditable.mock.calls) expect(call[1]).toBe(false);
    expect(onChange).not.toHaveBeenCalled(); // the note was never told it changed
  });

  it('makes the editor read-only when locked, and writable again when not', () => {
    view({ locked: true });
    expect(state.editable).toBe(false);
    cleanup();
    state.editable = true;
    view({ locked: false });
    expect(state.editable).toBe(true);
  });

  it('does not re-assert editability it already has', () => {
    // Cheap, but it is what keeps a re-render from becoming an editor event.
    view({ locked: false }); // already editable
    expect(setEditable).not.toHaveBeenCalled();
  });
});

describe('RichJournalEditor — the toolbar survives locking, inert', () => {
  it('keeps the buttons mounted but disabled and hidden from assistive tech', () => {
    view({ locked: true });
    const bold = screen.getByTestId('rt-bold') as HTMLButtonElement;
    expect(bold).toBeTruthy(); // still there — it has to be, to animate out
    expect(bold.disabled).toBe(true);
    expect(screen.getByRole('toolbar', { hidden: true }).closest('[aria-hidden="true"]')).toBeTruthy();
  });

  it('leaves them usable while unlocked', () => {
    view({ locked: false });
    expect((screen.getByTestId('rt-bold') as HTMLButtonElement).disabled).toBe(false);
  });

  it('shows the injected read-only body when locked, the editor when not', () => {
    view({ locked: true });
    expect(screen.getByTestId('journal-preview').textContent).toBe('hello');
    expect(screen.queryByTestId('journal-rich')).toBeNull();
    cleanup();
    view({ locked: false });
    expect(screen.getByTestId('journal-rich')).toBeTruthy();
    expect(screen.queryByTestId('journal-preview')).toBeNull();
  });
});

describe('RichJournalEditor — typing on the screen goes into the note (`typeAnywhere`)', () => {
  /** Put the editor's element in `html`'s `#host`, then press `key` on the page. */
  const press = (key: string, html = '<div id="host"></div>'): boolean => {
    document.body.insertAdjacentHTML('beforeend', html);
    document.getElementById('host')!.append(dom);
    (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    return document.activeElement === dom;
  };

  it('takes a stray letter, the caret at the end of the note', () => {
    view({ typeAnywhere: true });
    expect(press('k')).toBe(true);
    expect(dispatch).toHaveBeenCalledWith('end of doc');
  });

  it('is off unless asked for (the Journal screen)', () => {
    view({});
    expect(press('k')).toBe(false);
  });

  it('leaves another field its typing', () => {
    view({ typeAnywhere: true });
    document.body.insertAdjacentHTML('beforeend', '<input id="other">');
    document.getElementById('other')!.focus();
    expect(press('k')).toBe(false);
    expect(document.activeElement!.id).toBe('other');
  });

  it('leaves Space to the page, and a locked note alone', () => {
    view({ typeAnywhere: true });
    expect(press(' ')).toBe(false);
    cleanup();
    document.body.innerHTML = '';
    view({ typeAnywhere: true, locked: true });
    expect(press('k')).toBe(false);
  });

  it('never types into a day still loading, nor the one fading out', () => {
    view({ typeAnywhere: true });
    expect(press('k', '<div inert><div id="host"></div></div>')).toBe(false);
    document.getElementById('host')!.remove();
    expect(press('k', '<div data-note-ghost="true"><div id="host"></div></div>')).toBe(false);
  });
});

describe('RichJournalEditor — "Make a task" (the Journal screen)', () => {
  const press = () => fireEvent.click(screen.getByTestId('rt-make-task'));
  const offered = () => screen.getByTestId('rt-make-task').hasAttribute('data-on');

  it('is there only when asked for, and so are the tools\u2019 on states', () => {
    fakeEditor.isFocused = true;
    caret.on = ['bold'];
    view({});
    expect(screen.queryByTestId('rt-make-task')).toBeNull();
    expect(screen.getByTestId('rt-bold').hasAttribute('aria-pressed')).toBe(false);
    cleanup();
    view({ onMakeTask: () => null });
    expect(screen.getByTestId('rt-bold').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('rt-italic').getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByTestId('rt-divider').hasAttribute('aria-pressed')).toBe(false); // a divider is not a state
  });

  it('is offered on a checkbox line and over highlighted text, in a note being written in', () => {
    const at = (focused: boolean, on: string[], selected: string) => {
      fakeEditor.isFocused = focused;
      Object.assign(caret, { line: 'Send the beta list', on, selected });
      view({ onMakeTask: () => null });
      const is = offered();
      cleanup();
      return is;
    };
    expect(at(true, [], '')).toBe(false); // just a line
    expect(at(true, ['taskItem'], '')).toBe(true);
    expect(at(true, [], 'beta list')).toBe(true);
    expect(at(true, [], '  ')).toBe(false);
    expect(at(false, ['taskItem'], 'beta list')).toBe(false);
  });

  it('takes the line the caret is on, or what is selected', () => {
    const onMakeTask = vi.fn();
    fakeEditor.isFocused = true;
    caret.line = '  Send the   beta list ';
    view({ onMakeTask });
    press();
    expect(onMakeTask).toHaveBeenLastCalledWith('Send the beta list', expect.any(Function));
    caret.selected = 'beta list';
    press();
    expect(onMakeTask).toHaveBeenLastCalledWith('beta list', expect.any(Function));
  });

  it('is off while locked', () => {
    view({ onMakeTask: () => null, locked: true });
    expect((screen.getByTestId('rt-make-task') as HTMLButtonElement).disabled).toBe(true);
  });
});
