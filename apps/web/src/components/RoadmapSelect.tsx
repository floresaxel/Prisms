/**
 * The roadmap picker of the New project dialog: a field like the others that
 * opens a menu of roadmaps grouped under their visions, each vision with its
 * mark. The menu is drawn on the page (a portal), not in the dialog, so the
 * dialog's own scrolling never clips it; it opens under the field, or above it
 * when there is no room below.
 *
 * ↑/↓ move through the roadmaps, Enter or Space picks the one lit, Escape and a
 * press outside shut the menu. The list scrolls without a bar: the end with more
 * behind it fades (`useScrollFade`).
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';

import { roadmapDisplayTitle, type Node } from '@prisms/core';
import { Ic, visionColorOf, visionHex } from '@prisms/ui';

import { tr } from '../terms';
import { useScrollFade } from './useScrollFade';
import { VisionMark } from './VisionMark';

export interface RoadmapSelectGroup {
  vision: Node | null;
  items: readonly Node[];
}

const GAP = 6;
const MAX_H = 300;

export function RoadmapSelect({
  id,
  testId,
  groups,
  value,
  onChange,
}: {
  id?: string;
  testId?: string;
  groups: readonly RoadmapSelectGroup[];
  value: string;
  onChange: (roadmapId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [lit, setLit] = useState(-1);
  const [spot, setSpot] = useState<{ left: number; width: number; top?: number; bottom?: number; maxH: number } | null>(null);
  const fieldRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const listRef = useScrollFade<HTMLDivElement>(40);
  const listId = useId();

  /** Every roadmap in menu order, for the arrow keys. */
  const flat = useMemo(() => groups.flatMap((g) => g.items), [groups]);
  const selected = flat.find((r) => r.id === value) ?? null;
  const selectedVision = groups.find((g) => g.items.some((r) => r.id === value))?.vision ?? null;

  const place = () => {
    const box = fieldRef.current?.getBoundingClientRect();
    if (!box) return;
    const below = window.innerHeight - box.bottom - GAP - 12;
    const above = box.top - GAP - 12;
    const up = below < 180 && above > below;
    setSpot({
      left: box.left,
      width: box.width,
      maxH: Math.min(MAX_H, up ? above : below),
      ...(up ? { bottom: window.innerHeight - box.top + GAP } : { top: box.bottom + GAP }),
    });
  };

  const show = () => {
    place();
    setLit(Math.max(0, flat.findIndex((r) => r.id === value)));
    setOpen(true);
  };
  const hide = (refocus = true) => {
    setOpen(false);
    if (refocus) fieldRef.current?.focus();
  };
  const pick = (rid: string) => {
    onChange(rid);
    hide();
  };

  // keep the menu on its field while the dialog scrolls or the window resizes; shut it on a press elsewhere
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as globalThis.Node;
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

  // the lit roadmap stays in view as the arrows move
  useLayoutEffect(() => {
    if (!open || lit < 0) return;
    popRef.current?.querySelector<HTMLElement>(`[data-i="${lit}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [open, lit]);

  const onKey = (e: KeyboardEvent) => {
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        show();
      }
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation(); // the dialog stays open
      hide();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setLit((i) => Math.min(flat.length - 1, i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setLit((i) => Math.max(0, i - 1));
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      setLit(e.key === 'Home' ? 0 : flat.length - 1);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      const r = flat[lit];
      if (r) pick(r.id);
    } else if (e.key === 'Tab') {
      hide(false);
    }
  };

  let i = -1;
  return (
    <>
      <button
        ref={fieldRef}
        id={id}
        type="button"
        className={`px-rsel${open ? ' px-rsel--open' : ''}`}
        data-testid={testId}
        data-value={value}
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open && lit >= 0 ? `${listId}-${lit}` : undefined}
        onClick={() => (open ? hide() : show())}
        onKeyDown={onKey}
      >
        <VisionMark hex={visionHex(visionColorOf(selectedVision ?? undefined))} />
        <span className="px-rsel-text">
          <span className="px-rsel-name">{selected ? roadmapDisplayTitle(selected) : tr('Pick a roadmap')}</span>
          {selectedVision && <span className="px-rsel-sub">{selectedVision.title}</span>}
        </span>
        <Ic name="chevd" />
      </button>
      {open &&
        spot &&
        createPortal(
          <div
            ref={popRef}
            className={`px-rsel-pop${spot.bottom !== undefined ? ' px-rsel-pop--up' : ''}`}
            style={{ left: spot.left, width: spot.width, top: spot.top, bottom: spot.bottom }}
          >
            <div ref={listRef} id={listId} role="listbox" className="px-rsel-list px-rows--scroll" style={{ maxHeight: spot.maxH }}>
              {groups.map((g) => (
                <div key={g.vision?.id ?? 'none'} role="group" aria-label={g.vision?.title ?? tr('No vision')} className="px-rsel-group">
                  <div className="px-rsel-head" aria-hidden="true">
                    <VisionMark hex={visionHex(visionColorOf(g.vision ?? undefined))} />
                    <span>{g.vision?.title ?? tr('No vision')}</span>
                  </div>
                  {g.items.map((r) => {
                    i += 1;
                    const at = i;
                    const on = r.id === value;
                    return (
                      <div
                        key={r.id}
                        id={`${listId}-${at}`}
                        role="option"
                        aria-selected={on}
                        data-i={at}
                        data-testid={testId ? `${testId}-opt-${r.id}` : undefined}
                        className={`px-rsel-opt${at === lit ? ' px-rsel-opt--lit' : ''}${on ? ' px-rsel-opt--on' : ''}`}
                        onPointerMove={() => setLit(at)}
                        onClick={() => pick(r.id)}
                      >
                        <span className="px-rsel-opt-name">{roadmapDisplayTitle(r)}</span>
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
    </>
  );
}
