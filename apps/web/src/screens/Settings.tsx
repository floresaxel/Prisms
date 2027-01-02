/**
 * Settings (§6.0 user_settings): the configurable day-reset hour + timezone
 * that drive every "today/daily" computation (§7.2), plus per-device time,
 * region, week, and date formatting preferences.
 *
 * Every change saves automatically as soon as it is picked or committed — there
 * is no Save button. Account settings (`day_reset_hour`, `timezone`,
 * `timezone_follow_device`, `reserved_hours`, `focus_factor_enabled`) write commands (`settings.update` / `timezone.change`,
 * inserting on the first write when `hasRow` is false); per-device preferences
 * write to localStorage and update mounted readers immediately.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { usePowerSync } from '@powersync/react';
import { addDays, asEpochMillis, bucketDate, type ImportReport } from '@prisms/core';
import { Ic, subscribeHistory, useCommands, useUserSettings, type CommandContext, type StreamSubscriber } from '@prisms/ui';
import { AccountSecurity } from '../components/AccountSecurity';
import { AssistantConnections } from '../components/AssistantConnections';
import { PageHead } from '../components/PageHead';
import { ReservedHoursField } from '../components/ReservedHoursField';

import { DEFAULT_VIEW, viewDays } from '../agenda-layout';
import { formatAgendaRange, RANGE_FORMATS, setRangeFormatPref, useRangeFormatPref } from '../agenda-range';
import { setSnapPref, SNAP_OPTIONS, useSnapPref } from '../agenda-snap';
import { CLOCK_FORMATS, formatClock, setClockFormatPref, useClockFormatPref } from '../clock-format';
import { useTabSwap } from '../components/tabSwap';
import { applyCountryPreset, COUNTRY_PRESETS, detectCountryPreset } from '../country-format';
import { isDesktop } from '../desktop';
import { DUE_DATE_FORMATS, formatDueDate, setDueDateFormatPref, useDueDateFormatPref } from '../due-date-format';
import {
  formatNoteDate,
  NOTE_DATE_FORMATS,
  setNoteDateFormatPref,
  useNoteDateFormatPref,
} from '../note-date-format';
import { downloadExport, downloadJournalArchive, dryRunImport, fetchExport, readImportFile, restoreImport } from '../portability';
import { formatHour } from '../time-format';
import { allTimezones, deviceTimezone, isValidTimezone, timezoneTitle } from '../timezones';
import { LANGUAGE_PROFILES, setLanguageProfilePref, termsFor, useLanguageProfile, type LanguageProfile, tr } from '../terms';
import { formatWeekNumber, setWeekFormatPref, useWeekFormatPref, WEEK_FORMATS } from '../week-format';
import { Select } from '../components/Select';

/** A few of the words each profile uses, side by side with the others, so a pick shows what it changes. */
function languageSample(p: LanguageProfile): string {
  const t = termsFor(p);
  return [t.project.one, t.task.one, t.pd.brief, t.pd.deps, t.pd.taskDefaults, t.pd.hours, t.agenda.one, ...(t.event ? [t.event.one] : [])].join(' · ');
}

const HOURS = Array.from({ length: 24 }, (_, h) => h);

