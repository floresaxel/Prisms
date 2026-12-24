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
 * `groups` lays the list out as rows under their visions, with a search field and
 * "+ New project" always in reach (ProjectPickList), and the closed field then reads
 * the project with its vision beside it: the complete-capture dialog.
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
import { useEffect, useLayoutEffect, useRef, useState, type HTMLAttributes, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';

import { Ic, visionColorOf, visionHex, type PromoteTarget } from '@prisms/ui';

import type { ProjectPickGroup } from '../project-pick-groups';
import { ProjectPickList, PickScroll } from './ProjectPickList';
import type { NewProjectApi } from './useNewProject';
import { useScrollFade } from './useScrollFade';
import { VisionMark } from './VisionMark';
import { tr } from '../terms';

const POP_MAX_W = 380;
/** The room under its field that is enough for the rows (`groups`) to open downward, px. */
const ROWS_MIN_H = 240;
/** How long the shrink-closed animation runs: matches `px-ppick-out` in theme.css. */
export const POP_EXIT_MS = 140;

function skipMotion(): boolean {
  return typeof window.matchMedia !== 'function' || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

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
  // Trap wheel scroll at either end of the dropdown list (paired with
  // `overscroll-behavior: contain` in theme.css) so scrolling inside the open
  // menu never scrolls the page behind it.
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      const max = el.scrollHeight - el.clientHeight;
      if (max <= 1) return;
      const d = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * el.clientHeight : e.deltaY;
      if ((d < 0 && el.scrollTop <= 0) || (d > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 1)) {
        e.preventDefault();
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [ref]);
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
  emptyLabel = tr('No project to assign to'),
  placeholder = tr('Assign project'),
  noneLabel,
  variant,
  ariaLabel,
  title,
  newProject,
  id,
  labelOf,
  groups,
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
  /** `targets` under their visions (projectPickGroups): the list is then rows, not bubbles. */
  groups?: readonly ProjectPickGroup[];
}) {
  const nameOf = (t: PromoteTarget) => (labelOf ? labelOf(t) : t.title);
  const isMilestone = (t: PromoteTarget) => !labelOf && t.type === 'milestone';
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  // the "+ New project" form, shown in place of the list
  const [making, setMaking] = useState(false);
  const [name, setName] = useState('');
  const [roadmapId, setRoadmapId] = useState('');
  const [creating, setCreating] = useState(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const focusOnOpen = useRef<'first' | 'last' | null>(null);
  // `top` opens it downward; `bottom` (from the viewport's bottom edge) opens it upward,
  // so it grows away from the trigger. `maxHeight` only when the room is tighter than the CSS cap.
  const [pos, setPos] = useState<{ left: number; width: number; top?: number; bottom?: number; maxHeight?: number } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const current = targets.find((t) => t.id === value) ?? null;
  const asRows = groups !== undefined;
  const currentVision = groups?.find((g) => g.rows.some((r) => r.target.id === value))?.vision ?? null;
  const disabled = targets.length === 0 && noneLabel === undefined && !newProject;
  const roadmap = newProject?.roadmaps.find((r) => r.id === roadmapId) ?? newProject?.roadmaps[0];

  function pick(id: string) {
    onChange(id);
    setOpen(false);
    trigger.current?.focus();
  }

  // Keep the popover mounted for POP_EXIT_MS on close so it can smoothly shrink
  // back toward the trigger before unmounting (unless reduced motion is asked for).
  useEffect(() => {
    if (open) {
      setMounted(true);
      // every opening starts on the list, with a clean form
      setMaking(false);
      setName('');
      return undefined;
    }
    if (skipMotion()) {
      setMounted(false);
      setPos(null);
      return undefined;
    }
    const t = window.setTimeout(() => {
      setMounted(false);
      setPos(null);
    }, POP_EXIT_MS);
    return () => window.clearTimeout(t);
  }, [open]);

  // Clear form state once fully unmounted too (never mid-exit, so closing from
  // "+ New project" keeps showing the form while shrinking).
  useEffect(() => {
    if (!mounted) {
      setMaking(false);
      setName('');
    }
  }, [mounted]);

  useEffect(() => {
    if (making) nameInput.current?.focus();
  }, [making]);

  function focusItem(which: 'first' | 'last' | 'selected') {
    const items = [...(pop.current?.querySelectorAll<HTMLButtonElement>('[role="option"], .px-ppick-add') ?? [])];
    if (items.length === 0) return;
    const target =
      which === 'last'
        ? items.at(-1)
        : which === 'selected'
          ? (items.find((el) => el.getAttribute('aria-selected') === 'true') ?? items[0])
          : items[0];
    target?.focus({ preventScroll: true });
  }

  useEffect(() => {
    // (the rows take the keyboard themselves: ProjectPickList)
    if (asRows || !open || !pos || !focusOnOpen.current || !pop.current) return;
    const dir = focusOnOpen.current;
    focusOnOpen.current = null;
    focusItem(dir === 'last' ? 'last' : 'selected');
  }, [asRows, open, pos]);

  function onMenuKeyDown(e: ReactKeyboardEvent<HTMLDivElement>) {
    if (!open || making) return;
    const items = [...(pop.current?.querySelectorAll<HTMLButtonElement>('[role="option"], .px-ppick-add') ?? [])];
    if (items.length === 0) return;
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    const to =
      e.key === 'ArrowDown' || e.key === 'ArrowRight'
        ? i < 0 ? 0 : Math.min(items.length - 1, i + 1)
        : e.key === 'ArrowUp' || e.key === 'ArrowLeft'
          ? i < 0 ? items.length - 1 : Math.max(0, i - 1)
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? items.length - 1
              : null;
    if (to === null) return;
    e.preventDefault();
    items[to]?.focus();
  }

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
    // rows line up with their field; bubbles stay a small card
    const width = Math.min(Math.max(r.width, 240), asRows ? Infinity : POP_MAX_W, window.innerWidth - 16);
    // A field opens under itself from its left edge; the inline picker sits at
    // the right end of its row (by Assign), so it opens leftward from its right edge.
    const anchor = variant === 'field' ? r.left : r.right - width;
    const left = Math.max(8, Math.min(anchor, window.innerWidth - width - 8));
    setPos({ left, top: r.bottom + 4, width });
  }, [open, variant, asRows]);

  // Too low on the page to fit under its trigger? Then it opens upward — when there is
  // more room above; otherwise it stays below and scrolls in what room there is. This
  // runs before paint, on the popover's real height, so a short list near the bottom
  // that fits stays below, and nothing flashes. The "+ New project" form can grow it,
  // so that is measured again too.
  useLayoutEffect(() => {
    if (!open || !pos || pos.top === undefined || !pop.current || !trigger.current) return;
    const r = trigger.current.getBoundingClientRect();
    const h = pop.current.offsetHeight;
    const below = window.innerHeight - r.bottom - 4 - EDGE;
    if (h <= below) return;
    const above = r.top - 4 - EDGE;
    // the rows stay below while there is fair room: upward they hide the dialog's title
    if (above <= below || (asRows && below >= ROWS_MIN_H)) {
      if (pos.maxHeight !== below) setPos({ ...pos, maxHeight: Math.max(below, 0) });
      return;
    }
    setPos({ left: pos.left, width: pos.width, bottom: window.innerHeight - r.top + 4, ...(h > above ? { maxHeight: above } : {}) });
  }, [open, pos, making, targets.length, asRows]);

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

  const show = (open || (mounted && !skipMotion())) && pos !== null;
  const closing = !open;

  const newForm = making && roadmap && newProject ? (
    <div className="px-ppick-new" data-testid={testId ? `${testId}-new` : undefined}>
      <input
        ref={nameInput}
        className="px-ppick-new-in"
        data-testid={testId ? `${testId}-new-name` : undefined}
        placeholder={tr('Project name')}
        aria-label={tr('Project name')}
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
        const destLabel = allVisions ? tr('In vision') : allRoadmaps ? tr('In roadmap') : 'Place in';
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
              {groups && r.id === roadmap.id && <Ic name="check" />}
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
          {tr('Create project')}
        </button>
      </div>
    </div>
  ) : null;

  const card = {
    'aria-hidden': closing || undefined,
    inert: closing,
    'data-side': pos?.bottom !== undefined ? 'up' : 'down',
    'data-align': variant === 'field' ? 'start' : 'end',
    'data-state': closing ? 'closing' : 'open',
    style: { left: pos?.left, top: pos?.top, bottom: pos?.bottom, width: pos?.width, maxHeight: pos?.maxHeight },
    onClick: closing ? undefined : (e: ReactMouseEvent) => e.stopPropagation(),
  };

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={`px-ppick${variant === 'field' ? ' px-ppick--field' : ''}${groups ? ' px-ppick--rows' : ''}`}
        id={id}
        data-testid={testId}
        data-value={value}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        disabled={disabled}
        title={title ?? (current ? nameOf(current) : undefined)}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
          e.preventDefault();
          if (!open) {
            focusOnOpen.current = e.key === 'ArrowUp' ? 'last' : 'first';
            setOpen(true);
          } else {
            focusItem(e.key === 'ArrowUp' ? 'last' : 'selected');
          }
        }}
      >
        {current && groups ? (
          <>
            {currentVision && <VisionMark hex={visionHex(visionColorOf(currentVision))} />}
            <span className="px-sel-text px-rsel-text">
              <span className="px-rsel-name">{nameOf(current)}</span>
              {currentVision && <span className="px-rsel-sub">{currentVision.title}</span>}
            </span>
          </>
        ) : current ? (
          <span className="px-ppick-tag">
            <span className="px-ppick-name">{nameOf(current)}</span>
            {isMilestone(current) && <span className="px-ppick-kind">{tr('task group')}</span>}
          </span>
        ) : (
          <span className="px-ppick-empty">{disabled ? emptyLabel : placeholder}</span>
        )}
        <Ic name="chevd" />
      </button>
      {show &&
        groups &&
        createPortal(
          <div
            ref={pop}
            className={`px-ppick-pop px-ppick-pop--rows${closing ? ' px-ppick-pop--out' : ''}`}
            role="group"
            aria-label={making ? tr('New project') : tr('Project')}
            {...card}
          >
            {newForm ? (
              <PickScroll>{newForm}</PickScroll>
            ) : (
              <ProjectPickList
                groups={groups}
                value={value}
                onPick={pick}
                onNew={
                  newProject &&
                  ((from) => {
                    setName(from);
                    setMaking(true);
                  })
                }
                testId={testId}
              />
            )}
          </div>,
          document.body,
        )}
      {show &&
        !groups &&
        createPortal(
          <PopCard
            popRef={pop}
            className={`px-ppick-pop px-rows--scroll${closing ? ' px-ppick-pop--out' : ''}`}
            role={making ? 'group' : 'listbox'}
            aria-label={making ? tr('New project') : tr('Project')}
            {...card}
            onKeyDown={onMenuKeyDown}
          >
            {newForm ?? (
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
                    {isMilestone(t) && <span className="px-ppick-kind">{tr('task group')}</span>}
                  </button>
                ))}
                {newProject && (
                  <button
                    type="button"
                    className="px-ppick-add"
                    data-testid={testId ? `${testId}-new-open` : undefined}
                    onClick={() => setMaking(true)}
                  >
                    <Ic name="plus" /> {tr('New project')}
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
