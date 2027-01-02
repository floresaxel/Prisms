/**
 * Settings. What belongs to the account (when the day starts, reserved hours,
 * the time zone, the focus factor) is the same on the computer; words, clock and reminders are
 * this phone's own.
 */
import { useEffect, useMemo, useState } from 'react';
import { AppState, Linking, Platform, Share, StyleSheet, View } from 'react-native';

import { useUserSettings } from '@prisms/ui';
import { setRangeFormatPref, useRangeFormatPref } from '@prisms/ui/model/agenda-range';
import { setSnapPref, SNAP_OPTIONS, useSnapPref } from '@prisms/ui/model/agenda-snap';
import { CLOCK_FORMATS, formatClock, setClockFormatPref, useClockFormatPref } from '@prisms/ui/model/clock-format';
import { applyCountryPreset, COUNTRY_PRESETS, detectCountryPreset } from '@prisms/ui/model/country-format';
import { useDueDateFormatPref } from '@prisms/ui/model/due-date-format';
import { useNoteDateFormatPref } from '@prisms/ui/model/note-date-format';
import { LANGUAGE_PROFILES, setLanguageProfilePref, termsFor, tr, useLanguageProfile, type LanguageProfile } from '@prisms/ui/model/terms';
import { allTimezones, deviceTimezone, isValidTimezone } from '@prisms/ui/model/timezones';
import { formatHour } from '@prisms/ui/model/time-format';
import { setWeekFormatPref, useWeekFormatPref, WEEK_FORMATS } from '@prisms/ui/model/week-format';

import app from '../../app.json';
import { useApp, useCmd } from '../lib/app';
import { askToNotify, LEADS, mayNotify, remindBlocks, remindHabits, remindLead } from '../lib/notify';
import { clearProblems, problemText, readProblems } from '../lib/problems';
import { goBack } from '../nav';
import { displayAddress } from '../session/address';
import { useServer, useServerName } from '../session/server';
import { ConnectSheet } from '../session/welcome';
import { attempt } from '../tasks/parts';
import { C } from '../theme';
import { Btn, FieldBox, Press, Segmented } from '../ui/controls';
import { Fact, Facts, Value } from '../ui/facts';
import { haptic } from '../ui/haptics';
import { Card, Notice, SectionHead } from '../ui/layout';
import { openSheet, Sheet, SheetHead, SheetScroll, showToast, useSheet, type SheetHandle } from '../ui/overlay';
import { PushedPage } from '../ui/page';
import { openChoice } from '../ui/pickers';
import { askText } from '../ui/prompt';
import { Input, Txt } from '../ui/text';
import { Line } from './automations';
import { useSyncState } from './bubble';
import { shareBackup, shareJournal } from './export';
import { ReservedHours } from './reserved';

export function SettingsScreen() {
  return (
    <PushedPage title="Settings" onBack={goBack} testID="settings-page">
      <Words />
      <YourDay />
      <Reminding />
      <Looks />
      <Computer />
      <Data />
      <Foot />
    </PushedPage>
  );
}

/** The version, and what went wrong lately if anything did. */
function Foot() {
  const [problems, setProblems] = useState(readProblems);
  return (
    <View style={s.group}>
      {problems.length > 0 && (
        <View style={s.problems} testID="problems">
          <Btn title={problems.length === 1 ? 'Share what went wrong' : `Share ${problems.length} problems`} small onPress={() => void Share.share({ message: problemText(problems, app.expo.version, `${Platform.OS === 'ios' ? 'iOS' : 'Android'} ${Platform.Version}`) }).catch(() => undefined)} testID="problems-share" />
          <Btn title="Forget" small kind="plain" onPress={() => (clearProblems(), setProblems([]))} testID="problems-clear" />
        </View>
      )}
      <Txt v="small" center testID="app-version">
        Prisms {app.expo.version}
      </Txt>
    </View>
  );
}

// ── words ────────────────────────────────────────────────────────────────────