export function Settings({ ctx }: { ctx: CommandContext }) {
  // §7.14: settings come from the warm shared read layer, not a screen-local
  // subscription (user_settings is provider-owned). hasRow drives insert vs update.
  const settings = useUserSettings();
  const commands = useCommands(ctx);
  const hasRow = settings.hasRow;

  const snap = useSnapPref();
  const timeFormat = useClockFormatPref();
  const weekFormat = useWeekFormatPref();
  const rangeFormat = useRangeFormatPref();
  const dueFormat = useDueDateFormatPref();
  const noteFormat = useNoteDateFormatPref();
  const language = useLanguageProfile();

  const countryPreset = detectCountryPreset({
    dueDate: dueFormat,
    noteDate: noteFormat,
    agendaRange: rangeFormat,
    weekFormat,
    timeFormat,
  });

  /**
   * The options are labelled with what they would ACTUALLY say, over the days
   * the Agenda would open on — today, forward by the default span. A live
   * example cannot drift away from the formats the way a written-down one can,
   * and it settles the questions the names raise on their own: whether a range
   * inside one month repeats it, and what happens when it straddles two weeks.
   */
  const sample = useMemo(() => {
    const now = asEpochMillis(Date.now());
    const from = bucketDate(now, 0, settings.timezone);
    return { now: new Date(now), from, to: addDays(from, viewDays(DEFAULT_VIEW) - 1) };
  }, [settings.timezone]);

  const zones = useMemo(() => allTimezones(), []);
  const zoneSet = useMemo(() => new Set(zones), [zones]);

  const [hour, setHour] = useState(settings.dayResetHour);
  const [tz, setTz] = useState(settings.timezone);
  const [tzError, setTzError] = useState('');
  const lastCommittedTz = useRef(settings.timezone);
  const device = useMemo(() => deviceTimezone(), []);
  const follow = settings.timezoneFollowDevice;

  const [saved, setSaved] = useState(false);
  const savedTimer = useRef<number | null>(null);
  const flashSaved = useCallback(() => {
    setSaved(true);
    if (savedTimer.current !== null) window.clearTimeout(savedTimer.current);
    savedTimer.current = window.setTimeout(() => {
      savedTimer.current = null;
      setSaved(false);
    }, 2000);
  }, []);
  useEffect(() => () => {
    if (savedTimer.current !== null) window.clearTimeout(savedTimer.current);
  }, []);

  const [tab, setTab] = useState<'general' | 'data' | 'assistants' | 'account'>('general');
  const [panelRef, swap] = useTabSwap();
  const pickTab = (key: typeof tab) => { if (key !== tab) swap(() => setTab(key)); };

  // keep inputs in sync if settings arrive or change elsewhere (e.g. topbar clock)
  useEffect(() => {
    setHour(settings.dayResetHour);
  }, [settings.dayResetHour]);

  useEffect(() => {
    setTz(settings.timezone);
    setTzError('');
    lastCommittedTz.current = settings.timezone;
  }, [settings.timezone]);

  async function saveHour(nextHour: number) {
    if (!Number.isInteger(nextHour) || nextHour < 0 || nextHour > 23) return;
    setHour(nextHour);
    const activeTimezone = !follow && isValidTimezone(lastCommittedTz.current) ? lastCommittedTz.current : settings.timezone;
    if (hasRow) await commands.updateSettings({ day_reset_hour: nextHour });
    else await commands.insertSettings({ day_reset_hour: nextHour, timezone: activeTimezone });
    flashSaved();
  }

  async function commitTimezone(raw: string) {
    if (follow) return;
    const timezone = raw.trim();
    if (!timezone) {
      setTzError('Pick a timezone from the list.');
      return;
    }
    // An unknown zone makes every Intl call throw — refuse it here, not later.
    if (!isValidTimezone(timezone)) {
      setTzError(`“${timezone}” is not a timezone this browser knows. Pick one from the list.`);
      return;
    }
    setTzError('');
    if (timezone === lastCommittedTz.current) return;
    const prev = lastCommittedTz.current;
    lastCommittedTz.current = timezone;
    try {
      // a new zone goes through timezone.change, so the journal day log records it
      await commands.changeTimezone({ from: prev, to: timezone, cause: 'manual' });
      flashSaved();
    } catch (err) {
      lastCommittedTz.current = prev;
      throw err;
    }
  }

  async function toggleFollow() {
    await commands.updateSettings({ timezone_follow_device: !follow });
    flashSaved();
  }

  async function toggleFocusFactor() {
    await commands.updateSettings({ focus_factor_enabled: !settings.focusFactorEnabled });
    flashSaved();
  }

  const weekDesc = WEEK_FORMATS.find((o) => o.value === weekFormat)?.description ?? '';

  return (
    <section>
      <PageHead>
        <h1>Settings</h1>
        {saved && (
          <span className="px-set-saved" data-testid="settings-saved" role="status" aria-live="polite">
            <Ic name="check" size={12} /> Saved
          </span>
        )}
      </PageHead>

      <div className="px-tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'general'} data-testid="settings-tab-general" className={`px-tab${tab === 'general' ? ' px-tab--on' : ''}`} onClick={() => pickTab('general')}>
          <Ic name="sliders" /> General
        </button>
        <button role="tab" aria-selected={tab === 'data'} data-testid="settings-tab-data" className={`px-tab${tab === 'data' ? ' px-tab--on' : ''}`} onClick={() => pickTab('data')}>
          <Ic name="down" /> Data &amp; portability
        </button>
        <button role="tab" aria-selected={tab === 'assistants'} data-testid="settings-tab-assistants" className={`px-tab${tab === 'assistants' ? ' px-tab--on' : ''}`} onClick={() => pickTab('assistants')}>
          <Ic name="chain" /> AI assistants
        </button>
        <button role="tab" aria-selected={tab === 'account'} data-testid="settings-tab-account" className={`px-tab${tab === 'account' ? ' px-tab--on' : ''}`} onClick={() => pickTab('account')}>
          <Ic name="lock" /> Account
        </button>
      </div>

      <div ref={panelRef} role="tabpanel">
        {tab === 'general' && (
          <div className="px-set-sections">
            <section className="px-card" aria-labelledby="settings-language-heading" data-testid="settings-section-language">
              <div className="px-card-h">
                <Ic name="book" />
                <span id="settings-language-heading">Language</span>
                <span className="px-hint">This device only</span>
              </div>
              <div className="px-set-grid">
                <div className="px-set-row">
                  <div className="px-set-lbl">
                    <b>Language profile</b>
                    <span>
                      The words Prisms uses for its own things, across the app: plain words, project-management words, or Scrum&rsquo;s. It applies straight away.
                    </span>
                  </div>
                  <div className="px-set-ctl">
                    <div className="px-seg" role="group" aria-label="language profile" data-testid="settings-language">
                      {LANGUAGE_PROFILES.map((o) => (
                        <button
                          key={o.value}
                          type="button"
                          className={`px-seg-btn${language === o.value ? ' px-seg-btn--on' : ''}`}
                          data-testid={`language-${o.value}`}
                          aria-pressed={language === o.value}
                          title={o.description}
                          onClick={() => { setLanguageProfilePref(o.value); flashSaved(); }}
                        >
                          {o.label}
                        </button>
                      ))}
                    </div>
                    <div className="px-set-hint" data-testid="settings-language-desc">
                      {LANGUAGE_PROFILES.find((o) => o.value === language)?.description}
                      <br />
                      <span className="px-muted">{languageSample(language)}</span>
                    </div>
                  </div>
                </div>
              </div>
            </section>

            <section className="px-card" aria-labelledby="settings-time-heading" data-testid="settings-section-time">
              <div className="px-card-h">
                <Ic name="clock" />
                <span id="settings-time-heading">Time &amp; schedule</span>
                <span className="px-hint">Saves automatically</span>
              </div>
              <div className="px-set-grid">
                <div className="px-set-row">
                  <div className="px-set-lbl">
                    <b>Day-reset hour</b>
                    <span>When your day flips for &ldquo;today/daily&rdquo; computations (§7.2).</span>
                  </div>
                  <div className="px-set-ctl px-set-ctl--narrow">
                    <Select
                      className="px-select"
                      data-testid="settings-hour"
                      aria-label="day-reset hour"
                      value={String(hour)}
                      onChange={(e) => void saveHour(Number(e.target.value))}
                    >
                      {HOURS.map((h) => (
                        <option key={h} value={String(h)}>
                          {formatHour(h, timeFormat)}
                        </option>
                      ))}
                    </Select>
                  </div>
                </div>

                <div className="px-set-row" data-testid="settings-row-reserved">
                  <div className="px-set-lbl">
                    <b>Reserved hours</b>
                    <span>
                      {tr('Hours kept free of scheduled work, every day. The Agenda stripes them, and suggestions never land in them. Drag an edge on the bar, click an open hour to reserve it, or type a time.')}
                    </span>
                  </div>
                  <div className="px-set-ctl">
                    <ReservedHoursField
                      value={settings.reservedHours}
                      isDefault={!settings.reservedHoursSet}
                      timeFormat={timeFormat}
                      onSave={async (next) => {
                        await commands.updateSettings({ reserved_hours: next });
                        flashSaved();
                      }}
                    />
                  </div>
                </div>

                <div className="px-set-row" data-testid="settings-row-focus">
                  <div className="px-set-lbl">
                    <b>Focus factor</b>
                    <span>
                      {tr('How focused a session was, asked when you clock out: at ×0.8, an hour counts as 48 minutes. Off, every session counts in full, past ones too. What you set is kept.')}
                    </span>
                  </div>
                  <div className="px-set-ctl">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={settings.focusFactorEnabled}
                      className={`px-switch${settings.focusFactorEnabled ? ' px-switch--on' : ''}`}
                      data-testid="settings-focus-factor"
                      onClick={() => void toggleFocusFactor()}
                    >
                      <span className="px-switch-knob" />
                      <span className="px-switch-lbl">Use the focus factor</span>
                    </button>
                  </div>
                </div>

                <div className="px-set-row">
                  <div className="px-set-lbl">
                    <b>Timezone</b>
                    <span>
                      The clock in the top bar shows this zone, and you can also change it by clicking the clock. By default it follows this device; turn that off to keep one zone (IANA name, e.g. America/New_York) wherever you are.
                    </span>
                  </div>
                  <div className="px-set-ctl">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={follow}
                      className={`px-switch px-set-follow${follow ? ' px-switch--on' : ''}`}
                      data-testid="settings-tz-follow"
                      style={{ marginBottom: 10 }}
                      onClick={() => void toggleFollow()}
                    >
                      <span className="px-switch-knob" />
                      <span className="px-switch-lbl">
                        Use this device’s timezone
                        {device && <small>{device}</small>}
                      </span>
                    </button>
                    <input
                      className="px-input"
                      data-testid="settings-tz"
                      list="px-tz-options"
                      value={tz}
                      disabled={follow}
                      title={follow ? 'Following this device — turn that off to pick a zone' : undefined}
                      onChange={(e) => {
                        const next = e.target.value;
                        setTz(next);
                        setTzError('');
                        const trimmed = next.trim();
                        if (zoneSet.has(trimmed)) void commitTimezone(trimmed);
                      }}
                      onBlur={() => {
                        if (follow) return;
                        if (!tz.trim()) {
                          setTz(lastCommittedTz.current);
                          setTzError('');
                          return;
                        }
                        void commitTimezone(tz);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void commitTimezone(tz);
                        }
                      }}
                    />
                    <datalist id="px-tz-options">
                      {zones.map((z) => <option key={z} value={z} />)}
                    </datalist>
                    {isValidTimezone(tz.trim()) && (
                      <div className="px-muted" data-testid="settings-tz-place" style={{ marginTop: 6 }}>{timezoneTitle(tz.trim())}</div>
                    )}
                    {tzError && <div className="px-tz-err" data-testid="settings-tz-error" style={{ marginTop: 6 }}>{tzError}</div>}
                  </div>
                </div>

                <div className="px-set-row">
                  <div className="px-set-lbl">
                    <b>{tr('Agenda snap')}</b>
                    <span>{tr('The grid a dragged task snaps to on the Agenda. This device only — it applies straight away.')}</span>
                  </div>
                  <div className="px-set-ctl">
                    <div className="px-seg" role="group" aria-label={tr('agenda snap interval')} data-testid="settings-snap">
                      {SNAP_OPTIONS.map((o) => (
                        <button
                          key={o.value}
                          className={`px-seg-btn${snap === o.value ? ' px-seg-btn--on' : ''}`}
                          data-testid={`snap-${o.value}`}
                          aria-pressed={snap === o.value}
                          title={o.label}
                          onClick={() => { setSnapPref(o.value); flashSaved(); }}
                        >
                          {o.short}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="px-set-row">
                  <div className="px-set-lbl">
                    <b>Clock</b>
                    <span>How times of day are written and typed — 9:10 PM or 21:10. This device only — it applies straight away.</span>
                  </div>
                  <div className="px-set-ctl">
                    <div className="px-seg" role="group" aria-label="clock format" data-testid="settings-clock">
                      {CLOCK_FORMATS.map((o) => (
                        <button
                          key={o.value}
                          type="button"
                          className={`px-seg-btn${timeFormat === o.value ? ' px-seg-btn--on' : ''}`}
                          data-testid={`clock-${o.value}`}
                          aria-pressed={timeFormat === o.value}
                          title={`${o.label} — ${formatClock('21:10', o.value)}`}
                          onClick={() => { setClockFormatPref(o.value); flashSaved(); }}
                        >
                          {formatClock('21:10', o.value)}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            </section>

            <section className="px-card" aria-labelledby="settings-formats-heading" data-testid="settings-section-formats">
              <div className="px-card-h">
                <Ic name="cal" />
                <span id="settings-formats-heading">Region &amp; date/week formats</span>
                <span className="px-hint">This device only</span>
              </div>
              <div className="px-set-grid">
                <div className="px-set-row">
                  <div className="px-set-lbl">
                    <b>Country / region</b>
                    <span>Sets all date, week, and time formats below to a regional bundle at once.</span>
                  </div>
                  <div className="px-set-ctl">
                    <Select
                      className="px-select"
                      data-testid="settings-country-preset"
                      aria-label="country or region preset"
                      value={countryPreset}
                      onChange={(e) => {
                        if (applyCountryPreset(e.target.value)) flashSaved();
                      }}
                    >
                      {COUNTRY_PRESETS.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label}
                        </option>
                      ))}
                      <option value="custom" disabled>
                        Custom
                      </option>
                    </Select>
                  </div>
                </div>

                <div className="px-set-row">
                  <div className="px-set-lbl">
                    <b>Week format</b>
                    <span>
                      How week numbers and week boundaries are counted across the app. Each option is shown with today&rsquo;s week number.
                    </span>
                  </div>
                  <div className="px-set-ctl">
                    <Select
                      className="px-select"
                      data-testid="settings-week-format"
                      aria-label="week format"
                      value={weekFormat}
                      onChange={(e) => { setWeekFormatPref(e.target.value); flashSaved(); }}
                    >
                      {WEEK_FORMATS.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label} — {formatWeekNumber(sample.from, o.value)}
                        </option>
                      ))}
                    </Select>
                    {weekDesc && <div className="px-set-hint" data-testid="settings-week-desc">{weekDesc}</div>}
                  </div>
                </div>

                <div className="px-set-row">
                  <div className="px-set-lbl">
                    <b>{tr('Agenda date range')}</b>
                    <span>
                      {tr('How the Agenda names the days it is showing. Each option is shown as it would read for the days ahead of you.')}
                    </span>
                  </div>
                  <div className="px-set-ctl">
                    <Select
                      className="px-select"
                      data-testid="settings-range"
                      aria-label={tr('agenda date range format')}
                      value={rangeFormat}
                      onChange={(e) => { setRangeFormatPref(e.target.value); flashSaved(); }}
                    >
                      {RANGE_FORMATS.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label} — {formatAgendaRange(sample.from, sample.to, o.value)}
                        </option>
                      ))}
                    </Select>
                  </div>
                </div>

                <div className="px-set-row">
                  <div className="px-set-lbl">
                    <b>{tr('Task due date')}</b>
                    <span>
                      {tr('How a task’s due date is written in your lists, next to its calendar icon. Each option is shown with today’s date.')}
                    </span>
                  </div>
                  <div className="px-set-ctl">
                    <Select
                      className="px-select"
                      data-testid="settings-due-format"
                      aria-label={tr('task due date format')}
                      value={dueFormat}
                      onChange={(e) => { setDueDateFormatPref(e.target.value); flashSaved(); }}
                    >
                      {DUE_DATE_FORMATS.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label} — {formatDueDate(sample.from, o.value)}
                        </option>
                      ))}
                    </Select>
                  </div>
                </div>

                <div className="px-set-row">
                  <div className="px-set-lbl">
                    <b>Note date display</b>
                    <span>
                      How a note&rsquo;s day is written in the caption under its title. Each option is shown with today&rsquo;s date.
                    </span>
                  </div>
                  <div className="px-set-ctl">
                    <Select
                      className="px-select"
                      data-testid="settings-note-date-format"
                      aria-label="note date format"
                      value={noteFormat}
                      onChange={(e) => { setNoteDateFormatPref(e.target.value); flashSaved(); }}
                    >
                      {NOTE_DATE_FORMATS.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label} — {formatNoteDate(sample.from, o.value)}
                        </option>
                      ))}
                    </Select>
                  </div>
                </div>
              </div>
            </section>
          </div>
        )}

        {tab === 'data' && <Portability timezone={settings.timezone} />}

        {tab === 'assistants' && <AssistantConnections />}

        {tab === 'account' && <AccountSecurity />}
      </div>
    </section>
  );
}

