/**
 * The task's colour on the Agenda, in its block card: "Auto" (its vision's
 * colour, or the no-vision grey) and the palette's 20 swatches. A pick is the
 * task's own (`attributes.agenda_color`) and wins over its vision's and its
 * project's; Auto drops it again.
 */
import { VISION_PALETTE, visionHex, type PrismsCommands, type VisionColor } from '@prisms/ui';

import { agendaColorOf, withAgendaColor } from '../agenda-color';
import { tr } from '../terms';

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
  const picked = agendaColorOf(task);
  const set = (color: VisionColor | null) => {
    if (color === picked) return;
    void commands.setNodeAttributes(task.id, withAgendaColor(task.attributes, color));
  };
  const label = picked ? (VISION_PALETTE.find((c) => c.id === picked)?.label ?? picked) : 'Auto';
  return (
    <div className="px-tb-field" data-testid="tb-color">
      <span className="px-tb-lbl">
        Colour <span className="px-tb-color-name">· {label}</span>
      </span>
      <div className="px-swatches px-tb-swatches" role="radiogroup" aria-label="Colour on the agenda">
        <button
          type="button"
          role="radio"
          aria-checked={picked === null}
          aria-label={tr('Auto: the vision’s colour')}
          title={tr('Auto: the vision’s colour')}
          data-testid="tb-color-auto"
          className={`px-swatch px-tb-swatch--auto${picked === null ? ' px-swatch--on' : ''}`}
          style={{ background: autoHex }}
          onClick={() => set(null)}
        >
          A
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
