/**
 * Dashboard › Project completion: how far along every project is, grouped under
 * its vision (in the vision's colour), closest to done first. Each row says how
 * many tasks are done and how much estimated time is left, so the card answers
 * "what can I close out next?". Finished projects fold into one line at the end.
 *
 * The Landscape view (`CompletionLandscape`, formerly a Plan › Projects tab)
 * plots the same projects by % done against time left or logged; the choice of
 * view is remembered on this device.
 *
 * The numbers come from `completionOverview` (pure, unit tested); "% done" is
 * core's completion (each task 1, split by its checklist steps), the same the
 * pentagons and Vision Shape show.
 */
import { useMemo, useState } from 'react';

import type { Node, TreeIndex } from '@prisms/core';
import { Ic, useProjectLoggedMinutes, visionColorOf, visionHex } from '@prisms/ui';

import { CompletionLandscape } from './CompletionLandscape';
import { completionOverview, hoursLeft, type ProjectProgress } from '../project-completion';
import { useStepsByTask } from '../task-steps';
import { PENTAGON_HEIGHT, PENTAGON_WIDTH, pentagonRing } from './pentagon';
import { ProjectDot } from './ProjectDot';
import { tr } from '../terms';

const VISION_MARK_VIEWBOX = `${-PENTAGON_WIDTH / 2} -1 ${PENTAGON_WIDTH} ${PENTAGON_HEIGHT}`;
const VISION_MARK_PATH = pentagonRing(1);

/** A solid pentagon in the vision's colour, like the vision chips elsewhere. */
function VisionMark({ colour }: { colour: string }) {
  return (
    <svg className="px-pdot" viewBox={VISION_MARK_VIEWBOX} style={{ fill: colour }} aria-hidden="true">
      <path d={VISION_MARK_PATH} />
    </svg>
  );
}

function visionColour(vision: Node | null): string {
  return vision ? visionHex(visionColorOf(vision)) : 'var(--px-faint)';
}

/** "3/8 tasks · 4.5h left" — the second half only while something is estimated. */
function rowMeta(p: ProjectProgress): string {
  if (p.state === 'empty') return tr('No tasks yet');
  const parts = [`${p.doneTasks}/${p.tasks}${tr(' task' + (p.tasks === 1 ? '' : 's'))}`];
  if (p.openMinutes > 0) parts.push(`${hoursLeft(p.openMinutes)} left`);
  return parts.join(' · ');
}

function rowTitle(p: ProjectProgress): string | undefined {
  if (p.openUnestimated === 0) return undefined;
  return `${p.openUnestimated}${tr(' open task')}${p.openUnestimated === 1 ? ' has' : 's have'} no estimate (not in the time left)`;
}

