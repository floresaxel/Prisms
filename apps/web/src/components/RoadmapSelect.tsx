/**
 * The roadmap picker of the New project dialog: the app's dropdown (`Select`)
 * with roadmaps grouped under their visions, each vision with its mark, and the
 * closed field reading the roadmap with its vision beside it in grey.
 */
import { useMemo } from 'react';

import { roadmapDisplayTitle, type Node } from '@prisms/core';
import { visionColorOf, visionHex } from '@prisms/ui';

import { tr } from '../terms';
import { Select, type SelectGroup } from './Select';
import { VisionMark } from './VisionMark';

export interface RoadmapSelectGroup {
  vision: Node | null;
  items: readonly Node[];
}

export function RoadmapSelect({
  id,
  testId,
  groups,
  value,
  onChange,
}: {
  id?: string;
  testId?: string;
  groups: readonly RoadmapSelectGroup[];
  value: string;
  onChange: (roadmapId: string) => void;
}) {
  const menu = useMemo<SelectGroup[]>(
    () =>
      groups.map((g) => ({
        label: g.vision?.title ?? tr('No vision'),
        lead: <VisionMark hex={visionHex(visionColorOf(g.vision ?? undefined))} />,
        options: g.items.map((r) => ({ value: r.id, label: roadmapDisplayTitle(r) })),
      })),
    [groups],
  );
  const visionOf = (rid: string) => groups.find((g) => g.items.some((r) => r.id === rid))?.vision ?? null;

  return (
    <Select
      id={id}
      data-testid={testId}
      className="px-rsel"
      groups={menu}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      renderValue={(o) => {
        const vision = o ? visionOf(o.value) : null;
        return (
          <>
            <VisionMark hex={visionHex(visionColorOf(vision ?? undefined))} />
            <span className="px-sel-text px-rsel-text">
              <span className="px-rsel-name">{o ? o.label : tr('Pick a roadmap')}</span>
              {vision && <span className="px-rsel-sub">{vision.title}</span>}
            </span>
          </>
        );
      }}
    />
  );
}