/**
 * Backup / restore (§13.1): download a portable, optionally passphrase-encrypted
 * export of all your data; import one with a dry-run preview before restoring. On
 * web, encryption is opt-in and the replica is not encrypted at rest (§13.2) —
 * installed apps default to encrypted export (M14).
 */
function Portability({ timezone }: { timezone: string }) {
  const [exportPass, setExportPass] = useState('');
  const [importPass, setImportPass] = useState('');
  const [fileText, setFileText] = useState<string | null>(null);
  const [report, setReport] = useState<ImportReport | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [plaintextOptOut, setPlaintextOptOut] = useState(false);
  const [historyOn, setHistoryOn] = useState(false);
  const [journalBusy, setJournalBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const db = usePowerSync();
  const historyUnsub = useRef<(() => void) | null>(null);

  // §7.3 Tier 2: subscribe the `history` stream on demand (soft-deleted / old data).
  async function toggleHistory() {
    if (historyUnsub.current) {
      historyUnsub.current();
      historyUnsub.current = null;
      setHistoryOn(false);
      return;
    }
    try {
      historyUnsub.current = await subscribeHistory(db as unknown as StreamSubscriber);
      setHistoryOn(true);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'could not load history');
    }
  }
  useEffect(() => () => historyUnsub.current?.(), []);

  // §13.1: installed targets (desktop) export encrypted BY DEFAULT — a passphrase
  // is required unless the user explicitly opts out of encryption (with a warning).
  const installed = isDesktop();
  const needsPassphrase = installed && exportPass.length === 0 && !plaintextOptOut;

  async function onExport() {
    if (needsPassphrase) return;
    setBusy(true);
    setStatus(null);
    try {
      const manifest = await fetchExport();
      const name = await downloadExport(manifest, exportPass || undefined);
      setStatus(`Exported ${name}${exportPass ? ' (encrypted)' : ''}`);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'export failed');
    } finally {
      setBusy(false);
    }
  }

  async function onJournalExport() {
    setJournalBusy(true);
    setStatus(null);
    try {
      const name = await downloadJournalArchive(timezone);
      setStatus(`Exported ${name}`);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'journal export failed');
    } finally {
      setJournalBusy(false);
    }
  }

  function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    setReport(null);
    setStatus(null);
    if (!file) {
      setFileText(null);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => setFileText(typeof reader.result === 'string' ? reader.result : null);
    reader.readAsText(file);
  }

  async function onValidate() {
    if (fileText === null) return;
    setBusy(true);
    setStatus(null);
    setReport(null);
    try {
      const manifest = await readImportFile(fileText, importPass || undefined);
      setReport(await dryRunImport(manifest));
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'could not read the file');
    } finally {
      setBusy(false);
    }
  }

  async function onRestore() {
    if (fileText === null) return;
    setBusy(true);
    setStatus(null);
    try {
      const manifest = await readImportFile(fileText, importPass || undefined);
      const result = await restoreImport(manifest);
      if (!result.ok) {
        setStatus(`Import rejected: ${result.warnings[0] ?? 'unsupported file'}`);
      } else {
        const total = Object.values(result.restored).reduce((a, b) => a + b, 0);
        setStatus(`Restored ${total} row(s)${result.conflicts.length ? `, ${result.conflicts.length} conflict(s) → see Review` : ''}. Syncing…`);
        setReport(null);
        setFileText(null);
        if (fileRef.current) fileRef.current.value = '';
      }
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'import failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div data-testid="portability" style={{ marginTop: 36, borderTop: '1px solid var(--px-border)', paddingTop: 20 }}>
      <h2>Backup &amp; restore</h2>
      <p className="px-muted">Export all your data to a file, or import a previous export. Import restores data — it never re-runs your history.</p>

      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: installed ? 6 : 20 }}>
        <input
          className="px-input"
          type="password"
          placeholder={installed ? 'passphrase (required on this device)' : 'passphrase (optional — encrypts the file)'}
          data-testid="export-passphrase"
          value={exportPass}
          onChange={(e) => setExportPass(e.target.value)}
          style={{ minWidth: 280 }}
        />
        <button className="px-btn px-btn--primary" data-testid="export-download" disabled={busy || needsPassphrase} onClick={() => void onExport()}>
          Download export
        </button>
      </div>
      {installed && (
        <div className="px-muted" style={{ marginBottom: 20, fontSize: 13 }} data-testid="export-encryption-note">
          {plaintextOptOut ? (
            <span style={{ color: 'var(--px-danger)' }}>⚠ Plaintext export — this file will not be encrypted.</span>
          ) : (
            <>Exports are encrypted by default on this device. </>
          )}
          {exportPass.length === 0 && (
            <button
              className="px-btn"
              data-testid="export-plaintext-optout"
              style={{ marginLeft: 8, padding: '2px 8px', fontSize: 12 }}
              onClick={() => setPlaintextOptOut((v) => !v)}
            >
              {plaintextOptOut ? 'Encrypt instead' : 'Export without encryption'}
            </button>
          )}
        </div>
      )}

      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <input ref={fileRef} type="file" accept=".json,application/json" data-testid="import-file" onChange={onFile} />
        <input
          className="px-input"
          type="password"
          placeholder="passphrase (if encrypted)"
          data-testid="import-passphrase"
          value={importPass}
          onChange={(e) => setImportPass(e.target.value)}
          style={{ minWidth: 200 }}
        />
        <button className="px-btn" data-testid="import-validate" disabled={busy || fileText === null} onClick={() => void onValidate()}>
          Validate
        </button>
        <button className="px-btn px-btn--danger" data-testid="import-restore" disabled={busy || fileText === null} onClick={() => void onRestore()}>
          Restore
        </button>
      </div>

      {report && (
        <div className="px-muted" data-testid="import-report" style={{ marginTop: 12, fontSize: 13 }}>
          {report.format_ok ? (
            <>
              Dry run: {Object.values(report.row_counts).reduce((a, b) => a + b, 0)} row(s) across {Object.keys(report.row_counts).length} table(s);{' '}
              <span data-testid="import-conflicts">{report.conflicts.length}</span> conflict(s), {report.warnings.length} warning(s).
            </>
          ) : (
            <>Not a valid export file.</>
          )}
        </div>
      )}
      {status && <div className="px-muted" data-testid="portability-status" style={{ marginTop: 10 }}>{status}</div>}

      <div style={{ marginTop: 24 }}>
        <h3 style={{ marginBottom: 4 }}>Journal</h3>
        <p className="px-muted" style={{ marginTop: 0, fontSize: 13 }}>
          Download all your day notes as a folder of Markdown files — one <code>.md</code> per day. Sourced from the
          server, so it includes every month, not just the ones synced to this device.
        </p>
        <button className="px-btn" data-testid="journal-export-archive" disabled={journalBusy} onClick={() => void onJournalExport()}>
          Export journal (.md archive)
        </button>
      </div>

      <div style={{ marginTop: 24 }}>
        <h3 style={{ marginBottom: 4 }}>Older history</h3>
        <p className="px-muted" style={{ marginTop: 0, fontSize: 13 }}>
          Old and archived data (Tier 2) isn&rsquo;t synced by default to keep the app light. Load it on demand.
        </p>
        <button className="px-btn" data-testid="history-toggle" onClick={() => void toggleHistory()}>
          {historyOn ? 'Stop syncing history' : 'Load older history'}
        </button>
      </div>
    </div>
  );
}