function ProjectRow({ p, tree }: { p: ProjectProgress; tree: TreeIndex }) {
  const colour = visionColour(p.vision);
  return (
    <li className="px-pc-row" data-state={p.state} data-testid={`completion-${p.project.id}`} title={rowTitle(p)}>
      <ProjectDot tree={tree} projectId={p.project.id} />
      <span className="px-pc-name">{p.project.title || tr('Untitled project')}</span>
      <span className="px-pc-meta">{rowMeta(p)}</span>
      <span className="px-pc-pct">{p.state === 'empty' ? '—' : `${p.label}%`}</span>
      <span
        className="px-pc-trk"
        role="progressbar"
        aria-label={`${p.project.title}: ${p.label}% done`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={p.label}
      >
        <span className="px-pc-fil" style={{ width: `${p.percent}%`, background: colour }} />
      </span>
    </li>
  );
}

type CompletionView = 'list' | 'landscape';
const VIEW_KEY = 'prisms.analytics.completion-view';

const VIEWS: readonly { value: CompletionView; label: string; icon: 'list' | 'scatter' }[] = [
  { value: 'list', label: 'List', icon: 'list' },
  { value: 'landscape', label: 'Landscape', icon: 'scatter' },
];

function readView(): CompletionView {
  try {
    return globalThis.localStorage?.getItem(VIEW_KEY) === 'landscape' ? 'landscape' : 'list';
  } catch {
    return 'list';
  }
}

export function ProjectCompletionCard({ tree, hydrated }: { tree: TreeIndex; hydrated: boolean }) {
  const steps = useStepsByTask();
  const o = useMemo(() => completionOverview(tree, steps), [tree, steps]);
  const loggedMinutes = useProjectLoggedMinutes();
  const [showDone, setShowDone] = useState(false);
  const [view, setViewState] = useState<CompletionView>(readView);
  const setView = (v: CompletionView) => {
    setViewState(v);
    try {
      globalThis.localStorage?.setItem(VIEW_KEY, v);
    } catch {
      /* private mode: the choice just isn't remembered */
    }
  };
  const { totals } = o;

  return (
    <div className="px-card px-pc" data-testid="completion" data-view={view}>
      <div className="px-card-title px-pc-title">
        <span>{tr('Project completion')}</span>
        {totals.projects > 0 && (
          <span className="px-pc-head-end">
            <span className="px-pc-count" data-testid="completion-count">
              {totals.doneProjects} of {totals.projects} done
            </span>
            <span className="px-vd-units px-pc-views" role="radiogroup" aria-label="Show completion as">
              {VIEWS.map((v) => (
                <button
                  key={v.value}
                  type="button"
                  role="radio"
                  aria-checked={view === v.value}
                  aria-label={v.label}
                  title={v.label}
                  className={`px-vd-unit${view === v.value ? ' px-vd-unit--on' : ''}`}
                  data-testid={`completion-view-${v.value}`}
                  onClick={() => setView(v.value)}
                >
                  <Ic name={v.icon} />
                  <span>{v.label}</span>
                </button>
              ))}
            </span>
          </span>
        )}
      </div>

      {totals.projects === 0 ? (
        <div className="px-dash-pad px-muted">{hydrated ? tr('No projects yet.') : 'Loading…'}</div>
      ) : (
        <>
          <div className="px-pc-sum" data-testid="completion-summary">
            <span className="px-pc-big">{totals.label}%</span>
            <span className="px-pc-sumtxt">
              <span>of all planned work done</span>
              <span className="px-pc-sumsub">
                {totals.openTasks} {tr('open task' + (totals.openTasks === 1 ? '' : 's'))}
                {totals.openMinutes > 0 && <> · {hoursLeft(totals.openMinutes)} estimated left</>}
                {totals.openUnestimated > 0 && <> · {totals.openUnestimated} unestimated</>}
              </span>
            </span>
          </div>

          {view === 'landscape' ? (
            <CompletionLandscape overview={o} tree={tree} loggedMinutes={loggedMinutes} />
          ) : (
            <>
            {o.groups.map((g) => (
              <section className="px-pc-group" key={g.vision?.id ?? 'none'}>
                <h3 className="px-pc-vision">
                  <VisionMark colour={visionColour(g.vision)} />
                  {g.vision?.title || tr('No vision')}
                </h3>
                <ul className="px-pc-list">
                  {g.projects.map((p) => (
                    <ProjectRow key={p.project.id} p={p} tree={tree} />
                  ))}
                </ul>
              </section>
            ))}

            {o.done.length > 0 && (
              <div className="px-pc-done">
                <button
                  type="button"
                  className="px-pc-done-btn"
                  aria-expanded={showDone}
                  onClick={() => setShowDone((v) => !v)}
                  data-testid="completion-done-toggle"
                >
                  <span className="px-pc-done-ic"><Ic name="check" /></span>
                  {o.done.length} finished
                  <span className="px-pc-chev" data-open={showDone || undefined}><Ic name="chevd" /></span>
                </button>
                {showDone && (
                  <ul className="px-pc-chips" data-testid="completion-done">
                    {o.done.map((p) => (
                      <li key={p.project.id} className="px-pc-chip">
                        <ProjectDot tree={tree} projectId={p.project.id} />
                        {p.project.title || tr('Untitled project')}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            </>
          )}
        </>
      )}
    </div>
  );
}
