/**
 * A new project: its name, and the vision it is for. On the web you pick a
 * roadmap; here the vision's current one takes it, and the choice only shows
 * when there is one to make.
 */
import { useMemo, useRef, useState } from 'react';
import { StyleSheet, View, type TextInput } from 'react-native';

import { currentRoadmapOf, findImplicitDefaultRoadmap, implicitRoadmapTitleFor, isArchivedRoadmap, isPersonalVision, MAX_TITLE_LENGTH, roadmapDisplayTitle, withImplicitDefault, type Node, type TreeIndex } from '@prisms/core';
import { useNodeTree, visionColorOf, visionHex, type PrismsCommands } from '@prisms/ui';
import { hm } from '@prisms/ui/model/habit-board';
import { withProjectDetails } from '@prisms/ui/model/projects-model';
import { lower, tr, useTerms } from '@prisms/ui/model/terms';

import { useCmd } from '../lib/app';
import { attempt, dayWord, lastOrder, useTaskFacts } from '../tasks/parts';
import { Btn, Chip, FieldBox } from '../ui/controls';
import { haptic } from '../ui/haptics';
import { Unfold } from '../ui/layout';
import { VisionMark } from '../ui/marks';
import { useNeeds, type Need } from '../ui/needs';
import { openSheet, Sheet, SheetFoot, SheetHead, SheetScroll, useSheet, type SheetHandle } from '../ui/overlay';
import { DateSheet, DurationSheet, openChoice, PROJECT_LENGTHS } from '../ui/pickers';
import { Input, Txt } from '../ui/text';
import { openNewVision } from './new-vision';

interface NewProjectSpec {
  title?: string;
  visionId?: string;
  onCreated?: (id: string) => void;
}

export const openNewProject = (spec: NewProjectSpec = {}): void => {
  openSheet((p) => <NewProjectSheet {...p} {...spec} />);
};

const byOrder = (a: Node, b: Node) => (a.sort_order < b.sort_order ? -1 : a.sort_order > b.sort_order ? 1 : a.id < b.id ? -1 : 1);

export const visionsOf = (tree: TreeIndex): Node[] => [...tree.byId.values()].filter((n) => n.node_type === 'vision').sort(byOrder);
export const roadmapsOf = (tree: TreeIndex, visionId: string): Node[] => (tree.childrenByParent.get(visionId) ?? []).filter((n) => n.node_type === 'roadmap' && !isArchivedRoadmap(n));

/** Where a project under this vision goes: its current roadmap, or the quiet default one, made when needed. */
export async function roadmapFor(tree: TreeIndex, commands: Pick<PrismsCommands, 'createRoadmap'>, visionId: string): Promise<string> {
  const roadmap = currentRoadmapOf(tree, visionId) ?? findImplicitDefaultRoadmap(tree, visionId);
  if (roadmap) return roadmap.id;
  return commands.createRoadmap({ visionId, title: implicitRoadmapTitleFor(tree.byId.get(visionId)), sortOrder: lastOrder(tree, visionId), attributes: withImplicitDefault() });
}

function NewProjectSheet({ title, visionId, onCreated, ...p }: SheetHandle & NewProjectSpec) {
  const terms = useTerms();
  return (
    <Sheet {...p} label={`New ${lower(terms.project.one)}`} testID="new-project">
      <Body title={title} visionId={visionId} onCreated={onCreated} />
    </Sheet>
  );
}

