/**
 * A vision's colour as a hex, by vision id — for places that only hold a reference
 * to a vision (the day log's `{ id, title }` refs), not the node. Null when the
 * vision is not in the tree (deleted, not synced yet): the caller keeps whatever
 * neutral colour it had.
 */
import { useCallback } from 'react';

import { useNodeTree, visionColorOf, visionHex } from '@prisms/ui';

export type VisionHexOf = (visionId: string | null | undefined) => string | null;

export function useVisionHex(): VisionHexOf {
  const tree = useNodeTree();
  return useCallback(
    (visionId) => {
      if (!visionId) return null;
      const vision = tree.byId.get(visionId);
      return vision ? visionHex(visionColorOf(vision)) : null;
    },
    [tree],
  );
}
