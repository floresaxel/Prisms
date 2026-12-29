/**
 * Projects screen (Plan › Projects) — the projects themselves (never their task
 * checklists), through five tabs (the completion landscape lives on Analytics,
 * inside the Project completion card):
 *
 *   • Gallery    a card per project, grouped by vision or state.
 *   • Timeline   project windows on a calendar, with milestones and the now line.
 *   • Outline    vision → roadmap → outcome → the projects delivering it.
 *   • List       a row per project: what it delivers, state, progress, what it
 *                waits on, size, time logged, due date.
 *   • Decisions  what to work on first: projects scored, dated at so many hours a
 *                week, and put in an order the priority lists follow.
 *
 * The page works like the rest of Prisms: the tabs sit in the tab row and blur
 * across on a switch (the filter row rides inside the panel, so it blurs with
 * it); clicking a project anywhere opens its details card — the same centred
 * card a task opens — where every part of the project can be edited.
 *
 * Task templates live here and nowhere else (components/TaskTemplates.tsx): the
 * Templates button opens them all to edit; Outline, List and a project's details
 * keep a task as one, and add a task from one.
 */
import { useEffect, useMemo, useState } from 'react';

import {
  asEpochMillis,
  childrenOf,
  currentRoadmapOf,
  initialSortOrder,
  isArchivedRoadmap,
  roadmapArchivedAt,
  sortOrderBetween,
  type Instant,
} from '@prisms/core';
import {
  Ic,
  Skeleton,
  taskTemplatesOf,
  useCommands,
  useProjectPriorities,
  useDependencyEdges,
  useArchivedNodeIds,
  useFactContext,
  useFullNodeTree,
  useTaskLoggedMinutes,
  useIsHydrated,
  useNodeTree,
  useProjectLoggedMinutes,
  visionColorOf,
  visionHex,
  type CommandContext,
} from '@prisms/ui';

import { TabBar, useHashTab, type TabSpec } from '../components/HashTabs';
import { NewProjectDialog, type NewProjectPayload } from '../components/NewProjectDialog';
import { PageActions, PageHead } from '../components/PageHead';
import { Term } from '../components/Term';
import { lower, plural, tr } from '../terms';
import { ProjectDetailPanel } from '../components/ProjectDetailPanel';
import { ProjectGallery, type GalleryGroupMode } from '../components/ProjectGallery';
import { ProjectList, ProjectOutline } from '../components/ProjectOutlineList';
import { ProjectTimeline } from '../components/ProjectTimeline';
import { useRunningTaskIds } from '../components/RunningDot';
import { TaskTemplatesDialog, type TemplateTools } from '../components/TaskTemplates';
import { VisionMark } from '../components/VisionMark';
import { buildProjectsPortfolio, filterProjects, type ProjectStanding } from '../projects-model';
import { decisionArchiveGroups } from '../archive-lists';
import { archivedLabel, restoreLabel } from '../roadmap-term';
import { useTodayDate } from '../use-today-date';
import { shortMinutes } from '../vision-shape';
import { DecisionBoard } from './DecisionBoard';

const TABS: readonly TabSpec[] = [
  { key: 'gallery', label: 'Gallery', icon: 'grid' },
  { key: 'timeline', label: 'Timeline', icon: 'gantt' },
  { key: 'outline', label: 'Outline', icon: 'outline' },
  { key: 'list', label: 'List', icon: 'list' },
  { key: 'decisions', label: 'Decisions', icon: 'scale' },
];

/** What the standing filter can show: the live projects by standing, or the archive. */
type StandingFilter = 'all' | 'open' | ProjectStanding | 'archived';

const STANDING_FILTERS: readonly { value: StandingFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'open', label: 'Open' },
  { value: 'active', label: 'In progress' },
  { value: 'blocked', label: 'Blocked' },
  { value: 'ready', label: 'Ready' },
  { value: 'done', label: 'Finished' },
];

const GROUP_MODES: readonly { value: GalleryGroupMode; label: string }[] = [
  { value: 'vision', get label() {
    return tr('Vision');
  } },
  { value: 'standing', label: 'State' },
  { value: 'none', label: 'None' },
];

