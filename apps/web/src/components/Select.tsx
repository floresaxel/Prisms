/**
 * The app's dropdown, in place of the native <select> (whose list can't be
 * styled): a field that opens a rounded menu on the page, grouped when the
 * choices are, with a check on the current one.
 *
 * It is written like a native select — `<option>` and `<optgroup>` children,
 * `value` or `defaultValue`, and an `onChange` whose event carries
 * `target.value` — so swapping one in is only its tag. `groups` gives richer
 * choices instead (a mark before a group's name or a choice's), and
 * `renderValue` what the closed field shows.
 *
 * The menu is drawn on the page (a portal), so a dialog's or a panel's own
 * scrolling never clips it; it opens under the field, or above it when there is
 * no room below. ↑/↓ (Home/End) move through the choices, typing jumps to the
 * one starting with what is typed, Enter or Space picks, Escape and a press
 * outside shut it. No scroll bar: the end with more behind it fades.
 *
 * A native select stays underneath, out of sight and out of the tab order,
 * mirroring the value: it carries `data-testid`, so tests and automation that
 * read a select's value or choose one of its options still can.
 */
import {
  Children,
  Fragment,
  isValidElement,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';

import { Ic } from '@prisms/ui';

import { useScrollFade } from './useScrollFade';

export interface SelectOption {
  value: string;
  /** What the menu shows for it. */
  label: ReactNode;
  /** Its name as text, for typing to jump to it (the label's text by default). */
  text?: string;
  disabled?: boolean;
  /** Drawn before the label (a vision's mark, say). */
  lead?: ReactNode;
}

export interface SelectGroup {
  /** The group's heading; none for choices outside any group. */
  label?: ReactNode;
  lead?: ReactNode;
  options: readonly SelectOption[];
}

/** What `onChange` gets: shaped like a native change event where handlers read it. */
export interface SelectChangeEvent {
  target: { value: string };
  currentTarget: { value: string };
}

/** The text inside some JSX: `{f.label} ({f.op})` reads "Label (op)". */
function textOf(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children);
  return '';
}

/** `<option>` / `<optgroup>` children (through fragments and arrays) as groups. */
function groupsOf(children: ReactNode): SelectGroup[] {
  const groups: SelectGroup[] = [];
  let loose: SelectOption[] | null = null;
  const optionOf = (el: ReactElement<{ value?: string | number; disabled?: boolean; children?: ReactNode }>): SelectOption => {
    const text = textOf(el.props.children);
    return { value: el.props.value === undefined ? text : String(el.props.value), label: el.props.children, text, disabled: el.props.disabled };
  };
  const walk = (nodes: ReactNode) => {
    Children.forEach(nodes, (child) => {
      if (!isValidElement(child)) return;
      if (child.type === Fragment) {
        walk((child.props as { children?: ReactNode }).children);
      } else if (child.type === 'option') {
        if (!loose) {
          loose = [];
          groups.push({ options: loose });
        }
        loose.push(optionOf(child as ReactElement<{ value?: string; children?: ReactNode }>));
      } else if (child.type === 'optgroup') {
        const props = child.props as { label?: string; children?: ReactNode };
        const options: SelectOption[] = [];
        Children.forEach(props.children, (o) => {
          if (isValidElement(o) && o.type === 'option') options.push(optionOf(o as ReactElement<{ value?: string; children?: ReactNode }>));
        });
        groups.push({ label: props.label, options });
        loose = null;
      }
    });
  };
  walk(children);
  return groups;
}

const GAP = 6;
const MAX_H = 320;
const EDGE = 12;

