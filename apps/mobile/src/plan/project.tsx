/** One project: how far along it is, what there is to do, and what it is about. */
import { useMemo, useState, type ReactNode } from 'react';
import { Linking, StyleSheet, View } from 'react-native';

import { blockingMilestonesForProject, descendantsOf, PROJECT_REOPENED_AT, type Node, type TreeIndex } from '@prisms/core';
import { newId, useIsHydrated, useNodeTree, useTasksByProject, type PrismsCommands } from '@prisms/ui';
import { hm } from '@prisms/ui/model/habit-board';
import { newestFirst, isUniversallyPinned, pinnedFirst } from '@prisms/ui/model/myday-lists';
import { sanitizeProjectUrl, withProjectDetails, type ProjectDetails, type ProjectMilestone, type ProjectOverview, type ProjectsPortfolio } from '@prisms/ui/model/projects-model';
import { PROJECT_SIZES, reaches, readOutcomes } from '@prisms/ui/model/roadmap-flow';
import { completionLabel, projectCompletion } from '@prisms/ui/model/project-mark';
import { article, lower, plural, tr, useTerms } from '@prisms/ui/model/terms';
import { useProjectsPortfolio } from '@prisms/ui/model/use-projects-portfolio';

import { useCmd } from '../lib/app';
import { go, goBack, type PageProps } from '../nav';
import { useTaskRow } from '../tasks/actions';
import { openCapture } from '../tasks/capture';
import { attempt, dayWord, dueWord, lastOrder, useTaskFacts, waitsFor } from '../tasks/parts';
import { AddRow } from '../tasks/row';
import { C } from '../theme';
import { Bar, Btn, IconBtn, Press } from '../ui/controls';
import { Fact, Facts, TitleField, Value } from '../ui/facts';
import { haptic } from '../ui/haptics';
import { Ic } from '../ui/icon';
import { Card, Empty, Notice, SectionHead, Skeleton } from '../ui/layout';
import { ProjectMark, VisionMark } from '../ui/marks';
import { NoteField } from '../ui/note';
import { openSheet, showToast } from '../ui/overlay';
import { PushedPage } from '../ui/page';
import { askFirst, DateSheet, DurationSheet, openChoice, PROJECT_LENGTHS, type Choice } from '../ui/pickers';
import { askText } from '../ui/prompt';
import { Txt } from '../ui/text';
import { roadmapFor } from './new-project';
import { hexOfVision, projectSays } from './parts';

export function ProjectScreen({ route }: PageProps<'project'>) {
  const terms = useTerms();
  const tree = useNodeTree();
  const hydrated = useIsHydrated();
  const portfolio = useProjectsPortfolio(tree);
  const commands = useCmd();
  const project = portfolio.byId.get(route.params.id);
  if (!project) {
    return (
      <PushedPage onBack={goBack} testID="project-page">
        {hydrated ? <Empty text={`This ${lower(terms.project.one)} was deleted, or is in the archive.`} action={<Btn title="Back" onPress={goBack} />} /> : <Skeleton rows={6} />}
      </PushedPage>
    );
  }
  return (
    <PushedPage onBack={goBack} right={<IconBtn name="dots" label="More" color={C.ink} onPress={() => openMenu(commands, tree, portfolio, project)} testID="project-more" />} testID="project-page">
      <Body key={project.id} project={project} portfolio={portfolio} />
    </PushedPage>
  );
}

const templatesOf = (nodes: Iterable<Node>): Node[] => [...nodes].filter((n) => n.node_type === 'template').sort((a, b) => (a.sort_order < b.sort_order ? -1 : 1));

