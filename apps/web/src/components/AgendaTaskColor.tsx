/**
 * An item's colour on the Agenda: the palette's 20 swatches, after one that
 * picks none. A task's pick is its own (`attributes.agenda_color`) and wins over
 * its vision's and its project's; Auto drops it again. An event (a timeblock)
 * has no vision to follow: its colour is the one picked, or none.
 */
import { VISION_PALETTE, visionHex, type PrismsCommands, type VisionColor } from '@prisms/ui';

import { agendaColorOf, withAgendaColor } from '../agenda-color';
import { tr } from '../terms';

/** The palette in a row; the first swatch picks no colour. */
function ColorRow({ picked, none, onPick }: { picked: VisionColor | null; none: { name: string; label: string; mark: string; hex: string }; onPick: (color: VisionColor | null) => void }) {
  const set = (color: VisionColor | null) => {
    if (color !== picked) onPick(color);
  };
  const name = picked ? (VISION_PALETTE.find((c) => c.id === picked)?.label ?? picked) : none.name;
  return (
    <div className="px-tb-field" data-testid="tb-color">
      <span className="px-tb-lbl">
        Colour <span className="px-tb-color-name">· {name}</span>
      </span>
      <div className="px-swatches px-tb-swatches" role="radiogroup" aria-label="Colour on the agenda">
        <button
          type="button"
          role="radio"
          aria-checked={picked === null}
          aria-label={none.label}
          title={none.label}
          data-testid="tb-color-auto"
          className={`px-swatch px-tb-swatch--auto${picked === null ? ' px-swatch--on' : ''}`}
          style={{ background: none.hex }}
          onClick={() => set(null)}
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
            data-testid={`tb-color-${c.id}`}
            className={`px-swatch${c.id === picked ? ' px-swatch--on' : ''}`}
            style={{ background: visionHex(c.id) }}
            onClick={() => set(c.id)}
          />
        ))}
      </div>
    </div>
  );
}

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
      none={{ name: 'Auto', label: tr('Auto: the vision’s colour'), mark: 'A', hex: autoHex }}
      onPick={(color) => void commands.setNodeAttributes(task.id, withAgendaColor(task.attributes, color))}
    />
  );
}

const NO_COLOR = { name: 'None', label: 'No colour', mark: '', hex: 'var(--px-surface-2)' };

/** An event's colour, on its card and on the one it is created with. */
export function AgendaEventColor({ picked, onPick }: { picked: VisionColor | null; onPick: (color: VisionColor | null) => void }) {
  return <ColorRow picked={picked} none={NO_COLOR} onPick={onPick} />;
}