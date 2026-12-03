/**
 * My Day's pins used to live in this device's localStorage (`prisms.myday.pins`,
 * `{ [list]: taskId[] }`). They are on the task now (`attributes.myday_pins`,
 * myday-lists.ts), so they sync. Once the local data has loaded, this moves any
 * pins still saved the old way onto their tasks and forgets the local copy.
 * A task that no longer exists just drops its pin. Storage can be missing or
 * throw (private windows, blocked site data): then there is nothing to move.
 */
import { useEffect, useRef } from 'react';

import type { Node, TreeIndex } from '@prisms/core';
import type { PrismsCommands } from '@prisms/ui';

import { isMyDayListKey, withPin } from '../myday-lists';

export const LEGACY_PINS_KEY = 'prisms.myday.pins';

/** The bags to write: each task that had a local pin, with those pins added. */
export function legacyPinWrites(raw: string, tree: TreeIndex): Map<string, Record<string, unknown>> {
  const out = new Map<string, Record<string, unknown>>();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return out;
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return out;
  const pending = new Map<string, Node>();
  for (const [list, ids] of Object.entries(parsed)) {
    if (!isMyDayListKey(list) || !Array.isArray(ids)) continue;
    for (const id of ids) {
      if (typeof id !== 'string') continue;
      const task = pending.get(id) ?? tree.byId.get(id);
      if (!task) continue;
      const attributes = withPin(task, list, true) as Node['attributes'];
      pending.set(id, { ...task, attributes });
    }
  }
  for (const [id, task] of pending) {
    const before = tree.byId.get(id)!;
    if (JSON.stringify(before.attributes) !== JSON.stringify(task.attributes)) out.set(id, task.attributes);
  }
  return out;
}

export function useMigrateLocalPins(hydrated: boolean, tree: TreeIndex, commands: PrismsCommands): void {
  const done = useRef(false);
  useEffect(() => {
    if (!hydrated || done.current) return;
    done.current = true;
    let raw: string | null;
    try {
      raw = localStorage.getItem(LEGACY_PINS_KEY);
    } catch {
      return;
    }
    if (raw === null) return;
    for (const [id, attributes] of legacyPinWrites(raw, tree)) void commands.setNodeAttributes(id, attributes);
    try {
      localStorage.removeItem(LEGACY_PINS_KEY);
    } catch {
      /* nothing more to do */
    }
  }, [hydrated, tree, commands]);
}
