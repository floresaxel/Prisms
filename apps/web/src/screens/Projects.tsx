/**
 * Projects screen (Plan › Projects) — a project-first workspace presenting the
 * PROJECTS themselves (never task checklists) across four visual lenses:
 *
 *   • Gallery    sculptural project cards with pentagon progress emblems,
 *                vision grouping, brief / done-when, effort & date windows,
 *                milestone checkpoint beads, tags and dependencies.
 *   • Landscape  interactive 2D Pentagon Field plotting every project by
 *                completion vs. remaining effort / logged time / leverage,
 *                with hover dependency arcs and quadrant landmarks.
 *   • Timeline   calendar runway of project spans with completion-vs-today
 *                progress fills, milestone diamonds, and an undated dock.
 *   • Decisions  weighted project priority matrix (clicking any project opens
 *                its details panel).
 *
 * Clicking any project anywhere opens the sticky Project Details Editor beside
 * the stage where every project attribute, date, budget, milestone, roadmap
 * placement, dependency, tag, and link can be edited live offline.
 */
import { useEffect, useMemo, useState } from 'react';

import {
  asEpochMillis,
  childrenOf,
  initialSortOrder,
  sortOrderBetween,
  type Instant,
} from '@prisms/core';
import {
  Ic,
  Skeleton,
  useCommands,
  useDecisionBoards,
  useDependencyEdges,
  useFactContext,
  useIsHydrated,
  useNodeTree,
  useProjectLoggedMinutes,
  visionColorOf,
  visionHex,
  type CommandContext,
} from '@prisms/ui';

import { TabBar, useHashTab, type TabSpec } from '../components/HashTabs';
import { NewProjectDialog, type NewProjectPayload } from '../components/NewProjectDialog';
import { ProjectDetailPanel } from '../components/ProjectDetailPanel';
import { ProjectGallery, type GalleryGroupMode } from '../components/ProjectGallery';
import { ProjectLandscape } from '../components/ProjectLandscape';
import { ProjectTimeline } from '../components/ProjectTimeline';
import { useRunningTaskIds } from '../components/RunningDot';
import { VisionMark } from '../components/VisionMark';
import {
  buildProjectsPortfolio,
  filterProjects,
  type ProjectStanding,
} from '../projects-model';
import { useTodayDate } from '../use-today-date';
import { shortMinutes } from '../vision-shape';
import { DecisionBoard } from './DecisionBoard';

const TABS: readonly TabSpec[] = [
  { key: 'gallery', label: 'Gallery', icon: 'grid' },
  { key: 'landscape', label: 'Landscape', icon: 'scatter' },
  { key: 'timeline', label: 'Timeline', icon: 'gantt' },
  { key: 'decisions', label: 'Decisions', icon: 'scale' },
];

