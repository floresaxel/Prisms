/**
 * Every task there is, four ways: by the project it is for, by whether it can be
 * done now, by when it is due, and the ones that are closed.
 */
import { useStatus, usePowerSync } from '@powersync/react';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { bucketDate, isExpiredRoadmap, roadmapArchivedAt, roadmapExpiresOn, type FactContext, type Node } from '@prisms/core';
import {
  HISTORY_STREAM,
  RECENTLY_DELETED_DAYS,
  useActivityInbox,
  useBlockedTasks,
  useCompletedTasks,
  useDoneToday,
  useFullNodeTree,
  useIsHydrated,
  useMyDayAvailable,
  useRecentlyDeleted,
  useTasksByProject,
  visionColorOf,
  visionHex,
  type StreamSubscriber,
  type StreamSubscription,
} from '@prisms/ui';
import { archivedTaskGroups, asideGroups, decisionArchiveGroups } from '@prisms/ui/model/archive-lists';
import { dayText } from '@prisms/ui/model/day-text';
import { hm } from '@prisms/ui/model/habit-board';
import { isUniversallyPinned, newestFirst, pinnedFirst, pinnedNodesFirst } from '@prisms/ui/model/myday-lists';
import { projectCompletion, projectVisionHex } from '@prisms/ui/model/project-mark';
import { buildProjectGroups, projectVision, visionOptionsForProjects } from '@prisms/ui/model/tasks-by-project';
import { lower, plural, tr, useTerms } from '@prisms/ui/model/terms';

import { useCmd } from '../lib/app';
import { foldsPref } from '../lib/folds';
import { choicePref } from '../lib/prefs';
import type { TabProps } from '../nav';
import { C } from '../theme';
import { Btn, Chip, IconBtn } from '../ui/controls';
import { haptic } from '../ui/haptics';
import { Empty, SectionHead, Skeleton } from '../ui/layout';
import { ProjectMark, VisionMark } from '../ui/marks';
import { PagedScreen, PageList } from '../ui/page';
import { ChipStrip } from '../ui/strip';
import { Txt } from '../ui/text';
import { useTaskRow } from './actions';
import { openCapture } from './capture';
import { openFind } from './find';
import { byDue, DUE_LABEL } from './lists';
import { attempt, dayWord, useTaskFacts, waitsFor } from './parts';

const PAGES = ['projects', 'status', 'dates', 'closed'] as const;
type Page = (typeof PAGES)[number];
const lastPage = choicePref('prisms.mobile.tasks.page', PAGES, 'projects');

export function TasksTab({ route, navigation }: TabProps<'Tasks'>) {
  const terms = useTerms();
  const [page, setPage] = useState<Page>(lastPage.get);
  const turn = useCallback((k: string) => {
    if (!(PAGES as readonly string[]).includes(k)) return;
    setPage(k as Page);
    // next time it opens where the work was left, not among what is closed
    if (k !== 'closed') lastPage.set(k as Page);
  }, []);
  // a link can ask for a page
  const asked = route.params?.page;
  useEffect(() => {
    if (asked === undefined) return;
    turn(asked);
    navigation.setParams({ page: undefined });
  }, [asked, navigation, turn]);
  return (
    <PagedScreen
      title={terms.task.many}
      right={<IconBtn name="search" label="Find" onPress={openFind} color={C.ink} testID="open-find" />}
      page={page}
      onPage={turn}
      pages={[
        { key: 'projects', label: terms.project.many, render: () => <ByProject /> },
        { key: 'status', label: 'Status', render: () => <ByStatus /> },
        { key: 'dates', label: 'Dates', render: () => <ByDate /> },
        { key: 'closed', label: 'Closed', render: () => <Closed /> },
      ]}
      testID="tasks"
    />
  );
}

/** Nothing on the phone yet: bars, not "you have no tasks". */
const Waiting = () => (
  <PageList>
    <Skeleton key="wait" rows={7} />
  </PageList>
);