const sampleOf = (p: LanguageProfile): string => {
  const t = termsFor(p);
  return [t.project.many, t.task.many, t.pd.deps, t.pd.hours, (t.event ?? t.agenda).one].join(', ');
};

function Words() {
  const profile = useLanguageProfile();
  return (
    <View style={s.group}>
      <SectionHead title="Words" />
      <Card style={s.card}>
        <Segmented options={LANGUAGE_PROFILES} value={profile} onChange={setLanguageProfilePref} testID="settings-language" />
        <Txt v="small" testID="settings-words">
          {sampleOf(profile)}
        </Txt>
      </Card>
    </View>
  );
}

// ── your day ─────────────────────────────────────────────────────────────────

function YourDay() {
  const commands = useCmd();
  const settings = useUserSettings();
  const clock = useClockFormatPref();
  const follow = settings.timezoneFollowDevice;
  const device = deviceTimezone();
  const place = (zone: string) => zone.split('/').at(-1)!.replace(/_/g, ' ');

  const pickHour = () =>
    openChoice({
      title: 'Your day starts at',
      text: 'Work after midnight still counts for the day before, until this hour.',
      value: settings.dayResetHour,
      options: Array.from({ length: 24 }, (_, h) => ({ value: h, label: formatHour(h, clock) })),
      onPick: (h) => void attempt(() => (settings.hasRow ? commands.updateSettings({ day_reset_hour: h }) : commands.insertSettings({ day_reset_hour: h, timezone: settings.timezone }))),
    });
  return (
    <View style={s.group}>
      <SectionHead title="Your day" />
      <Facts>
        <Fact label="Starts at" onPress={pickHour} testID="settings-dayhour">
          <Value text={formatHour(settings.dayResetHour, clock)} />
        </Fact>
        <Fact label="Time zone" onPress={() => openSheet((p) => <ZoneSheet {...p} />)} testID="settings-zone">
          <Value text={place(settings.timezone)} sub={follow ? (device === settings.timezone || device === null ? 'Follows this phone' : `This phone is in ${place(device)}`) : null} />
        </Fact>
      </Facts>
      <ReservedHours />
      <Card>
        <Line
          title="Focus factor"
          text={settings.focusFactorEnabled ? 'Clocking out asks how focused you were, and less focused time counts for less.' : 'Every session counts in full. What you set before is kept.'}
          on={settings.focusFactorEnabled}
          onChange={(on) => void attempt(() => commands.updateSettings({ focus_factor_enabled: on }))}
          testID="settings-focus-factor"
          last
        />
      </Card>
    </View>
  );
}

function ZoneSheet(p: SheetHandle) {
  return (
    <Sheet {...p} label="Time zone" tall testID="zone-sheet">
      <ZoneBody />
    </Sheet>
  );
}

const SHOWN = 40;

function ZoneBody() {
  const { close } = useSheet();
  const commands = useCmd();
  const settings = useUserSettings();
  const [query, setQuery] = useState('');
  const zones = useMemo(() => allTimezones().map((z) => ({ zone: z, words: z.toLowerCase().replace(/[/_]/g, ' ') })), []);
  const q = query.trim().toLowerCase().replace(/[/_]/g, ' ');
  const found = zones.filter((z) => q === '' || z.words.includes(q));
  const typed = query.trim();
  // the phone may not know the whole list, but it knows a zone when it is named
  const named = found.length === 0 && isValidTimezone(typed) ? typed : null;
  const pick = (zone: string) => {
    close();
    void attempt(async () => {
      if (settings.timezoneFollowDevice) await commands.updateSettings({ timezone_follow_device: false });
      if (zone !== settings.timezone) await commands.changeTimezone({ from: settings.timezone, to: zone, cause: 'manual' });
    });
  };
  return (
    <>
      <SheetHead title="Time zone" />
      <SheetScroll>
        <Card>
          <Line
            title="Follow this phone"
            text={deviceTimezone()?.replace(/_/g, ' ') ?? undefined}
            on={settings.timezoneFollowDevice}
            onChange={(on) => void attempt(() => commands.updateSettings({ timezone_follow_device: on }))}
            testID="zone-follow"
            last
          />
        </Card>
        <FieldBox>
          <Input value={query} onChangeText={setQuery} placeholder="Or find a city" autoCorrect={false} testID="zone-query" />
        </FieldBox>
        <Card style={s.list}>
          {(named ? [{ zone: named, words: '' }] : found.slice(0, SHOWN)).map(({ zone }, i, all) => (
            <Press key={zone} style={[s.zone, i < all.length - 1 && s.rule]} onPress={() => (haptic.tick(), pick(zone))} testID={`zone-${zone}`}>
              <Txt v="body" color={!settings.timezoneFollowDevice && zone === settings.timezone ? C.accent : C.ink}>
                {zone.replace(/_/g, ' ')}
              </Txt>
            </Press>
          ))}
          {found.length === 0 && named === null && (
            <Txt v="body" color={C.dim} style={s.none}>
              No place by that name.
            </Txt>
          )}
        </Card>
      </SheetScroll>
    </>
  );
}

