/**
 * The project dropdown: every project under its vision, the one something happened in
 * last at the top of each (useProjectPickGroups), with a search field and
 * "+ New project" always in reach (ProjectPickList). It stands in for the native
 * <select> on the capture bars, the task rows, the task card and the
 * complete-capture dialog.
 *
 * Closed, `variant="field"` boxes it like a text input and shows the project beside its
 * vision's mark (and, with `withVision`, the vision's name); otherwise the project is a
 * small bubble. With nothing chosen it reads `placeholder` in light grey. `none` adds a
 * first choice that sets the value back to '': the capture bar's "Unassigned".
 * `newProject` adds the "+ New project" row and a + on each vision: the list turns into
 * a form (ProjectPickNew), and the project it creates is selected at once.
 *
 * The popover is portalled to <body> and positioned from the trigger — the rows'
 * list clips whatever overflows it. It opens downward unless it would run off the
 * bottom of the window with more room above, then it opens upward. It closes on Escape (without also closing a
 * dialog it sits in), a click elsewhere, the page scrolling or a resize. Scrolling
 * the popover's own list keeps it open, and at either end of the list the wheel
 * doesn't carry on into the page.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { Ic, visionColorOf, visionHex, type PromoteTarget } from '@prisms/ui';

import { findPick, type ProjectPickGroup } from '../project-pick-groups';
import { tr } from '../terms';
import { ProjectPickList } from './ProjectPickList';
import { ProjectPickNew } from './ProjectPickNew';
import type { NewProjectApi } from './useNewProject';
import { NoVisionMark, VisionMark } from './VisionMark';

/** The capture bars' first choice: no project yet. */
export const UNASSIGNED_PICK = { label: 'Unassigned', hint: 'assign later' };

/** Room for a project's name, a milestone's project and the check. */
const POP_MIN_W = 300;
/** The room under its trigger that is enough for the list to open downward, px. */
const ROWS_MIN_H = 240;
/** The gap the popover keeps from the window's edges. */
const EDGE = 8;
/** How long the shrink-closed animation runs: matches `px-ppick-out` in theme.css. */
export const POP_EXIT_MS = 140;