const pinnedNewest = (tasks: readonly Node[]): Node[] => pinnedNodesFirst([...tasks].sort(newestFirst), isUniversallyPinned);

// ── by project ───────────────────────────────────────────────────────────────

const useProjectFolds = foldsPref('prisms.mobile.tasks.folds');
const UNASSIGNED = 'unassigned';

function ByProject() {
  const terms = useTerms();
  const { now, facts, tree, steps } = useTaskFacts();
  const hydrated = useIsHydrated();
  const active = useTasksByProject(now);
  const inbox = useActivityInbox();
  const row = useTaskRow();
  const folds = useProjectFolds();
  const [vision, setVision] = useState<string | null>(null);

  const visions = useMemo(() => visionOptionsForProjects(tree, active.map((g) => g.project)), [tree, active]);
  const only = visions.some((v) => v.id === vision) ? vision : null;
  const groups = useMemo(() => buildProjectGroups(tree, active, { includeEmpty: false, filter: only === null ? { kind: 'all' } : { kind: 'vision', visionId: only } }), [tree, active, only]);
  const loose = useMemo(() => pinnedNewest(inbox), [inbox]);
  if (!hydrated && groups.length === 0) return <Waiting />;

  const rows: ReactNode[] = [];
  if (visions.length > 1) {
    rows.push(
      <ChipStrip key="visions">
        <Chip label={tr('All')} on={only === null} onPress={() => (haptic.tick(), setVision(null))} testID="tasks-vision-all" />
        {visions.map((v) => (
          <Chip key={v.id} label={v.title} on={v.id === only} lead={<VisionMark hex={v.hex} scale={0.85} />} onPress={() => (haptic.tick(), setVision(v.id === only ? null : v.id))} testID={`tasks-vision-${v.id}`} />
        ))}
      </ChipStrip>,
    );
  }
  if (loose.length > 0 && only === null) {
    const open = !folds.folded(UNASSIGNED);
    rows.push(<SectionHead key="h-inbox" style={s.head} title={tr('Unassigned')} count={loose.length} open={open} onPress={() => folds.toggle(UNASSIGNED)} testID="group-unassigned" />);
    if (open) rows.push(...loose.map((t) => row(t, { home: false })));
  }
  for (const g of groups) {
    const id = g.project.id;
    const open = !folds.folded(id);
    rows.push(
      <SectionHead
        key={`h-${id}`}
        style={s.head}
        lead={<ProjectMark hex={projectVisionHex(tree, id) ?? C.faint} percent={projectCompletion(tree, steps, id)} size={16} />}
        title={g.project.title}
        count={g.tasks.length}
        open={open}
        onPress={() => folds.toggle(id)}
        testID={`group-${id}`}
        right={<IconBtn name="plus" label={`Add a ${lower(terms.task.one)} to ${g.project.title}`} size={20} onPress={() => openCapture({ projectId: id })} style={s.headBtn} testID={`group-add-${id}`} />}
      />,
    );
    if (open) rows.push(...g.tasks.map((t) => row(t.task, { home: false, blocked: t.status === 'blocked', warn: t.status === 'blocked' ? waitsFor(t.task, facts, t.blockedBy) : undefined })));
  }
  if (groups.length === 0 && loose.length === 0) {
    rows.push(<Empty key="none" title={tr('No open tasks')} text={tr('Write down what needs doing, and give it a project so it counts towards something.')} action={<Btn title={tr('Add a task')} icon="plus" kind="primary" onPress={() => openCapture()} testID="tasks-empty-add" />} />);
  }
  return <PageList testID="tasks-projects">{rows}</PageList>;
}


// ── by status ────────────────────────────────────────────────────────────────