export function Projects({
  ctx,
  onNavigate,
}: {
  ctx: CommandContext;
  onNavigate?: (href: string) => void;
}) {
  const [tab, selectTab, panelRef] = useHashTab(TABS, 'gallery');
  const tree = useNodeTree();
  const edges = useDependencyEdges();
  const factContext = useFactContext();
  const commands = useCommands(ctx);
  const hydrated = useIsHydrated();
  const loggedMinutes = useProjectLoggedMinutes();
  const taskLoggedMinutes = useTaskLoggedMinutes();
  const runningTaskIds = useRunningTaskIds();
  const priorities = useProjectPriorities();
  const todayDate = useTodayDate();

  const [now, setNow] = useState<Instant>(() => asEpochMillis(Date.now()));
  useEffect(() => {
    const t = setInterval(() => setNow(asEpochMillis(Date.now())), 60_000);
    return () => clearInterval(t);
  }, []);

  // The archive: projects of archived roadmaps (graph/archive.ts). They are not in
  // `tree` — nor in any list or picker — so they are read back from the full tree,
  // as are the tasks of a project set aside.
  const fullTree = useFullNodeTree();
  const archivedIds = useArchivedNodeIds();

  const portfolio = useMemo(
    () =>
      buildProjectsPortfolio({
        tree,
        full: fullTree,
        edges,
        loggedMinutes,
        runningTaskIds,
        priorities,
        todayDate,
        factContext,
        now,
      }),
    [tree, fullTree, edges, loggedMinutes, runningTaskIds, priorities, todayDate, factContext, now],
  );

  // Filters & view state
  const [visionFilter, setVisionFilter] = useState<string>('');
  const [standingFilter, setStandingFilter] = useState<StandingFilter>('all');

  // (the archive is worked out only while it is what is shown)
  const archivePortfolio = useMemo(
    () =>
      archivedIds.size === 0 || standingFilter !== 'archived'
        ? null
        : buildProjectsPortfolio({ tree: fullTree, edges, loggedMinutes, runningTaskIds, priorities, todayDate }),
    [archivedIds, standingFilter, fullTree, edges, loggedMinutes, runningTaskIds, priorities, todayDate],
  );
  const anyArchivedProject = useMemo(() => [...archivedIds].some((id) => fullTree.byId.get(id)?.node_type === 'project'), [archivedIds, fullTree]);
  const archivedProjects = useMemo(
    () => archivePortfolio?.projects.filter((p) => archivedIds.has(p.id)) ?? [],
    [archivePortfolio, archivedIds],
  );
  const archivedRoadmaps = useMemo(
    () =>
      [...fullTree.byId.values()]
        .filter((n) => isArchivedRoadmap(n))
        .sort((a, b) => (roadmapArchivedAt(b)! < roadmapArchivedAt(a)! ? -1 : 1)),
    [fullTree],
  );
  /** Paths a roadmap decision didn't take (archive-lists.ts): reopened from here, or from their roadmap. */
  const decidedOut = useMemo(() => (archivedIds.size === 0 ? [] : decisionArchiveGroups(fullTree)), [archivedIds, fullTree]);
  /** There is an archive to show (a project set aside hides its tasks, but is not in it). */
  const anyArchived = anyArchivedProject || archivedRoadmaps.length > 0;
  const inArchive = standingFilter === 'archived' && archivePortfolio !== null && anyArchived;
  // the archive goes away when its last roadmap is restored, "Set aside" when the last project is back: every project again
  useEffect(() => {
    if ((standingFilter === 'archived' && !anyArchived) || (standingFilter === 'aside' && portfolio.totals.aside === 0)) setStandingFilter('all');
  }, [standingFilter, anyArchived, portfolio.totals.aside]);
  /** What the views show: the live portfolio, or the archive's. */
  const shown = inArchive ? archivePortfolio : portfolio;
  const [tagFilter, setTagFilter] = useState<string>('');
  const [query, setQuery] = useState<string>('');
  const [groupBy, setGroupBy] = useState<GalleryGroupMode>('vision');

  // The project whose details card is open (`?p=<id>` opens one on arrival)
  const [selectedId, setSelectedId] = useState<string | null>(() => {
    try {
      return new URLSearchParams(window.location.search).get('p');
    } catch {
      return null;
    }
  });
  const selected = selectedId ? (shown.byId.get(selectedId) ?? null) : null;

  // Create-project dialog state
  const [creating, setCreating] = useState(false);
  const [defaultRoadmapId, setDefaultRoadmapId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Task templates: the dialog (and which one it opens on), and what the views use
  const templates = useMemo(() => taskTemplatesOf(tree), [tree]);
  const [managing, setManaging] = useState<{ open: boolean; id: string | null }>({ open: false, id: null });
  const templating = useMemo<TemplateTools>(
    () => ({
      templates,
      add: (templateId, projectId) => commands.addFromTemplate(templateId, projectId),
      save: (taskId) => commands.saveTaskAsTemplate(taskId),
      manage: (id) => setManaging({ open: true, id: id ?? null }),
    }),
    [templates, commands],
  );
  const openProjects = useMemo(() => portfolio.projects.filter((p) => p.standing !== 'done'), [portfolio.projects]);

  // With a vision picked in the filter, a new project goes to that vision's current roadmap.
  const openCreate = (roadmapId?: string | null) => {
    setDefaultRoadmapId(roadmapId ?? (visionFilter ? (currentRoadmapOf(tree, visionFilter)?.id ?? null) : null));
    setCreating(true);
  };

  async function handleCreateProject(values: NewProjectPayload) {
    if (busy) return;
    setBusy(true);
    try {
      const last = childrenOf(tree, values.roadmapId).at(-1)?.sort_order ?? null;
      const sortOrder = last === null ? initialSortOrder() : sortOrderBetween(last, null);
      const id = await commands.createProject({
        roadmapId: values.roadmapId,
        title: values.title,
        sortOrder,
        description: values.description,
        startDate: values.startDate,
        dueDate: values.dueDate,
        estimateMinutes: values.estimateMinutes,
        attributes: values.attributes,
      });
      setCreating(false);
      setSelectedId(id);
    } finally {
      setBusy(false);
    }
  }

  const filtered = useMemo(
    () =>
      filterProjects(inArchive ? archivedProjects : portfolio.projects, {
        visionId: visionFilter || null,
        standing: inArchive || standingFilter === 'archived' ? 'all' : standingFilter,
        tag: tagFilter || null,
        query,
      }),
    [inArchive, archivedProjects, portfolio.projects, visionFilter, standingFilter, tagFilter, query],
  );

  /** What the Outline and List task drop-downs read for each task. */
  const taskFacts = useMemo(() => ({ ctx: factContext, now, loggedMinutes: taskLoggedMinutes }), [factContext, now, taskLoggedMinutes]);

  /** Where the rows and the card read tasks from: those of a project set aside are only in the full tree. */
  const nodes = inArchive || portfolio.totals.aside > 0 ? fullTree : tree;
  /** The end of the tab row, where the Decisions tab puts its own controls. */
  const [toolSlot, setToolSlot] = useState<HTMLDivElement | null>(null);

  const hasFilters = Boolean(visionFilter || standingFilter !== 'all' || tagFilter || query.trim());
  const open = (id: string) => setSelectedId(id);

  if (portfolio.totals.total === 0 && !hydrated) {
    return <Skeleton testId="projects-skeleton" rows={4} />;
  }

  return (
    <section className="px-pj" data-testid="projects-screen">
      <PageHead>
        <h1>
          <Term of={(t) => t.project.many} />
        </h1>
        {portfolio.totals.total > 0 && (
          <span className="px-page-sub" data-testid="pj-summary">
            {plural(portfolio.totals.total, 'project')}
            {portfolio.totals.active > 0 && ` · ${portfolio.totals.active} in progress`}
            {portfolio.totals.blocked > 0 && ` · ${portfolio.totals.blocked} blocked`}
            {portfolio.totals.aside > 0 && ` · ${portfolio.totals.aside} set aside`}
            {portfolio.totals.done > 0 && ` · ${portfolio.totals.done} finished`}
            {portfolio.totals.loggedMinutes > 0 && ` · ${shortMinutes(portfolio.totals.loggedMinutes)} logged`}
          </span>
        )}
        <PageActions>
          <button type="button" className="px-btn" data-testid="pj-templates-btn" aria-haspopup="dialog" onClick={() => templating.manage()}>
            <Ic name="layers" /> {tr('Task templates')}
          </button>
          <button
            type="button"
            className="px-btn px-btn--primary"
            data-testid="pj-new-btn"
            disabled={busy}
            onClick={() => openCreate()}
          >
            <Ic name="plus" /> New <Term of={(t) => lower(t.project.one)} />
          </button>
        </PageActions>
      </PageHead>

      <div className="px-tabs-row">
        <TabBar tabs={TABS} active={tab} onSelect={selectTab} />
        {tab === 'decisions' && <div className="px-tabs-tools" ref={setToolSlot} />}
      </div>

      <div ref={panelRef} role="tabpanel" className="px-pj-stage">
        {tab !== 'decisions' && (portfolio.totals.total > 0 || anyArchivedProject) && (
          <div className="px-pj-filters" data-testid="pj-filters">
            <div className="px-vd-units" role="radiogroup" aria-label={tr('Show projects')}>
              {[
                ...STANDING_FILTERS,
                ...(portfolio.totals.aside > 0 ? [{ value: 'aside' as const, label: 'Set aside' }] : []),
                ...(anyArchived ? [{ value: 'archived' as const, label: 'Archived' }] : []),
              ].map((s) => (
                <button
                  key={s.value}
                  type="button"
                  role="radio"
                  aria-checked={standingFilter === s.value}
                  className={`px-vd-unit${standingFilter === s.value ? ' px-vd-unit--on' : ''}`}
                  data-testid={`pj-filter-standing-${s.value}`}
                  onClick={() => setStandingFilter(s.value)}
                >
                  {s.label}
                </button>
              ))}
            </div>

            {portfolio.visions.length > 1 && (
              <div className="px-pj-chips" role="group" aria-label={tr('Vision')}>
                {portfolio.visions.map((v) => {
                  const on = visionFilter === v.id;
                  return (
                    <button
                      key={v.id}
                      type="button"
                      className={`px-pj-chip${on ? ' px-pj-chip--on' : ''}`}
                      aria-pressed={on}
                      data-testid={`pj-filter-vision-${v.id}`}
                      onClick={() => setVisionFilter(on ? '' : v.id)}
                    >
                      <VisionMark hex={visionHex(visionColorOf(v))} />
                      {v.title}
                    </button>
                  );
                })}
              </div>
            )}

            {portfolio.allTags.length > 0 && (
              <div className="px-pj-chips" role="group" aria-label="Tag">
                {portfolio.allTags.slice(0, 8).map((t) => {
                  const on = tagFilter === t;
                  return (
                    <button
                      key={t}
                      type="button"
                      className={`px-pj-chip${on ? ' px-pj-chip--on' : ''}`}
                      aria-pressed={on}
                      data-testid={`pj-filter-tag-${t}`}
                      onClick={() => setTagFilter(on ? '' : t)}
                    >
                      #{t}
                    </button>
                  );
                })}
              </div>
            )}

            {hasFilters && (
              <button
                type="button"
                className="px-btn px-btn--sm px-btn--ghost"
                data-testid="pj-clear-filters"
                onClick={() => {
                  setVisionFilter('');
                  setStandingFilter('all');
                  setTagFilter('');
                  setQuery('');
                }}
              >
                Reset
              </button>
            )}

            <span className="px-grow" />

            {tab === 'gallery' && (
              <div className="px-pj-group-by">
                <span>Group</span>
                <div className="px-vd-units" role="radiogroup" aria-label={tr('Group projects by')} data-testid="pj-groupby">
                  {GROUP_MODES.map((g) => (
                    <button
                      key={g.value}
                      type="button"
                      role="radio"
                      aria-checked={groupBy === g.value}
                      className={`px-vd-unit${groupBy === g.value ? ' px-vd-unit--on' : ''}`}
                      data-testid={`pj-groupby-${g.value}`}
                      onClick={() => setGroupBy(g.value)}
                    >
                      {g.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <label className="px-pj-search">
              <Ic name="search" />
              <input
                type="search"
                data-testid="pj-search"
                aria-label={tr('Find a project')}
                placeholder={tr('Find a project')}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
          </div>
        )}

        {tab !== 'decisions' && inArchive && (
          <div className="px-pj-archive" data-testid="pj-archive">
            <p>
              <Ic name="archive" />
              {tr('Projects of archived roadmaps, and of paths a roadmap decision didn’t take. They and their tasks stay out of your lists and the projects you can assign to, until their roadmap is restored or the decision reopened.')}
            </p>
            {archivedRoadmaps.map((r) => (
              <div key={r.id} className="px-pj-archive-row" data-testid={`pj-archive-${r.id}`}>
                <b>{r.title}</b>
                <span>
                  {archivedLabel(r, todayDate)} ·{' '}
                  {((n) => `${n} ${tr(n === 1 ? 'project' : 'projects')}`)(archivedProjects.filter((p) => p.roadmap?.id === r.id).length)}
                </span>
                {onNavigate && (
                  <button type="button" className="px-btn px-btn--sm px-btn--ghost" data-testid={`pj-archive-open-${r.id}`} onClick={() => onNavigate(`/roadmap#${r.id}`)}>
                    <Ic name="route" /> {tr('Open roadmap')}
                  </button>
                )}
                <button type="button" className="px-btn px-btn--sm" data-testid={`pj-archive-restore-${r.id}`} onClick={() => void commands.restoreRoadmap(r.id)}>
                  {restoreLabel(r, todayDate)}
                </button>
              </div>
            ))}
            {decidedOut.map((g) => (
              <div key={`${g.roadmap.id}:${g.decisionId}`} className="px-pj-archive-row" data-testid={`pj-archive-decision-${g.decisionId}`}>
                <b>{g.path}</b>
                <span>
                  not taken at “{g.question}” · {g.roadmap.title} · {g.projects.length} {tr(g.projects.length === 1 ? 'project' : 'projects')}
                </span>
                {onNavigate && (
                  <button type="button" className="px-btn px-btn--sm px-btn--ghost" onClick={() => onNavigate(`/roadmap#${g.roadmap.id}`)}>
                    <Ic name="route" /> {tr('Open roadmap')}
                  </button>
                )}
                <button type="button" className="px-btn px-btn--sm" data-testid={`pj-archive-reopen-${g.decisionId}`} onClick={() => void commands.reopenRoadmapDecision(g.roadmap.id, g.decisionId)}>
                  Reopen decision
                </button>
              </div>
            ))}
          </div>
        )}
        {tab === 'decisions' ? (
          <DecisionBoard ctx={ctx} portfolio={portfolio} tree={nodes} toolSlot={toolSlot} onOpenProject={open} blocked={selected !== null || managing.open || creating} />
        ) : portfolio.totals.total === 0 && !inArchive ? (
          <div className="px-rm-empty px-pj-empty" data-testid="projects-empty">
            <p>
              {tr('No projects yet. A project sits under a roadmap, has a clear finish line and a window, and gathers the work that moves a vision forward.')}
            </p>
            {portfolio.roadmaps.length > 0 ? (
              <button
                type="button"
                className="px-btn px-btn--primary"
                data-testid="pj-empty-new-btn"
                disabled={busy}
                onClick={() => openCreate()}
              >
                <Ic name="plus" /> New <Term of={(t) => lower(t.project.one)} />
              </button>
            ) : (
              onNavigate && (
                <button
                  type="button"
                  className="px-btn px-btn--primary"
                  onClick={() => onNavigate(portfolio.visions.length === 0 ? '/vision' : '/roadmap')}
                >
                  <Ic name={portfolio.visions.length === 0 ? 'pentagon' : 'route'} />
                  {portfolio.visions.length === 0 ? tr('Create a vision first') : tr('Create a roadmap first')}
                </button>
              )
            )}
          </div>
        ) : (
          <>
            {tab === 'gallery' && (
              <ProjectGallery
                projects={filtered}
                visions={shown.visions}
                roadmaps={shown.roadmaps}
                groupBy={groupBy}
                selectedId={selected?.id ?? null}
                todayDate={todayDate}
                onSelect={open}
                onAddInVision={(rid) => openCreate(rid)}
              />
            )}
            {tab === 'timeline' && (
              <ProjectTimeline projects={filtered} todayDate={todayDate} selectedId={selected?.id ?? null} onSelect={open} />
            )}
            {tab === 'outline' && (
              <ProjectOutline
                projects={filtered}
                all={shown.projects}
                visions={shown.visions}
                roadmaps={shown.roadmaps}
                nodes={nodes}
                facts={taskFacts}
                templating={inArchive ? undefined : templating}
                todayDate={todayDate}
                selectedId={selected?.id ?? null}
                onSelect={open}
                onOpenRoadmap={onNavigate ? (id) => onNavigate(`/roadmap#${id}`) : undefined}
              />
            )}
            {tab === 'list' && (
              <ProjectList
                projects={filtered}
                byId={shown.byId}
                nodes={nodes}
                facts={taskFacts}
                templating={inArchive ? undefined : templating}
                todayDate={todayDate}
                selectedId={selected?.id ?? null}
                onSelect={open}
              />
            )}
          </>
        )}
      </div>

      {/* The project's details card: opens over the page from anywhere on the tab */}
      <ProjectDetailPanel
        project={selected}
        portfolio={shown}
        tree={inArchive || selected?.standing === 'aside' ? fullTree : tree}
        todayDate={todayDate}
        commands={commands}
        onSelectProject={open}
        onClose={() => setSelectedId(null)}
        onNavigate={onNavigate}
        templating={inArchive ? undefined : templating}
      />

      <TaskTemplatesDialog
        open={managing.open}
        startId={managing.id}
        templates={templates}
        projects={openProjects}
        commands={commands}
        onClose={() => setManaging((m) => ({ ...m, open: false }))}
      />

      <NewProjectDialog
        open={creating}
        busy={busy}
        visions={portfolio.visions}
        roadmaps={portfolio.roadmaps}
        defaultRoadmapId={defaultRoadmapId}
        onClose={() => setCreating(false)}
        onCreate={(values) => void handleCreateProject(values)}
        onNavigate={onNavigate}
      />
    </section>
  );
}