/** What can be done to the project as a whole. */
function openMenu(commands: PrismsCommands, tree: TreeIndex, portfolio: ProjectsPortfolio, p: ProjectOverview): void {
  const done = p.standing === 'done';
  openChoice({
    title: p.node.title,
    options: [
      { value: 'milestone', label: tr('Add a milestone'), icon: 'flag' as const },
      ...(portfolio.visions.length > 1 ? [{ value: 'move', label: tr('Move to another vision'), icon: 'layers' as const }] : []),
      ...(done ? [{ value: 'reopen', label: 'Reopen', icon: 'unfold' as const }] : []),
      ...(p.standing === 'aside' ? [{ value: 'back', label: 'Bring back', icon: 'unfold' as const }] : []),
      { value: 'delete', label: 'Delete', icon: 'trash' as const, danger: true },
    ],
    onPick: (what) => {
      if (what === 'milestone') addMilestone(commands, tree, p);
      else if (what === 'move') moveToVision(commands, tree, portfolio, p);
      else if (what === 'back') void attempt(() => commands.bringProjectBack(p.id));
      else if (what === 'reopen') {
        void attempt(async () => {
          await commands.setNodeAttributes(p.id, { ...p.node.attributes, [PROJECT_REOPENED_AT]: new Date().toISOString() });
          if (p.node.completed_at !== null) await commands.uncheck(p.id);
        });
      } else {
        askFirst({
          title: `Delete “${p.node.title}”?`,
          text: p.tasks > 0 ? `Its ${plural(p.tasks, 'task')} ${p.tasks === 1 ? 'goes' : 'go'} with it.` : 'Nothing is in it yet.',
          yes: 'Delete',
          danger: true,
          onYes: () =>
            void attempt(() => commands.softDelete(p.id)).then((ok) => {
              if (!ok) return;
              goBack();
              showToast({ text: `Deleted: ${p.node.title}`, icon: 'trash', action: { label: 'Undo', onPress: () => void attempt(() => commands.restore(p.id)) } });
            }),
        });
      }
    },
  });
}

const addMilestone = (commands: PrismsCommands, tree: TreeIndex, p: ProjectOverview) =>
  askText({
    title: tr('New milestone'),
    text: tr('A group of tasks that ends in something you can point at.'),
    placeholder: 'First version tested',
    yes: 'Add',
    onDone: (title) => void attempt(() => commands.createMilestone({ projectId: p.id, title, sortOrder: lastOrder(tree, p.id) })),
  });

function moveToVision(commands: PrismsCommands, tree: TreeIndex, portfolio: ProjectsPortfolio, p: ProjectOverview): void {
  openChoice({
    title: tr('Which vision is it for?'),
    value: p.vision?.id,
    options: portfolio.visions.map((v) => ({ value: v.id, label: v.title, lead: <VisionMark hex={hexOfVision(v)} /> })),
    onPick: (visionId) => {
      if (visionId === p.vision?.id) return;
      void attempt(async () => {
        const roadmapId = await roadmapFor(tree, commands, visionId);
        await commands.moveNode(p.id, roadmapId, lastOrder(tree, roadmapId));
        // an outcome belongs to its roadmap: it does not come along
        if (p.details.outcomeId) await commands.setNodeAttributes(p.id, withProjectDetails(p.node.attributes, { outcomeId: null }));
      }).then((ok) => {
        const { parent_id: from, sort_order: place, attributes } = p.node;
        if (!ok || from === null) return;
        const undo = async () => {
          await commands.moveNode(p.id, from, place);
          if (p.details.outcomeId) await commands.setNodeAttributes(p.id, attributes);
        };
        showToast({ text: `Now part of “${tree.byId.get(visionId)?.title ?? ''}”`, icon: 'layers', action: { label: 'Undo', onPress: () => void attempt(undo) } });
      });
    },
  });
}