function ByStatus() {
  const { now, facts } = useTaskFacts();
  const hydrated = useIsHydrated();
  const row = useTaskRow();
  const available = useMyDayAvailable(now);
  const ready = useMemo(() => pinnedFirst(available, isUniversallyPinned), [available]);
  const held = useBlockedTasks(now);
  const blocked = useMemo(() => pinnedFirst(held, isUniversallyPinned), [held]);
  const inbox = useActivityInbox();
  const loose = useMemo(() => pinnedNewest(inbox), [inbox]);
  const done = useDoneToday(now);
  if (!hydrated && ready.length === 0) return <Waiting />;
  return (
    <PageList testID="tasks-status">
      <SectionHead key="h-ready" style={s.head} title="Can be done now" count={ready.length} />
      {ready.length === 0 && <Quiet key="none-ready">{tr('Nothing is ready. Everything is done, blocked or unassigned.')}</Quiet>}
      {ready.map((it) => row(it.task, { ratio: it.progress?.ratio ?? null }))}
      {blocked.length > 0 && <SectionHead key="h-blocked" style={s.head} title="Blocked" count={blocked.length} />}
      {blocked.map((b) => row(b.task, { blocked: true, warn: waitsFor(b.task, facts, b.blockedBy) }))}
      {loose.length > 0 && <SectionHead key="h-loose" style={s.head} title={tr('Unassigned')} count={loose.length} />}
      {loose.map((t) => row(t, { home: false }))}
      {done.length > 0 && <SectionHead key="h-done" style={s.head} title="Done today" count={done.length} />}
      {done.map((d) => row(d.task, { side: d.consumedMinutes > 0 ? hm(d.consumedMinutes) : undefined }))}
    </PageList>
  );
}

const Quiet = ({ children }: { children: string }) => (
  <Txt v="body" color={C.dim} style={s.quiet}>
    {children}
  </Txt>
);

// ── by date ──────────────────────────────────────────────────────────────────

const ORDERS = ['due', 'new', 'all'] as const;
const dateOrder = choicePref('prisms.mobile.tasks.dates', ORDERS, 'due');

function ByDate() {
  const { tree, today } = useTaskFacts();
  const hydrated = useIsHydrated();
  const row = useTaskRow();
  const order = dateOrder.use();
  const tasks = useMemo(() => {
    const all = [...tree.byId.values()].filter((n) => n.node_type === 'task' || n.node_type === 'activity');
    return order === 'all' ? all : all.filter((t) => t.completed_at === null);
  }, [tree, order]);
  const groups = useMemo(() => (order === 'due' ? byDue(tasks, today, isUniversallyPinned) : []), [tasks, today, order]);
  const newest = useMemo(() => (order === 'due' ? [] : pinnedNewest(tasks)), [tasks, order]);
  if (!hydrated && tasks.length === 0) return <Waiting />;
  return (
    <PageList testID="tasks-dates">
      <ChipStrip key="order">
        <Chip label="Due first" on={order === 'due'} onPress={() => (haptic.tick(), dateOrder.set('due'))} testID="dates-due" />
        <Chip label="Newest first" on={order === 'new'} onPress={() => (haptic.tick(), dateOrder.set('new'))} testID="dates-new" />
        <Chip label="With finished ones" on={order === 'all'} onPress={() => (haptic.tick(), dateOrder.set('all'))} testID="dates-all" />
      </ChipStrip>
      {tasks.length === 0 && <Empty key="none" text={tr('No open tasks.')} />}
      {groups.flatMap((g) => [<SectionHead key={`h-${g.key}`} style={s.head} title={DUE_LABEL[g.key]} count={g.tasks.length} />, ...g.tasks.map((t) => row(t))])}
      {newest.map((t) => row(t))}
    </PageList>
  );
}

// ── closed ───────────────────────────────────────────────────────────────────