function skipMotion(): boolean {
  return typeof window.matchMedia !== 'function' || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function ProjectPicker({
  groups,
  value,
  onChange,
  testId,
  emptyLabel = tr('No project to assign to'),
  none,
  placeholder = none?.label ?? tr('Assign project'),
  variant,
  withVision = false,
  ariaLabel,
  title,
  newProject,
  id,
  labelOf,
}: {
  /** The projects on offer, under their visions (useProjectPickGroups). */
  groups: readonly ProjectPickGroup[];
  value: string;
  onChange: (id: string) => void;
  testId?: string;
  /** Shown (disabled) when there is no project at all — unless `none` gives a choice anyway. */
  emptyLabel?: string;
  /** A first choice that clears the value (''), and a quiet word on what it means. */
  none?: { label: string; hint?: string };
  /** Shown in light grey while nothing is chosen. */
  placeholder?: string;
  variant?: 'field';
  /** The closed field names the vision too: only where there is room for both. */
  withVision?: boolean;
  ariaLabel?: string;
  title?: string;
  /** Offer "+ New project" in the list (omit it, or pass undefined, to hide it). */
  newProject?: NewProjectApi;
  /** The trigger's DOM id, so a <label htmlFor> can point at it. */
  id?: string;
  /** How the closed control names its project (the task card's "Garden › Beds"); it is then a bubble. */
  labelOf?: (t: PromoteTarget) => string;
}) {
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  // the "+ New project" form, shown in place of the list, and what it starts with
  const [making, setMaking] = useState<{ name: string; placeId: string | undefined } | null>(null);
  // `top` opens it downward; `bottom` (from the viewport's bottom edge) opens it upward,
  // so it grows away from the trigger. `maxHeight` only when the room is tighter than the CSS cap.
  const [pos, setPos] = useState<{ left: number; width: number; top?: number; bottom?: number; maxHeight?: number } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const picked = findPick(groups, value);
  const current = picked?.row.target ?? null;
  const vision = picked?.vision ?? null;
  const disabled = groups.length === 0 && none === undefined && !newProject;

  function pick(to: string) {
    onChange(to);
    setOpen(false);
    trigger.current?.focus();
  }

  // Keep the popover mounted for POP_EXIT_MS on close so it can smoothly shrink
  // back toward the trigger before unmounting (unless reduced motion is asked for).
  useEffect(() => {
    if (open) {
      setMounted(true);
      setMaking(null); // every opening starts on the list
      return undefined;
    }
    const gone = () => {
      setMounted(false);
      setPos(null);
      setMaking(null); // (never mid-exit: closing from the form keeps showing it while it shrinks)
    };
    if (skipMotion()) {
      gone();
      return undefined;
    }
    const t = window.setTimeout(gone, POP_EXIT_MS);
    return () => window.clearTimeout(t);
  }, [open]);

  useLayoutEffect(() => {
    if (!open || !trigger.current) return;
    const r = trigger.current.getBoundingClientRect();
    const width = Math.min(Math.max(r.width, POP_MIN_W), window.innerWidth - 2 * EDGE);
    // A field opens under itself from its left edge; the inline picker sits at
    // the right end of its row (by Assign), so it opens leftward from its right edge.
    const anchor = variant === 'field' ? r.left : r.right - width;
    const left = Math.max(EDGE, Math.min(anchor, window.innerWidth - width - EDGE));
    setPos({ left, top: r.bottom + 4, width });
  }, [open, variant]);

  // Too low on the page to fit under its trigger? Then it opens upward — when there is
  // more room above; otherwise it stays below and scrolls in what room there is. This
  // runs before paint, on the popover's real height, so a short list near the bottom
  // that fits stays below, and nothing flashes. The form is another height than the
  // list, so that is measured again too.
  useLayoutEffect(() => {
    if (!open || !pos || pos.top === undefined || !pop.current || !trigger.current) return;
    const r = trigger.current.getBoundingClientRect();
    const h = pop.current.offsetHeight;
    const below = window.innerHeight - r.bottom - 4 - EDGE;
    if (h <= below) return;
    const above = r.top - 4 - EDGE;
    // it stays below while there is fair room: upward it hides what it is for (a dialog's title, the bar's text)
    if (above <= below || below >= ROWS_MIN_H) {
      if (pos.maxHeight !== below) setPos({ ...pos, maxHeight: Math.max(below, 0) });
      return;
    }
    setPos({ left: pos.left, width: pos.width, bottom: window.innerHeight - r.top + 4, ...(h > above ? { maxHeight: above } : {}) });
  }, [open, pos, making, groups]);

  // the list and the form trade places: the card eases from one's height to the other's
  const glideFrom = useRef<number | null>(null);
  const turnTo = (next: typeof making) => {
    glideFrom.current = pop.current?.offsetHeight ?? null;
    setMaking(next);
  };
  useLayoutEffect(() => {
    const from = glideFrom.current;
    glideFrom.current = null;
    const el = pop.current;
    if (from === null || !el || skipMotion() || typeof el.animate !== 'function') return;
    const to = el.offsetHeight;
    if (from !== to) el.animate([{ height: `${from}px` }, { height: `${to}px` }], { duration: 220, easing: 'cubic-bezier(0.2, 0.7, 0.2, 1)' });
  }, [making]);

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
  /** Where a new project goes unless told otherwise: the vision asked for, else the one of the project picked now. */
  const placeIn = (visionId: string | undefined) => newProject?.roadmaps.find((r) => r.vision !== undefined && r.vision.id === (visionId ?? vision?.id))?.id;

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={`px-ppick${variant === 'field' ? ' px-ppick--field' : ''}${withVision ? ' px-ppick--wide' : ''}`}
        id={id}
        data-testid={testId}
        data-value={value}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        disabled={disabled}
        title={title ?? (current ? (labelOf?.(current) ?? current.title) : undefined)}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (open || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
          e.preventDefault();
          setOpen(true); // (the list takes the keyboard from here)
        }}
      >
        {current === null ? (
          <>
            {none && <NoVisionMark />}
            <span className="px-ppick-empty">{disabled ? emptyLabel : placeholder}</span>
          </>
        ) : variant === 'field' && !labelOf ? (
          <>
            {vision && <VisionMark hex={visionHex(visionColorOf(vision))} />}
            <span className="px-sel-text px-rsel-text">
              <span className="px-rsel-name">{current.title}</span>
              {withVision && vision && <span className="px-rsel-sub">{vision.title}</span>}
            </span>
          </>
        ) : (
          <span className="px-ppick-tag">
            <span className="px-ppick-name">{labelOf ? labelOf(current) : current.title}</span>
            {!labelOf && current.type === 'milestone' && <span className="px-ppick-kind">{tr('task group')}</span>}
          </span>
        )}
        <Ic name="chevd" />
      </button>
      {show &&
        createPortal(
          <div
            ref={pop}
            className={`px-ppick-pop${closing ? ' px-ppick-pop--out' : ''}`}
            role="group"
            aria-label={making ? tr('New project') : tr('Project')}
            aria-hidden={closing || undefined}
            inert={closing}
            data-side={pos.bottom !== undefined ? 'up' : 'down'}
            data-align={variant === 'field' ? 'start' : 'end'}
            data-state={closing ? 'closing' : 'open'}
            style={{ left: pos.left, top: pos.top, bottom: pos.bottom, width: pos.width, maxHeight: pos.maxHeight }}
            onClick={closing ? undefined : (e) => e.stopPropagation()}
          >
            {making && newProject ? (
              <ProjectPickNew api={newProject} from={making} onBack={() => turnTo(null)} onMade={pick} testId={testId} />
            ) : (
              <ProjectPickList
                groups={groups}
                value={value}
                none={none}
                onPick={pick}
                onNew={newProject && ((name, visionId) => turnTo({ name, placeId: placeIn(visionId) }))}
                testId={testId}
              />
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