// ── reminders ────────────────────────────────────────────────────────────────

function Reminding() {
  const blocks = remindBlocks.use();
  const habits = remindHabits.use();
  const lead = remindLead.use();
  const [allowed, setAllowed] = useState(true);
  useEffect(() => {
    const check = () => void mayNotify().then(setAllowed);
    check();
    // the phone's own settings page is where this changes too
    const sub = AppState.addEventListener('change', (state) => state === 'active' && check());
    return () => sub.remove();
  }, []);
  const allow = async () => {
    // asked and refused before: the phone asks no more, only its settings page can change it
    if (!(await askToNotify())) await Linking.openSettings();
    setAllowed(await mayNotify());
  };
  const leadText = (v: string) => (v === '0' ? 'When it starts' : `${v} min before`);
  return (
    <View style={s.group}>
      <SectionHead title="Reminders" />
      {!allowed && <Notice tone="amber" icon="bell" text="This phone doesn't let Prisms notify you, so none of these arrive." action={<Btn title="Allow" small kind="ink" onPress={() => void allow()} testID="allow-notify" />} testID="notify-off" />}
      <Card>
        <Line title={tr('What is on your agenda')} text={blocks ? leadText(lead) : undefined} on={blocks} onChange={remindBlocks.set} testID="remind-blocks" />
        <Line title="Habits still open in the evening" text={habits ? 'At 8 in the evening' : undefined} on={habits} onChange={remindHabits.set} testID="remind-habits" last />
      </Card>
      {blocks && <Segmented options={LEADS.map((v) => ({ value: v, label: v === '0' ? 'On time' : `${v} min` }))} value={lead} onChange={remindLead.set} testID="remind-lead" />}
    </View>
  );
}

// ── how things are written ───────────────────────────────────────────────────

function Looks() {
  const clock = useClockFormatPref();
  const week = useWeekFormatPref();
  const snap = useSnapPref();
  const range = useRangeFormatPref();
  const country = detectCountryPreset({ dueDate: useDueDateFormatPref(), noteDate: useNoteDateFormatPref(), agendaRange: range, weekFormat: week, timeFormat: clock });
  const pickCountry = () =>
    openChoice({
      title: 'Write dates and times like in',
      value: country,
      options: COUNTRY_PRESETS.map((p) => ({ value: p.id as string, label: p.label })),
      onPick: (id) => {
        applyCountryPreset(id);
        // this phone's agenda has no room for the longer ways to write a range
        setRangeFormatPref('month-days');
      },
    });
  return (
    <View style={s.group}>
      <SectionHead title="On this phone" />
      <Facts>
        <Fact label="Dates" onPress={pickCountry} testID="settings-country">
          <Value text={COUNTRY_PRESETS.some((p) => p.id === country) ? `Like in ${COUNTRY_PRESETS.find((p) => p.id === country)!.label}` : 'Your own mix'} />
        </Fact>
        <Fact label="Clock" onPress={() => openChoice({ title: 'Clock', value: clock, options: CLOCK_FORMATS.map((c) => ({ value: c.value, label: formatClock('21:10', c.value) })), onPick: setClockFormatPref })} testID="settings-clock">
          <Value text={formatClock('21:10', clock)} />
        </Fact>
        <Fact label="Weeks" onPress={() => openChoice({ title: 'Weeks', value: week, options: WEEK_FORMATS.map((w) => ({ value: w.value, label: w.value === 'iso' ? 'Monday to Sunday' : 'Sunday to Saturday', hint: w.description })), onPick: setWeekFormatPref })} testID="settings-week">
          <Value text={week === 'iso' ? 'Monday to Sunday' : 'Sunday to Saturday'} />
        </Fact>
        <Fact label="Drag steps" onPress={() => openChoice({ title: tr('Agenda items move in steps of'), value: snap, options: SNAP_OPTIONS.map((o) => ({ value: o.value as number, label: o.label })), onPick: setSnapPref })} testID="settings-snap">
          <Value text={SNAP_OPTIONS.find((o) => o.value === snap)?.label ?? `${snap} minutes`} />
        </Fact>
      </Facts>
    </View>
  );
}

