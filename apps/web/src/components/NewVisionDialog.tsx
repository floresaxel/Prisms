/**
 * Create-a-vision dialog — a full-screen, centered form over a blurred page.
 *
 * A vision is the root of everything below it, so this asks for more than a
 * name: a DESCRIPTION (what it actually means) and an expected TIMELINE, both
 * required. The timeline is deliberately dateless — a unit (months / years /
 * decades) and an amount, i.e. an order of magnitude rather than a deadline.
 * Each unit offers quick-pick amounts (3/6/9 months, 1/3/5/8 years, 1/2/3/4
 * decades) and the amount field is also free text with a 1–10 dropdown, so a
 * value that is not a preset is one keystroke away.
 *
 * The colour is picked from a 20-swatch palette and must be UNIQUE: swatches
 * other visions already wear are struck through and disabled, and the form opens
 * on the first free one.
 *
 * The same dialog EDITS an existing vision (pass `editing`): it opens on that
 * vision's values, its own colour stays pickable, and the description may be
 * left empty (older visions were created without one). Creating and later
 * correcting a vision ask for the same things in the same shape.
 */
import { useEffect, useMemo, useRef, useState } from 'react';

import { isPersonalVision } from '@prisms/core';
import {
  firstFreeVisionColor,
  Modal,
  readVisionHorizon,
  visionColorOf,
  HORIZON_MAX,
  HORIZON_MIN,
  HORIZON_PRESETS,
  type HorizonUnit,
  type VisionColor,
  type VisionHorizon,
} from '@prisms/ui';

import { ColorField, colorLabel, HorizonField, parseHorizon } from './VisionFields';
import { tr } from '../terms';

export interface NewVisionValues {
  title: string;
  description: string;
  color: VisionColor;
  horizon: VisionHorizon;
}

/** The vision being edited: the node's own fields, as the tree holds them. */
export interface EditableVision {
  id: string;
  title: string;
  description: string;
  attributes?: Record<string, unknown>;
}

