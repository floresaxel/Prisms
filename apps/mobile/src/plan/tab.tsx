/** The plan: the visions everything is for, and every project on the way to them. */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { childrenOf, isPersonalVision, sortOrderBetween, type Node, type TreeIndex } from '@prisms/core';
import { formatHorizon, readVisionHorizon, useIsHydrated, useNodeTree, type PrismsCommands } from '@prisms/ui';
import { isVisionAchieved } from '@prisms/ui/model/vision-achieved';
import { buildShape, donePercentLabel } from '@prisms/ui/model/vision-shape';
import { groupProjectsByVision } from '@prisms/ui/model/projects-model';
import { projectCompletion } from '@prisms/ui/model/project-mark';
import { article, lower, plural, tr, useTerms } from '@prisms/ui/model/terms';
import { useProjectsPortfolio } from '@prisms/ui/model/use-projects-portfolio';

import { useCmd } from '../lib/app';
import { boolPref } from '../lib/prefs';
import { go, type TabProps } from '../nav';
import { attempt, useTaskFacts } from '../tasks/parts';
import { AddRow } from '../tasks/row';
import { C, R, SHADOW } from '../theme';
import { Btn, Chip, IconBtn, Press } from '../ui/controls';
import { haptic } from '../ui/haptics';
import { Ic } from '../ui/icon';
import { Empty, SectionHead, Skeleton } from '../ui/layout';
import { Door, VisionMark } from '../ui/marks';
import { PagedScreen, PageList } from '../ui/page';
import { askFirst, openChoice } from '../ui/pickers';
import { ChipStrip } from '../ui/strip';
import { Txt } from '../ui/text';
import { openNewProject, visionsOf } from './new-project';
import { openNewVision } from './new-vision';
import { hexOfVision, ProjectRow, projectSays, shareOf, useWeek, WeekBar, weekText } from './parts';

const PAGES = ['visions', 'projects'] as const;

export function PlanTab({ route, navigation }: TabProps<'Plan'>) {
  const terms = useTerms();
  const [page, setPage] = useState<string>('visions');
  const asked = route.params?.page;
  useEffect(() => {
    if (asked === undefined) return;
    if ((PAGES as readonly string[]).includes(asked)) setPage(asked);
    navigation.setParams({ page: undefined });
  }, [asked, navigation]);
  return (
    <PagedScreen
      title="Plan"
      right={
        <IconBtn
          name="plus"
          label={page === 'visions' ? `New ${lower(terms.vision.one)}` : `New ${lower(terms.project.one)}`}
          color={C.ink}
          onPress={() => (page === 'visions' ? openNewVision({ onCreated: (id) => go('vision', { id }) }) : openNewProject({ onCreated: (id) => go('project', { id }) }))}
          testID="plan-new"
        />
      }
      page={page}
      onPage={setPage}
      pages={[
        { key: 'visions', label: terms.vision.many, render: () => <Visions /> },
        { key: 'projects', label: terms.project.many, render: () => <Projects /> },
      ]}
      testID="plan"
    />
  );
}

const Waiting = () => (
  <PageList>
    <Skeleton key="wait" rows={6} />
  </PageList>
);

// ── visions ──────────────────────────────────────────────────────────────────

function Visions() {
  const terms = useTerms();
  const tree = useNodeTree();
  const { steps } = useTaskFacts();
  const commands = useCmd();
  const hydrated = useIsHydrated();
  const visions = useMemo(() => visionsOf(tree), [tree]);
  const week = useWeek();
  const done = useMemo(() => {
    const out = new Map<string, number>();
    for (const v of visions) {
      const shape = buildShape(tree, v.id, steps);
      out.set(v.id, shape && shape.tasks > 0 ? donePercentLabel(shape) : 0);
    }
    return out;
  }, [tree, visions, steps]);
  if (!hydrated && visions.length === 0) return <Waiting />;
  const own = visions.filter((v) => !isPersonalVision(v));
  return (
    <PageList testID="plan-visions">
      {own.length > 0 && <WeekBar key="week" week={week} visions={visions} />}
      {own.length === 0 && (
        <Empty
          key="none"
          title={tr('Start with a vision')}
          text={tr('Something you want to be true in a few years. Projects lead to it, tasks lead to them, and the hours in your week go where it needs them.')}
          action={<Btn title={`Add ${article(lower(terms.vision.one))}`} kind="primary" icon="plus" onPress={() => openNewVision({ onCreated: (id) => go('vision', { id }) })} testID="plan-first-vision" />}
        />
      )}
      {visions.map((v) => (
        <VisionCard key={v.id} vision={v} tree={tree} percent={done.get(v.id) ?? 0} week={weekText(shareOf(week, v.id))} idle={shareOf(week, v.id).logged + shareOf(week, v.id).planned < 1} onMore={() => openVisionMenu(commands, tree, v)} />
      ))}
      {own.length > 0 && <AddRow key="add" label={`Add ${article(lower(terms.vision.one))}`} onPress={() => openNewVision({ onCreated: (id) => go('vision', { id }) })} testID="plan-add-vision" />}
    </PageList>
  );
}