function Body({ project: p, portfolio }: { project: ProjectOverview; portfolio: ProjectsPortfolio }) {
  const terms = useTerms();
  const commands = useCmd();
  const { now, facts, tree, steps, today } = useTaskFacts();
  // the ticked steps of a half-done task count too, as they do everywhere else on the phone
  const percent = projectCompletion(tree, steps, p.id);
  const row = useTaskRow();
  const [showDone, setShowDone] = useState(false);
  const hex = p.visionHex;
  const titleOf = (id: string) => portfolio.byId.get(id)?.node.title;
  const says = projectSays(p, titleOf, today);

  const groups = useTasksByProject(now);
  const open = useMemo(() => pinnedFirst([...(groups.find((g) => g.project.id === p.id)?.tasks ?? [])].sort((a, b) => newestFirst(a.task, b.task)), isUniversallyPinned), [groups, p.id]);
  const done = useMemo(
    () =>
      descendantsOf(tree, p.id)
        .filter((n) => n.node_type === 'task' && n.completed_at !== null)
        .sort((a, b) => Date.parse(b.completed_at!) - Date.parse(a.completed_at!)),
    [tree, p.id],
  );
  const templates = useMemo(() => templatesOf(tree.byId.values()), [tree]);
  const rowsOf = (list: typeof open) =>
    list.map((t) => row(t.task, { home: false, blocked: t.status === 'blocked', warn: t.status === 'blocked' ? waitsFor(t.task, facts, t.blockedBy) : undefined }));
  const inMilestone = new Set(p.milestones.map((m) => m.id));
  const loose = open.filter((t) => t.task.parent_id === null || !inMilestone.has(t.task.parent_id));

  const patch = (change: Partial<ProjectDetails>) => attempt(() => commands.setNodeAttributes(p.id, withProjectDetails(tree.byId.get(p.id)?.attributes ?? p.node.attributes, change)));
  const fromTemplate = () =>
    openChoice({
      title: 'From a template',
      options: templates.map((t) => ({ value: t.id, label: t.title, hint: t.estimate_minutes ? hm(t.estimate_minutes) : undefined, icon: 'tasklist' as const })),
      onPick: (id) => void attempt(() => commands.addFromTemplate(id, p.id)).then((ok) => ok && haptic.done()),
    });

  return (
    <>
      <View style={s.hero}>
        <View style={s.mark}>
          <ProjectMark hex={hex} percent={percent} size={42} />
        </View>
        <View style={s.grow}>
          <TitleField title={p.node.title} label={`The ${lower(terms.project.one)}'s name`} onSave={(t) => void attempt(() => commands.rename(p.id, t))} testID="project-title" />
          {p.vision && (
            <Press style={s.vision} dim={0.6} onPress={() => go('vision', { id: p.vision!.id })} hitSlop={8} accessibilityLabel={`For ${p.vision.title}`} testID="project-vision">
              <VisionMark hex={hex} scale={0.85} />
              <Txt v="small" numberOfLines={1} style={s.shrink}>
                {p.vision.title}
              </Txt>
            </Press>
          )}
        </View>
      </View>
      <View style={s.progress} accessible accessibilityLabel={`${completionLabel(percent)}% done`} testID="project-progress">
        <Bar fill={percent / 100} color={hex} height={8} />
        <View style={s.progressText}>
          <Txt v="smallMedium" color={C.ink}>{`${completionLabel(percent)}%`}</Txt>
          <Txt v="small" style={s.grow} numberOfLines={2}>
            {late(says)}
          </Txt>
          {p.loggedMinutes >= 1 && <Txt v="small">{`${hm(Math.round(p.loggedMinutes))}${p.budgetMinutes ? ` of ${hm(p.budgetMinutes)}` : ' in'}`}</Txt>}
        </View>
      </View>
      {p.overBudgetMinutes > 0 && <Notice tone="amber" icon="alert" text={tr(`The tasks add up to ${hm(p.overBudgetMinutes)} more than the ${hm(p.budgetMinutes ?? 0)} this project may take.`)} />}
      {p.details.statusNote !== '' && (
        <Press onPress={() => editNow(p, patch)} dim={0.6} testID="project-now">
          <Notice icon="pin" text={p.details.statusNote} />
        </Press>
      )}

      <View>
        <SectionHead title={terms.task.many} count={p.openTasks || undefined} right={templates.length > 0 ? <Btn title="From a template" small kind="plain" onPress={fromTemplate} testID="project-template" /> : undefined} />
        {rowsOf(loose)}
        {p.tasks === 0 && (
          <Txt v="body" color={C.dim} style={s.quiet}>
            {tr('What is the first thing to do? A project counts as done once every task in it is.')}
          </Txt>
        )}
        <AddRow label={`Add ${article(lower(terms.task.one))}`} onPress={() => openCapture({ projectId: p.id })} testID="project-add-task" />
        {p.milestones.map((m) => (
          <Milestone key={m.id} milestone={m} today={today} rows={rowsOf(open.filter((t) => t.task.parent_id === m.id))} />
        ))}
        {done.length > 0 && (
          <>
            <SectionHead style={s.head} title="Done" count={done.length} open={showDone} onPress={() => (haptic.tick(), setShowDone((x) => !x))} testID="project-done" />
            {showDone && done.slice(0, 60).map((t) => row(t, { home: false, side: t.completed_at ? dayWord(t.completed_at.slice(0, 10), today) : undefined }))}
          </>
        )}
      </View>

      <Details project={p} portfolio={portfolio} patch={patch} />
    </>
  );
}

