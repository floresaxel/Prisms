/**
 * The form fields a project's details card and a task template share: each writes
 * when it is left, follows the stored value while it is not being edited, and puts
 * it back on Escape (without closing the card it is in).
 */
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';

import { Ic } from '@prisms/ui';

import { lower } from '../terms';

/** Does this browser grow a textarea to its text by itself (`field-sizing: content`)? */
const sizesItself = typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('field-sizing', 'content');
function fit(el: HTMLTextAreaElement | null) {
  if (!el || sizesItself || typeof CSS === 'undefined') return;
  el.style.height = 'auto';
  el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
}

/** Minutes → the hours text an hours field shows (one decimal at most). */
export function hoursText(minutes: number | null): string {
  return minutes === null ? '' : String(Math.round((minutes / 60) * 10) / 10);
}
/** What was typed into an hours field, as minutes: null for blank, undefined for nonsense. */
export function readHours(text: string): number | null | undefined {
  const t = text.trim().replace(',', '.').replace(/\s*h(ours?)?$/i, '');
  if (t === '') return null;
  const h = Number(t);
  return Number.isFinite(h) && h > 0 ? Math.max(1, Math.round(h * 60)) : undefined;
}

/**
 * A text field that saves when it is left. It follows the stored value while it is
 * not being edited (a change from another device shows up) and never overwrites
 * what is being typed. Escape with unsaved text puts the stored value back and
 * keeps the card open; Escape on a clean field closes the card, as anywhere else.
 */
export function CommitField({
  id,
  value,
  placeholder,
  label,
  multiline,
  rows = 2,
  className,
  required,
  onCommit,
}: {
  id: string;
  value: string;
  placeholder?: string;
  label: string;
  multiline?: boolean;
  rows?: number;
  className: string;
  /** Left empty, it goes back to what it was. */
  required?: boolean;
  onCommit: (next: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  const editing = useRef(false);
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!editing.current) setDraft(value);
  }, [value]);
  useLayoutEffect(() => fit(area.current), [draft]);

  const commit = () => {
    editing.current = false;
    if (required && draft.trim() === '') setDraft(value);
    else if (draft !== value) onCommit(draft);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !multiline) {
      e.preventDefault();
      e.currentTarget.blur();
    } else if (e.key === 'Escape' && draft !== value) {
      e.stopPropagation();
      setDraft(value);
    }
  };
  const common = {
    id,
    'data-testid': id,
    'aria-label': label,
    className,
    placeholder,
    value: draft,
    onFocus: () => {
      editing.current = true;
    },
    onBlur: commit,
    onKeyDown,
  };
  return multiline ? (
    <textarea ref={area} {...common} rows={rows} onChange={(e) => setDraft(e.target.value)} />
  ) : (
    <input {...common} onChange={(e) => setDraft(e.target.value)} />
  );
}

/** A field with its label over it. */
export function Field({ label, htmlFor, className, children }: { label: string; htmlFor?: string; className?: string; children: ReactNode }) {
  return (
    <div className={`px-pjf-fld${className ? ` ${className}` : ''}`}>
      {htmlFor ? (
        <label className="px-pjf-lab" htmlFor={htmlFor}>
          {label}
        </label>
      ) : (
        <span className="px-pjf-lab">{label}</span>
      )}
      {children}
    </div>
  );
}

/** An hours field ("12.5 hours") that saves when it is left; blank clears it. */
export function HoursInput({
  id,
  minutes,
  label,
  placeholder = '–',
  onCommit,
}: {
  id: string;
  minutes: number | null;
  label: string;
  placeholder?: string;
  onCommit: (minutes: number | null) => void;
}) {
  const [text, setText] = useState(hoursText(minutes));
  const editing = useRef(false);
  useEffect(() => {
    if (!editing.current) setText(hoursText(minutes));
  }, [minutes]);
  const save = () => {
    editing.current = false;
    const m = readHours(text);
    if (m === undefined) {
      setText(hoursText(minutes));
      return;
    }
    if (m !== minutes) onCommit(m);
  };
  return (
    <div className="px-pjf-inp px-pjf-inp--num">
      <input
        id={id}
        data-testid={id}
        aria-label={label}
        inputMode="decimal"
        placeholder={placeholder}
        value={text}
        onFocus={() => (editing.current = true)}
        onChange={(e) => setText(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            e.currentTarget.blur();
          } else if (e.key === 'Escape' && text !== hoursText(minutes)) {
            e.stopPropagation();
            setText(hoursText(minutes));
          }
        }}
      />
      <span>hours</span>
    </div>
  );
}

/**
 * A checklist to edit in place: rename a step, take it out (emptying it does too),
 * add one at the end. `onChange` gets a function of the latest steps, so two quick
 * edits build on each other.
 */
export function StepsField({
  idPrefix,
  label,
  itemLabel,
  blank,
  steps,
  onChange,
}: {
  /** `<prefix>s` is the list, `<prefix>-<i>` a step, `<prefix>-new` the one being added. */
  idPrefix: string;
  label: string;
  /** "Default step": how one step is called to a screen reader. */
  itemLabel: string;
  /** The add field's placeholder while there are no steps. */
  blank: string;
  steps: readonly string[];
  onChange: (change: (steps: readonly string[]) => string[]) => void;
}) {
  const [draft, setDraft] = useState('');
  const add = (e: FormEvent) => {
    e.preventDefault();
    const t = draft.trim();
    if (!t) return;
    onChange((cur) => [...cur, t]);
    setDraft('');
  };
  return (
    <Field label={label}>
      {steps.length > 0 && (
        <ol className="px-pjf-lis" data-testid={`${idPrefix}s`}>
          {steps.map((s, i) => (
            <li key={`${i}:${s}`} className="px-pjf-li">
              <span className="px-pjf-num">{i + 1}</span>
              <CommitField
                id={`${idPrefix}-${i}`}
                label={`${itemLabel} ${i + 1}`}
                className="px-pjf-bare"
                value={s}
                onCommit={(t) => {
                  const clean = t.trim();
                  onChange((cur) => (clean ? cur.map((x, j) => (j === i ? clean : x)) : cur.filter((_, j) => j !== i)));
                }}
              />
              <button
                type="button"
                className="px-pjf-ib px-pjf-rv"
                aria-label={`Remove step ${s}`}
                onClick={() => onChange((cur) => cur.filter((_, j) => j !== i))}
              >
                <Ic name="x" />
              </button>
            </li>
          ))}
        </ol>
      )}
      <form className="px-pjf-li px-pjf-li--add" onSubmit={add}>
        <Ic name="plus" />
        <input
          id={`${idPrefix}-new`}
          className="px-pjf-bare"
          data-testid={`${idPrefix}-new`}
          aria-label={`Add a ${lower(itemLabel)}`}
          placeholder={steps.length ? `Add to ${lower(label)}` : blank}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && draft !== '') {
              e.stopPropagation();
              setDraft('');
            }
          }}
        />
        {draft.trim() !== '' && (
          <button type="submit" className="px-btn px-btn--sm px-btn--primary" data-testid={`${idPrefix}-add`}>
            Add
          </button>
        )}
      </form>
    </Field>
  );
}
