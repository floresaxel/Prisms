/**
 * The project picker's "New project" form (ProjectPicker): a name, and where it goes.
 *
 * The places read as the list does. A vision with roadmaps is a heading over them; one
 * whose projects sit straight in it is a row itself, with its mark. With a single place
 * there is nothing to ask.
 */
import { useEffect, useRef, useState } from 'react';

import { Ic, visionColorOf, visionHex } from '@prisms/ui';

import { tr } from '../terms';
import { PickScroll } from './ProjectPickList';
import type { NewProjectApi, NewProjectDestination } from './useNewProject';
import { VisionMark } from './VisionMark';

/** Neighbouring places of one vision, together. */
function byVision(places: readonly NewProjectDestination[]): NewProjectDestination[][] {
  const out: NewProjectDestination[][] = [];
  for (const p of places) {
    const last = out.at(-1);
    if (p.vision && last?.[0]!.vision?.id === p.vision.id) last.push(p);
    else out.push([p]);
  }
  return out;
}

export function ProjectPickNew({
  api,
  from,
  onBack,
  onMade,
  testId,
}: {
  api: NewProjectApi;
  /** What the form starts with: the name typed in the search, and a place's id. */
  from: { name: string; placeId: string | undefined };
  onBack: () => void;
  onMade: (projectId: string) => void;
  testId?: string;
}) {
  const [name, setName] = useState(from.name);
  const [placeId, setPlaceId] = useState(from.placeId);
  const [creating, setCreating] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus({ preventScroll: true }), []);
  const place = api.roadmaps.find((r) => r.id === placeId) ?? api.roadmaps[0];

  async function make() {
    const title = name.trim();
    if (!place || title === '' || creating) return;
    setCreating(true);
    try {
      onMade(await api.create(title, place.id));
    } finally {
      setCreating(false);
    }
  }

  const row = (p: NewProjectDestination, under: boolean) => (
    <button key={p.id} type="button" role="radio" aria-checked={p === place} className={`px-sel-opt${under ? ' px-sel-opt--in' : ''}${p === place ? ' px-sel-opt--on' : ''}`} onClick={() => setPlaceId(p.id)}>
      {!under && p.vision && <VisionMark hex={visionHex(visionColorOf(p.vision))} />}
      <span className="px-sel-opt-name">{under && p.kind === 'vision' ? tr('Directly in the vision') : p.title}</span>
      {p === place && <Ic name="check" />}
    </button>
  );

  return (
    <div className="px-ppn" data-testid={testId ? `${testId}-new` : undefined}>
      <input
        ref={input}
        className="px-ppn-name"
        data-testid={testId ? `${testId}-new-name` : undefined}
        placeholder={tr('Project name')}
        aria-label={tr('Project name')}
        value={name}
        maxLength={200}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter') return;
          e.preventDefault();
          void make();
        }}
      />
      {api.roadmaps.length > 1 && (
        <PickScroll>
          <div className="px-ppl-rows" role="radiogroup" aria-label={tr('Place in')}>
            {byVision(api.roadmaps).map((places) => {
              const { vision, kind, id } = places[0]!;
              if (!vision || (places.length === 1 && kind === 'vision')) return places.map((p) => row(p, false));
              return (
                <div key={id} role="group" aria-label={vision.title}>
                  <div className="px-ppl-head px-ppl-head--still" aria-hidden="true">
                    <VisionMark hex={visionHex(visionColorOf(vision))} />
                    <span>{vision.title}</span>
                  </div>
                  {places.map((p) => row(p, true))}
                </div>
              );
            })}
          </div>
        </PickScroll>
      )}
      <div className="px-ppn-act">
        <button type="button" className="px-btn px-btn--sm px-btn--ghost" onClick={onBack}>
          Back
        </button>
        <button type="button" className="px-btn px-btn--sm px-btn--primary" data-testid={testId ? `${testId}-new-create` : undefined} disabled={name.trim() === '' || creating} onClick={() => void make()}>
          {tr('Create project')}
        </button>
      </div>
    </div>
  );
}