const late = (x: ReturnType<typeof projectSays>): ReactNode =>
  x.late ? (
    <>
      <Txt v="small" color={C.red}>
        {x.late}
      </Txt>
      {x.text ? ` · ${x.text}` : ''}
    </>
  ) : (
    x.text
  );

const editNow = (p: ProjectOverview, patch: (c: Partial<ProjectDetails>) => Promise<boolean>) =>
  askText({
    title: 'Where it stands',
    text: 'One line to pick up from next time.',
    value: p.details.statusNote,
    placeholder: 'Photos are in, story next',
    yes: 'Save',
    max: 240,
    empty: true,
    onDone: (statusNote) => void patch({ statusNote }),
  });

function Milestone({ milestone: m, today, rows }: { milestone: ProjectMilestone; today: string; rows: ReactNode }) {
  const commands = useCmd();
  const { tree } = useTaskFacts();
  const isLate = m.dueDate !== null && !m.done && m.dueDate < today;
  const menu = () =>
    openChoice({
      title: m.title,
      options: [
        { value: 'rename', label: 'Rename', icon: 'pen' as const },
        { value: 'due', label: m.dueDate ? 'Change its date' : 'Give it a date', icon: 'cal' as const },
        { value: 'delete', label: 'Delete', icon: 'trash' as const, danger: true },
      ],
      onPick: (what) => {
        if (what === 'rename') askText({ title: 'Rename', value: m.title, yes: 'Save', onDone: (t) => void attempt(() => commands.rename(m.id, t)) });
        else if (what === 'due') openSheet((q) => <DateSheet {...q} title="By when?" value={m.dueDate} today={today} none="No date" onPick={(d) => void attempt(() => commands.setDates(m.id, { dueDate: d }))} />);
        else {
          askFirst({
            title: `Delete “${m.title}”?`,
            text: m.tasks > 0 ? `Its ${plural(m.tasks, 'task')} ${m.tasks === 1 ? 'goes' : 'go'} with it.` : undefined,
            yes: 'Delete',
            danger: true,
            onYes: () => void attempt(() => commands.softDelete(m.id)).then((ok) => ok && showToast({ text: `Deleted: ${m.title}`, icon: 'trash', action: { label: 'Undo', onPress: () => void attempt(() => commands.restore(m.id)) } })),
          });
        }
      },
    });
  return (
    <View testID={`milestone-${m.id}`}>
      <SectionHead
        style={s.head}
        lead={<Ic name="flag" size={15} color={m.done ? C.green : C.dim} weight={2.2} />}
        title={m.title}
        count={[`${m.doneTasks} of ${m.tasks}`, m.dueDate && !m.done ? dueWord(m.dueDate, today) : null].filter(Boolean).join(' · ')}
        onPress={menu}
        right={
          <>
            {isLate && <Ic name="alert" size={16} color={C.red} weight={2.2} />}
            <IconBtn
              name="plus"
              label={tr(`Add a task to ${m.title}`)}
              size={20}
              style={s.headBtn}
              onPress={() => askText({ title: tr('New task'), text: m.title, placeholder: 'What needs doing?', yes: 'Add', onDone: (title) => void attempt(() => commands.createTask({ parentId: m.id, title, sortOrder: lastOrder(tree, m.id) })) })}
              testID={`milestone-add-${m.id}`}
            />
          </>
        }
        testID={`milestone-head-${m.id}`}
      />
      {rows}
    </View>
  );
}

// ── what it is about ─────────────────────────────────────────────────────────

