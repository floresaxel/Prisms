/**
 * Plan › Projects › Timeline: each project's window on a calendar — the
 * projects themselves, never their task bars. A row is the project (its
 * pentagon, name and where it sits) and a slim bar from start to target date
 * that fills with completion, its milestones as small pentagons on the bar, and
 * the dates written above the bar so nothing sits on top of them. Today is the
 * Agenda's now line: a red rule under a small pulsing pentagon. Projects with no
 * dates wait underneath; clicking any project opens its details.
 */
import { useMemo, useState } from 'react';

import {
  buildTimelineRunway,
  formatDateRange,
  formatShortDate,
  relativeDueText,
  STANDING_LABEL,
  TIMELINE_SCALES,
  type ProjectOverview,
  type TimelineScale,
} from '../projects-model';
import { PENTAGON_INRADIUS, PENTAGON_VERTICES, PENTAGON_WIDTH, pentagonRing } from './pentagon';
import { pentagonPath } from './ProjectDot';
import { ProjectEmblem } from './ProjectEmblem';
import { RunningDot } from './RunningDot';
import { tr } from '../terms';

/** The now mark: the Agenda's rounded pentagon, turned to point DOWN into the line. */
const NOW_ROUND = 0.28;
const NOW_PATH = `M${PENTAGON_VERTICES.map(([x, y]) => `${x.toFixed(4)} ${(-y).toFixed(4)}`).join('L')}Z`;
const NOW_VIEWBOX = [
  -PENTAGON_WIDTH / 2 - NOW_ROUND,
  -PENTAGON_INRADIUS - NOW_ROUND,
  PENTAGON_WIDTH + 2 * NOW_ROUND,
  1 + PENTAGON_INRADIUS + 2 * NOW_ROUND,
].join(' ');

const MS_RING = pentagonRing(1);
const MS_VIEWBOX = '-1.25 -1.25 2.5 2.5';

/** A milestone on its bar: a pentagon with a white rim, filling as its tasks are done. */
function MilestoneMark({ color, pct, done }: { color: string; pct: number; done: boolean }) {
  return (
    <svg className="px-pj-tl-ms-mark" viewBox={MS_VIEWBOX} aria-hidden="true">
      <path d={MS_RING} fill="var(--px-surface)" stroke="var(--px-surface)" strokeWidth={0.45} strokeLinejoin="round" />
      <path d={pentagonPath(done ? 100 : pct)} fill={color} fillRule="evenodd" />
    </svg>
  );
}