export function NewVisionDialog({
  open,
  onClose,
  onCreate,
  /** Visions that already exist — their colours are taken. */
  existing,
  /** Set to edit this vision instead of creating one. */
  editing = null,
  busy = false,
}: {
  open: boolean;
  onClose: () => void;
  /** Called with the form's values, for a new vision or for the one being edited. */
  onCreate: (values: NewVisionValues) => void;
  existing: readonly { id: string; attributes?: Record<string, unknown> }[];
  editing?: EditableVision | null;
  busy?: boolean;
}) {
  const editingId = editing?.id ?? null;
  const personal = isPersonalVision(editing);
  // A vision's own colour is not "taken" from itself.
  const taken = useMemo(
    () => new Set(existing.filter((v) => v.id !== editingId).map((v) => visionColorOf(v))),
    [existing, editingId],
  );

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [color, setColor] = useState<VisionColor>(() => firstFreeVisionColor(taken));
  const [unit, setUnit] = useState<HorizonUnit>('years');
  // kept as TEXT: the field is free-entry with a 1–10 dropdown, so a half-typed
  // or invalid value has to survive in the box long enough to be corrected.
  const [amount, setAmount] = useState('1');
  const [touched, setTouched] = useState(false);

  // Re-arm on each open (and on switching which vision is edited): a fresh form,
  // or the edited vision's values. ONLY then — `taken` and `editing` come from
  // the live node tree, so they take a new identity on every sync tick, and
  // depending on them here wiped a half-filled form under the user's hands. The
  // refs keep the defaults current without making the effect reactive to them.
  const takenRef = useRef(taken);
  takenRef.current = taken;
  const editingRef = useRef(editing);
  editingRef.current = editing;
  useEffect(() => {
    if (!open) return;
    const v = editingRef.current;
    const h = v ? readVisionHorizon(v.attributes) : null;
    setTitle(v?.title ?? '');
    setDescription(v?.description ?? '');
    setColor(v ? visionColorOf(v) : firstFreeVisionColor(takenRef.current));
    setUnit(h?.unit ?? 'years');
    setAmount(String(h?.amount ?? 1));
    setTouched(false);
    edited.current = new Set();
  }, [open, editingId]);

  // While EDITING, a field the user has not changed yet follows the stored
  // vision. The dialog copies its values once, on open, and a just-written edit
  // can briefly read back stale while its synced copy replaces the local one (or
  // another device can change it) — this lets such a field settle on the stored
  // value instead of keeping what it showed at open. A field the user has typed
  // in is theirs, and is never overwritten.
  const edited = useRef(new Set<'title' | 'description' | 'color' | 'horizon'>());
  const liveTitle = editing?.title;
  const liveDescription = editing?.description;
  const liveColor = editing ? visionColorOf(editing) : null;
  const liveHorizon = editing ? readVisionHorizon(editing.attributes) : null;
  const liveHorizonKey = liveHorizon ? `${liveHorizon.unit}:${liveHorizon.amount}` : '';
  useEffect(() => {
    if (!open || editingId === null) return;
    const e = edited.current;
    if (!e.has('title') && liveTitle !== undefined) setTitle(liveTitle);
    if (!e.has('description') && liveDescription !== undefined) setDescription(liveDescription);
    if (!e.has('color') && liveColor) setColor(liveColor);
    if (!e.has('horizon') && liveHorizon) {
      setUnit(liveHorizon.unit);
      setAmount(String(liveHorizon.amount));
    }
    // liveHorizonKey stands in for liveHorizon, a new object on every render
  }, [open, editingId, liveTitle, liveDescription, liveColor, liveHorizonKey]);
  const mark = (field: 'title' | 'description' | 'color' | 'horizon') => edited.current.add(field);

  const horizon: VisionHorizon | null = parseHorizon(unit, amount);
  const amountOk = horizon !== null;
  const titleOk = title.trim() !== '';
  const descriptionOk = editingId !== null || description.trim() !== '';
  const valid = titleOk && descriptionOk && horizon !== null;

  function submit() {
    setTouched(true);
    if (!valid || busy || !horizon) return;
    // A new vision's description is trimmed; an edited one is kept as typed, so
    // saving with no changes leaves the stored text exactly as it was.
    onCreate({ title: title.trim(), description: editingId ? description : description.trim(), color, horizon });
  }

  const missing = !touched
    ? null
    : !titleOk
      ? tr('Give the vision a name.')
      : !descriptionOk
        ? tr('Add a description — what does this vision actually mean?')
        : !amountOk
          ? `The timeline needs a whole number between ${HORIZON_MIN} and ${HORIZON_MAX}.`
          : null;

  return (
    <Modal
      open={open}
      // Creating is a task of its own (full screen); editing corrects a vision
      // that stays on screen, so it opens as a card over a lightly blurred page.
      size={editingId ? 'card' : 'full'}
      title={editingId ? tr('Refine vision') : tr('New vision')}
      subtitle={
        editingId
          ? personal
            ? 'What it means and how long it runs.'
            : 'What it means, how long it runs and the colour everything under it wears.'
          : tr('A vision is the root everything else hangs from. Say what it means and roughly how long it runs — no dates, just the scale.')
      }
      onClose={onClose}
      actions={
        <>
          <button className="px-btn" data-testid="vision-dialog-cancel" onClick={onClose}>Cancel</button>
          <button
            className="px-btn px-btn--primary"
            data-testid={editingId ? 'vision-dialog-save' : 'vision-dialog-create'}
            disabled={busy || !valid}
            onClick={submit}
          >
            {editingId ? 'Save changes' : tr('Create vision')}
          </button>
        </>
      }
    >
      <div className="px-vd-field">
        <label className="px-vd-lbl" htmlFor="vd-title">Name</label>
        <input
          id="vd-title"
          className="px-vd-input"
          data-testid="vision-dialog-title"
          placeholder="e.g. Build a company"
          value={title}
          onChange={(e) => {
            mark('title');
            setTitle(e.target.value);
          }}
        />
      </div>

      <div className="px-vd-field">
        <label className="px-vd-lbl" htmlFor="vd-desc">Description</label>
        <textarea
          id="vd-desc"
          className="px-vd-input"
          data-testid="vision-dialog-description"
          placeholder={tr('What does this vision mean, and how will you know you are living it?')}
          value={description}
          onChange={(e) => {
            mark('description');
            setDescription(e.target.value);
          }}
        />
      </div>

      <div className="px-vd-field">
        <span className="px-vd-lbl">Expected timeline</span>
        <HorizonField
          unit={unit}
          amount={amount}
          testPrefix="vision-dialog"
          onChange={(u, a) => {
            mark('horizon');
            setUnit(u);
            setAmount(a);
          }}
        />
        <p className="px-vd-hint">
          {tr('No dates — a vision runs on the order of')} {HORIZON_PRESETS.months.join('/')} months,{' '}
          {HORIZON_PRESETS.years.join('/')} years or {HORIZON_PRESETS.decades.join('/')} decades. Pick one, or type any
          number from {HORIZON_MIN} to {HORIZON_MAX}.
        </p>
      </div>

      {/* the Personal vision is always gray */}
      {!personal && (
        <div className="px-vd-field">
          <span className="px-vd-lbl">
            Colour · <span className="px-swatch-name" data-testid="vision-dialog-color">{colorLabel(color)}</span>
          </span>
          <ColorField
            value={color}
            taken={taken}
            onChange={(c) => {
              mark('color');
              setColor(c);
            }}
            testPrefix="vision-dialog"
          />
          <p className="px-vd-hint">
            {editingId
              ? 'Everything under this vision re-tints when you save. Struck-through swatches belong to another vision.'
              : tr('Every vision gets its own colour, and all of its roadmaps carry it. Struck-through swatches are taken.')}
          </p>
        </div>
      )}

      {missing && <p className="px-vd-err" data-testid="vision-dialog-error">{missing}</p>}
    </Modal>
  );
}
