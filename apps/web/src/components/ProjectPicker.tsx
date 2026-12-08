/**
 * A project dropdown whose project names are bubbles styled like the
 * Journal's tags (blue pill, no #). The closed control shows the chosen project
 * as one bubble; opened,
 * every project/milestone is a bubble in a small popover. It stands in for the
 * native <select> (a native list can't style its options) on the Inbox rows, the
 * capture bar and the complete-capture dialog.
 *
 * With nothing chosen it reads `placeholder` in light grey, no bubble. `noneLabel`
 * adds a first, plain (non-bubble) choice that sets the value back to '' — the
 * capture bar's "Inbox — assign later". `variant="field"` boxes the control like
 * a text input, for forms. `newProject` adds a "+ New project" row to the list:
 * it turns into a name field (and a roadmap choice when there are several), and the
 * project it creates is selected at once.
 *
 * The popover is portalled to <body> and positioned from the trigger — the rows'
 * list clips whatever overflows it. It opens downward unless it would run off the
 * bottom of the window with more room above, then it opens upward. It closes on Escape (without also closing a
 * dialog it sits in), a click elsewhere, the page scrolling or a resize. Scrolling
 * the popover's own list keeps it open, and at either end of the list the wheel
 * doesn't carry on into the page (overscroll-behavior). The list has no scroll bar:
 * its ends fade and blur while there is more that way (PopCard). Clicks inside stay off the
 * row (they never open the card).
 */
