/**
 * Plan › Projects › Timeline: a horizontal calendar runway presenting PROJECTS
 * themselves (never task bars). Each project spans its start → target window
 * tinted in its owning Vision's colour, filled proportionally to completion %
 * against the vertical Door-Blue Today line, with milestone diamonds plotted
 * directly on the runway and an interactive dock for undated projects.
 */
import { useMemo, useState } from 'react';

import { Ic } from '@prisms/ui';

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
import { ProjectEmblem } from './ProjectEmblem';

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
      <div className="px-pj-empty-filter" data-testid="pj-timeline-empty">
        <p>No projects match these filters.</p>
      </div>
    );
  }

  return (
    <div className="px-pj-tl" data-testid="pj-timeline">
      <div className="px-pj-tl-bar">
        <div className="px-pj-land-ctrl">
          <span className="px-pj-bar-lbl">Horizon</span>
          <div className="px-vd-units" role="radiogroup" aria-label="Timeline horizon">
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
        </div>

        <div className="px-pj-tl-legend">
          <span>
            <i className="px-pj-tl-sw px-pj-tl-sw--solid" /> Scheduled
          </span>
          <span>
            <i className="px-pj-tl-sw px-pj-tl-sw--inf" /> Inferred from milestones/tasks
          </span>
          <span>
            <i className="px-pj-tl-sw px-pj-tl-sw--ms" /> Milestone
          </span>
          <span>
            <i className="px-pj-tl-sw px-pj-tl-sw--today" /> Today
          </span>
        </div>
      </div>

      {runway.bars.length === 0 ? (
        <div className="px-pj-tl-nodates">
          <p>None of these projects have dates yet. Pick one below to set a start or target date on its details panel.</p>
        </div>
      ) : (
        <div className="px-pj-tl-wrap">
          <div className="px-pj-tl-grid">
            {/* Header row */}
            <div className="px-pj-tl-row px-pj-tl-row--head">
              <div className="px-pj-tl-rail">Project</div>
              <div className="px-pj-tl-lane">
                {runway.months.map((m) => (
                  <div
                    key={m.key}
                    className={`px-pj-tl-month${m.even ? ' px-pj-tl-month--even' : ''}`}
                    style={{ left: `${m.x0}%`, width: `${m.x1 - m.x0}%` }}
                  >
                    <span>{m.label}</span>
                  </div>
                ))}
                {runway.todayX !== null && (
                  <div className="px-pj-tl-today-cap" style={{ left: `${runway.todayX}%` }}>
                    Today
                  </div>
                )}
              </div>
            </div>

            {/* Project rows */}
            {runway.bars.map((bar) => {
              const p = bar.project;
              const isSel = p.id === selectedId;
              const dueRel = relativeDueText(p.span.end, todayDate, p.standing === 'done');
              const widthPct = Math.max(2, bar.x1 - bar.x0);
              const wideEnough = widthPct >= 14;

              return (
                <div
                  key={p.id}
                  className={`px-pj-tl-row${isSel ? ' px-pj-tl-row--sel' : ''}`}
                  data-testid={`pj-tl-row-${p.id}`}
                  style={{ ['--pj-c' as string]: p.visionHex }}
                >
                  <button type="button" className="px-pj-tl-rail px-pj-tl-pick" onClick={() => onSelect(p.id)}>
                    <ProjectEmblem color={p.visionHex} pct={p.pct} standing={p.standing} size={22} isRunning={p.isRunning} />
                    <span className="px-pj-tl-rail-txt">
                      <b>{p.node.title || 'Untitled project'}</b>
                      <small>
                        {p.roadmap?.title ?? p.vision?.title ?? 'No roadmap'}
                        {dueRel ? ` · ${dueRel}` : ` · ${STANDING_LABEL[p.standing]}`}
                      </small>
                    </span>
                  </button>

                  <div className="px-pj-tl-lane">
                    {/* Alternating month shading */}
                    {runway.months.map((m) => (
                      <div
                        key={m.key}
                        className={`px-pj-tl-cell${m.even ? ' px-pj-tl-cell--even' : ''}`}
                        style={{ left: `${m.x0}%`, width: `${m.x1 - m.x0}%` }}
                      />
                    ))}

                    {/* Today vertical line */}
                    {runway.todayX !== null && (
                      <div className="px-pj-tl-today" style={{ left: `${runway.todayX}%` }} aria-hidden="true" />
                    )}

                    {/* Project bar */}
                    <button
                      type="button"
                      className={
                        `px-pj-tl-span px-pj-tl-span--${p.standing}` +
                        (p.span.inferred ? ' px-pj-tl-span--inferred' : '') +
                        (p.scheduleHealth === 'overdue' ? ' px-pj-tl-span--overdue' : '') +
                        (p.scheduleHealth === 'behind' ? ' px-pj-tl-span--behind' : '') +
                        (isSel ? ' px-pj-tl-span--sel' : '')
                      }
                      style={{ left: `${bar.x0}%`, width: `${widthPct}%` }}
                      data-testid={`pj-tl-bar-${p.id}`}
                      title={
                        `${p.node.title}: ${formatDateRange(bar.startIso, bar.endIso)} · ${p.pct}% done` +
                        (p.span.inferred ? ' (inferred from milestones/tasks — click to set project dates)' : '')
                      }
                      onClick={() => onSelect(p.id)}
                    >
                      <span className="px-pj-tl-fill" style={{ width: `${p.exactPct}%` }} />
                      <span className="px-pj-tl-edge" style={{ width: `${p.exactPct}%` }} />
                      {wideEnough && (
                        <span className="px-pj-tl-span-lbl">
                          <strong>{p.pct}%</strong>
                          <span>{formatDateRange(bar.startIso, bar.endIso)}</span>
                        </span>
                      )}
                    </button>

                    {/* Compact label beside short bars */}
                    {!wideEnough && (
                      <span
                        className="px-pj-tl-float-lbl"
                        style={{ left: `${Math.min(86, bar.x1 + 0.8)}%` }}
                      >
                        {p.pct}% · {formatShortDate(bar.endIso)}
                      </span>
                    )}

                    {/* Milestone diamonds plotted on the runway */}
                    {bar.milestones.map((m) => (
                      <span
                        key={m.id}
                        className={`px-pj-tl-ms${m.done ? ' px-pj-tl-ms--done' : ''}`}
                        style={{ left: `${m.x}%` }}
                        title={`Milestone: ${m.title} (${formatShortDate(m.dueDate)} · ${m.pct}%)`}
                      />
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Undated projects dock */}
      {runway.undated.length > 0 && (
        <div className="px-pj-tl-dock" data-testid="pj-tl-undated">
          <div className="px-pj-tl-dock-head">
            <Ic name="cal" />
            <span>Unscheduled projects ({runway.undated.length})</span>
            <small>Click any project to add start &amp; target dates</small>
          </div>
          <div className="px-pj-tl-chips">
            {runway.undated.map((p) => (
              <button
                key={p.id}
                type="button"
                className={`px-pj-tl-chip${p.id === selectedId ? ' px-pj-tl-chip--sel' : ''}`}
                style={{ ['--pj-c' as string]: p.visionHex }}
                data-testid={`pj-tl-undated-${p.id}`}
                onClick={() => onSelect(p.id)}
              >
                <ProjectEmblem color={p.visionHex} pct={p.pct} standing={p.standing} size={18} isRunning={p.isRunning} />
                <span>{p.node.title || 'Untitled project'}</span>
                <small>{p.pct}%</small>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
