/** Which task has to come first, or comes next. The ones in the same project are at the top. */
import { useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { findEdgeBetween, wouldCreateCycle, type Node } from '@prisms/core';
import { tr } from '@prisms/ui/model/terms';

import { useCmd } from '../lib/app';
import { C, R } from '../theme';
import { Press } from '../ui/controls';
import { haptic } from '../ui/haptics';
import { Ic } from '../ui/icon';
import { Card, SectionHead } from '../ui/layout';
import { Pent } from '../ui/marks';
import { openSheet, Sheet, SheetHead, SheetScroll, useSheet, type SheetHandle } from '../ui/overlay';
import { Input, Txt } from '../ui/text';
import { attempt, projectOf, taskHex, useTaskFacts } from './parts';

type Side = 'before' | 'after';

export const openDependencyPick = (task: Node, side: Side): void => {
  openSheet((p) => <PickSheet {...p} task={task} side={side} />);
};

function PickSheet({ task, side, ...p }: SheetHandle & { task: Node; side: Side }) {
  return (
    <Sheet {...p} label={side === 'before' ? 'What comes first?' : 'What comes next?'} tall testID="dependency-pick">
      <Body task={task} side={side} />
    </Sheet>
  );
}

/** Enough to scroll through; typing finds the rest. */
const SHOWN = 60;

function Body({ task, side }: { task: Node; side: Side }) {
  const { close } = useSheet();
  const commands = useCmd();
  const { tree, facts } = useTaskFacts();
  const [query, setQuery] = useState('');
  const home = projectOf(tree, task.id)?.id ?? null;

  /** Open, not linked with this one yet, and not a circle. */
  const able = useMemo(
    () =>
      [...tree.byId.values()].filter((t) => {
        if (t.node_type !== 'task' || t.id === task.id || t.completed_at !== null) return false;
        const [first, then] = side === 'before' ? [t.id, task.id] : [task.id, t.id];
        return findEdgeBetween(facts.edgeIndex, first, then) === undefined && findEdgeBetween(facts.edgeIndex, then, first) === undefined && !wouldCreateCycle(facts.edgeIndex, first, then);
      }),
    [tree, facts.edgeIndex, task.id, side],
  );
  const q = query.trim().toLowerCase();
  const found = able.filter((t) => q === '' || t.title.toLowerCase().includes(q) || (projectOf(tree, t.id)?.title.toLowerCase().includes(q) ?? false));
  const near = found.filter((t) => home !== null && projectOf(tree, t.id)?.id === home);
  const far = found.filter((t) => !near.includes(t)).slice(0, SHOWN);

  const pick = (other: Node) => {
    haptic.tick();
    close();
    const [predecessorId, successorId] = side === 'before' ? [other.id, task.id] : [task.id, other.id];
    void attempt(() => commands.createEdge({ predecessorId, successorId }));
  };
  const list = (rows: readonly Node[], place: boolean) => (
    <Card style={s.list}>
      {rows.map((t, i) => (
        <Press key={t.id} style={[s.row, i < rows.length - 1 && s.line]} onPress={() => pick(t)} testID={`dependency-${t.id}`} accessibilityLabel={t.title}>
          <Pent state={0} hex={taskHex(tree, t)} size={20} />
          <View style={s.grow}>
            <Txt v="body" numberOfLines={2}>
              {t.title}
            </Txt>
            {place && (
              <Txt v="small" numberOfLines={1}>
                {projectOf(tree, t.id)?.title ?? tr('Habit task')}
              </Txt>
            )}
          </View>
        </Press>
      ))}
    </Card>
  );

  return (
    <>
      <SheetHead title={side === 'before' ? 'What comes first?' : 'What comes next?'} />
      <View style={s.search}>
        <Ic name="search" size={18} color={C.faint} weight={2} />
        <Input value={query} onChangeText={setQuery} placeholder={tr('Find a task')} style={s.grow} autoCorrect={false} testID="dependency-query" />
      </View>
      <SheetScroll>
        {near.length > 0 && (
          <View>
            <SectionHead title={projectOf(tree, task.id)!.title} />
            {list(near, false)}
          </View>
        )}
        {far.length > 0 && (
          <View>
            <SectionHead title={near.length > 0 ? 'Everything else' : tr('Tasks')} />
            {list(far, true)}
          </View>
        )}
        {found.length === 0 && (
          <Txt v="body" color={C.dim} center style={s.none}>
            {q === '' ? tr('There is no other open task to link.') : tr('No open task by that name.')}
          </Txt>
        )}
      </SheetScroll>
    </>
  );
}

const s = StyleSheet.create({
  grow: { flex: 1 },
  search: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48, borderRadius: R.pill, backgroundColor: C.fill, paddingHorizontal: 18, marginHorizontal: 20, marginBottom: 10 },
  list: { paddingVertical: 2 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 13, minHeight: 54, paddingVertical: 8 },
  line: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: C.border2 },
  none: { paddingVertical: 28 },
});
