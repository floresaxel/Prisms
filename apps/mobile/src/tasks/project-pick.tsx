/**
 * Which project something belongs to: the ones you worked on last at the top,
 * then every project under its vision. Typing narrows it, or makes a new one.
 */
import { useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { useNodeTree, usePromoteTargets, visionColorOf, visionHex, type PromoteTarget } from '@prisms/ui';
import { projectCompletion, projectVisionHex } from '@prisms/ui/model/project-mark';
import { filterPickGroups, isPickName, projectPickGroups, type ProjectPickRow } from '@prisms/ui/model/project-pick-groups';
import { useCaptureTargets } from '@prisms/ui/model/recent-projects';
import { useStepsByTask } from '@prisms/ui/model/task-steps';
import { lower, tr, useTerms } from '@prisms/ui/model/terms';

import { openNewProject } from '../plan/new-project';
import { C, R } from '../theme';
import { Press } from '../ui/controls';
import { haptic } from '../ui/haptics';
import { Ic } from '../ui/icon';
import { Card, SectionHead } from '../ui/layout';
import { ProjectMark, VisionMark } from '../ui/marks';
import { openSheet, Sheet, SheetHead, SheetScroll, useSheet, type SheetHandle } from '../ui/overlay';
import { Input, Txt } from '../ui/text';

interface PickSpec {
  title?: string;
  text?: string;
  /** Left out: nothing is picked yet. `null`: picked, and it is no project. */
  value?: string | null;
  /** `null` is "no project", offered only with `none`. */
  onPick: (id: string | null) => void;
  /** The label of "no project". */
  none?: string;
}

export const openProjectPick = (spec: PickSpec): void => {
  openSheet((p) => <ProjectPickSheet {...p} {...spec} />);
};

const RECENT = 4;

function ProjectPickSheet({ title, text, value, onPick, none, ...p }: SheetHandle & PickSpec) {
  const terms = useTerms();
  return (
    <Sheet {...p} label={title ?? terms.project.one} tall testID="project-pick">
      <PickBody title={title ?? terms.project.one} text={text} value={value} onPick={onPick} none={none} />
    </Sheet>
  );
}

function PickBody({ title, text, value, onPick, none }: { title: string; text?: string; value?: string | null; onPick: (id: string | null) => void; none?: string }) {
  const { close } = useSheet();
  const terms = useTerms();
  const [query, setQuery] = useState('');
  const targets = usePromoteTargets(value ?? null);
  const recent = useCaptureTargets();
  const tree = useNodeTree();
  const all = useMemo(() => projectPickGroups(tree, targets), [tree, targets]);
  const groups = useMemo(() => filterPickGroups(all, query), [all, query]);
  const typed = query.trim();
  const short = targets.length > RECENT + 3 && typed === '';
  const pick = (id: string | null) => {
    haptic.tick();
    onPick(id);
    close();
  };
  const row = (r: ProjectPickRow, i: number, list: readonly ProjectPickRow[]) => (
    <PickRow key={r.target.id} target={r.target} project={r.project} on={r.target.id === value} last={i === list.length - 1} onPress={() => pick(r.target.id)} />
  );
  return (
    <>
      <SheetHead title={title} />
      <View style={s.search}>
        <Ic name="search" size={18} color={C.faint} weight={2} />
        <Input value={query} onChangeText={setQuery} placeholder={tr('Find or name a project')} style={s.grow} returnKeyType="done" autoCorrect={false} testID="project-query" />
      </View>
      <SheetScroll>
        {text && typed === '' && (
          <Txt v="body" color={C.dim}>
            {text}
          </Txt>
        )}
        {none !== undefined && typed === '' && (
          <Card style={s.list}>
            <Press style={s.row} onPress={() => pick(null)} testID="project-none">
              <View style={s.mark}>
                <Ic name="inbox" size={18} color={C.dim} />
              </View>
              <Txt v="body" style={s.grow}>
                {none}
              </Txt>
              {value === null && <Ic name="check" size={20} color={C.accent} weight={2.2} />}
            </Press>
          </Card>
        )}
        {short && (
          <View>
            <SectionHead title="Worked on last" />
            <Card style={s.list}>{recent.slice(0, RECENT).map((t, i, list) => row({ target: t, project: null }, i, list as never))}</Card>
          </View>
        )}
        {groups.map((g) => (
          <View key={g.vision?.id ?? 'none'}>
            <SectionHead title={g.vision?.title ?? tr('No vision')} lead={g.vision ? <VisionMark hex={visionHex(visionColorOf(g.vision))} scale={0.9} /> : undefined} />
            <Card style={s.list}>{g.rows.map(row)}</Card>
          </View>
        ))}
        {typed !== '' && !isPickName(all, typed) && (
          <Card style={s.list}>
            <Press
              style={s.row}
              testID="project-new"
              onPress={() => {
                close();
                openNewProject({ title: typed, onCreated: onPick });
              }}
            >
              <View style={s.mark}>
                <Ic name="plus" size={20} color={C.accent} weight={2.2} />
              </View>
              <Txt v="body" color={C.accent} style={s.grow}>
                New {lower(terms.project.one)} “{typed}”
              </Txt>
            </Press>
          </Card>
        )}
        {targets.length === 0 && typed === '' && (
          <Txt v="body" color={C.dim} center style={s.none}>
            {tr('No projects yet. Type a name to make the first one.')}
          </Txt>
        )}
      </SheetScroll>
    </>
  );
}

function PickRow({ target, project, on, last, onPress }: { target: PromoteTarget; project: string | null; on: boolean; last: boolean; onPress: () => void }) {
  const tree = useNodeTree();
  const steps = useStepsByTask();
  const milestone = target.type === 'milestone';
  return (
    <Press style={[s.row, !last && s.line]} onPress={onPress} testID={`project-pick-${target.id}`} accessibilityState={{ selected: on }} accessibilityLabel={target.title}>
      <View style={s.mark}>
        {milestone ? <Ic name="flag" size={16} color={C.dim} weight={2} /> : <ProjectMark hex={projectVisionHex(tree, target.id) ?? C.faint} percent={projectCompletion(tree, steps, target.id)} size={18} />}
      </View>
      <View style={s.grow}>
        <Txt v="body" numberOfLines={2}>
          {target.title}
        </Txt>
        {project !== null && (
          <Txt v="small" numberOfLines={1}>
            {project}
          </Txt>
        )}
      </View>
      {on && <Ic name="check" size={20} color={C.accent} weight={2.2} />}
    </Press>
  );
}

const s = StyleSheet.create({
  grow: { flex: 1 },
  search: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48, borderRadius: R.pill, backgroundColor: C.fill, paddingHorizontal: 18, marginHorizontal: 20, marginBottom: 10 },
  list: { paddingVertical: 2 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52, paddingVertical: 8 },
  line: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: C.border2 },
  mark: { width: 24, alignItems: 'center' },
  none: { paddingVertical: 24 },
});
