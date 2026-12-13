/**
 * The pin at a row's right end: pinned, the task sits at the top of the list it
 * was pinned in. Faint until hovered; blue and filled-in while pinned.
 * Used by My Day's main card and Tasks › All tasks. When the pin is the task's
 * universal one (the pentagon in its Details card), it wears that pentagon here too.
 */
import { Ic } from '@prisms/ui';

export function PinButton({ id, pinned, universal = false, onToggle }: { id: string; pinned: boolean; universal?: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      className={`px-row-pin${pinned ? ' px-row-pin--on' : ''}${pinned && universal ? ' px-row-pin--universal' : ''}`}
      data-testid={`pin-${id}`}
      aria-pressed={pinned}
      aria-label={pinned ? 'Unpin' : 'Pin to top'}
      title={pinned ? (universal ? 'Pinned to the top of every list — unpin' : 'Unpin') : 'Pin to the top of this list'}
      onClick={onToggle}
    >
      <Ic name={pinned && universal ? 'pinned' : 'pin'} />
    </button>
  );
}