/** "5 years away, 37% there". */
export function awayText(v: Node, percent: number, tree: TreeIndex): string {
  if (isVisionAchieved(tree, v.id)) return 'Achieved';
  const far = isPersonalVision(v) ? null : formatHorizon(readVisionHorizon(v.attributes));
  return [far ? `${far} away` : null, `${percent}% there`].filter(Boolean).join(', ');
}

function VisionCard({ vision: v, tree, percent, week, idle, onMore }: { vision: Node; tree: TreeIndex; percent: number; week: string; idle: boolean; onMore: () => void }) {
  return (
    <Press style={s.card} dim={0.8} onPress={() => go('vision', { id: v.id })} onLongPress={() => (haptic.bump(), onMore())} accessibilityLabel={v.title} testID={`vision-${v.id}`}>
      <Door hex={hexOfVision(v)} percent={percent} width={66} />
      <View style={s.words}>
        <Txt v="h2" numberOfLines={2}>
          {v.title}
        </Txt>
        <Txt v="small">{awayText(v, percent, tree)}</Txt>
        <Txt v="smallMedium" color={idle ? C.faint : C.ink} numberOfLines={2}>
          {week}
        </Txt>
      </View>
    </Press>
  );
}

/** What a vision owns, for the warning before it goes. */
function countUnder(tree: TreeIndex, id: string): { projects: number; tasks: number } {
  let [projects, tasks] = [0, 0];
  const walk = (at: string) => {
    for (const n of childrenOf(tree, at)) {
      if (n.node_type === 'project') projects++;
      else if (n.node_type === 'task') tasks++;
      walk(n.id);
    }
  };
  walk(id);
  return { projects, tasks };
}

const Upward = () => (
  <View style={s.upward}>
    <Ic name="chevd" size={20} color={C.dim} />
  </View>
);

export function openVisionMenu(commands: PrismsCommands, tree: TreeIndex, v: Node, onGone?: () => void): void {
  // Personal keeps its place at the end
  const all = visionsOf(tree).filter((x) => !isPersonalVision(x));
  const at = all.findIndex((x) => x.id === v.id);
  const move = (dir: -1 | 1) => {
    const swap = all[at + dir];
    if (!swap) return;
    const outer = all[at + dir * 2]?.sort_order ?? null;
    void attempt(() => commands.reorderNode(v.id, dir === -1 ? sortOrderBetween(outer, swap.sort_order) : sortOrderBetween(swap.sort_order, outer)));
  };
  openChoice({
    title: v.title,
    options: [
      { value: 'edit', label: 'Edit', icon: 'pen' as const },
      ...(at > 0 ? [{ value: 'up', label: 'Move up', lead: <Upward /> }] : []),
      ...(at >= 0 && at < all.length - 1 ? [{ value: 'down', label: 'Move down', icon: 'chevd' as const }] : []),
      ...(isPersonalVision(v) ? [] : [{ value: 'delete', label: 'Delete', icon: 'trash' as const, danger: true }]),
    ],
    onPick: (what) => {
      if (what === 'edit') openNewVision({ editing: v });
      else if (what === 'up') move(-1);
      else if (what === 'down') move(1);
      else {
        const { projects, tasks } = countUnder(tree, v.id);
        askFirst({
          title: `Delete “${v.title}”?`,
          text: projects + tasks > 0 ? `Everything under it goes with it: ${plural(projects, 'project')} and ${plural(tasks, 'task')}.` : 'Nothing is under it yet.',
          yes: 'Delete',
          danger: true,
          onYes: () => void attempt(() => commands.softDelete(v.id)).then((ok) => ok && onGone?.()),
        });
      }
    },
  });
}

