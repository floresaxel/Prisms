/** A vision: what it is, what it means, roughly how far off, and the colour everything under it wears. */
import { useMemo, useRef, useState } from 'react';
import { StyleSheet, View, type TextInput } from 'react-native';

import { isPersonalVision, MAX_TITLE_LENGTH, MAX_VISIONS, type Node } from '@prisms/core';
import {
  firstFreeVisionColor,
  HORIZON_MAX,
  HORIZON_MIN,
  HORIZON_PRESETS,
  HORIZON_UNITS,
  readVisionHorizon,
  useNodeTree,
  visionColorOf,
  visionHex,
  type HorizonUnit,
  type VisionColor,
} from '@prisms/ui';
import { lower, tr, useTerms } from '@prisms/ui/model/terms';

import { useCmd } from '../lib/app';
import { attempt, orderAfter } from '../tasks/parts';
import { Btn, Chip, FieldBox, Segmented, Stepper } from '../ui/controls';
import { haptic } from '../ui/haptics';
import { Notice } from '../ui/layout';
import { VisionMark } from '../ui/marks';
import { useNeeds, type Need } from '../ui/needs';
import { openSheet, Sheet, SheetFoot, SheetHead, SheetScroll, useSheet, type SheetHandle } from '../ui/overlay';
import { Swatches } from '../ui/swatches';
import { Input, Txt } from '../ui/text';

interface VisionSpec {
  /** Set to change this one instead of making another. */
  editing?: Node;
  onCreated?: (id: string) => void;
}

export const openNewVision = (spec: VisionSpec = {}): void => {
  openSheet((p) => <VisionSheet {...p} {...spec} />);
};

function VisionSheet({ editing, onCreated, ...p }: SheetHandle & VisionSpec) {
  const terms = useTerms();
  const label = editing ? `Edit ${lower(terms.vision.one)}` : `New ${lower(terms.vision.one)}`;
  return (
    <Sheet {...p} label={label} testID="vision-sheet">
      <Body label={label} editing={editing} onCreated={onCreated} />
    </Sheet>
  );
}

const UNIT_LABEL: Record<HorizonUnit, string> = { months: 'Months', years: 'Years', decades: 'Decades' };

function Body({ label, editing, onCreated }: VisionSpec & { label: string }) {
  const { close } = useSheet();
  const commands = useCmd();
  const tree = useNodeTree();
  const visions = useMemo(() => [...tree.byId.values()].filter((n) => n.node_type === 'vision').sort((a, b) => (a.sort_order < b.sort_order ? -1 : 1)), [tree]);
  const taken = useMemo(() => new Set(visions.filter((v) => v.id !== editing?.id).map((v) => visionColorOf(v))), [visions, editing]);
  const personal = isPersonalVision(editing);
  const was = editing ? readVisionHorizon(editing.attributes) : null;

  const [title, setTitle] = useState(editing?.title ?? '');
  const [about, setAbout] = useState(editing?.description ?? '');
  const [color, setColor] = useState<VisionColor>(() => (editing ? visionColorOf(editing) : firstFreeVisionColor(taken)));
  const [unit, setUnit] = useState<HorizonUnit>(was?.unit ?? 'years');
  const [amount, setAmount] = useState(was?.amount ?? 1);
  const [busy, setBusy] = useState(false);

  // Personal is every account's own and does not count towards the limit
  const full = !editing && visions.filter((v) => !isPersonalVision(v)).length >= MAX_VISIONS;
  const nameBox = useRef<TextInput>(null);
  const aboutBox = useRef<TextInput>(null);
  const name: Need = { ok: title.trim() !== '', say: 'It needs a name.', box: nameBox };
  const meaning: Need = { ok: editing !== undefined || about.trim() !== '', say: tr('Say in a sentence what it means. It is what you will come back to.'), box: aboutBox };
  const { ready, sayAt, check } = useNeeds([name, meaning]);

  const save = async () => {
    if (busy || full || !check()) return;
    setBusy(true);
    let id = '';
    const ok = await attempt(async () => {
      if (!editing) {
        const mine = visions.filter((v) => !isPersonalVision(v));
        id = await commands.createVision(title.trim(), { color, horizon: { unit, amount }, description: about.trim(), sortOrder: orderAfter(mine.at(-1)?.sort_order) });
        return;
      }
      if (title.trim() !== editing.title) await commands.rename(editing.id, title.trim());
      if (about !== editing.description) await commands.setDescription(editing.id, about);
      if (color !== visionColorOf(editing) || was?.unit !== unit || was?.amount !== amount) {
        await commands.setNodeAttributes(editing.id, { ...editing.attributes, ...(personal ? {} : { color }), horizon: { unit, amount } });
      }
    });
    setBusy(false);
    if (!ok) return;
    haptic.done();
    close();
    if (id) onCreated?.(id);
  };

  return (
    <>
      <SheetHead title={label} lead={<VisionMark hex={visionHex(color)} scale={1.25} />} />
      <SheetScroll>
        {full && <Notice text={tr(`You have ${MAX_VISIONS} visions, the most there can be. Finish or delete one first.`)} tone="amber" icon="info" />}
        <FieldBox say={sayAt(name)}>
          <Input ref={nameBox} v="bodyMedium" value={title} onChangeText={setTitle} placeholder="Name, like “Build a company”" autoFocus={!editing} maxLength={MAX_TITLE_LENGTH} editable={!personal} testID="vision-title" />
        </FieldBox>
        <FieldBox style={s.tall} say={sayAt(meaning)}>
          <Input ref={aboutBox} value={about} onChangeText={setAbout} placeholder={tr('What does it mean? What will be true?')} multiline testID="vision-about" />
        </FieldBox>
        <View style={s.group}>
          <Txt v="section">Roughly how far off</Txt>
          <Segmented
            value={unit}
            options={HORIZON_UNITS.map((u) => ({ value: u, label: UNIT_LABEL[u] }))}
            onChange={(u) => {
              setUnit(u);
              if (!HORIZON_PRESETS[u].includes(amount)) setAmount(HORIZON_PRESETS[u][0]!);
            }}
            testID="vision-unit"
          />
          <View style={s.row}>
            <View style={s.chips}>
              {HORIZON_PRESETS[unit].map((n) => (
                <Chip key={n} label={String(n)} on={n === amount} onPress={() => (haptic.tick(), setAmount(n))} testID={`vision-amount-${n}`} />
              ))}
            </View>
            <Stepper label="How many" text={String(amount)} canDown={amount > HORIZON_MIN} canUp={amount < HORIZON_MAX} onStep={(d) => setAmount((n) => Math.min(HORIZON_MAX, Math.max(HORIZON_MIN, n + d)))} />
          </View>
        </View>
        {!personal && (
          <View style={s.group}>
            <Txt v="section">Colour</Txt>
            <Swatches value={color} taken={taken} onPick={(c) => c && setColor(c)} testID="vision-color" />
          </View>
        )}
      </SheetScroll>
      <SheetFoot>
        <Btn title={editing ? 'Save' : label.replace('New', 'Create')} kind="primary" disabled={full} faded={!ready} busy={busy} onPress={() => void save()} testID="vision-save" />
      </SheetFoot>
    </>
  );
}

const s = StyleSheet.create({
  tall: { minHeight: 92, justifyContent: 'flex-start', paddingVertical: 13 },
  group: { gap: 10 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  chips: { flex: 1, flexDirection: 'row', gap: 8 },
});