function Details({ project: p, portfolio, patch }: { project: ProjectOverview; portfolio: ProjectsPortfolio; patch: (c: Partial<ProjectDetails>) => Promise<boolean> }) {
  const terms = useTerms();
  const commands = useCmd();
  const { today, facts } = useTaskFacts();
  const n = p.node;
  /** Milestones on the roadmap that are still open and hold it back. */
  const gates = blockingMilestonesForProject(facts.tree, facts.edgeIndex, p.id).map((m) => m.name || 'A milestone');
  const outcomes = p.roadmap ? readOutcomes(p.roadmap.attributes) : [];
  const names = (ids: readonly string[]) => ids.map((id) => portfolio.byId.get(id)?.node.title).filter(Boolean).join(', ');
  const size = PROJECT_SIZES.find((x) => x.value === p.details.size);

  const date = (which: 'startDate' | 'dueDate', title: string, value: string | null) =>
    openSheet((q) => <DateSheet {...q} title={title} value={value} today={today} none="No date" onPick={(d) => void attempt(() => commands.setDates(p.id, { [which]: d }))} />);

  const editWaits = () => {
    const able = portfolio.projects.filter((q) => q.id !== p.id && q.standing !== 'done' && !p.waitsOn.includes(q.id) && !reaches(portfolio.links, p.id, q.id));
    const options: Choice<string>[] = [
      ...p.waitsOn.map((id) => ({ value: `open:${id}`, label: portfolio.byId.get(id)?.node.title ?? '', hint: tr('Open the project'), icon: 'layers' as const })),
      ...p.directInEdges.map((e) => ({ value: `cut:${e.id}`, label: `Stop waiting for ${portfolio.byId.get(e.predecessor_id)?.node.title ?? 'it'}`, icon: 'x' as const })),
      ...(able.length > 0 ? [{ value: 'add', label: tr('Wait for another project'), icon: 'plus' as const }] : []),
    ];
    openChoice({
      title: 'What has to come first?',
      options,
      onPick: (what) => {
        if (what.startsWith('open:')) go('project', { id: what.slice(5) });
        else if (what.startsWith('cut:')) void attempt(() => commands.deleteEdge(what.slice(4)));
        else openChoice({ title: tr('Wait for which project?'), options: able.map((q) => ({ value: q.id, label: q.node.title, hint: q.vision?.title, lead: <ProjectMark hex={q.visionHex} percent={q.pct} size={18} /> })), onPick: (id) => void attempt(() => commands.createEdge({ predecessorId: id, successorId: p.id })) });
      },
    });
  };

  const addLink = () =>
    askText({
      title: 'Add a link',
      placeholder: 'https://',
      yes: 'Add',
      keyboard: 'url',
      max: 500,
      onDone: (raw) => {
        const url = sanitizeProjectUrl(raw);
        if (url === null) return showToast({ text: 'That is not a web address.', icon: 'alert', tone: 'bad' });
        void patch({ links: [...p.details.links, { id: newId(), label: '', url }] });
      },
    });

  return (
    <>
      <View style={s.about}>
        <SectionHead title={tr('About the project')} />
        <Facts testID="project-facts">
          <Fact label="Target" onPress={() => date('dueDate', 'Target date', n.due_date)} testID="project-due">
            {n.due_date ? <Value text={dayWord(n.due_date, today)} color={n.due_date < today && p.standing !== 'done' ? C.red : undefined} /> : <Value text="No date" dim />}
          </Fact>
          <Fact label="Starts" onPress={() => date('startDate', 'Start date', n.start_date)} testID="project-start">
            <Value text={n.start_date ? dayWord(n.start_date, today) : 'Any time'} dim={!n.start_date} />
          </Fact>
          <Fact label="Hours" onPress={() => openSheet((q) => <DurationSheet {...q} title="Hours it needs" minutes={p.budgetMinutes} max={200 * 60} choices={PROJECT_LENGTHS} none="Not sure yet" onPick={(m) => void attempt(() => commands.setEstimate(p.id, m))} />)} testID="project-hours">
            <Value text={p.budgetMinutes ? hm(p.budgetMinutes) : 'Not set'} dim={!p.budgetMinutes} sub={p.taskEstimateMinutes > 0 ? tr(`The tasks add up to ${hm(p.taskEstimateMinutes)}`) : null} />
          </Fact>
          <Fact label="Size" onPress={() => openChoice({ title: 'Roughly how big?', value: p.details.size ?? 'none', options: [...PROJECT_SIZES.map((x) => ({ value: x.value as string, label: x.label })), { value: 'none', label: 'Not said' }], onPick: (v) => void patch({ size: v === 'none' ? null : (v as ProjectDetails['size']) }) })} testID="project-size">
            <Value text={size?.label ?? 'Not said'} dim={!size} />
          </Fact>
          {outcomes.length > 0 && (
            <Fact
              label="Leads to"
              onPress={() =>
                openChoice({
                  title: 'Which outcome does it lead to?',
                  value: p.details.outcomeId ?? '',
                  options: [...outcomes.map((o) => ({ value: o.id, label: o.statement || o.name || 'An outcome' })), { value: '', label: 'None of them' }],
                  onPick: (id) => void patch({ outcomeId: id === '' ? null : id }),
                })
              }
              testID="project-outcome"
            >
              <Value text={p.outcome ? p.outcome.statement || p.outcome.name || 'An outcome' : 'Nothing chosen'} dim={!p.outcome} />
            </Fact>
          )}
          <Fact label="Waits for" onPress={editWaits} testID="project-waits">
            <Value text={[...gates, names(p.waitsOn)].filter(Boolean).join(', ') || 'Nothing'} dim={gates.length === 0 && p.waitsOn.length === 0} />
          </Fact>
          {p.unblocks.length > 0 && (
            <Fact label="Then" testID="project-unblocks">
              <Value text={names(p.unblocks)} />
            </Fact>
          )}
        </Facts>
      </View>

      <View style={s.about}>
        <SectionHead title="Done when" />
        <Card style={s.paper}>
          <NoteField text={p.details.doneWhen} placeholder={terms.pd.doneWhenPlaceholder} minHeight={26} onSave={(t) => void patch({ doneWhen: t.trim() })} testID="project-donewhen" />
        </Card>
      </View>
      <View style={s.about}>
        <SectionHead title="Notes" right={p.details.statusNote === '' ? <Btn title="Where it stands" small kind="plain" onPress={() => editNow(p, patch)} testID="project-add-now" /> : undefined} />
        <Card style={s.paper}>
          <NoteField text={n.description} placeholder={terms.pd.briefPlaceholder} minHeight={60} onSave={(t) => void attempt(() => commands.setDescription(p.id, t.trimEnd()))} testID="project-notes" />
        </Card>
      </View>
      <View>
        {p.details.links.length > 0 && <SectionHead title="Links" />}
        {p.details.links.map((l) => (
          <View key={l.id} style={s.link}>
            <Press style={s.linkBody} dim={0.6} onPress={() => void Linking.openURL(l.url).catch(() => showToast({ text: 'Nothing on this phone opens that link.', icon: 'alert', tone: 'bad' }))} accessibilityLabel={l.label} testID={`project-link-${l.id}`}>
              <Ic name="ext" size={18} color={C.accent} weight={2} />
              <Txt v="body" color={C.accent} numberOfLines={1} style={s.shrink}>
                {l.label}
              </Txt>
            </Press>
            <IconBtn name="x" label={`Remove ${l.label}`} size={18} onPress={() => void patch({ links: p.details.links.filter((x) => x.id !== l.id) })} />
          </View>
        ))}
        <AddRow label="Add a link" onPress={addLink} testID="project-add-link" />
      </View>
    </>
  );
}

const s = StyleSheet.create({
  grow: { flex: 1 },
  shrink: { flexShrink: 1 },
  hero: { flexDirection: 'row', alignItems: 'flex-start', gap: 14 },
  mark: { paddingTop: 2 },
  vision: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingTop: 3, alignSelf: 'flex-start', maxWidth: '100%' },
  progress: { gap: 8 },
  progressText: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  head: { marginTop: 12 },
  headBtn: { width: 38, height: 38 },
  quiet: { paddingVertical: 6 },
  about: { gap: 4 },
  paper: { paddingVertical: 12 },
  link: { flexDirection: 'row', alignItems: 'center' },
  linkBody: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 11, minHeight: 46 },
});