export function ProjectTimeline({
  projects,
  todayDate,
  selectedId,
  onSelect,
}: {
  projects: readonly ProjectOverview[];
  todayDate: string;
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const [scale, setScale] = useState<TimelineScale>('half');
  const runway = useMemo(() => buildTimelineRunway(projects, todayDate, scale), [projects, todayDate, scale]);

  if (projects.length === 0) {
    return (
      <p className="px-pj-none" data-testid="pj-timeline-empty">
        {tr('No projects match these filters.')}
      </p>
    );
  }

  return (
    <div className="px-pj-view px-pj-tl" data-testid="pj-timeline">
      <div className="px-pj-view-bar">
        <span className="px-pj-view-lbl">Show</span>
        <div className="px-vd-units" role="radiogroup" aria-label="Timeline span">
          {TIMELINE_SCALES.map((s) => (
            <button
              key={s.value}
              type="button"
              role="radio"
              aria-checked={scale === s.value}
              className={`px-vd-unit${scale === s.value ? ' px-vd-unit--on' : ''}`}
              data-testid={`pj-tl-scale-${s.value}`}
              onClick={() => setScale(s.value)}
            >
              {s.label}
            </button>
          ))}
        </div>
        <span className="px-grow" />
        <span className="px-pj-tl-key">
          <i className="px-pj-tl-key-bar" /> dates set
          <i className="px-pj-tl-key-bar px-pj-tl-key-bar--inferred" /> {tr('from its milestones & tasks')}
        </span>
      </div>

      {runway.bars.length === 0 ? (
        <p className="px-pj-none px-pj-none--in">
          {tr('None of these projects has dates yet. Open one below to give it a start or a target date.')}
        </p>
      ) : (
        <div className="px-pj-tl-grid">
          <div className="px-pj-tl-head">
            <span className="px-pj-tl-rail">{tr('Project')}</span>
            <span className="px-pj-tl-lane">
              {runway.months.map((m) => (
                <span key={m.key} className="px-pj-tl-month" style={{ left: `${m.x0}%` }}>
                  {m.label}
                </span>
              ))}
            </span>
          </div>

          {/* month rules behind the bars, the now line over them — one each, across every row */}
          <div className="px-pj-tl-guides" aria-hidden="true">
            {runway.months.map((m) => (
              <span key={m.key} style={{ left: `${m.x0}%` }} />
            ))}
          </div>
          {runway.todayX !== null && (
            <div className="px-pj-tl-over" aria-hidden="true">
              <div className="px-pj-tl-now" data-testid="pj-tl-now" style={{ left: `${runway.todayX}%` }}>
                <svg className="px-pj-tl-now-mark" viewBox={NOW_VIEWBOX}>
                  <path d={NOW_PATH} strokeWidth={2 * NOW_ROUND} strokeLinejoin="round" />
                </svg>
              </div>
            </div>
          )}

          {runway.bars.map((bar) => {
            const p = bar.project;
            const done = p.standing === 'done';
            const dueRel = relativeDueText(p.span.end, todayDate, done);
            const width = Math.max(1.5, bar.x1 - bar.x0);
            // the date line reads from the bar's start, or back from its end near the right edge
            const fromEnd = bar.x0 > 62;
            const health =
              p.scheduleHealth === 'overdue' ? ' px-pj-tl-when--over' : p.scheduleHealth === 'behind' ? ' px-pj-tl-when--warn' : '';
            return (
              <div
                key={p.id}
                className={`px-pj-tl-row${p.id === selectedId ? ' px-pj-tl-row--sel' : ''}`}
                data-testid={`pj-tl-row-${p.id}`}
                style={{ ['--pj-c' as string]: p.visionHex }}
              >
                <button type="button" className="px-pj-tl-rail px-pj-tl-pick" onClick={() => onSelect(p.id)}>
                  <ProjectEmblem color={p.visionHex} pct={p.pct} standing={p.standing} size={16} />
                  <span className="px-pj-tl-name">
                    <b>{p.node.title || tr('Untitled project')}</b>
                    <small>{[p.roadmap?.title ?? p.vision?.title, dueRel ?? STANDING_LABEL[p.standing]].filter(Boolean).join(' · ')}</small>
                  </span>
                  <RunningDot running={p.isRunning && !done} />
                </button>

                <div className="px-pj-tl-lane">
                  <span
                    className={`px-pj-tl-when${fromEnd ? ' px-pj-tl-when--end' : ''}${health}`}
                    style={fromEnd ? { right: `${100 - bar.x1}%` } : { left: `${bar.x0}%` }}
                  >
                    <b>{done ? 'Done' : `${p.pct}%`}</b> {formatDateRange(bar.startIso, bar.endIso)}
                    {dueRel && !fromEnd ? ` · ${dueRel}` : ''}
                  </span>
                  <button
                    type="button"
                    className={
                      'px-pj-tl-span' +
                      (p.span.inferred ? ' px-pj-tl-span--inferred' : '') +
                      (bar.clampedLeft ? ' px-pj-tl-span--cut-l' : '') +
                      (bar.clampedRight ? ' px-pj-tl-span--cut-r' : '')
                    }
                    style={{ left: `${bar.x0}%`, width: `${width}%` }}
                    data-testid={`pj-tl-bar-${p.id}`}
                    title={
                      `${p.node.title}: ${formatDateRange(bar.startIso, bar.endIso)} · ${p.pct}% done` +
                      (p.span.inferred ? tr(' — dates from its milestones and tasks; open it to set the project’s own') : '')
                    }
                    onClick={() => onSelect(p.id)}
                  >
                    <span className="px-pj-tl-fill" style={{ width: `${done ? 100 : p.exactPct}%` }} />
                  </button>
                  {bar.milestones.map((m) => (
                    <span
                      key={m.id}
                      className="px-pj-tl-ms"
                      style={{ left: `${m.x}%` }}
                      title={`${tr('Milestone: ')}${m.title} · ${formatShortDate(m.dueDate)}${m.done ? ' · reached' : ` · ${m.pct}%`}`}
                    >
                      <MilestoneMark color={p.visionHex} pct={m.pct} done={m.done} />
                    </span>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {runway.undated.length > 0 && (
        <div className="px-pj-tl-dock" data-testid="pj-tl-undated">
          <div className="px-sec">
            No dates yet
            <span className="px-sec-cnt">{runway.undated.length}</span>
            <span className="px-sec-ln" />
          </div>
          <div className="px-pj-chips">
            {runway.undated.map((p) => (
              <button
                key={p.id}
                type="button"
                className={`px-pj-chip${p.id === selectedId ? ' px-pj-chip--on' : ''}`}
                data-testid={`pj-tl-undated-${p.id}`}
                onClick={() => onSelect(p.id)}
              >
                <ProjectEmblem color={p.visionHex} pct={p.pct} standing={p.standing} size={12} />
                {p.node.title || tr('Untitled project')}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
