/**
 * Analytics (§1.2, formerly Dashboard): organized into three clear sections so
 * time tracking, delivery progress, and habit consistency each have a distinct
 * home instead of competing in one flat grid:
 *
 *   1. Time & effort — cumulative hours by vision + project bar chart (with
 *      optional estimated hours overlay), followed by daily/7-day logged time.
 *   2. Progress & forecast — project completion by vision paired with burndown
 *      & projection and decision-board priority ranking.
 *   3. Habits & consistency — calendar heatmap, range stats, and per-habit
 *      streak/completion breakdown.
 *
 * Every panel is a core selector over local facts, so the whole view renders
 * offline; the projection carries a freshness label from the server aggregate's
 * computed_at (live client estimate until then).
 */
import { useEffect, useMemo, useState } from 'react';

import { asEpochMillis, type BurndownValue, type Instant, type IsoDate } from '@prisms/core';
import {
  useDashboard,
  useDecisionBoards,
  useDecisionsHydrated,
  useHabitsHydrated,
  useIsHydrated,
  useNodeTree,
} from '@prisms/ui';

import { formatAxisMinutes, niceHourScale } from '../analytics-hours';
import { HabitReviewCard } from '../components/HabitReviewCard';
import { LoggedTimeCard } from '../components/LoggedTimeCard';
import { PageHead } from '../components/PageHead';
import { ProjectCompletionCard } from '../components/ProjectCompletionCard';
import { ProjectDot } from '../components/ProjectDot';
import { VisionHoursCard } from '../components/VisionHoursCard';

