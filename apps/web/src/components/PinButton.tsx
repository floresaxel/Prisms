/**
 * The pin at a row's right end: pinned, the task sits at the top of the list it
 * was pinned in. Faint until hovered; blue and filled-in while pinned.
 * Used by My Day's main card and Tasks › All tasks.
 */
import { Ic } from '@prisms/ui';

export function PinButton({ id, pinned, onToggle }: { id: string; pinned: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      className={`px-row-pin${pinned ? ' px-row-pin--on' : ''}`}
      data-testid={`pin-${id}`}
      aria-pressed={pinned}
      aria-label={pinned ? 'Unpin' : 'Pin to top'}
      title={pinned ? 'Unpin' : 'Pin to the top of this list'}
      onClick={onToggle}
    >
      <Ic name="pin" />
    </button>
  );
}
