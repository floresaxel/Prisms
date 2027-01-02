/**
 * The weather on My Day, in words: rain is blue and says so, strong wind is the caution
 * colour. `Wx` is one line of it, `PlaceLine` a place with its own, and `DayForecast` the
 * header's button (what it is now, and when rain or strong wind is due) with the forecast
 * behind it: hour by hour, where the day goes, the days after, and what counts as strong.
 * With no place yet, pressing it asks the browser where this is; a town can be picked
 * without waiting for the answer, and then the answer is not used.
 *
 * Testids: day-forecast, day-forecast-pop, day-weather-units, day-windy-less, day-windy-more,
 * day-home, day-locating, day-locate-error.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';

import type { Place } from '@prisms/core';
import { Ic } from '@prisms/ui';

import type { ClockFormat } from '../clock-format';
import { deviceSpot } from '../locate';
import type { DayStop, Where } from '../myday-door';
import { clockText, hourText, type DayClock, type Span } from '../myday-page';
import { deviceTimezone } from '../timezones';
import { degrees, skyOf, speed, speedUnit, stretches, weatherAt, weatherText, WINDY, type PlaceForecast, type Weather, type WeatherPrefs } from '../weather';
import { AnchorPop } from './AnchorPop';
import { PlacePicker } from './PlacePicker';
import { placeAt, setWeatherPrefs } from './useWeather';

export function Wx({ w, prefs, dry = true }: { w: Weather | null; prefs: WeatherPrefs; dry?: boolean }) {
  if (!w) return null;
  return (
    <span className="px-wx" title={weatherText(w, prefs)}>
      <Ic name={w.sky} className={`px-ic px-wx-${w.sky}`} />
      {degrees(w.temp, prefs)}
      {w.rainy && <em className="px-wx-wet">{w.sky === 'snow' ? 'Snow' : 'Rain'} {Math.round(w.rain)}%</em>}
      {w.windy && (
        <em className="px-wx-wind">
          <Ic name="wind" />
          <u>Gusts</u> {speed(w.gust, prefs)} {speedUnit(prefs)}
        </em>
      )}
      {dry && !w.rainy && !w.windy && <em className="px-wx-dry">Dry</em>}
    </span>
  );
}

/** Where something is, and the weather there. */
export function PlaceLine({ where, w, prefs }: { where: Where; w: Weather | null; prefs: WeatherPrefs }) {
  return (
    <span className="px-dy-pl">
      <span className="px-dy-pl-n">
        <Ic name="place" />
        <span>{where.label}</span>
      </span>
      <Wx w={w} prefs={prefs} />
    </span>
  );
}

const HOURS_SHOWN = 11;

