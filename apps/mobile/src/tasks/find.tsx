/** Find anything by its name: tasks first, then the projects, visions and habits they belong to. */
import { useDeferredValue, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { roadmapDisplayTitle, taskRef, type Node, type TreeIndex } from '@prisms/core';
import { useHabits, useTaskStepsByTask, visionColorOf, visionHex } from '@prisms/ui';
import { projectCompletion, projectVisionHex } from '@prisms/ui/model/project-mark';
import { tr, useTerms } from '@prisms/ui/model/terms';

import { useMinute } from '../lib/clock';
import { go } from '../nav';
import { C, R } from '../theme';
import { IconBtn, Press } from '../ui/controls';
import { Ic } from '../ui/icon';
import { Empty, SectionHead } from '../ui/layout';
import { ProjectMark, VisionMark } from '../ui/marks';
import { closeSheets, openSheet, Sheet, SheetScroll, useSheet, type SheetHandle } from '../ui/overlay';
import { Input, Txt } from '../ui/text';
import { useTaskRow } from './actions';
import { homeOf, useTaskFacts } from './parts';
import { rank } from './search';

export const openFind = (): void => {
  openSheet((p) => <FindSheet {...p} />);
};

function FindSheet(p: SheetHandle) {
  return (
    <Sheet {...p} label="Find" tall testID="find">
      <FindBody />
    </Sheet>
  );
}

const MOST = 30;

const best = (nodes: readonly Node[], query: string, words: (n: Node) => string, most: number): Node[] =>
  nodes
    .map((n) => ({ n, r: rank(query, n.title, words(n)) }))
    .filter((x) => x.r > 0)
    // what is still open comes before what is done
    .sort((a, b) => Number(a.n.completed_at !== null) - Number(b.n.completed_at !== null) || b.r - a.r || (a.n.created_at < b.n.created_at ? 1 : -1))
    .slice(0, most)
    .map((x) => x.n);

const ofType = (tree: TreeIndex, ...types: Node['node_type'][]) => [...tree.byId.values()].filter((n) => types.includes(n.node_type));

function FindBody() {
  const { close } = useSheet();
  const terms = useTerms();
  const row = useTaskRow();
  const { tree, steps } = useTaskFacts();
  const titled = useTaskStepsByTask();
  const habits = useHabits(useMinute());
  const [text, setText] = useState('');
  const query = useDeferredValue(text.trim());
  const found = useMemo(() => {
    if (query === '') return null;
    return {
      tasks: best(ofType(tree, 'task', 'activity'), query, (n) => `${homeOf(tree, n)} ${taskRef(n) ?? ''} ${(titled.get(n.id) ?? []).map((s) => s.title).join(' ')} ${n.description}`, MOST),
      plan: [...best(ofType(tree, 'vision'), query, (n) => n.description, 4), ...best(ofType(tree, 'project'), query, (n) => n.description, 10)],
    };
  }, [tree, titled, query]);
  const someHabits = query === '' ? [] : habits.filter((h) => rank(query, h.habit.title, '') > 0).slice(0, 6);
  const none = found !== null && found.tasks.length + found.plan.length + someHabits.length === 0;

  const leave = (then: () => void) => {
    closeSheets();
    then();
  };
  return (
    <>
      <View style={s.bar}>
        <View style={s.box}>
          <Ic name="search" size={19} color={C.dim} weight={2} />
          <Input v="bodyMedium" value={text} onChangeText={setText} placeholder={tr('Find a task, project or habit')} autoFocus autoCorrect={false} returnKeyType="search" style={s.grow} testID="find-text" />
          {text !== '' && <IconBtn name="x" label="Clear" size={17} onPress={() => setText('')} style={s.clear} />}
        </View>
        <Press onPress={close} hitSlop={12} accessibilityLabel="Close" testID="sheet-close">
          <Txt v="bodyMedium" color={C.accent}>
            Close
          </Txt>
        </Press>
      </View>
      <SheetScroll style={s.list}>
        {found === null && <Empty text={tr('Type part of a name, a step, a note, or a number like #144.')} />}
        {none && <Empty title="Nothing by that name" text={tr('Deleted and archived tasks are under Tasks, Closed.')} />}
        {found !== null && found.tasks.length > 0 && (
          <View>
            <SectionHead title={terms.task.many} count={found.tasks.length === MOST ? `${MOST}+` : found.tasks.length} />
            {found.tasks.map((t) => row(t))}
          </View>
        )}
        {found !== null && found.plan.length > 0 && (
          <View>
            <SectionHead title={tr('Plan')} count={found.plan.length} />
            {found.plan.map((n) => (
              <Press key={n.id} style={s.row} onPress={() => leave(() => go(n.node_type === 'vision' ? 'vision' : 'project', { id: n.id }))} accessibilityLabel={n.title} testID={`find-${n.id}`}>
                <View style={s.mark}>
                  {n.node_type === 'vision' ? <VisionMark hex={visionHex(visionColorOf(n))} scale={1.15} /> : <ProjectMark hex={projectVisionHex(tree, n.id) ?? C.faint} percent={projectCompletion(tree, steps, n.id)} size={19} />}
                </View>
                <View style={s.grow}>
                  <Txt v="bodyMedium" numberOfLines={2}>
                    {n.title}
                  </Txt>
                  <Txt v="small" numberOfLines={1}>
                    {n.node_type === 'vision' ? terms.vision.one : whereOf(tree, n)}
                  </Txt>
                </View>
              </Press>
            ))}
          </View>
        )}
        {someHabits.length > 0 && (
          <View>
            <SectionHead title={tr('Habits')} count={someHabits.length} />
            {someHabits.map(({ habit }) => (
              <Press key={habit.id} style={s.row} onPress={() => leave(() => go('habit', { id: habit.id }))} accessibilityLabel={habit.title} testID={`find-${habit.id}`}>
                <View style={s.mark}>
                  <Ic name="repeat" size={19} color={C.dim} weight={2} />
                </View>
                <Txt v="bodyMedium" style={s.grow} numberOfLines={2}>
                  {habit.title}
                </Txt>
              </Press>
            ))}
          </View>
        )}
      </SheetScroll>
    </>
  );
}

/** The vision and roadmap a project is under. */
function whereOf(tree: TreeIndex, project: Node): string {
  const roadmap = project.parent_id ? tree.byId.get(project.parent_id) : undefined;
  const vision = roadmap?.parent_id ? tree.byId.get(roadmap.parent_id) : undefined;
  return [vision?.title, roadmap && roadmapDisplayTitle(roadmap)].filter(Boolean).join(' › ');
}

const s = StyleSheet.create({
  grow: { flex: 1 },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 20, paddingTop: 2, paddingBottom: 10 },
  box: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 50, borderRadius: R.pill, backgroundColor: C.fill, paddingLeft: 18, paddingRight: 6 },
  clear: { width: 38, height: 38 },
  list: { gap: 10 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 58, paddingVertical: 8 },
  mark: { width: 26, alignItems: 'center' },
});