function Closed() {
  const [kind, setKind] = useState<'done' | 'deleted' | 'archived'>('done');
  const { archivedCount } = useArchive();
  const at = kind === 'archived' && archivedCount === 0 ? 'done' : kind;
  const chips = (
    <ChipStrip key="kind">
      <Chip label="Finished" on={at === 'done'} onPress={() => (haptic.tick(), setKind('done'))} testID="closed-done" />
      <Chip label="Deleted" on={at === 'deleted'} onPress={() => (haptic.tick(), setKind('deleted'))} testID="closed-deleted" />
      {archivedCount > 0 && <Chip label="Archived" on={at === 'archived'} onPress={() => (haptic.tick(), setKind('archived'))} testID="closed-archived" />}
    </ChipStrip>
  );
  return at === 'done' ? <Finished chips={chips} /> : at === 'deleted' ? <Deleted chips={chips} /> : <Archived chips={chips} />;
}

function Finished({ chips }: { chips: ReactNode }) {
  const { facts, today } = useTaskFacts();
  const row = useTaskRow();
  const done = useCompletedTasks();
  const days = useMemo(() => {
    const out: { day: string; items: typeof done }[] = [];
    for (const d of done) {
      const day = bucketDate(Date.parse(d.task.completed_at!) as never, facts.dayResetHour, facts.timezone);
      const last = out.at(-1);
      if (last?.day === day) last.items.push(d);
      else out.push({ day, items: [d] });
    }
    return out;
  }, [done, facts.dayResetHour, facts.timezone]);
  return (
    <PageList testID="tasks-finished">
      {chips}
      {done.length === 0 && <Empty key="none" text={tr('Finished tasks show up here, day by day.')} />}
      {days.flatMap((d) => [
        <SectionHead key={`h-${d.day}`} style={s.head} title={dayWord(d.day, today)} count={d.items.length} />,
        ...d.items.map((i) => row(i.task, { side: i.consumedMinutes > 0 ? hm(i.consumedMinutes) : undefined, sub: i.unfocused ? tr('Not part of a project') : undefined })),
      ])}
    </PageList>
  );
}

/** Holds the stream deletions from other devices arrive on, while this is on screen. */
function useDeletedStream(): boolean {
  const db = usePowerSync() as unknown as StreamSubscriber;
  const [here, setHere] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    let sub: StreamSubscription | null = null;
    db.syncStream(HISTORY_STREAM)
      .subscribe({ ttl: 3600, priority: 3 })
      .then(async (x) => {
        if (abort.signal.aborted) return x.unsubscribe();
        sub = x;
        await x.waitForFirstSync(abort.signal);
        if (!abort.signal.aborted) setHere(true);
      })
      .catch(() => undefined);
    return () => {
      abort.abort();
      sub?.unsubscribe();
    };
  }, [db]);
  return here;
}

function Deleted({ chips }: { chips: ReactNode }) {
  const { now, today, facts } = useTaskFacts();
  const commands = useCmd();
  const all = useDeletedStream();
  const connected = useStatus().connected;
  // opening the stream drops the line for a moment: only say "offline" once it stays down
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setWaited(true), 4000);
    return () => clearTimeout(timer);
  }, []);
  const items = useRecentlyDeleted(now);
  return (
    <PageList testID="tasks-deleted">
      {chips}
      <Quiet key="note">{!all && !connected && waited ? 'Offline: showing what was deleted on this phone.' : `Kept for ${RECENTLY_DELETED_DAYS} days.`}</Quiet>
      {items.length === 0 && <Empty key="none" text={tr('No task was deleted lately.')} />}
      {items.map((d) => (
        <View key={d.task.id} style={s.closedRow} testID={`deleted-${d.task.id}`}>
          <View style={s.grow}>
            <Txt v="bodyMedium" color={C.dim} numberOfLines={2}>
              {d.task.title}
            </Txt>
            <Txt v="small" numberOfLines={1}>
              {[d.projectTitle, dayWord(bucketDate(Date.parse(d.deletedAt) as never, facts.dayResetHour, facts.timezone), today)].filter(Boolean).join(' · ')}
            </Txt>
          </View>
          <Btn title="Restore" small onPress={() => (haptic.tick(), void attempt(() => commands.restore(d.task.id)))} testID={`restore-${d.task.id}`} />
        </View>
      ))}
    </PageList>
  );
}