function Body({ title: given = '', visionId: at, onCreated }: NewProjectSpec) {
  const { close } = useSheet();
  const terms = useTerms();
  const commands = useCmd();
  const tree = useNodeTree();
  const { today } = useTaskFacts();
  const visions = useMemo(() => visionsOf(tree), [tree]);
  const [title, setTitle] = useState(given);
  const [visionId, setVisionId] = useState<string | null>(at ?? visions.find((v) => !isPersonalVision(v))?.id ?? visions[0]?.id ?? null);
  const [roadmapId, setRoadmapId] = useState<string | null>(null);
  const [due, setDue] = useState<string | null>(null);
  const [minutes, setMinutes] = useState<number | null>(null);
  const [doneWhen, setDoneWhen] = useState('');
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);

  const roadmaps = visionId === null ? [] : roadmapsOf(tree, visionId);
  const roadmap = roadmaps.find((r) => r.id === roadmapId) ?? (visionId === null ? null : currentRoadmapOf(tree, visionId));
  const nameBox = useRef<TextInput>(null);
  const name: Need = { ok: title.trim() !== '', say: 'It needs a name.', box: nameBox };
  const { ready, sayAt, check } = useNeeds([name]);

  const create = async () => {
    if (busy || visionId === null || !check()) return;
    setBusy(true);
    let id = '';
    const ok = await attempt(async () => {
      const parent = roadmap?.id ?? (await roadmapFor(tree, commands, visionId));
      id = await commands.createProject({
        roadmapId: parent,
        title: title.trim(),
        sortOrder: lastOrder(tree, parent),
        dueDate: due,
        estimateMinutes: minutes,
        attributes: withProjectDetails({}, { outcomeId: null, doneWhen: doneWhen.trim(), size: null, tags: [] }),
      });
    });
    setBusy(false);
    if (!ok) return;
    haptic.done();
    close();
    onCreated?.(id);
  };

  return (
    <>
      <SheetHead title={`New ${lower(terms.project.one)}`} />
      <SheetScroll>
        <FieldBox say={sayAt(name)}>
          <Input ref={nameBox} v="bodyMedium" value={title} onChangeText={setTitle} placeholder="Name" autoFocus={given === ''} maxLength={MAX_TITLE_LENGTH} returnKeyType="done" onSubmitEditing={() => void create()} testID="new-project-title" />
        </FieldBox>
        <View style={s.group}>
          <Txt v="section">{tr('Which vision is it for?')}</Txt>
          <View style={s.chips}>
            {visions.map((v) => (
              <Chip
                key={v.id}
                label={v.title}
                on={v.id === visionId}
                lead={<VisionMark hex={visionHex(visionColorOf(v))} scale={0.85} />}
                onPress={() => {
                  haptic.tick();
                  setVisionId(v.id);
                  setRoadmapId(null);
                }}
                testID={`new-project-vision-${v.id}`}
              />
            ))}
            <Chip label={`New ${lower(terms.vision.one)}`} icon="plus" onPress={() => openNewVision({ onCreated: setVisionId })} />
          </View>
        </View>
        {roadmaps.length > 1 && roadmap && (
          <View style={s.group}>
            <Txt v="section">{terms.roadmap.one}</Txt>
            <View style={s.chips}>
              <Chip
                label={roadmapDisplayTitle(roadmap)}
                icon="route"
                more
                onPress={() =>
                  openChoice({ title: terms.roadmap.one, value: roadmap.id, options: roadmaps.map((r) => ({ value: r.id, label: roadmapDisplayTitle(r) })), onPick: setRoadmapId })
                }
              />
            </View>
          </View>
        )}
        <View style={s.chips}>
          <Chip
            label={due ? `By ${dayWord(due, today)}` : 'Target date'}
            icon="cal"
            on={due !== null}
            onPress={() => openSheet((q) => <DateSheet {...q} title="Target date" value={due} today={today} min={today} none="No date" onPick={setDue} />)}
            testID="new-project-due"
          />
          <Chip
            label={minutes ? hm(minutes) : 'Hours it needs'}
            icon="clock"
            on={minutes !== null}
            onPress={() => openSheet((q) => <DurationSheet {...q} title="Hours it needs" minutes={minutes} max={200 * 60} choices={PROJECT_LENGTHS} none="Not sure yet" onPick={setMinutes} />)}
            testID="new-project-budget"
          />
          <Chip label="What done looks like" icon="flag" on={more} onPress={() => setMore((m) => !m)} testID="new-project-more" />
        </View>
        <Unfold open={more}>
          <FieldBox style={s.tall}>
            <Input value={doneWhen} onChangeText={setDoneWhen} placeholder="It is done when…" multiline maxLength={500} testID="new-project-donewhen" />
          </FieldBox>
        </Unfold>
      </SheetScroll>
      <SheetFoot>
        <Btn title={`Create ${lower(terms.project.one)}`} kind="primary" disabled={visionId === null} faded={!ready} busy={busy} onPress={() => void create()} testID="new-project-create" />
      </SheetFoot>
    </>
  );
}

const s = StyleSheet.create({
  group: { gap: 8 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  tall: { minHeight: 88, justifyContent: 'flex-start', paddingVertical: 13 },
});
