/**
 * Where something is: a field that opens a search of towns and postcodes, with the places
 * used lately offered first. What is picked comes with its spot on the map, so it has a
 * weather of its own. Words typed on a task long ago ("at Sam's") have none yet: they are
 * shown, and searched for first.
 *
 * Testids: <testId>, <testId>-pop, <testId>-find, <testId>-opt-<n>, <testId>-none.
 */
import { useEffect, useRef, useState } from 'react';

import type { Place } from '@prisms/core';
import { Ic } from '@prisms/ui';

import type { Where } from '../myday-door';
import { AnchorPop } from './AnchorPop';
import { searchPlaces, type FoundPlace } from './useWeather';

const WAIT_MS = 300;
const LEAST = 2;
type Found = { q: string; places: FoundPlace[]; error: string | null };

export function PlacePicker({ value, none = 'No place', recent, testId, bare = false, onPick }: {
  value: Where | null;
  /** What the field says with no place picked. */
  none?: string;
  recent: readonly Place[];
  testId: string;
  /** A heading that is pressed, rather than a field. */
  bare?: boolean;
  onPick: (place: Place | null) => void;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [found, setFound] = useState<Found | null>(null);
  const q = text.trim();

  useEffect(() => {
    if (!open || q.length < LEAST) return undefined;
    const stop = new AbortController();
    const wait = window.setTimeout(() => {
      searchPlaces(q, stop.signal).then(
        (places) => setFound({ q, places, error: null }),
        (e: unknown) => {
          if (!stop.signal.aborted) setFound({ q, places: [], error: e instanceof TypeError ? 'Places are looked up online, and you are offline.' : e instanceof Error ? e.message : String(e) });
        },
      );
    }, WAIT_MS);
    return () => {
      window.clearTimeout(wait);
      stop.abort();
    };
  }, [open, q]);

  const toggle = () => {
    setText(value && !value.spot ? value.label : '');
    setFound(null);
    setOpen(!open);
  };
  const close = () => setOpen(false);
  const pick = (place: Place | null) => {
    close();
    onPick(place && { lat: place.lat, lon: place.lon, label: place.label });
  };
  const searching = q.length >= LEAST;
  const options: (Place & { where?: string })[] = searching ? (found?.q === q ? found.places : []) : [...recent];
  const note = !searching ? (options.length === 0 ? 'A town or a postcode' : null) : found?.q !== q ? 'Looking…' : (found.error ?? (options.length === 0 ? 'No place by that name' : null));

  return (
    <>
      <button ref={anchor} type="button" className={bare ? 'px-dy-place px-dy-place--bare' : 'px-dy-place'} data-testid={testId} data-empty={value === null || undefined} aria-haspopup="dialog" aria-expanded={open} title={value && !value.spot ? 'Pick it on the map to see its weather' : undefined} onClick={toggle}>
        {!bare && <Ic name="place" />}
        <span>{value?.label ?? none}</span>
        <Ic name="chevd" />
      </button>
      {open && (
        <AnchorPop anchor={anchor} onClose={close} width={276} label="Place" className="px-dy-pop px-dy-menu" testId={`${testId}-pop`}>
          <input
            data-first
            className="px-dy-find"
            data-testid={`${testId}-find`}
            autoComplete="off"
            aria-label="Find a place"
            placeholder="Find a town or postcode"
            maxLength={100}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              e.preventDefault();
              if (options[0]) pick(options[0]);
            }}
          />
          {options.map((p, i) => (
            <button key={`${p.lat},${p.lon},${p.label}`} type="button" className="px-dy-mi" data-testid={`${testId}-opt-${i}`} onClick={() => pick(p)}>
              <span>{p.label}</span>
              {p.where && <small>{p.where}</small>}
            </button>
          ))}
          {note && <p className="px-dy-mnote">{note}</p>}
          {value && (
            <button type="button" className="px-dy-mi" data-testid={`${testId}-none`} onClick={() => pick(null)}>
              <span>{none === 'No place' ? none : 'Remove it'}</span>
            </button>
          )}
        </AnchorPop>
      )}
    </>
  );
}