function useArchive() {
  const full = useFullNodeTree();
  return useMemo(() => {
    const roadmaps = archivedTaskGroups(full);
    const decisions = decisionArchiveGroups(full);
    const aside = asideGroups(full);
    return { roadmaps, decisions, aside, archivedCount: roadmaps.length + decisions.length + aside.length };
  }, [full]);
}

/** When a roadmap left the lists: "archived 24 Dec", or "ran out 20 Dec" for one that was only for a while. */
function goneSince(roadmap: Node, facts: FactContext, today: string): string {
  const until = roadmapExpiresOn(roadmap);
  if (until !== null && isExpiredRoadmap(roadmap, today)) return `ran out ${dayText(until, today, true)}`;
  const at = roadmapArchivedAt(roadmap);
  return at ? `archived ${dayText(bucketDate(at, facts.dayResetHour, facts.timezone), today, true)}` : 'archived';
}

function Archived({ chips }: { chips: ReactNode }) {
  const terms = useTerms();
  const commands = useCmd();
  const { today, tree, facts } = useTaskFacts();
  const { roadmaps, decisions, aside } = useArchive();
  const line = (key: string, title: string, sub: string | undefined, count: string, action: string, onPress: () => void, hex: string | null) => (
    <View key={key} style={s.closedRow} testID={`archived-${key}`}>
      {hex && <VisionMark hex={hex} scale={1.1} />}
      <View style={s.grow}>
        <Txt v="bodyMedium" numberOfLines={2}>
          {title}
        </Txt>
        {sub && (
          <Txt v="small" numberOfLines={1}>
            {sub}
          </Txt>
        )}
        <Txt v="small" numberOfLines={2}>
          {count}
        </Txt>
      </View>
      <Btn title={action} small onPress={onPress} testID={`unarchive-${key}`} />
    </View>
  );
  const counts = (projects: number, tasks: number) => `${plural(projects, 'project')}, ${plural(tasks, 'task')}`;
  return (
    <PageList testID="tasks-archived">
      {chips}
      {aside.length > 0 && <SectionHead key="h-a" style={s.head} title="Set aside" count={aside.length} />}
      {aside.map((g) => {
        const vision = projectVision(tree, g.project.id);
        return line(g.project.id, g.project.title, undefined, `${plural(g.tasks.length, 'task')}${g.until ? ` · back ${dayText(g.until, today, true)}` : ''}`, 'Bring back', () => void attempt(() => commands.bringProjectBack(g.project.id)), vision ? visionHex(visionColorOf(vision)) : null);
      })}
      {roadmaps.length > 0 && <SectionHead key="h-r" style={s.head} title={terms.roadmap.many} count={roadmaps.length} />}
      {roadmaps.map((g) =>
        line(g.roadmap.id, g.roadmap.title, g.vision?.title, `${counts(g.projects, g.tasks.length)} · ${goneSince(g.roadmap, facts, today)}`, 'Restore', () => void attempt(() => commands.restoreRoadmap(g.roadmap.id)), g.vision ? visionHex(visionColorOf(g.vision)) : null),
      )}
      {decisions.length > 0 && <SectionHead key="h-d" style={s.head} title="Paths not taken" count={decisions.length} />}
      {decisions.map((g) => {
        const vision = g.projects[0] ? projectVision(tree, g.roadmap.id) : null;
        return line(`${g.roadmap.id}-${g.decisionId}`, g.path, g.question, counts(g.projects.length, g.tasks.length), 'Reopen', () => void attempt(() => commands.reopenRoadmapDecision(g.roadmap.id, g.decisionId)), vision ? visionHex(visionColorOf(vision)) : null);
      })}
    </PageList>
  );
}

const s = StyleSheet.create({
  grow: { flex: 1, gap: 2 },
  head: { marginTop: 12 },
  headBtn: { marginRight: -8, marginVertical: -4 },
  quiet: { paddingVertical: 10 },
  closedRow: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 62, paddingVertical: 8 },
});