import { useEffect, useLayoutEffect, useRef, useState, type HTMLAttributes, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';

import { Ic, type PromoteTarget } from '@prisms/ui';

import type { NewProjectApi } from './useNewProject';
import { useScrollFade } from './useScrollFade';

const POP_MAX_W = 380;

/**
 * The popover (the card: border, shadow, blur strips) and its scrolling list. No
 * scroll bar: like the row cards (ScrollRows), the end with more behind it fades out
 * and blurs (useScrollFade + `.px-rows--scroll`). Its own component so the hook
 * mounts with the popover, every time it opens — and the popover's element is
 * rendered HERE, so its ref (`popRef`, the picker's) is attached before these
 * layout effects run (React attaches a child's refs before its parent's).
 *
 * The popover opens with its fade already there: the hook sets it before paint, and
 * the fade's easing (240ms, for scrolling) is off until the popover has painted once
 * — else it would ease in from nothing as the popover appears.
 */
function PopCard({
  popRef,
  children,
  ...rest
}: { popRef: RefObject<HTMLDivElement | null>; children: ReactNode } & Omit<HTMLAttributes<HTMLDivElement>, 'children'>) {
  // declared before the hook, so the easing is off before the hook sets the fade
  useLayoutEffect(() => {
    const el = popRef.current;
    if (!el) return undefined;
    el.style.transition = 'none';
    let id = requestAnimationFrame(() => {
      id = requestAnimationFrame(() => el.style.removeProperty('transition'));
    });
    return () => cancelAnimationFrame(id);
  }, [popRef]);
  const ref = useScrollFade<HTMLDivElement>(40, popRef);
  return (
    <div ref={popRef} {...rest}>
      <div ref={ref} className="px-rows-scroll px-ppick-list">
        {children}
      </div>
    </div>
  );
}
/** The gap the popover keeps from the window's edges. */
const EDGE = 8;

export function ProjectPicker({
  targets,
  value,
  onChange,
  testId,
  emptyLabel = 'No project to assign to',
  placeholder = 'Assign project',
  noneLabel,
  variant,
  ariaLabel,
  title,
  newProject,
  id,
  labelOf,
}: {
  targets: PromoteTarget[];
  value: string;
  onChange: (id: string) => void;
  testId?: string;
  /** Shown (disabled) when there is no project at all — unless `noneLabel` gives a choice anyway. */
  emptyLabel?: string;
  /** Shown in light grey while nothing is chosen. */
  placeholder?: string;
  /** A first, plain choice that clears the value ('' — e.g. "Inbox — assign later"). */
  noneLabel?: string;
  variant?: 'field';
  ariaLabel?: string;
  title?: string;
  /** Offer "+ New project" in the list (omit it, or pass undefined, to hide it). */
  newProject?: NewProjectApi;
  /** The trigger's DOM id, so a <label htmlFor> can point at it. */
  id?: string;
  /** How a project is named (e.g. "Garden › Beds"); it then replaces the "milestone" suffix. */
  labelOf?: (t: PromoteTarget) => string;
}) {
  const nameOf = (t: PromoteTarget) => (labelOf ? labelOf(t) : t.title);
  const isMilestone = (t: PromoteTarget) => !labelOf && t.type === 'milestone';
  const [open, setOpen] = useState(false);
  // the "+ New project" form, shown in place of the list
  const [making, setMaking] = useState(false);
  const [name, setName] = useState('');
  const [roadmapId, setRoadmapId] = useState('');
  const [creating, setCreating] = useState(false);
  const nameInput = useRef<HTMLInputElement>(null);
  // `top` opens it downward; `bottom` (from the viewport's bottom edge) opens it upward,
  // so it grows away from the trigger. `maxHeight` only when the room is tighter than the CSS cap.
  const [pos, setPos] = useState<{ left: number; width: number; top?: number; bottom?: number; maxHeight?: number } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const current = targets.find((t) => t.id === value) ?? null;
  const disabled = targets.length === 0 && noneLabel === undefined && !newProject;
  const roadmap = newProject?.roadmaps.find((r) => r.id === roadmapId) ?? newProject?.roadmaps[0];

  function pick(id: string) {
    onChange(id);
    setOpen(false);
    trigger.current?.focus();
  }

  // every opening starts on the list, with a clean form
  useEffect(() => {
    if (!open) {
      setMaking(false);
      setName('');
    }
  }, [open]);

  useEffect(() => {
    if (making) nameInput.current?.focus();
  }, [making]);

  async function make() {
    const t = name.trim();
    if (!newProject || !roadmap || t === '' || creating) return;
    setCreating(true);
    try {
      pick(await newProject.create(t, roadmap.id));
    } finally {
      setCreating(false);
    }
  }

  useLayoutEffect(() => {
    if (!open || !trigger.current) return;
    const r = trigger.current.getBoundingClientRect();
    const width = Math.min(Math.max(r.width, 240), POP_MAX_W, window.innerWidth - 16);
    // A field opens under itself from its left edge; the inline picker sits at
    // the right end of its row (by Assign), so it opens leftward from its right edge.
    const anchor = variant === 'field' ? r.left : r.right - width;
    const left = Math.max(8, Math.min(anchor, window.innerWidth - width - 8));
    setPos({ left, top: r.bottom + 4, width });
  }, [open, variant]);

  // Too low on the page to fit under its trigger? Then it opens upward — when there is
  // more room above; otherwise it stays below and scrolls in what room there is. This
  // runs before paint, on the popover's real height, so a short list near the bottom
  // that fits stays below, and nothing flashes. The "+ New project" form can grow it,
  // so that is measured again too.
  useLayoutEffect(() => {
    if (!pos || pos.top === undefined || !pop.current || !trigger.current) return;
    const r = trigger.current.getBoundingClientRect();
    const h = pop.current.offsetHeight;
    const below = window.innerHeight - r.bottom - 4 - EDGE;
    if (h <= below) return;
    const above = r.top - 4 - EDGE;
    if (above <= below) {
      if (pos.maxHeight !== below) setPos({ ...pos, maxHeight: Math.max(below, 0) });
      return;
    }
    setPos({ left: pos.left, width: pos.width, bottom: window.innerHeight - r.top + 4, ...(h > above ? { maxHeight: above } : {}) });
  }, [pos, making]);

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      const t = e.target as globalThis.Node;
      if (trigger.current?.contains(t) || pop.current?.contains(t)) return;
      setOpen(false);
    };
    // Capture phase on window, so this Escape closes only the popover: a Modal
    // around the picker listens on window too and would otherwise close as well.
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setOpen(false);
      trigger.current?.focus();
    };
    const shut = () => setOpen(false);
    // The page moving under the popover closes it — but not the popover's own list
    // scrolling (it stays open while you scroll it, top to bottom and back).
    const shutOnPageScroll = (e: Event) => {
      if (pop.current?.contains(e.target as globalThis.Node)) return;
      setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    window.addEventListener('keydown', esc, true);
    window.addEventListener('resize', shut);
    window.addEventListener('scroll', shutOnPageScroll, true);
    return () => {
      document.removeEventListener('pointerdown', away);
      window.removeEventListener('keydown', esc, true);
      window.removeEventListener('resize', shut);
      window.removeEventListener('scroll', shutOnPageScroll, true);
    };
  }, [open]);

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={`px-ppick${variant === 'field' ? ' px-ppick--field' : ''}`}
        id={id}
        data-testid={testId}
        data-value={value}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        disabled={disabled}
        title={title ?? (current ? nameOf(current) : undefined)}
        onClick={() => setOpen((o) => !o)}
      >
        {current ? (
          <span className="px-ppick-tag">
            <span className="px-ppick-name">{nameOf(current)}</span>
            {isMilestone(current) && <span className="px-ppick-kind">task group</span>}
          </span>
        ) : (
          <span className="px-ppick-empty">{disabled ? emptyLabel : placeholder}</span>
        )}
        <Ic name="chevd" />
      </button>
      {open &&
        pos &&
        createPortal(
          <PopCard
            popRef={pop}
            className="px-ppick-pop px-rows--scroll"
            role={making ? 'group' : 'listbox'}
            aria-label={making ? 'New project' : 'Project'}
            data-side={pos.bottom !== undefined ? 'up' : 'down'}
            style={{ left: pos.left, top: pos.top, bottom: pos.bottom, width: pos.width, maxHeight: pos.maxHeight }}
            onClick={(e) => e.stopPropagation()}
          >
            {making && roadmap && newProject ? (
              <div className="px-ppick-new" data-testid={testId ? `${testId}-new` : undefined}>
                <input
                  ref={nameInput}
                  className="px-ppick-new-in"
                  data-testid={testId ? `${testId}-new-name` : undefined}
                  placeholder="Project name"
                  aria-label="Project name"
                  value={name}
                  maxLength={200}
                  onChange={(e) => setName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key !== 'Enter') return;
                    e.preventDefault();
                    void make();
                  }}
                />
                {newProject.roadmaps.length > 1 && (() => {
                  const allVisions = newProject.roadmaps.every((r) => r.kind === 'vision');
                  const allRoadmaps = newProject.roadmaps.every((r) => r.kind !== 'vision');
                  const destLabel = allVisions ? 'In vision' : allRoadmaps ? 'In roadmap' : 'Place in';
                  return (
                  <div className="px-ppick-new-rm" role="radiogroup" aria-label={destLabel}>
                    <span className="px-ppick-new-lbl">{destLabel}</span>
                    {newProject.roadmaps.map((r) => (
                      <button
                        key={r.id}
                        type="button"
                        role="radio"
                        aria-checked={r.id === roadmap.id}
                        className={`px-ppick-opt${r.id === roadmap.id ? ' px-ppick-opt--on' : ''}`}
                        onClick={() => setRoadmapId(r.id)}
                      >
                        <span className="px-ppick-name">{r.title}</span>
                      </button>
                    ))}
                  </div>
                  );
                })()}
                <div className="px-ppick-new-act">
                  <button type="button" className="px-btn px-btn--sm" onClick={() => setMaking(false)}>
                    Back
                  </button>
                  <button
                    type="button"
                    className="px-btn px-btn--sm px-btn--primary"
                    data-testid={testId ? `${testId}-new-create` : undefined}
                    disabled={name.trim() === '' || creating}
                    onClick={() => void make()}
                  >
                    Create project
                  </button>
                </div>
              </div>
            ) : (
              <>
                {noneLabel !== undefined && (
                  <button
                    type="button"
                    role="option"
                    aria-selected={value === ''}
                    className={`px-ppick-none${value === '' ? ' px-ppick-none--on' : ''}`}
                    data-testid={testId ? `${testId}-opt-none` : undefined}
                    onClick={() => pick('')}
                  >
                    {noneLabel}
                  </button>
                )}
                {targets.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    role="option"
                    aria-selected={t.id === value}
                    className={`px-ppick-opt${t.id === value ? ' px-ppick-opt--on' : ''}`}
                    data-testid={testId ? `${testId}-opt-${t.id}` : undefined}
                    onClick={() => pick(t.id)}
                  >
                    <span className="px-ppick-name">{nameOf(t)}</span>
                    {isMilestone(t) && <span className="px-ppick-kind">task group</span>}
                  </button>
                ))}
                {newProject && (
                  <button
                    type="button"
                    className="px-ppick-add"
                    data-testid={testId ? `${testId}-new-open` : undefined}
                    onClick={() => setMaking(true)}
                  >
                    <Ic name="plus" /> New project
                  </button>
                )}
              </>
            )}
          </PopCard>,
          document.body,
        )}
    </>
  );
}
