/**
 * The top of Projects › Decisions: hours a week until a day, drawn as one bar of
 * what would fill them (each project in its vision's colour, the last one only as
 * far as it gets), what that is per vision, and whether the order goes by score or
 * by date.
 */
import type { DecisionOutcome, IsoDate, ProjectFacts } from '@prisms/core';
import { daysBetween, MAX_PLAN_HOURS } from '@prisms/core';
import { Ic } from '@prisms/ui';

import { andList, hoursText } from '../decision-text';
import { formatShortDate, type ProjectsPortfolio } from '../projects-model';
import { tr } from '../terms';
import { VisionMark } from './VisionMark';

/** A name is written in its part of the bar when it takes at least this share per letter. */
const SHARE_PER_LETTER = 0.0125;

export function DecisionStrip({
  out,
  facts,
  portfolio,
  today,
  by,
  onHours,
  onUntil,
  onBy,
}: {
  out: DecisionOutcome;
  facts: ReadonlyMap<string, ProjectFacts>;
  portfolio: ProjectsPortfolio;
  today: IsoDate;
  by: 'score' | 'date';
  onHours: (hours: number) => void;
  onUntil: (el: HTMLElement) => void;
  onBy: (by: 'score' | 'date') => void;
}) {
  const goal = (out.hours * 60 * (daysBetween(today, out.until) + 1)) / 7;
  let room = goal;
  const parts = out.ids.flatMap((id) => {
    const all = facts.get(id)?.leftMinutes ?? 0;
    const minutes = Math.min(room, all);
    room -= minutes;
    const p = portfolio.byId.get(id);
    return minutes > 0.5 && p ? [{ p, minutes, all, whole: minutes >= all - 0.5 }] : [];
  });
  const visions = portfolio.visions
    .filter((v) => out.ids.some((id) => portfolio.byId.get(id)?.vision?.id === v.id))
    .map((v) => ({ v, hex: portfolio.projects.find((p) => p.vision?.id === v.id)!.visionHex, minutes: parts.filter((x) => x.p.vision?.id === v.id).reduce((a, x) => a + x.minutes, 0) }));
  const nothing = visions.filter((x) => x.minutes < 30).map((x) => x.v.title);

  return (
    <div className="px-dp-strip" data-testid="dp-strip">
      <div className="px-dp-hours">
        <button type="button" className="px-dp-step" aria-label="One hour less" data-testid="dp-hours-less" disabled={out.hours <= 1} onClick={() => onHours(out.hours - 1)}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14" /></svg>
        </button>
        <b data-testid="dp-hours">{out.hours}h</b>
        <button type="button" className="px-dp-step" aria-label="One hour more" data-testid="dp-hours-more" disabled={out.hours >= MAX_PLAN_HOURS} onClick={() => onHours(out.hours + 1)}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
        </button>
        <span>a week until</span>
        <button type="button" className="px-dp-until" aria-haspopup="dialog" data-testid="dp-until" onClick={(e) => onUntil(e.currentTarget)}>
          {formatShortDate(out.until)}
          <Ic name="chevd" />
        </button>
      </div>

      <div className="px-dp-fill">
        <div className="px-dp-bar" role="img" aria-label={`${hoursText(goal)} by ${formatShortDate(out.until)}`}>
          {parts.map((x) => (
            <i
              key={x.p.id}
              className={x.whole ? undefined : 'px-dp-bar-part'}
              style={{ flexGrow: x.minutes, backgroundColor: x.p.visionHex }}
              title={`${x.p.node.title}: ${hoursText(x.minutes)}${x.whole ? '' : ` of ${hoursText(x.all)}`}`}
            >
              {x.minutes / goal > (x.p.node.title.length + 3) * SHARE_PER_LETTER && <span>{x.p.node.title}</span>}
            </i>
          ))}
          {room > 30 && (
            <i className="px-dp-bar-free" style={{ flexGrow: room }}>
              <span>{hoursText(room)} free</span>
            </i>
          )}
        </div>
        <p>
          <span>{hoursText(goal)}:</span>
          {visions
            .filter((x) => x.minutes >= 30)
            .map((x) => (
              <span key={x.v.id} className="px-dp-share">
                <VisionMark hex={x.hex} />
                {x.v.title} {hoursText(x.minutes)}
              </span>
            ))}
          {nothing.length > 0 && <em data-testid="dp-nothing">Nothing for {andList(nothing.length > 3 ? [...nothing.slice(0, 2), `${nothing.length - 2} more`] : nothing, nothing.length > 3 ? 'and' : 'or')}</em>}
        </p>
      </div>

      <div className="px-vd-units px-dp-by" role="radiogroup" aria-label={tr('Order the projects by')}>
        {(['score', 'date'] as const).map((k) => (
          <button key={k} type="button" role="radio" aria-checked={by === k} className={`px-vd-unit${by === k ? ' px-vd-unit--on' : ''}`} data-testid={`dp-by-${k}`} onClick={() => onBy(k)}>
            {k === 'score' ? 'By score' : 'By date'}
          </button>
        ))}
      </div>
    </div>
  );
}