export function Select({
  value,
  defaultValue,
  onChange,
  children,
  groups: richGroups,
  renderValue,
  placeholder,
  className,
  menuClassName,
  id,
  disabled = false,
  title,
  style,
  'aria-label': ariaLabel,
  'data-testid': testId,
}: {
  value?: string | number;
  defaultValue?: string | number;
  onChange?: (e: SelectChangeEvent) => void;
  /** `<option>` / `<optgroup>` elements, as a native select takes them. */
  children?: ReactNode;
  /** Richer choices, instead of `children`. */
  groups?: readonly SelectGroup[];
  /** What the closed field shows for the current choice (its label by default). */
  renderValue?: (option: SelectOption | null) => ReactNode;
  /** Shown, faint, when nothing is chosen. */
  placeholder?: ReactNode;
  className?: string;
  menuClassName?: string;
  id?: string;
  disabled?: boolean;
  title?: string;
  style?: CSSProperties;
  'aria-label'?: string;
  'data-testid'?: string;
}) {
  const [own, setOwn] = useState(String(defaultValue ?? ''));
  const current = value === undefined ? own : String(value);
  const groups = useMemo(() => richGroups ?? groupsOf(children), [richGroups, children]);
  /** Every choice in menu order, for the keys. */
  const flat = useMemo(() => groups.flatMap((g) => g.options), [groups]);
  const selected = flat.find((o) => o.value === current) ?? null;

  const [open, setOpen] = useState(false);
  const [lit, setLit] = useState(-1);
  const [spot, setSpot] = useState<{ left: number; minWidth: number; maxWidth: number; top?: number; bottom?: number; maxH: number } | null>(null);
  const fieldRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const listRef = useScrollFade<HTMLDivElement>(40);
  const listId = useId();
  const typed = useRef({ text: '', at: 0 });

  const commit = (next: string) => {
    if (value === undefined) setOwn(next);
    if (next !== current) onChange?.({ target: { value: next }, currentTarget: { value: next } });
  };

  const place = () => {
    // inside a chip (.px-scope), the menu lines up with the chip, not just the button in it
    const field = fieldRef.current;
    const box = (field?.closest('.px-scope') ?? field)?.getBoundingClientRect();
    if (!box) return;
    const below = window.innerHeight - box.bottom - GAP - EDGE;
    const above = box.top - GAP - EDGE;
    const up = below < 180 && above > below;
    const minWidth = Math.max(box.width, 180);
    const left = Math.max(EDGE, Math.min(box.left, window.innerWidth - minWidth - EDGE));
    setSpot({
      left,
      minWidth,
      maxWidth: Math.max(minWidth, Math.min(380, window.innerWidth - left - EDGE)),
      maxH: Math.min(MAX_H, up ? above : below),
      ...(up ? { bottom: window.innerHeight - box.top + GAP } : { top: box.bottom + GAP }),
    });
  };

  const usable = (i: number) => i >= 0 && i < flat.length && !flat[i]!.disabled;
  const step = (from: number, by: 1 | -1) => {
    for (let i = from + by; i >= 0 && i < flat.length; i += by) if (usable(i)) return i;
    return from;
  };

  const show = () => {
    if (disabled) return;
    place();
    const at = flat.findIndex((o) => o.value === current);
    setLit(usable(at) ? at : step(-1, 1));
    setOpen(true);
  };
  const hide = (refocus = true) => {
    setOpen(false);
    if (refocus) fieldRef.current?.focus();
  };
  const pick = (i: number) => {
    if (!usable(i)) return;
    commit(flat[i]!.value);
    hide();
  };

  // keep the menu on its field while things scroll or the window resizes; shut it on a press elsewhere
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (popRef.current?.contains(t) || fieldRef.current?.contains(t)) return;
      hide(false);
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open]);

  // the lit choice stays in view as the keys move
  useLayoutEffect(() => {
    if (!open || lit < 0) return;
    // scrolls the list only (scrollIntoView would move the page under it too)
    const list = listRef.current;
    const row = list?.querySelector<HTMLElement>(`[data-i="${lit}"]`);
    if (!list || !row) return;
    const pad = 6;
    if (row.offsetTop - pad < list.scrollTop) list.scrollTop = row.offsetTop - pad;
    else if (row.offsetTop + row.offsetHeight + pad > list.scrollTop + list.clientHeight) list.scrollTop = row.offsetTop + row.offsetHeight + pad - list.clientHeight;
  }, [open, lit]);

  /** Typing jumps to the next choice whose name starts with what has been typed in the last second. */
  const typeTo = (ch: string) => {
    const now = Date.now();
    typed.current = { text: now - typed.current.at > 900 ? ch : typed.current.text + ch, at: now };
    const q = typed.current.text.toLowerCase();
    const from = open ? lit : flat.findIndex((o) => o.value === current);
    // a first letter moves on from the current choice; more letters refine it in place
    const start = q.length > 1 ? Math.max(0, from) : from + 1;
    for (let k = 0; k < flat.length; k += 1) {
      const i = (start + k) % flat.length;
      if (usable(i) && (flat[i]!.text ?? textOf(flat[i]!.label)).toLowerCase().startsWith(q)) {
        if (open) setLit(i);
        else commit(flat[i]!.value);
        return;
      }
    }
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      typeTo(e.key);
      return;
    }
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        show();
      }
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation(); // a dialog around it stays open
      hide();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setLit((i) => step(i, e.key === 'ArrowDown' ? 1 : -1));
    } else if (e.key === 'Home') {
      e.preventDefault();
      setLit(step(-1, 1));
    } else if (e.key === 'End') {
      e.preventDefault();
      setLit(step(flat.length, -1));
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      pick(lit);
    } else if (e.key === 'Tab') {
      hide(false);
    }
  };

  const empty = !selected || selected.value === '';
  const shown = renderValue ? renderValue(selected) : selected ? (
    <>
      {selected.lead}
      <span className="px-sel-text">{selected.label}</span>
    </>
  ) : (
    <span className="px-sel-text">{placeholder ?? ''}</span>
  );

  let i = -1;
  return (
    <span className="px-sel-wrap">
      <button
        ref={fieldRef}
        id={id}
        type="button"
        className={['px-sel', className ?? 'px-sel--bare', open && 'px-sel--open', empty && 'px-sel--empty'].filter(Boolean).join(' ')}
        style={style}
        title={title}
        disabled={disabled}
        role="combobox"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open && lit >= 0 ? `${listId}-${lit}` : undefined}
        data-value={current}
        onClick={() => (open ? hide() : show())}
        onKeyDown={onKey}
      >
        {shown}
        <Ic name="chevd" />
      </button>
      <select
        className="px-sel-native"
        data-testid={testId}
        aria-hidden="true"
        tabIndex={-1}
        disabled={disabled}
        value={current}
        onChange={(e) => commit(e.target.value)}
      >
        {flat.map((o) => (
          <option key={o.value} value={o.value} disabled={o.disabled}>
            {o.text ?? textOf(o.label)}
          </option>
        ))}
      </select>
      {open &&
        spot &&
        createPortal(
          <div
            ref={popRef}
            className={['px-sel-pop', spot.bottom !== undefined && 'px-sel-pop--up', menuClassName].filter(Boolean).join(' ')}
            style={{ left: spot.left, minWidth: spot.minWidth, maxWidth: spot.maxWidth, top: spot.top, bottom: spot.bottom }}
            onMouseDown={(e) => e.preventDefault()} // the field keeps the focus
          >
            <div ref={listRef} id={listId} role="listbox" aria-label={ariaLabel} className="px-sel-list px-rows--scroll" style={{ maxHeight: spot.maxH }}>
              {groups.map((g, gi) => (
                <div key={gi} role="group" className="px-sel-group">
                  {g.label !== undefined && (
                    <div className="px-sel-head" aria-hidden="true">
                      {g.lead}
                      <span>{g.label}</span>
                    </div>
                  )}
                  {g.options.map((o) => {
                    i += 1;
                    const at = i;
                    const on = o.value === current;
                    return (
                      <div
                        key={`${o.value}-${at}`}
                        id={`${listId}-${at}`}
                        role="option"
                        aria-selected={on}
                        aria-disabled={o.disabled || undefined}
                        data-i={at}
                        data-value={o.value}
                        className={[
                          'px-sel-opt',
                          g.label !== undefined && 'px-sel-opt--in',
                          at === lit && 'px-sel-opt--lit',
                          on && 'px-sel-opt--on',
                          o.value === '' && 'px-sel-opt--blank',
                        ]
                          .filter(Boolean)
                          .join(' ')}
                        onPointerMove={() => !o.disabled && setLit(at)}
                        onClick={() => pick(at)}
                      >
                        {o.lead}
                        <span className="px-sel-opt-name">{o.label}</span>
                        {on && <Ic name="check" />}
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>,
          document.body,
        )}
    </span>
  );
}
