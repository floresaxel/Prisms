/**
 * Dashboard › Logged time: the time clocked per day (last 7 days) and, for the
 * picked day (today by default), how it splits across projects. Counted like the
 * task progress bars (split focus shares overlapping time, so a day's total is
 * wall-clock time); a running timer is counted up to now.
 */
import { useMemo, useState } from 'react';

import { formatDayLogDuration, type Instant, type IsoDate, type TreeIndex } from '@prisms/core';
import { useLoggedTimeByDay } from '@prisms/ui';

import { ProjectDot, projectVisionHex } from './ProjectDot';
import { dateText } from '../date-text';
import { tr } from '../terms';

const DAYS_SHOWN = 7;

/** The `count` days ending at `today`, newest first. */
function lastDays(today: IsoDate, count: number): IsoDate[] {
  const base = Date.parse(`${today}T12:00:00Z`);
  return Array.from({ length: count }, (_, i) => new Date(base - i * 86_400_000).toISOString().slice(0, 10) as IsoDate);
}

function dayLabel(date: IsoDate, today: IsoDate): string {
  if (date === today) return 'Today';
  if (date === lastDays(today, 2)[1]) return 'Yesterday';
  return dateText(new Date(`${date}T12:00:00Z`), undefined, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
}

function projectTitle(tree: TreeIndex, id: string | null): string {
  if (id === null) return tr('No project');
  return tree.byId.get(id)?.title || tr('Untitled project');
}

export function LoggedTimeCard({ now, tree }: { now: Instant; tree: TreeIndex }) {
  const { today, days } = useLoggedTimeByDay(now);
  const [picked, setPicked] = useState<IsoDate | null>(null);
  const byDate = useMemo(() => new Map(days.map((d) => [d.date, d])), [days]);
  const shown = useMemo(() => lastDays(today, DAYS_SHOWN), [today]);
  const date = picked !== null && shown.includes(picked) ? picked : today;
  const day = byDate.get(date);
  const weekMax = Math.max(1, ...shown.map((d) => byDate.get(d)?.totalMinutes ?? 0));
  const colour = (id: string | null) => (id === null ? 'var(--px-faint)' : projectVisionHex(tree, id) ?? 'var(--px-accent)');

  return (
    <div className="px-card px-dash-wide" data-testid="logged-time">
      <div className="px-card-title px-lt-title">
        <span>Daily logged time</span>
        <span className="px-lt-sub">Last {DAYS_SHOWN} days</span>
      </div>
      <div className="px-lt">
        <div className="px-lt-day">
          <div className="px-lt-head">
            <span className="px-lt-when">{dayLabel(date, today)}</span>
            <span className="px-lt-total" data-testid="logged-day-total">{formatDayLogDuration(day?.totalMinutes ?? 0)}</span>
          </div>
          <ul className="px-plist" data-testid="logged-day-projects">
            {!day && <li className="px-pli px-muted">Nothing clocked {date === today ? 'yet today' : 'that day'}.</li>}
            {day?.projects.map((p) => (
              <li className="px-pli px-lt-proj" key={p.projectId ?? 'none'} data-testid={`logged-project-${p.projectId ?? 'none'}`}>
                <ProjectDot tree={tree} projectId={p.projectId} />
                <span className="px-lt-name">{projectTitle(tree, p.projectId)}</span>
                <span className="px-lt-trk"><span style={{ width: `${(p.minutes / day.totalMinutes) * 100}%`, background: colour(p.projectId) }} /></span>
                <span className="px-pli-prio">{formatDayLogDuration(p.minutes)}</span>
              </li>
            ))}
          </ul>
        </div>

        <ol className="px-lt-week" aria-label="Last 7 days" data-testid="logged-week">
          {shown.map((d) => {
            const log = byDate.get(d);
            const total = log?.totalMinutes ?? 0;
            return (
              <li key={d}>
                <button
                  type="button"
                  className="px-lt-row"
                  data-state={d === date ? 'on' : undefined}
                  aria-pressed={d === date}
                  data-testid={`logged-week-${d}`}
                  onClick={() => setPicked(d)}
                >
                  <span className="px-lt-rlbl">{dayLabel(d, today)}</span>
                  <span className="px-lt-stack" style={{ width: `${(total / weekMax) * 100}%` }}>
                    {log?.projects.map((p) => (
                      <span
                        key={p.projectId ?? 'none'}
                        title={`${projectTitle(tree, p.projectId)} · ${formatDayLogDuration(p.minutes)}`}
                        style={{ flexGrow: p.minutes, background: colour(p.projectId) }}
                      />
                    ))}
                  </span>
                  <span className="px-lt-rtot">{total > 0 ? formatDayLogDuration(total) : '—'}</span>
                </button>
              </li>
            );
          })}
        </ol>
      </div>
    </div>
  );
}
