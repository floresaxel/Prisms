/**
 * The top bar's slot for a screen's title row. The Layout puts the slot in the
 * bar and provides it here; the web app's `PageHead` portals each screen's title
 * and information line into it (the portal lives in the app, which owns
 * react-dom). `null` outside a Layout or before the bar has mounted.
 */
import { createContext } from 'react';

export const PageHeadSlot = createContext<HTMLElement | null>(null);