// ── the computer ─────────────────────────────────────────────────────────────

function Computer() {
  const { sync } = useApp();
  const server = useServer();
  const name = useServerName();
  const state = useSyncState();
  return (
    <View style={s.group}>
      <SectionHead title="Your computer" />
      <Facts>
        <Fact label={name ? 'Name' : 'Address'} onPress={() => openSheet((p) => <ConnectSheet {...p} onConnected={sync.retry} />)} testID="settings-server">
          <Value text={name ?? (server ? displayAddress(server) : 'Not set')} sub={name && server ? displayAddress(server) : undefined} />
        </Fact>
        <Fact label="Right now" testID="settings-sync">
          <Value text={state.text} color={state.tone === 'away' || state.tone === 'stopped' ? C.red : undefined} lines={3} sub={state.hint} />
        </Fact>
      </Facts>
      {state.tone === 'stopped' && <Btn title="Sign in again" kind="primary" onPress={sync.signInAgain} testID="settings-signin" />}
      {state.tone === 'away' && <Btn title="Try again" onPress={sync.retry} testID="settings-retry" />}
    </View>
  );
}

// ── your data ────────────────────────────────────────────────────────────────

function Data() {
  const server = useServer();
  const { timezone } = useUserSettings();
  const [busy, setBusy] = useState<'all' | 'journal' | null>(null);
  const run = async (what: 'all' | 'journal', work: () => Promise<void>) => {
    if (busy !== null) return;
    setBusy(what);
    try {
      await work();
    } catch (e) {
      haptic.no();
      showToast({ text: e instanceof Error ? e.message : 'That did not work.', icon: 'alert', tone: 'bad', ms: 6000 });
    } finally {
      setBusy(null);
    }
  };
  if (server === null) return null;
  return (
    <View style={s.group}>
      <SectionHead title="Your data" />
      <View style={s.buttons}>
        <Btn
          title="Back up everything"
          icon="down"
          busy={busy === 'all'}
          disabled={busy === 'journal'}
          onPress={() =>
            askText({
              title: 'A password for the backup',
              text: 'The file is encrypted with it. Without the password nobody can open it, not even you.',
              placeholder: 'Password',
              yes: 'Make the backup',
              secure: true,
              onDone: (pass) => void run('all', () => shareBackup(server, pass)),
            })
          }
          testID="settings-backup"
        />
        <Btn title="Journal as text files" icon="book" busy={busy === 'journal'} disabled={busy === 'all'} onPress={() => void run('journal', () => shareJournal(server, timezone))} testID="settings-journal" />
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  group: { gap: 8 },
  card: { gap: 10 },
  list: { paddingVertical: 2 },
  zone: { minHeight: 48, justifyContent: 'center' },
  rule: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: C.border2 },
  none: { paddingVertical: 14 },
  buttons: { gap: 10 },
  problems: { flexDirection: 'row', justifyContent: 'center', gap: 6 },
});