export function DayForecast({ home, forecast, prefs, clock, format, now, last, away, weatherFor, recent, onHome }: {
  /** Where the day's forecast is for, or null before one is picked. */
  home: Place | null;
  forecast: PlaceForecast | null;
  prefs: WeatherPrefs;
  clock: DayClock;
  format: ClockFormat;
  /** The instant, epoch ms. */
  now: number;
  /** The day's last minute, past which its weather is tomorrow's. */
  last: number;
  /** The stops still to come that are somewhere else. */
  away: readonly DayStop[];
  weatherFor: (where: Where | null, span: Span) => Weather | null;
  recent: readonly Place[];
  /** With the place's timezone, where it is known. */
  onHome: (place: Place | null, timezone?: string | null) => void;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [locating, setLocating] = useState<{ error: string | null } | null>(null);
  /** The question still waited on: an earlier one's answer comes too late. */
  const question = useRef(0);
  useEffect(() => () => void (question.current += 1), []);
  // the answer can take a minute, and the account may have changed by then
  const latest = useRef(onHome);
  latest.current = onHome;
  const pickHome = (place: Place | null, timezone?: string | null) => {
    question.current += 1;
    setLocating(null);
    latest.current(place, timezone);
  };
  const locate = async () => {
    const mine = (question.current += 1);
    setLocating({ error: null });
    try {
      const found = await placeAt(await deviceSpot());
      // (the device is there: where the place's zone cannot be had, its own is the one)
      if (question.current === mine) pickHome(found.place, found.timezone ?? deviceTimezone());
    } catch (e) {
      if (question.current === mine) setLocating({ error: e instanceof Error ? e.message : String(e) });
    }
  };
  const w = weatherAt(forecast, now, prefs);
  const until = clock.at(last);
  const wet = stretches(forecast, now, until, prefs, (x) => x.rainy)[0];
  const windy = stretches(forecast, now, until, prefs, (x) => x.windy)[0];
  const hour = (ms: number) => hourText(clock, clock.of(ms), format);
  const when = (s: Span) => (s.from <= now ? `until ${hour(s.to)}` : `${hour(s.from)} to ${hour(s.to)}`);

  let said: ReactNode;
  if (!home) said = <span className="px-dy-fc"><Ic name="place" />Add your place for the weather</span>;
  else if (!w) said = <span className="px-dy-fc"><Ic name="place" />{home.label}</span>;
  else {
    said = (
      <>
        <span className="px-wx"><Ic name={w.sky} className={`px-ic px-wx-${w.sky}`} />{degrees(w.temp, prefs)}</span>
        {wet && <span className="px-dy-fc px-dy-fc--wet"><Ic name="rain" />Rain {when(wet)}</span>}
        {windy && <span className="px-dy-fc px-dy-fc--wind"><Ic name="wind" />Strong wind {when(windy)}</span>}
        {!wet && !windy && <span className="px-dy-fc">Dry and calm</span>}
      </>
    );
  }

  const hours = (forecast?.hours ?? []).filter((h) => h.at + 3_600_000 > now).slice(0, HOURS_SHOWN);
  const days = (forecast?.days ?? []).filter((d) => d.date > clock.date).slice(0, 4);
  return (
    <>
      <button ref={anchor} type="button" className="px-dy-fcb" data-testid="day-forecast" aria-haspopup="dialog" aria-expanded={open} title={home ? 'The forecast, hour by hour' : 'Say where you are, and the day shows its weather'} onClick={() => {
        setOpen(!open);
        if (!open && !home) void locate();
      }}>
        {said}
      </button>
      {open && (
        <AnchorPop anchor={anchor} onClose={() => setOpen(false)} width={340} label="Forecast" className="px-dy-pop px-dy-fpop" testId="day-forecast-pop" noFocus>
          <div className="px-dy-fh">
            <PlacePicker value={home ? { label: home.label, spot: home } : null} none="Your place" recent={recent} testId="day-home" onHere={() => void locate()} onPick={pickHome} bare />
            <button type="button" className="px-dy-tb" data-testid="day-weather-units" title="Change the units" onClick={() => setWeatherPrefs({ us: !prefs.us })}>{prefs.us ? '°F, mph' : '°C, km/h'}</button>
          </div>
          {locating && (
            <p className="px-dy-fnone" role="status" data-testid={locating.error ? 'day-locate-error' : 'day-locating'}>{locating.error ?? 'Finding where you are…'}</p>
          )}
          {home && !forecast && <p className="px-dy-fnone">No forecast yet. It is fetched when you are online.</p>}
          {hours.length > 0 && (
            <table>
              <thead><tr><td /><td /><td /><td>Rain</td><td>Gusts</td></tr></thead>
              <tbody>
                {hours.map((h, i) => {
                  const windyHour = h.gust_kph >= prefs.windy;
                  return (
                    <tr key={h.at}>
                      <th scope="row">{i === 0 ? 'Now' : hour(h.at)}</th>
                      <td><Ic name={skyOf(h.code)} className={`px-ic px-wx-${skyOf(h.code)}`} /></td>
                      <td>{degrees(h.temp_c, prefs)}</td>
                      <td className={h.rain >= 50 ? 'px-wx-wet' : undefined}><i style={{ width: h.rain * 0.44 }} />{Math.round(h.rain)}%</td>
                      <td className={windyHour ? 'px-dy-fw' : undefined}>{windyHour && <Ic name="wind" />}{speed(h.gust_kph, prefs)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          {away.length > 0 && (
            <>
              <h3>Elsewhere today</h3>
              <ul>
                {away.map((s) => (
                  <li key={s.id}>
                    <span><b>{s.title}</b><small>{s.where!.label}, {clockText(clock, s.from, format)}</small></span>
                    <Wx w={weatherFor(s.where, s)} prefs={prefs} />
                  </li>
                ))}
              </ul>
            </>
          )}
          {days.length > 0 && (
            <>
              <h3>Next days</h3>
              <div className="px-dy-fd">
                {days.map((d) => (
                  <div key={d.date}>
                    <small>{new Date(`${d.date}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' })}</small>
                    <Ic name={skyOf(d.code)} className={`px-ic px-wx-${skyOf(d.code)}`} />
                    <b>{degrees(d.high_c, prefs)}</b>
                    <small>{degrees(d.low_c, prefs)}</small>
                    {d.rain >= 50 && <em className="px-wx-wet">{Math.round(d.rain)}%</em>}
                    {d.gust_kph >= prefs.windy && <em className="px-wx-wind"><Ic name="wind" />{speed(d.gust_kph, prefs)}</em>}
                  </div>
                ))}
              </div>
            </>
          )}
          <div className="px-dy-num">
            <span>Strong wind is gusts from</span>
            <button type="button" aria-label="Lower" data-testid="day-windy-less" disabled={prefs.windy <= WINDY.from} onClick={() => setWeatherPrefs({ windy: prefs.windy - WINDY.step })}><Ic name="minus" /></button>
            <b>{speed(prefs.windy, prefs)} {speedUnit(prefs)}</b>
            <button type="button" aria-label="Higher" data-testid="day-windy-more" disabled={prefs.windy >= WINDY.to} onClick={() => setWeatherPrefs({ windy: prefs.windy + WINDY.step })}><Ic name="plus" /></button>
          </div>
        </AnchorPop>
      )}
    </>
  );
}