const STANDING_FILTERS: readonly { value: 'all' | 'open' | ProjectStanding; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'open', label: 'Open' },
  { value: 'active', label: 'In motion' },
  { value: 'blocked', label: 'Blocked' },
  { value: 'ready', label: 'Ready' },
  { value: 'done', label: 'Finished' },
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
  const runningTaskIds = useRunningTaskIds();
  const boards = useDecisionBoards();
  const todayDate = useTodayDate();

  const [now, setNow] = useState<Instant>(() => asEpochMillis(Date.now()));
  useEffect(() => {
    const t = setInterval(() => setNow(asEpochMillis(Date.now())), 60_000);
    return () => clearInterval(t);
  }, []);

  // Priority scores from the primary decision board, when one exists
  const priorityScores = useMemo(() => {
    const first = boards[0];
    if (!first) return undefined;
    return new Map(first.ranking.map((r) => [r.project.id, r.priority]));
  }, [boards]);

  const portfolio = useMemo(
    () =>
      buildProjectsPortfolio({
        tree,
        edges,
        loggedMinutes,
        runningTaskIds,
        priorityScores,
        todayDate,
        factContext,
        now,
      }),
    [tree, edges, loggedMinutes, runningTaskIds, priorityScores, todayDate, factContext, now],
  );

  // Filters & view state
  const [visionFilter, setVisionFilter] = useState<string>('');
  const [standingFilter, setStandingFilter] = useState<'all' | 'open' | ProjectStanding>('all');
  const [tagFilter, setTagFilter] = useState<string>('');
  const [query, setQuery] = useState<string>('');
  const [groupBy, setGroupBy] = useState<GalleryGroupMode>('vision');

  // Selected project for the Details Editor (supports ?p=<id> deep-linking)
  const [selectedId, setSelectedId] = useState<string | null>(() => {
    try {
      return new URLSearchParams(window.location.search).get('p');
    } catch {
      return null;
    }
  });
  const selected = selectedId ? (portfolio.byId.get(selectedId) ?? null) : null;

  // Close inspector on Escape when not inside an input/textarea/select
  useEffect(() => {
    if (!selected) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const el = document.activeElement;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT')) return;
      setSelectedId(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selected]);

  // Create-project dialog state
  const [creating, setCreating] = useState(false);
  const [defaultRoadmapId, setDefaultRoadmapId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const openCreate = (roadmapId?: string | null) => {
    setDefaultRoadmapId(roadmapId ?? null);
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
      filterProjects(portfolio.projects, {
        visionId: visionFilter || null,
        standing: standingFilter,
        tag: tagFilter || null,
        query,
      }),
    [portfolio.projects, visionFilter, standingFilter, tagFilter, query],
  );

  // Vision composition segments for the portfolio ribbon
  const visionSegments = useMemo(() => {
    if (portfolio.totals.total === 0) return [];
    const counts = new Map<string, { label: string; color: string; count: number }>();
    for (const p of portfolio.projects) {
      const key = p.vision?.id ?? '__none';
      const cur = counts.get(key) ?? {
        label: p.vision?.title ?? 'No vision',
        color: p.visionHex,
        count: 0,
      };
      cur.count += 1;
      counts.set(key, cur);
    }
    return [...counts.entries()].map(([id, v]) => ({
      id,
      ...v,
      pct: (v.count / portfolio.totals.total) * 100,
    }));
  }, [portfolio.projects, portfolio.totals.total]);

  const hasFilters = Boolean(visionFilter || standingFilter !== 'all' || tagFilter || query.trim());

  const newProjectBtn = (
    <button
      type="button"
      className="px-btn px-btn--primary"
      data-testid="pj-new-btn"
      disabled={busy}
      onClick={() => openCreate()}
    >
      <Ic name="plus" /> New project
    </button>
  );

  if (portfolio.totals.total === 0 && !hydrated) {
    return <Skeleton testId="projects-skeleton" rows={4} />;
  }

  return (
    <section className={`px-pj${selected ? ' px-pj--open' : ''}`} data-testid="projects-screen">
      <div className="px-pj-main">
        {/* Architectural Portfolio Header */}
        <header className="px-pj-head">
          <div className="px-pj-head-row">
            <div>
              <h1>Projects</h1>
              <p className="px-pj-sub" data-testid="pj-summary">
                {portfolio.totals.total === 0 ? (
                  'Your projects — shaped around visions, outcomes, and windows.'
                ) : (
                  <>
                    <strong>{portfolio.totals.total}</strong> project{portfolio.totals.total === 1 ? '' : 's'}
                    {' · '}
                    <span>{portfolio.totals.active} in motion</span>
                    {portfolio.totals.blocked > 0 && (
                      <>
                        {' · '}
                        <span className="px-pj-sub--warn">{portfolio.totals.blocked} blocked</span>
                      </>
                    )}
                    {' · '}
                    <span>{portfolio.totals.done} finished</span>
                    {portfolio.totals.loggedMinutes > 0 && (
                      <>
                        {' · '}
                        <span>{shortMinutes(portfolio.totals.loggedMinutes)} logged</span>
                      </>
                    )}
                  </>
                )}
              </p>
            </div>
            <div className="px-head-actions">{newProjectBtn}</div>
          </div>

          {/* Vision composition hairline */}
          {visionSegments.length > 0 && (
            <div className="px-pj-ribbon" aria-hidden="true">
              {visionSegments.map((seg) => (
                <span
                  key={seg.id}
                  style={{ width: `${seg.pct}%`, background: seg.color }}
                  title={`${seg.label}: ${seg.count} project${seg.count === 1 ? '' : 's'}`}
                />
              ))}
            </div>
          )}
        </header>

        {/* Empty workspace state */}
        {portfolio.totals.total === 0 ? (
          <div className="px-rm-empty px-pj-empty" data-testid="projects-empty">
            <p>
              No projects yet. A project lives under a roadmap, carries a clear finish line and window, and gathers the work
              that moves your vision forward.
            </p>
            {portfolio.roadmaps.length > 0 ? (
              newProjectBtn
            ) : (
              <div className="px-pj-empty-actions">
                {onNavigate && (
                  <button
                    type="button"
                    className="px-btn px-btn--primary"
                    onClick={() => onNavigate(portfolio.visions.length === 0 ? '/vision' : '/roadmap')}
                  >
                    <Ic name={portfolio.visions.length === 0 ? 'eye' : 'route'} />
                    {portfolio.visions.length === 0 ? 'Create a vision first' : 'Create a roadmap first'}
                  </button>
                )}
              </div>
            )}
          </div>
        ) : (
          <>
            {/* Lens Switcher + Controls */}
            <div className="px-pj-controls">
              <TabBar tabs={TABS} active={tab} onSelect={selectTab} />

              {tab !== 'decisions' && (
                <div className="px-pj-filters" data-testid="pj-filters">
                  {/* Vision pills */}
                  {portfolio.visions.length > 1 && (
                    <div className="px-pj-vision-pills" role="group" aria-label="Filter by vision">
                      <button
                        type="button"
                        className={`px-pj-vpill${visionFilter === '' ? ' px-pj-vpill--on' : ''}`}
                        onClick={() => setVisionFilter('')}
                      >
                        All visions
                      </button>
                      {portfolio.visions.map((v) => {
                        const hex = visionHex(visionColorOf(v));
                        const active = visionFilter === v.id;
                        return (
                          <button
                            key={v.id}
                            type="button"
                            className={`px-pj-vpill${active ? ' px-pj-vpill--on' : ''}`}
                            style={active ? { borderColor: hex, ['--pj-vc' as string]: hex } : undefined}
                            data-testid={`pj-filter-vision-${v.id}`}
                            onClick={() => setVisionFilter(active ? '' : v.id)}
                          >
                            <VisionMark hex={hex} />
                            <span>{v.title}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  <div className="px-pj-filter-row">
                    {/* Standing filter */}
                    <div className="px-vd-units px-pj-standing-seg" role="radiogroup" aria-label="Filter by standing">
                      {STANDING_FILTERS.map((s) => (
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

                    {/* Gallery group-by control */}
                    {tab === 'gallery' && (
                      <label className="px-pj-groupby">
                        <span>Group</span>
                        <select
                          aria-label="Group projects by"
                          data-testid="pj-groupby"
                          value={groupBy}
                          onChange={(e) => setGroupBy(e.target.value as GalleryGroupMode)}
                        >
                          <option value="vision">By vision</option>
                          <option value="standing">By standing</option>
                          <option value="none">No grouping</option>
                        </select>
                      </label>
                    )}

                    {/* Search input */}
                    <label className="px-pj-search">
                      <Ic name="search" />
                      <input
                        type="search"
                        data-testid="pj-search"
                        placeholder="Filter projects…"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                      />
                    </label>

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
                  </div>

                  {/* Quick tag filter strip when tags exist */}
                  {portfolio.allTags.length > 0 && (
                    <div className="px-pj-tag-strip">
                      <Ic name="tag" />
                      {portfolio.allTags.slice(0, 10).map((t) => (
                        <button
                          key={t}
                          type="button"
                          className={`px-pj-tag-btn${tagFilter === t ? ' px-pj-tag-btn--on' : ''}`}
                          onClick={() => setTagFilter(tagFilter === t ? '' : t)}
                        >
                          #{t}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Active Lens Stage */}
            <div ref={panelRef} role="tabpanel" className="px-pj-stage">
              {tab === 'gallery' && (
                <ProjectGallery
                  projects={filtered}
                  visions={portfolio.visions}
                  roadmaps={portfolio.roadmaps}
                  groupBy={groupBy}
                  selectedId={selected?.id ?? null}
                  todayDate={todayDate}
                  onSelect={(id) => setSelectedId((cur) => (cur === id ? null : id))}
                  onAddInVision={(rid) => openCreate(rid)}
                />
              )}
              {tab === 'landscape' && (
                <ProjectLandscape
                  projects={filtered}
                  links={portfolio.links}
                  selectedId={selected?.id ?? null}
                  onSelect={(id) => setSelectedId((cur) => (cur === id ? null : id))}
                />
              )}
              {tab === 'timeline' && (
                <ProjectTimeline
                  projects={filtered}
                  todayDate={todayDate}
                  selectedId={selected?.id ?? null}
                  onSelect={(id) => setSelectedId((cur) => (cur === id ? null : id))}
                />
              )}
              {tab === 'decisions' && (
                <DecisionBoard ctx={ctx} onSelectProject={(id) => setSelectedId(id)} />
              )}
            </div>
          </>
        )}
      </div>

      {/* Interactive Project Details Editor (opens when any project is clicked) */}
      {selected && (
        <ProjectDetailPanel
          key={selected.id}
          project={selected}
          portfolio={portfolio}
          tree={tree}
          todayDate={todayDate}
          commands={commands}
          onSelectProject={(id) => setSelectedId(id)}
          onClose={() => setSelectedId(null)}
          onNavigate={onNavigate}
        />
      )}

      {/* New Project Dialog */}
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