// ── projects ─────────────────────────────────────────────────────────────────

const finishedOpen = boolPref('prisms.mobile.plan.finished', false);

function Projects() {
  const terms = useTerms();
  const tree = useNodeTree();
  const hydrated = useIsHydrated();
  const { today, steps } = useTaskFacts();
  const portfolio = useProjectsPortfolio(tree);
  const [vision, setVision] = useState<string | null>(null);
  const showDone = finishedOpen.use();

  const withProjects = portfolio.visions.filter((v) => portfolio.projects.some((p) => p.vision?.id === v.id));
  const only = withProjects.some((v) => v.id === vision) ? vision : null;
  const shown = only === null ? portfolio.projects : portfolio.projects.filter((p) => p.vision?.id === only);
  const groups = groupProjectsByVision(shown.filter((p) => p.standing !== 'done'), portfolio.visions);
  const done = shown.filter((p) => p.standing === 'done');
  if (!hydrated && portfolio.projects.length === 0) return <Waiting />;

  const titleOf = (id: string) => portfolio.byId.get(id)?.node.title;
  const rowOf = (p: (typeof shown)[number]) => {
    const says = projectSays(p, titleOf, today);
    return <ProjectRow key={p.id} title={p.node.title} hex={p.visionHex} percent={projectCompletion(tree, steps, p.id)} late={says.late} text={says.text} running={p.isRunning} onPress={() => go('project', { id: p.id })} testID={`project-${p.id}`} />;
  };
  const rows: ReactNode[] = [];
  if (withProjects.length > 1) {
    rows.push(
      <ChipStrip key="visions">
        <Chip label={tr('All')} on={only === null} onPress={() => (haptic.tick(), setVision(null))} testID="projects-vision-all" />
        {withProjects.map((v) => (
          <Chip key={v.id} label={v.title} on={v.id === only} lead={<VisionMark hex={hexOfVision(v)} scale={0.85} />} onPress={() => (haptic.tick(), setVision(v.id === only ? null : v.id))} testID={`projects-vision-${v.id}`} />
        ))}
      </ChipStrip>,
    );
  }
  for (const g of groups) {
    rows.push(
      <SectionHead
        key={`h-${g.key}`}
        style={s.head}
        lead={g.vision ? <VisionMark hex={hexOfVision(g.vision)} scale={0.9} /> : undefined}
        title={g.vision?.title ?? g.label}
        count={g.projects.length}
        onPress={g.vision ? () => go('vision', { id: g.vision!.id }) : undefined}
        testID={`projects-group-${g.key}`}
      />,
    );
    rows.push(...g.projects.map(rowOf));
  }
  if (portfolio.projects.length === 0) {
    rows.push(<Empty key="none" title={tr('No projects yet')} text={tr('A project is a piece of work with an end, on the way to a vision.')} action={<Btn title={tr('Add a project')} icon="plus" kind="primary" onPress={() => openNewProject({ onCreated: (id) => go('project', { id }) })} testID="projects-first" />} />);
  } else {
    rows.push(<AddRow key="add" label={`Add ${article(lower(terms.project.one))}`} onPress={() => openNewProject({ ...(only ? { visionId: only } : null), onCreated: (id) => go('project', { id }) })} testID="projects-add" />);
  }
  if (done.length > 0) {
    rows.push(<SectionHead key="h-done" style={s.head} title="Finished" count={done.length} open={showDone} onPress={() => (haptic.tick(), finishedOpen.set(!showDone))} testID="projects-finished" />);
    if (showDone) rows.push(...done.map(rowOf));
  }
  return <PageList testID="plan-projects">{rows}</PageList>;
}

const s = StyleSheet.create({
  upward: { transform: [{ rotate: '180deg' }] },
  card: { flexDirection: 'row', alignItems: 'center', gap: 15, backgroundColor: C.surface, borderRadius: R.lg, paddingVertical: 15, paddingLeft: 15, paddingRight: 14, marginBottom: 11, ...SHADOW.card },
  words: { flex: 1, gap: 2.5 },
  head: { marginTop: 12 },
});
