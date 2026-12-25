/**
 * One vision: how far it stands open, what this week gave it, the path of
 * projects that leads there, and the habits that keep it going.
 */
import { useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { currentRoadmapOf, defaultRoadmapTerm, isArchivedRoadmap, isImplicitDefaultRoadmap, isPersonalVision, roadmapDisplayTitle, withRoadmapExpiry, type Node } from '@prisms/core';
import { useDependencyEdges, useFullNodeTree, useIsHydrated, useMyDayAvailable, useNodeTree } from '@prisms/ui';
import { buildRoadmapModel } from '@prisms/ui/model/roadmap-model';
import { termLeft } from '@prisms/ui/model/roadmap-term';
import { article, lower, tr, useTerms } from '@prisms/ui/model/terms';
import { useHabitBoard } from '@prisms/ui/model/use-habit-board';
import { isVisionAchieved, visionDrivers } from '@prisms/ui/model/vision-achieved';
import { buildShape, donePercentLabel } from '@prisms/ui/model/vision-shape';

import { HabitChipTile } from '../habits/tile';
import { openNewHabit } from '../habits/new-habit';
import { useHabitActs } from '../habits/use-habits';
import { useCmd } from '../lib/app';
import { go, goBack, type PageProps } from '../nav';
import { attempt, homeOf, lastOrder, useTaskFacts } from '../tasks/parts';
import { AddRow } from '../tasks/row';
import { openSchedule } from '../today/schedule';
import { C, GUTTER } from '../theme';
import { Btn, IconBtn } from '../ui/controls';
import { Empty, Notice, SectionHead, Skeleton } from '../ui/layout';
import { Door } from '../ui/marks';
import { PushedPage } from '../ui/page';
import { showToast } from '../ui/overlay';
import { askFirst, openChoice, type Choice } from '../ui/pickers';
import { askText } from '../ui/prompt';
import { ChipStrip } from '../ui/strip';
import { Txt } from '../ui/text';
import { openNewProject, roadmapsOf } from './new-project';
import { openOutcome } from './outcome';
import { visionOfNode } from './hours';
import { hexOfVision, shareOf, useWeek, weekText } from './parts';
import { OutcomeRow, outcomeStates, Path } from './path';
import { awayText, openVisionMenu } from './tab';

export function VisionScreen({ route }: PageProps<'vision'>) {
  const terms = useTerms();
  const tree = useNodeTree();
  const hydrated = useIsHydrated();
  const commands = useCmd();
  const vision = tree.byId.get(route.params.id);
  if (!vision || vision.node_type !== 'vision') {
    return (
      <PushedPage onBack={goBack} testID="vision-page">
        {hydrated ? <Empty text={`This ${lower(terms.vision.one)} is gone.`} action={<Btn title="Back" onPress={goBack} />} /> : <Skeleton rows={6} />}
      </PushedPage>
    );
  }
  return (
    <PushedPage onBack={goBack} right={<IconBtn name="dots" label="More" color={C.ink} onPress={() => openVisionMenu(commands, tree, vision, goBack)} testID="vision-more" />} testID="vision-page">
      <Body vision={vision} />
    </PushedPage>
  );
}

function Body({ vision: v }: { vision: Node }) {
  const { tree, steps, today } = useTaskFacts();
  const hex = hexOfVision(v);
  const percent = useMemo(() => {
    const shape = buildShape(tree, v.id, steps);
    return shape && shape.tasks > 0 ? donePercentLabel(shape) : 0;
  }, [tree, v.id, steps]);
  const [about, setAbout] = useState(false);
  return (
    <>
      <View style={s.hero}>
        <View style={s.horizon} />
        <Door hex={hex} percent={percent} width={188} beam />
        <View style={s.name}>
          <Txt v="title" center accessibilityRole="header" testID="vision-title">
            {v.title}
          </Txt>
          <Txt v="body" color={C.dim} center>
            {awayText(v, percent, tree)}
          </Txt>
        </View>
      </View>
      {isVisionAchieved(tree, v.id) && <Notice text="Every outcome on its way is true. You did it." icon="check" />}
      {v.description.trim() !== '' && (
        <Txt v="body" color={C.dim} numberOfLines={about ? undefined : 3} onPress={() => setAbout((x) => !x)} testID="vision-text">
          {v.description.trim()}
        </Txt>
      )}
      <ThisWeek vision={v} />
      <Roadmap key={v.id} vision={v} hex={hex} today={today} />
      <Habits vision={v} label={tr('Habits')} add="Add a habit" />
    </>
  );
}

/** What it got this week, and one tap to give it an hour. */
function ThisWeek({ vision }: { vision: Node }) {
  const { now, tree } = useTaskFacts();
  const week = useWeek();
  const available = useMyDayAvailable(now);
  const ready = useMemo(() => available.filter((a) => a.task.parent_id !== null && visionOfNode(tree, a.task.id)?.id === vision.id).map((a) => a.task), [available, tree, vision.id]);
  const share = shareOf(week, vision.id);
  return (
    <View style={s.week} testID="vision-week">
      <View style={s.grow}>
        <Txt v="section">This week</Txt>
        <Txt v="body" color={share.logged + share.planned < 1 ? C.dim : C.ink}>
          {weekText(share)
            .replace(' this week', '')
            .replace(/^No time for it$/, 'Nothing yet')}
        </Txt>
      </View>
      {ready.length > 0 && (
        <Btn
          title="Give it an hour"
          small
          icon="cal"
          onPress={() =>
            ready.length === 1
              ? openSchedule({ task: ready[0]! })
              : openChoice({ title: 'An hour for what?', options: ready.slice(0, 30).map((t) => ({ value: t, label: t.title, hint: homeOf(tree, t) })), onPick: (task) => openSchedule({ task }) })
          }
          testID="vision-plan-hour"
        />
      )}
    </View>
  );
}

function Roadmap({ vision, hex, today }: { vision: Node; hex: string; today: string }) {
  const terms = useTerms();
  const commands = useCmd();
  const { tree, steps } = useTaskFacts();
  const edges = useDependencyEdges();
  const [picked, setPicked] = useState<string | null>(null);
  const roadmaps = roadmapsOf(tree, vision.id);
  const full = useFullNodeTree();
  const archived = (full.childrenByParent.get(vision.id) ?? []).filter((n) => n.node_type === 'roadmap' && isArchivedRoadmap(n));
  const current = currentRoadmapOf(tree, vision.id);
  const roadmap = roadmaps.find((r) => r.id === picked) ?? current ?? roadmaps[0] ?? null;
  const model = useMemo(() => (roadmap ? buildRoadmapModel(tree, edges, roadmap.id, steps) : null), [tree, edges, roadmap, steps]);
  const drivers = useMemo(() => visionDrivers(tree), [tree]);
  const word = lower(terms.roadmap.one);
  const addProject = () => openNewProject({ visionId: vision.id, onCreated: (id) => go('project', { id }) });

  const create = () =>
    askText({
      title: `New ${word}`,
      text: tr('Another way to get there. You follow one roadmap at a time and can switch.'),
      placeholder: 'Name',
      yes: 'Create',
      onDone: (title) => {
        const until = defaultRoadmapTerm(vision, today);
        void attempt(async () => {
          const id = await commands.createRoadmap({ visionId: vision.id, title, sortOrder: lastOrder(tree, vision.id), ...(until !== null ? { attributes: withRoadmapExpiry({}, until) } : {}) });
          setPicked(id);
        });
      },
    });

  /** Follow another roadmap: it comes out of the archive if it was there, and the one followed until now goes in. */
  const follow = (r: Node) =>
    askFirst({
      title: `Follow “${roadmapDisplayTitle(r)}”?`,
      text: current === null ? tr('Its projects and tasks come back to your lists.') : `“${roadmapDisplayTitle(current)}” goes to the archive with its projects and tasks. You can switch back any time.`,
      yes: 'Switch',
      onYes: () => void attempt(() => commands.switchRoadmap(r.id)).then((ok) => ok && setPicked(null)),
    });

  const menu = () => {
    const own = roadmap !== null && !isImplicitDefaultRoadmap(roadmap);
    const options: Choice<string>[] = [
      ...roadmaps.map((r) => ({ value: r.id, label: roadmapDisplayTitle(r), hint: [r.id === current?.id ? 'The one you follow' : null, termLeft(r, today)].filter(Boolean).join(' · ') || undefined, icon: 'route' as const })),
      ...archived.map((r) => ({ value: r.id, label: roadmapDisplayTitle(r), hint: 'In the archive', icon: 'archive' as const })),
      ...(own ? [{ value: 'rename', label: 'Rename this one', icon: 'pen' as const }] : []),
      ...(own && roadmaps.length > 1 ? [{ value: 'archive', label: 'Archive this one', icon: 'archive' as const }] : []),
      { value: 'new', label: `New ${word}`, icon: 'plus' as const },
    ];
    openChoice({
      title: terms.roadmap.many,
      value: roadmap?.id,
      options,
      onPick: (what) => {
        if (what === 'new') create();
        else if (what === 'rename' && roadmap) askText({ title: `Rename the ${word}`, value: roadmap.title, yes: 'Save', onDone: (t) => void attempt(() => commands.rename(roadmap.id, t)) });
        else if (what === 'archive' && roadmap) {
          askFirst({
            title: `Archive “${roadmap.title}”?`,
            text: tr('Its projects and tasks leave every list. You can bring it back from here.'),
            yes: 'Archive',
            onYes: () => void attempt(() => commands.archiveRoadmap(roadmap.id)).then((ok) => ok && (setPicked(null), showToast({ text: 'Archived', icon: 'archive', action: { label: 'Undo', onPress: () => void attempt(() => commands.restoreRoadmap(roadmap.id)) } }))),
          });
        } else {
          const kept = archived.find((r) => r.id === what);
          if (kept) follow(kept);
          else setPicked(what);
        }
      },
    });
  };

  if (!roadmap || !model) {
    return (
      <View>
        <SectionHead title={terms.roadmap.one} />
        <Empty text={tr('No project leads there yet. What is the first piece of work with an end?')} action={<Btn title={tr('Add a project')} kind="primary" icon="plus" onPress={addProject} testID="vision-first-project" />} />
      </View>
    );
  }
  const left = termLeft(roadmap, today);
  const outcomes = outcomeStates(model, drivers);
  const other = current !== null && roadmap.id !== current.id;
  return (
    <View style={s.roadmap}>
      <SectionHead title={roadmapDisplayTitle(roadmap)} count={left ?? undefined} open onPress={menu} testID="vision-roadmap" />
      {other && (
        <Notice
          text={`You are looking at another ${word} than the one you follow.`}
          icon="route"
          action={
            <Btn
              title="Follow this one"
              small
              kind="primary"
              onPress={() => follow(roadmap)}
              testID="vision-follow"
            />
          }
        />
      )}
      {model.projects.length === 0 ? <Empty text={tr('No project is on it yet.')} /> : <Path model={model} hex={hex} today={today} />}
      <AddRow label={`Add ${article(lower(terms.project.one))}`} onPress={addProject} testID="vision-add-project" />
      {!isPersonalVision(vision) && (
        <View style={s.outcomes}>
          <SectionHead title="Then it is true that" count={outcomes.length > 0 ? `${outcomes.filter((o) => o.met).length} of ${outcomes.length}` : undefined} testID="vision-outcomes" />
          {outcomes.map((o) => (
            <OutcomeRow key={o.outcome.id} state={o} model={model} />
          ))}
          <AddRow label="Add an outcome" onPress={() => openOutcome({ roadmap: model.roadmap })} testID="vision-add-outcome" />
        </View>
      )}
    </View>
  );
}

function Habits({ vision, label, add }: { vision: Node; label: string; add: string }) {
  const { now, today } = useTaskFacts();
  const { entries } = useHabitBoard(now, 'week');
  const acts = useHabitActs();
  const mine = entries.filter((e) => e.view.habit.vision_id === vision.id);
  return (
    <View testID="vision-habits">
      <SectionHead title={label} count={mine.length || undefined} />
      {mine.length > 0 && (
        <ChipStrip style={s.strip}>
          {mine.map((e) => (
            <HabitChipTile key={e.id} entry={e} today={today} running={acts.runningFor(e).length > 0} onPress={acts.press} onOpen={(x) => go('habit', { id: x.id })} />
          ))}
        </ChipStrip>
      )}
      <AddRow label={add} onPress={() => openNewHabit('habit', vision.id)} testID="vision-add-habit" />
    </View>
  );
}

const s = StyleSheet.create({
  grow: { flex: 1 },
  hero: { alignItems: 'center', marginTop: -10 },
  // the door stands on the horizon, which runs out of both sides of the screen
  horizon: { position: 'absolute', left: -GUTTER, right: -GUTTER, top: (188 * 156) / 172, height: 1.5, backgroundColor: C.ink },
  name: { marginTop: -84, gap: 3, paddingHorizontal: 6 },
  week: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  roadmap: { gap: 2 },
  outcomes: { marginTop: 14 },
  strip: { paddingTop: 4 },
});
