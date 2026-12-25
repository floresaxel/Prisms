/** An outcome of a roadmap: what will be true, how you will know, and the projects working towards it. */
import { useRef, useState } from 'react';
import { StyleSheet, View, type TextInput } from 'react-native';

import type { Node } from '@prisms/core';
import { newId, useNodeTree } from '@prisms/ui';
import { blankOutcome, readOutcomes, withOutcomes, type FlowOutcome } from '@prisms/ui/model/roadmap-flow';
import { tr, useTerms } from '@prisms/ui/model/terms';

import { useCmd } from '../lib/app';
import { go } from '../nav';
import { attempt } from '../tasks/parts';
import { C } from '../theme';
import { Btn, FieldBox, Press } from '../ui/controls';
import { haptic } from '../ui/haptics';
import { Ic } from '../ui/icon';
import { Card } from '../ui/layout';
import { useNeeds, type Need } from '../ui/needs';
import { openSheet, Sheet, SheetFoot, SheetHead, SheetScroll, showToast, useSheet, type SheetHandle } from '../ui/overlay';
import { Input, Txt } from '../ui/text';

interface OutcomeSpec {
  roadmap: Node;
  /** Absent: a new one. */
  outcome?: FlowOutcome;
  projects?: readonly Node[];
}

export const openOutcome = (spec: OutcomeSpec): void => {
  openSheet((p) => <OutcomeSheet {...p} {...spec} />);
};

function OutcomeSheet({ roadmap, outcome, projects = [], ...p }: SheetHandle & OutcomeSpec) {
  return (
    <Sheet {...p} label="Outcome" testID="outcome-sheet">
      <Body roadmap={roadmap} outcome={outcome} projects={projects} />
    </Sheet>
  );
}

function Body({ roadmap, outcome: was, projects }: Required<Pick<OutcomeSpec, 'roadmap' | 'projects'>> & Pick<OutcomeSpec, 'outcome'>) {
  const { close } = useSheet();
  const terms = useTerms();
  const commands = useCmd();
  const tree = useNodeTree();
  const [statement, setStatement] = useState(was?.statement ?? '');
  const [measure, setMeasure] = useState(was?.measure ?? '');
  const [name, setName] = useState(was?.name ?? '');
  const driver = was?.visionId ? tree.byId.get(was.visionId) : undefined;

  /** The roadmap as it is now, not as it was when the sheet opened. */
  const write = (change: (list: FlowOutcome[]) => FlowOutcome[]) => {
    const live = tree.byId.get(roadmap.id) ?? roadmap;
    return attempt(() => commands.setNodeAttributes(roadmap.id, withOutcomes(live.attributes, change(readOutcomes(live.attributes)))));
  };
  const next: FlowOutcome = { ...(was ?? { id: newId() }), name: name.trim(), statement: statement.trim(), measure: measure.trim() };
  const truthBox = useRef<TextInput>(null);
  const truth: Need = { ok: !blankOutcome(next), say: 'Say what will be true.', box: truthBox };
  const { ready, sayAt, check } = useNeeds([truth]);
  const save = async () => {
    if (!check()) return;
    const ok = await write((list) => (list.some((o) => o.id === next.id) ? list.map((o) => (o.id === next.id ? { ...o, name: next.name, statement: next.statement, measure: next.measure } : o)) : [...list, next]));
    if (!ok) return;
    haptic.done();
    close();
  };
  const remove = async () => {
    if (!was) return;
    if (!(await write((list) => list.filter((o) => o.id !== was.id)))) return;
    close();
    showToast({ text: 'Outcome removed', icon: 'trash', action: { label: 'Undo', onPress: () => void write((list) => [...list.filter((o) => o.id !== was.id), was]) } });
  };
  return (
    <>
      <SheetHead title={was ? 'Outcome' : 'New outcome'} />
      <SheetScroll>
        <View style={s.group}>
          <Txt v="section">What will be true</Txt>
          <FieldBox style={s.tall} say={sayAt(truth)}>
            <Input ref={truthBox} value={statement} onChangeText={setStatement} placeholder="I have run a full marathon" multiline autoFocus={!was} maxLength={2000} testID="outcome-statement" />
          </FieldBox>
        </View>
        <View style={s.group}>
          <Txt v="section">How you will know</Txt>
          <FieldBox>
            <Input value={measure} onChangeText={setMeasure} placeholder="Finished, no injuries" maxLength={500} testID="outcome-measure" />
          </FieldBox>
        </View>
        <View style={s.group}>
          <Txt v="section">Short name</Txt>
          <FieldBox>
            <Input value={name} onChangeText={setName} placeholder="Marathon" maxLength={80} testID="outcome-name" />
          </FieldBox>
        </View>
        {driver && <Txt v="small">{tr(`It comes true once the vision “${driver.title}” is achieved.`)}</Txt>}
        {was && (
          <View style={s.group}>
            <Txt v="section">{tr('Projects working towards it')}</Txt>
            {projects.length === 0 ? (
              <Txt v="small">{tr('None yet. Open a project and choose this outcome under “Leads to”.')}</Txt>
            ) : (
              <Card style={s.list}>
                {projects.map((p) => (
                  <Press key={p.id} style={s.project} onPress={() => (close(), go('project', { id: p.id }))} testID={`outcome-project-${p.id}`}>
                    <Txt v="body" style={s.grow} numberOfLines={1}>
                      {p.title}
                    </Txt>
                    <Ic name="chevr" size={16} color={C.faint} weight={2.2} />
                  </Press>
                ))}
              </Card>
            )}
          </View>
        )}
      </SheetScroll>
      <SheetFoot>
        <View style={s.buttons}>
          {was && <Btn title="Remove" kind="danger" onPress={() => void remove()} testID="outcome-remove" />}
          <Btn title={was ? 'Save' : `Add to the ${terms.roadmap.one.toLowerCase()}`} kind="primary" wide faded={!ready} onPress={() => void save()} testID="outcome-save" />
        </View>
      </SheetFoot>
    </>
  );
}

const s = StyleSheet.create({
  grow: { flex: 1 },
  group: { gap: 8 },
  tall: { minHeight: 80, justifyContent: 'flex-start', paddingVertical: 13 },
  list: { paddingVertical: 2 },
  project: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48 },
  buttons: { flexDirection: 'row', gap: 10 },
});
