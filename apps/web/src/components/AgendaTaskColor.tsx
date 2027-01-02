/**
 * An item's colour on the Agenda: the palette's 20 swatches, after one that
 * picks none — folded under one line on a block's card (the colour worn and its
 * name; a click opens it), and under a circle in the task's
 * details (TaskColorCircle), which wears the colour it has now. A task's pick is its own (`attributes.agenda_color`) and wins over
 * its vision's and its project's; Auto drops it again. An event (a timeblock)
 * has no vision to follow: its colour is the one picked, or none.
 */
import { useCallback, useRef, useState } from 'react';

import { Ic, VISION_PALETTE, visionHex, type PrismsCommands, type VisionColor } from '@prisms/ui';

import { agendaColorOf, withAgendaColor } from '../agenda-color';
import { tr } from '../terms';
import { AnchorPop } from './AnchorPop';
import { Unfold } from './Unfold';

/** What a task wears on the Agenda with no colour picked and no vision to take one from. */
export const NO_VISION_HEX = '#8a94a6';

/** The swatch that picks no colour: its name as the current choice, its label, what is written on it, its colour. */
interface NoColor {
  name: string;
  label: string;
  mark: string;
  hex: string;
}

interface SwatchesProps {
  picked: VisionColor | null;
  none: NoColor;
  onPick: (color: VisionColor | null) => void;
}

const colorName = (picked: VisionColor | null, none: NoColor): string => (picked ? (VISION_PALETTE.find((c) => c.id === picked)?.label ?? picked) : none.name);

/** The palette; the first swatch picks no colour. */
function Swatches({ picked, none, onPick, testId }: SwatchesProps & { testId: string }) {
  return (
    <div className="px-swatches px-tb-swatches" role="radiogroup" aria-label="Color on the agenda">
      <button
        type="button"
        role="radio"
        aria-checked={picked === null}
        aria-label={none.label}
        title={none.label}
        data-testid={`${testId}-auto`}
        data-first={picked === null ? '' : undefined}
        className={`px-swatch px-tb-swatch--auto${picked === null ? ' px-swatch--on' : ''}`}
        style={{ background: none.hex }}
        onClick={() => onPick(null)}
      >
        {none.mark}
      </button>
      {VISION_PALETTE.map((c) => (
        <button
          key={c.id}
          type="button"
          role="radio"
          aria-checked={c.id === picked}
          aria-label={c.label}
          title={c.label}
          data-testid={`${testId}-${c.id}`}
          data-first={c.id === picked ? '' : undefined}
          className={`px-swatch${c.id === picked ? ' px-swatch--on' : ''}`}
          style={{ background: visionHex(c.id) }}
          onClick={() => onPick(c.id)}
        />
      ))}
    </div>
  );
}

/** The colour worn and its name, on a block's card; the palette unfolds under it. */
function ColorRow({ picked, none, onPick }: SwatchesProps) {
  const [open, setOpen] = useState(false);
  return (
    <div data-testid="tb-color">
      <button type="button" className="px-tb-row" data-testid="tb-color-open" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <i className="px-tb-dot" style={{ background: picked ? visionHex(picked) : none.hex }} aria-hidden="true" />
        <span>Color</span>
        <em>{colorName(picked, none)}</em>
        <Ic name="chevd" />
      </button>
      <Unfold open={open}>
        <Swatches
          picked={picked}
          none={none}
          testId="tb-color"
          onPick={(color) => {
            if (color !== picked) onPick(color);
          }}
        />
      </Unfold>
    </div>
  );
}

const autoColor = (hex: string): NoColor => ({ name: 'Auto', label: tr('Auto: the vision’s color'), mark: 'A', hex });

export function AgendaTaskColor({
  task,
  autoHex,
  commands,
}: {
  task: { id: string; attributes?: Record<string, unknown> | null };
  /** What the task wears with nothing picked. */
  autoHex: string;
  commands: PrismsCommands;
}) {
  return (
    <ColorRow
      picked={agendaColorOf(task)}
      none={autoColor(autoHex)}
      onPick={(color) => void commands.setNodeAttributes(task.id, withAgendaColor(task.attributes, color))}
    />
  );
}

/**
 * The colour in a task's details: a circle wearing what the task wears on the
 * Agenda now. A click opens the palette under it, and a pick shuts it again.
 */
export function TaskColorCircle({
  task,
  autoHex,
  onPick,
}: {
  task: { attributes?: Record<string, unknown> | null };
  /** What the task wears with nothing picked. */
  autoHex: string;
  onPick: (color: VisionColor | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const close = useCallback((refocus: boolean) => {
    setOpen(false);
    if (refocus) anchor.current?.focus();
  }, []);
  const picked = agendaColorOf(task);
  const none = autoColor(autoHex);
  const label = `Color: ${colorName(picked, none)}`;
  return (
    <>
      <button
        ref={anchor}
        type="button"
        className={`px-td-color${open ? ' px-td-color--open' : ''}`}
        data-testid="td-color"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={label}
        title={label}
        onClick={() => setOpen((o) => !o)}
      >
        <i style={{ background: picked ? visionHex(picked) : autoHex }} />
      </button>
      {open && (
        <AnchorPop anchor={anchor} onClose={close} width={208} label="Color" className="px-pjf-pop px-td-color-pop" testId="td-color-pop">
          <Swatches
            picked={picked}
            none={none}
            testId="td-color"
            onPick={(color) => {
              if (color !== picked) onPick(color);
              close(true);
            }}
          />
        </AnchorPop>
      )}
    </>
  );
}

const NO_COLOR: NoColor = { name: 'None', label: 'No color', mark: '', hex: 'var(--px-surface-2)' };

/** An event's colour, on its card and on the one it is created with. */
export function AgendaEventColor({ picked, onPick }: { picked: VisionColor | null; onPick: (color: VisionColor | null) => void }) {
  return <ColorRow picked={picked} none={NO_COLOR} onPick={onPick} />;
}