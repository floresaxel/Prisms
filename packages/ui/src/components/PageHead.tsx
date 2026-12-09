/**
 * The top bar's slots for a screen's title row. The Layout puts them in the bar
 * and provides them here; the web app's `PageHead` portals each screen's title
 * and information line into the left slot, and `PageActions` its controls into
 * the right-hand group (the portals live in the app, which owns react-dom).
 * `null` outside a Layout or before the bar has mounted.
 */
import { createContext } from 'react';

export const PageHeadSlot = createContext<HTMLElement | null>(null);
/** Where a page's controls go: the start of the bar's right-hand group, before the clock. */
export const PageActionsSlot = createContext<HTMLElement | null>(null);
