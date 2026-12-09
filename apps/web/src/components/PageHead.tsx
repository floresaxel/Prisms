/**
 * A screen's title row — its name and the line of information beside it (date,
 * counts, a range, a scope picker). It is rendered INTO the top bar, where the
 * breadcrumb used to be, so a page spends no height of its own on it.
 *
 * The screen still owns the content (state, handlers, test ids): only the DOM
 * moves, through a portal into the slot the Layout puts in the bar. Outside a
 * Layout (unit tests) there is no slot and the row renders in place.
 *
 * A page's CONTROLS go in `PageActions` instead: they lead the bar's right-hand
 * group, so the running-timer tab can sit in the middle, between the two.
 */
import { useContext, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { PageActionsSlot, PageHeadSlot } from '@prisms/ui';

export function PageHead({ className, children }: { className?: string; children: ReactNode }) {
  const slot = useContext(PageHeadSlot);
  const row = <div className={`px-page-head${className ? ` ${className}` : ''}`}>{children}</div>;
  return slot ? createPortal(row, slot) : row;
}

export function PageActions({ children }: { children: ReactNode }) {
  const slot = useContext(PageActionsSlot);
  const group = <div className="px-head-actions">{children}</div>;
  return slot ? createPortal(group, slot) : group;
}
