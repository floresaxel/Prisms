/**
 * A screen's title row — its name and the line of information beside it (date,
 * counts, a range, a scope picker, an action). It is rendered INTO the top bar,
 * where the breadcrumb used to be, so a page spends no height of its own on it.
 *
 * The screen still owns the content (state, handlers, test ids): only the DOM
 * moves, through a portal into the slot the Layout puts in the bar. Outside a
 * Layout (unit tests) there is no slot and the row renders in place.
 */
import { useContext, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { PageHeadSlot } from '@prisms/ui';

export function PageHead({ className, children }: { className?: string; children: ReactNode }) {
  const slot = useContext(PageHeadSlot);
  const row = <div className={`px-page-head${className ? ` ${className}` : ''}`}>{children}</div>;
  return slot ? createPortal(row, slot) : row;
}