function shortDate(date: IsoDate): string {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

function Burndown({ value }: { value: BurndownValue }) {
  const days = value.days;
  const W = 520;
  const H = 176;
  const padL = 44;
  const padR = 12;
  const padT = 12;
  const padB = 26;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;
  const baseline = padT + innerH;

  const rawMax = Math.max(0, ...days.map((d) => Math.max(d.remainingMinutes, d.scheduledMinutes)));
  const scale = niceHourScale(rawMax, 3);
  const maxV = Math.max(1, scale.ceilingMinutes);

  const x = (i: number) => padL + (days.length <= 1 ? innerW / 2 : (i / (days.length - 1)) * innerW);
  const y = (v: number) => baseline - (v / maxV) * innerH;
  const barW = Math.min(16, Math.max(3, (innerW / Math.max(1, days.length)) * 0.45));
  const remaining = days.map((d, i) => `${x(i)},${y(d.remainingMinutes)}`).join(' ');
  const area = days.length > 1
    ? `M${x(0)},${baseline} L${days.map((d, i) => `${x(i)},${y(d.remainingMinutes)}`).join(' L')} L${x(days.length - 1)},${baseline} Z`
    : '';

  const xTickIndices = days.length <= 1
    ? [0]
    : days.length <= 3
      ? [0, days.length - 1]
      : [0, Math.floor((days.length - 1) / 2), days.length - 1];

  return (
    <svg className="px-bd-chart" viewBox={`0 0 ${W} ${H}`} data-testid="burndown" role="img" aria-label="Burndown chart">
      {scale.ticks.map((t) => {
        const ty = y(t);
        return (
          <g key={t}>
            <line x1={padL} y1={ty} x2={W - padR} y2={ty} className={t === 0 ? 'px-bd-axis' : 'px-bd-grid'} />
            <text x={padL - 7} y={ty + 3.5} textAnchor="end" className="px-bd-tick">
              {formatAxisMinutes(t, scale.ceilingMinutes)}
            </text>
          </g>
        );
      })}
      {area && <path d={area} className="px-bd-area" />}
      {days.map((d, i) => d.scheduledMinutes > 0 && (
        <rect
          key={i}
          x={x(i) - barW / 2}
          y={y(d.scheduledMinutes)}
          width={barW}
          height={Math.max(0, baseline - y(d.scheduledMinutes))}
          rx={2}
          className="px-chart-bar"
        />
      ))}
      {days.length > 1 && <polyline points={remaining} className="px-chart-line" fill="none" />}
      {days.map((d, i) => <circle key={i} cx={x(i)} cy={y(d.remainingMinutes)} r={2.4} className="px-chart-dot" />)}
      {xTickIndices.map((idx) => {
        const d = days[idx];
        if (!d) return null;
        const anchor = idx === 0 ? 'start' : idx === days.length - 1 ? 'end' : 'middle';
        return (
          <text key={idx} x={x(idx)} y={H - 6} textAnchor={anchor} className="px-bd-tick">
            {idx === days.length - 1 ? 'Today' : shortDate(d.date)}
          </text>
        );
      })}
    </svg>
  );
}

export function Analytics() {
  const [now, setNow] = useState<Instant>(asEpochMillis(Date.now()));
  useEffect(() => {
    const t = setInterval(() => setNow(asEpochMillis(Date.now())), 60_000);
    return () => clearInterval(t);
  }, []);

  const data = useDashboard(now);
  const boards = useDecisionBoards();
  const tree = useNodeTree();
  const priority = boards[0]?.ranking ?? [];
  // §7.15: each panel gates its own empty branch — completion on the shared base
  // tables, priority on the decision-board read, habits on the habits read.
  const sessionHydrated = useIsHydrated();
  const boardsHydrated = useDecisionsHydrated();
  const habitsHydrated = useHabitsHydrated();

  const proj = data.burndown.projection;
  const visions = useMemo(() => [...tree.byId.values()].filter((n) => n.node_type === 'vision'), [tree]);

  return (
    <section className="px-an" data-testid="dashboard">
      <PageHead>
        <h1>Analytics</h1>
        {/* Vision angles (max 4, I2). Visions are made on the Vision screen. */}
        <span className="px-page-sub" data-testid="visions">
          Vision angles <span data-testid="vision-count">({visions.length})</span>: {visions.map((v) => v.title).join(', ') || 'none yet'}
        </span>
      </PageHead>

      {/* Section 1: Time & effort */}
      <div className="px-an-sec" aria-labelledby="an-sec-time">
        <div className="px-an-sechead">
          <h2 id="an-sec-time" className="px-an-sectitle">Time &amp; effort</h2>
          <span className="px-an-secsub">Cumulative logged hours across visions and projects, plus recent daily activity</span>
        </div>
        <div className="px-an-stack">
          <VisionHoursCard now={now} tree={tree} hydrated={sessionHydrated} />
          <LoggedTimeCard now={now} tree={tree} />
        </div>
      </div>

      {/* Section 2: Progress & forecast */}
      <div className="px-an-sec" aria-labelledby="an-sec-progress">
        <div className="px-an-sechead">
          <h2 id="an-sec-progress" className="px-an-sectitle">Progress &amp; forecast</h2>
          <span className="px-an-secsub">Completion by vision, remaining work burndown, and project priority ranking</span>
        </div>
        <div className="px-an-cols">
          <ProjectCompletionCard tree={tree} hydrated={sessionHydrated} />

          <div className="px-an-side">
            <div className="px-card">
              <div className="px-card-title px-bd-head">
                <span>Burndown &amp; projection</span>
                <span className="px-bd-legend" aria-hidden="true">
                  <span className="px-bd-leg-item"><span className="px-bd-leg-line" />Remaining</span>
                  <span className="px-bd-leg-item"><span className="px-bd-leg-bar" />Scheduled</span>
                </span>
              </div>
              <div className="px-dash-pad">
                <Burndown value={data.burndown} />
                <div className="px-bd-stats" data-testid="projection">
                  <div className="px-bd-stat">
                    <span className="px-bd-k">Projected finish</span>
                    <strong className="px-bd-v">{proj.projectedFinishDate ?? '—'}</strong>
                  </div>
                  <div className="px-bd-stat">
                    <span className="px-bd-k">Burn rate</span>
                    <strong className="px-bd-v">{Math.round(proj.dailyVelocityMinutes)} min/day</strong>
                  </div>
                  <div className="px-bd-stat">
                    <span className="px-bd-k">Freshness</span>
                    <span className="px-bd-v px-bd-v--muted" data-testid="projection-freshness">
                      {data.projectionComputedAt ? `updated ${new Date(data.projectionComputedAt).toLocaleDateString()}` : 'live (client estimate)'}
                    </span>
                  </div>
                </div>
              </div>
            </div>

            <div className="px-card">
              <div className="px-card-title">Priority ranking</div>
              <ul className="px-plist" data-testid="priority-list">
                {priority.length === 0 && <li className="px-pli px-muted">{boardsHydrated ? 'No decision board yet.' : 'Loading…'}</li>}
                {priority.map((r, i) => (
                  <li className="px-pli" key={r.project.id}>
                    <span className={`px-pli-rank${i === 0 ? ' px-pli-rank--1' : ''}`}>{i + 1}</span>
                    <ProjectDot tree={tree} projectId={r.project.id} />
                    <span className="px-an-pname" data-testid={`priority-${r.project.id}`}>{r.project.title}</span>
                    <span className="px-pli-prio">{r.priority.toFixed(1)}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      </div>

      {/* Section 3: Habits & consistency */}
      <div className="px-an-sec" aria-labelledby="an-sec-habits">
        <div className="px-an-sechead">
          <h2 id="an-sec-habits" className="px-an-sectitle">Habits &amp; consistency</h2>
          <span className="px-an-secsub">Calendar heatmap, completion rates, and streaks</span>
        </div>
        <HabitReviewCard now={now} habitsHydrated={habitsHydrated} />
      </div>
    </section>
  );
}
