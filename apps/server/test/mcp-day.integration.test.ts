/** The MCP tools for the day: Agenda, clock, habits, journal, tags, Review, analytics and settings. */
import { addDays, asEpochMillis, bucketDate } from '@prisms/core';
import { loadRootEnv } from '@prisms/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { inOrder } from '../src/mcp/tools/overview';
import { localTime, parseTime } from '../src/mcp/values';
import { McpHarness, type Account, type Answer, type Assistant } from './helpers/mcp';

loadRootEnv();
const adminUrl = process.env.PRISMS_DB_TEST_URL;
const TZ = 'Europe/Madrid';
const titles = (list: { title: string }[] | undefined): string[] => (list ?? []).map((x) => x.title);

describe('times', () => {
  it('reads local times in the account timezone and writes them back the same', () => {
    expect(new Date(parseTime('2026-07-01T09:30', TZ)).toISOString()).toBe('2026-07-01T07:30:00.000Z');
    expect(new Date(parseTime('2026-12-01T09:30', TZ)).toISOString()).toBe('2026-12-01T08:30:00.000Z');
    expect(new Date(parseTime('2026-12-01T09:30:00-05:00', TZ)).toISOString()).toBe('2026-12-01T14:30:00.000Z');
    expect(localTime('2026-07-01T07:30:00.000Z', TZ)).toBe('2026-07-01T09:30+02:00');
    expect(localTime('2026-12-01T14:30:59.000Z', 'America/St_Johns')).toBe('2026-12-01T11:00-03:30');
    for (const bad of ['9:30', '2026-02-30T10:00', 'tomorrow at 9', '2026-12-01T25:00']) expect(() => parseTime(bad, TZ), bad).toThrow('is not a time');
  });
});

describe('the change log', () => {
  it('keeps what one device did in the order it did it, when the database clock steps back', () => {
    const row = (device_id: string, hlc: string) => ({ device_id, hlc });
    // as the database has them, newest first: its clock was set back between a1 and a2, and between a3 and a4
    const rows = [row('a', '3'), row('a', '4'), row('b', '9'), row('a', '1'), row('a', '2')];
    expect(inOrder(rows).map((r) => r.device_id + r.hlc)).toEqual(['a4', 'a3', 'b9', 'a2', 'a1']);
    expect(inOrder([])).toEqual([]);
  });
});

describe.skipIf(!adminUrl)('MCP: the day', () => {
  let h: McpHarness;
  let me: Account;
  let a: Assistant;
  /** Calendar days in the account's zone, clear of "now" and of each other. */
  let today: string;
  const at = (day: string, time: string): string => `${day}T${time}`;
  const ago = (minutes: number): string => localTime(Date.now() - minutes * 60_000, TZ);

  beforeAll(async () => {
    h = await McpHarness.start(adminUrl!, 'day');
    me = await h.account();
    a = await h.connect((await h.token(me)).token);
    // the day turns over twelve hours from now, so nothing logged "minutes ago" falls on yesterday
    const hour = Number(localTime(Date.now(), TZ).slice(11, 13));
    await a.call('update_settings', { timezone: TZ, day_starts_at_hour: (hour + 12) % 24, reserved_hours: [{ from: '20:00', to: '08:00' }] });
    today = bucketDate(asEpochMillis(Date.now()), 0, TZ);
    await a.call('save_vision', { title: 'Write' });
    await a.call('save_project', { title: 'Novel', vision: 'Write' });
    await a.call('create_tasks', { tasks: [{ title: 'Chapter one', in: 'Novel', estimate_minutes: 90 }, { title: 'Chapter two', in: 'Novel', estimate_minutes: 60 }, { title: 'Notes', in: 'Novel' }] });
  });
  afterAll(() => h?.stop());

  it('settings: a timezone set here stays, and only what is given changes', async () => {
    const s = await a.call('get_settings');
    expect(s).toMatchObject({ timezone: TZ, timezone_follows_device: false, reserved_hours: [{ from: '20:00', to: '08:00' }], journal_day_log: true });
    expect(await a.refused('update_settings', { timezone: 'Mars/Olympus' })).toContain('not a timezone');
    expect(await a.refused('update_settings', { reserved_hours: [{ from: '8am', to: '9' }] })).toContain('HH:mm');
    expect((await a.call('get_settings')).timezone).toBe(TZ);
    // the timezone it has already still settles it: a device would change it back otherwise
    await a.call('update_settings', { timezone_follows_device: true });
    expect(await a.call('update_settings', { timezone: TZ })).toMatchObject({ timezone: TZ, timezone_follows_device: false });
    expect(await a.call('update_settings', { timezone: TZ })).toMatchObject({ timezone: TZ }); // twice is once
    expect(await a.refused('update_settings')).toContain('at least one setting');
  });

  it('settings: with the focus factor off every session counts in full, and what was given is kept', async () => {
    const b = await h.connect((await h.token(await h.account())).token);
    expect(await b.call('get_settings')).toMatchObject({ focus_factor_enabled: true });
    await b.call('save_vision', { title: 'Garden' });
    await b.call('save_project', { title: 'Beds', vision: 'Garden' });
    await b.call('create_tasks', { tasks: [{ title: 'Dig', in: 'Beds' }] });
    const { session } = await b.call('log_time', { task: 'Dig', started: ago(200), minutes: 60, focus: 0.5 });
    const logged = async () => (await b.call('get_item', { item: 'Dig' })).logged_minutes;
    expect(await logged()).toBe(30);

    expect(await b.call('update_settings', { focus_factor_enabled: false })).toMatchObject({ focus_factor_enabled: false });
    expect(await logged()).toBe(60);
    // a change to something else does not write over the focus it has
    const edited = await b.call('edit_session', { session: session.id, completed: true });
    expect(edited.session.focus).toBeUndefined();
    expect(edited.session.counts_as_minutes).toBeUndefined();
    expect((await b.call('get_analytics')).average_focus).toBeUndefined();

    await b.call('update_settings', { focus_factor_enabled: true });
    expect(await logged()).toBe(30);
    expect((await b.call('get_analytics')).average_focus).toBe(0.5);
  });

  it('puts tasks, events and all-day items on the Agenda, and says what they run into', async () => {
    const d = addDays(today, 3);
    const { scheduled } = await a.call('schedule_blocks', {
      blocks: [
        { task: 'Chapter one', starts: at(d, '09:00') },
        { title: 'Dentist', starts: at(d, '10:00'), ends: at(d, '11:00'), blocks_time: true, color: 'rose', locked: true },
        { title: 'Conference', all_day: { first: d, last: addDays(d, 1) } },
        { kind: 'break', starts: at(d, '21:00'), minutes: 15 },
      ],
    });
    expect(scheduled[0]).toMatchObject({ title: 'Chapter one', minutes: 90, starts: expect.stringContaining(`${d}T09:00`), note_well: [expect.stringContaining('overlaps "Dentist"')] });
    expect(scheduled[1]).toMatchObject({ kind: 'timeblock', locked: true, blocks_time: true, color: 'rose' });
    expect(scheduled[2]).toMatchObject({ kind: 'all_day', first_day: d, last_day: addDays(d, 1) });
    expect(scheduled[3].note_well).toEqual(['is partly or wholly in reserved hours']);
    expect((await a.call('get_item', { item: 'Chapter one' })).status).toBe('scheduled');

    const agenda = await a.call('get_agenda', { from: d, to: addDays(d, 1) });
    expect(agenda.days.map((x: Answer) => titles(x.items))).toEqual([['Conference', 'Chapter one', 'Dentist', 'Break'], ['Conference']]);
    expect(agenda.days[0].planned_hours).toBe(1.5);

    // free time goes around them, within the hours not reserved
    const { free } = await a.call('find_free_time', { from: d, to: d, minutes: 60 });
    expect(free.map((f: Answer) => [f.starts.slice(11, 16), f.ends.slice(11, 16)])).toEqual([['08:00', '09:00'], ['11:00', '20:00']]);

    // locked things stay until unlocked; a new start alone keeps the length
    expect(await a.refused('update_block', { block: scheduled[1].id, starts: at(d, '12:00') })).toContain('locked');
    expect(await a.call('update_block', { block: scheduled[1].id, locked: false, starts: at(d, '12:00'), title: 'Dentist (moved)' })).toMatchObject({ title: 'Dentist (moved)', minutes: 60, starts: expect.stringContaining('T12:00') });
    const day = await a.call('update_block', { block: scheduled[0].id, all_day: { first: d } });
    expect(day).toMatchObject({ kind: 'all_day', first_day: d, last_day: d });
    expect(await a.call('update_block', { block: scheduled[0].id, starts: at(d, '15:00'), minutes: 45 })).toMatchObject({ kind: 'task', minutes: 45 });
    await a.call('delete_record', { kind: 'block', ids: scheduled.map((s: Answer) => s.id) });
    expect((await a.call('get_agenda', { from: d, to: d })).days[0].items).toBeUndefined();
  });

  it('finds a time by itself when none is given, one after another', async () => {
    const { scheduled } = await a.call('schedule_blocks', { blocks: [{ task: 'Chapter one' }, { task: 'Chapter two' }] });
    const [x, y] = scheduled;
    expect(x.note_well).toBeUndefined();
    expect(y.note_well).toBeUndefined();
    expect(Date.parse(y.starts)).toBeGreaterThanOrEqual(Date.parse(x.ends));
    expect(Date.parse(x.starts)).toBeGreaterThan(Date.now() - 60_000);
    await a.call('delete_record', { kind: 'block', ids: [x.id, y.id] });
    expect(await a.refused('schedule_blocks', { blocks: [{ title: 'No task or time', task: 'Notes' }] })).toContain('by `task` alone');
  });

  it("asks Prisms' scheduler, and accepts or rejects what it suggests", async () => {
    const { suggestions, without_an_estimate } = await a.call('suggest_schedule');
    expect(titles(suggestions).sort()).toEqual(['Chapter one', 'Chapter two']);
    expect(without_an_estimate).toBe(1);
    expect((await a.call('get_item', { item: 'Chapter one' })).status).toBe('available'); // a suggestion is not a plan
    const one = suggestions.find((s: Answer) => s.title === 'Chapter one');
    const r = await a.call('answer_suggestions', { accept: [one.id], reject: 'all' });
    expect(titles(r.accepted)).toEqual(['Chapter one']);
    expect(r.rejected).toBe(1);
    expect((await a.call('get_item', { item: 'Chapter one' })).status).toBe('scheduled');
    expect(await a.refused('answer_suggestions', { accept: 'all' })).toContain('no suggestions');
    await a.call('delete_record', { kind: 'block', ids: [one.id] });
  });

  it('saves another plan for a week, keeping the Agenda as it is as plan A', async () => {
    const monday = addDays(today, 21);
    const { scheduled } = await a.call('schedule_blocks', { blocks: [{ task: 'Chapter two', starts: at(monday, '09:00') }] });
    const b = await a.call('save_agenda_plan', { name: 'If it rains', week_of: monday, tasks: [{ task: 'Notes', starts: at(monday, '10:00'), minutes: 30 }] });
    expect(b).toMatchObject({ letter: 'B', name: 'If it rains', tasks: [{ title: 'Notes', minutes: 30 }] });
    const { plans } = await a.call('list_agenda_plans');
    expect(plans.map((p: Answer) => p.letter)).toEqual(['A', 'B']);
    expect(plans[0].followed_on).toHaveLength(7);
    expect(titles(plans[0].tasks)).toEqual(['Chapter two']);
    expect((await a.call('get_agenda', { from: monday, to: monday })).days[0].items).toMatchObject([{ title: 'Chapter two' }]); // unchanged
    expect((await a.call('save_agenda_plan', { plan: b.id, name: 'Rain plan' })).name).toBe('Rain plan');
    // an event is not a task, and searching for one would not make it so
    const event = (await a.call('schedule_blocks', { blocks: [{ title: 'Physio – Dr. Okafor', starts: at(monday, '11:00'), minutes: 45, note: 'Bring the scan' }] })).scheduled[0].id;
    for (const task of ['Physio – Dr. Okafor', event]) {
      const why = await a.refused('save_agenda_plan', { plan: b.id, tasks: [{ task, starts: at(monday, '11:00') }] });
      expect(why).toContain('as an event');
      expect(why).toContain('arranges tasks only');
    }
    expect((await a.call('search', { query: 'physio' })).results).toMatchObject([{ type: 'event', id: event, title: 'Physio – Dr. Okafor', starts: expect.stringContaining(`${monday}T11:00`) }]);
    expect((await a.call('search', { query: 'scan', types: ['event'] })).results).toMatchObject([{ id: event, found_in: 'Bring the scan' }]);
    await a.call('delete_record', { kind: 'block', ids: [event] });
    expect(await a.refused('delete_record', { kind: 'agenda_plan', ids: [plans[0].id] })).toContain('stays');
    await a.call('delete_record', { kind: 'agenda_plan', ids: [b.id] });
    await a.call('delete_record', { kind: 'block', ids: [scheduled[0].id] });
  });

  it('runs the clock: in, out, review, and the log', async () => {
    const on = await a.call('clock_in', { task: 'Chapter one', started: ago(50) });
    expect(on.running).toMatchObject([{ title: 'Chapter one', running: true }]);
    expect((await a.call('get_item', { item: 'Chapter one' })).status).toBe('ongoing');
    expect(await a.refused('clock_in', { task: 'Chapter one' })).toContain('already running');
    expect(await a.refused('clock_in', { task: 'Notes', started: localTime(Date.now() + 3_600_000, TZ) })).toContain('in the future');
    const off = await a.call('clock_out', { focus: 0.5 });
    expect(off.session).toMatchObject({ focus: 0.5 });
    expect(off.session.minutes).toBeGreaterThanOrEqual(49);
    expect(off.task.logged_minutes).toBeGreaterThanOrEqual(24);
    expect(off.task.logged_minutes).toBeLessThanOrEqual(26);
    expect(await a.refused('clock_out')).toContain('No timer is running');

    // time that was not timed, on a task finished in it
    const past = await a.call('log_time', { task: 'Chapter two', started: ago(120), minutes: 30, completed: true });
    expect(past.task).toMatchObject({ status: 'done', logged_minutes: 30 });
    const log = await a.call('get_time_log', { from: 'today' });
    expect(titles(log.sessions)).toEqual(['Chapter one', 'Chapter two']);
    expect(log.by_project).toMatchObject([{ project: 'Novel' }]);
    expect(log.total_hours).toBeGreaterThan(0.85);

    const fixed = await a.call('edit_session', { session: past.session.id, started: ago(140) });
    expect(fixed.session).toMatchObject({ minutes: 50, edited: true });
    expect((await a.call('edit_session', { session: past.session.id, restore_times: true })).session.minutes).toBe(30);
    await a.call('delete_record', { kind: 'session', ids: [past.session.id] });
    expect(titles((await a.call('get_time_log', { from: 'today' })).sessions)).toEqual(['Chapter one']);
    expect((await a.call('log_break', { started: ago(15), minutes: 10 })).break).toMatchObject({ kind: 'break', minutes: 10 });
  });

  it('leaves a session for Review, and clears it from there', async () => {
    await a.call('clock_in', { task: 'Notes', started: ago(200) });
    await a.call('clock_out', { ended: ago(190) });
    expect((await a.call('get_today')).sessions_to_review).toBe(1);
    expect((await a.call('list_reviews')).sessions).toMatchObject([{ title: 'Notes', needs_review: true }]);
    expect(await a.call('close_reviews', { accept_sessions: 'all' })).toMatchObject({ cleared: 1 });
    expect((await a.call('list_reviews')).total).toBe(0);
  });

  it('habits: checked off, taken back, a time goal and a skill', async () => {
    await a.call('save_habit', { title: 'Stretch', vision: 'Write' });
    const goal = await a.call('save_habit', { title: 'Ten hours', vision: 'Write', every: 'weekly', time_goal: { counts_time_on: 'Novel', minutes: 20 } });
    // the session of the clock test counts toward it: 50 minutes at half focus
    expect(goal).toMatchObject({ kind: 'time goal', every: 'week', done: true, goal: { counts_time_on: 'Novel', of: 20 } });
    const skill = await a.call('save_habit', { title: 'Prose', vision: 'Write', mastery_hours: 100, levels_hours: [1, 10] });
    expect(skill).toMatchObject({ kind: 'skill', practice: { hours: 0, level: 0, next_level_at_hours: 1 } });
    await a.call('create_tasks', { tasks: [{ title: 'Free writing', habit: 'Prose' }] });
    await a.call('log_time', { task: 'Free writing', started: ago(400), minutes: 90 });
    expect((await a.call('list_habits')).habits.find((x: Answer) => x.title === 'Prose').practice).toMatchObject({ hours: 1.5, level: 1 });

    const { habits } = await a.call('check_habit', { habits: ['Stretch'] });
    expect(habits[0]).toMatchObject({ done: true, streak: { current: 1 } });
    await a.call('check_habit', { habits: ['Stretch'] }); // twice is once
    expect((await a.call('get_habit_history', { habit: 'Stretch' })).done_on).toHaveLength(1);
    expect((await a.call('check_habit', { habits: ['Stretch'], done: false })).habits[0].done).toBe(false);
    expect(await a.refused('check_habit', { habits: ['Ten hours'] })).toContain('time goal');
    expect(await a.refused('check_habit', { habits: ['Stretch'], day: 'tomorrow' })).toContain('ahead of time');
    expect(await a.call('save_habit', { habit: 'Stretch', every: 'weekly', title: 'Long stretch' })).toMatchObject({ title: 'Long stretch', every: 'week', rule: 'FREQ=WEEKLY' });
    await a.call('delete_record', { kind: 'habit', ids: ['Long stretch'] });
  });

  // found by letting Claude Code loose on it with nothing but the tools
  it('says what an assistant would otherwise have to work out', async () => {
    const d = addDays(today, 6);
    await a.call('create_tasks', { tasks: [{ title: 'Read the draft', in: 'Novel', estimate_minutes: 40 }] });
    const { scheduled } = await a.call('schedule_blocks', { blocks: [{ task: 'Read the draft', starts: at(d, '09:00') }] });
    const block = scheduled[0].id;
    expect(scheduled[0].left_over).toBeUndefined();
    await a.call('update_block', { block, starts: at(d, '10:00') });

    // finished early: its time ahead is pointed out, there and on the Agenda, and only then
    const done = await a.call('log_time', { task: 'Read the draft', started: ago(300), minutes: 40, focus: 0.5, completed: true });
    expect(done.left_on_agenda).toMatchObject([{ block, title: 'Read the draft' }]);
    expect((await a.call('get_agenda', { from: d, to: d })).days[0].items[0].left_over).toContain('delete_record');
    // the two figures for one session explain each other
    expect(done).toMatchObject({ session: { minutes: 40, focus: 0.5, counts_as_minutes: 20 }, task: { logged_minutes: 20 } });

    // the log names what a block, a session and a habit are, even once they are gone
    await a.call('delete_record', { kind: 'block', ids: [block] });
    expect((await a.call('complete_tasks', { tasks: ['Read the draft'] })).left_on_agenda).toBeUndefined();
    const { changes } = await a.call('get_changes', { limit: 200 });
    const item = (change: string): string => changes.find((x: Answer) => x.change === change).item;
    expect(item('block.move')).toMatch(/^Agenda: #\d+ Read the draft$/);
    expect(item('block.delete')).toBe(item('block.move'));
    expect(item('timer.review')).toMatch(/^session on #\d+ Read the draft$/);

    // a day before the habit began counts nowhere, so it is refused rather than swallowed
    await a.call('save_habit', { title: 'Walk', vision: 'Write' });
    expect(await a.refused('check_habit', { habits: ['Walk'], day: 'yesterday' })).toContain('save_habit');
    // kept before it was added: give it that first day, and the days since count
    expect(await a.refused('save_habit', { habit: 'Walk', started: 'tomorrow' })).toContain('still to come');
    const day = (await a.call('get_today')).day as string;
    expect((await a.call('save_habit', { habit: 'Walk', started: addDays(day, -1) })).since).toBe(addDays(day, -1));
    await a.call('check_habit', { habits: ['Walk'], day: 'yesterday' });
    expect((await a.call('check_habit', { habits: ['Walk'] })).habits[0].streak.current).toBe(2);
    expect((await a.call('save_habit', { habit: 'Walk', started: null })).not_counted).toContain('1 check-offs before');
    await a.call('delete_record', { kind: 'habit', ids: ['Walk'] });
    await a.call('save_habit', { title: 'Walk', vision: 'Write' });
    expect((await a.call('get_changes', { limit: 1 })).changes[0]).toMatchObject({ change: 'habit.create', item: 'habit Walk' });
    await a.call('delete_record', { kind: 'habit', ids: ['Walk'] });
  });

  it('gives the time on the clock beside what counts, where the two differ', async () => {
    // an account of its own: the other tests' sessions would overlap these
    const b = await h.connect((await h.token(await h.account())).token);
    await b.call('update_settings', { timezone: TZ, day_starts_at_hour: (Number(localTime(Date.now(), TZ).slice(11, 13)) + 12) % 24 });
    await b.call('save_project', { title: 'Shop', vision: 'Personal' });
    await b.call('save_task_group', { title: 'Opening', project: 'Shop' });
    await b.call('create_tasks', { tasks: [{ title: 'Paint', in: 'Opening', estimate_minutes: 120 }, { title: 'Call', in: 'Shop', estimate_minutes: 60 }, { title: 'Sweep', in: 'Shop' }] });
    await b.call('log_time', { task: 'Paint', started: ago(300), minutes: 90, focus: 0.8 });
    expect(await b.call('get_item', { item: 'Paint' })).toMatchObject({ logged_minutes: 72, clocked_minutes: 90 });
    expect(await b.call('get_item', { item: 'Shop' })).toMatchObject({ logged_hours: 1.2, clocked_hours: 1.5 });

    // side by side: the two share it, and each session says what it adds
    await b.call('log_time', { task: 'Call', started: ago(200), minutes: 60, focus: 1 });
    const { session } = await b.call('log_time', { task: 'Sweep', started: ago(200), minutes: 60, focus: 1 });
    expect(session).toMatchObject({ minutes: 60, counts_as_minutes: 30, side_by_side: expect.any(String) });
    const log = await b.call('get_time_log', { from: 'yesterday' });
    expect(log).toMatchObject({ total_hours: 2.2, clocked_hours: 3.5, by_project: [{ project: 'Shop', hours: 2.2, clocked_hours: 3.5 }] });
    // a task group adds up its tasks
    expect(await b.call('get_time_log', { from: 'yesterday', in: 'Opening' })).toMatchObject({ total_hours: 1.2, clocked_hours: 1.5 });
    expect(await b.call('get_analytics', { from: 'yesterday', to: 'today' })).toMatchObject({ hours: 2.2, clocked_hours: 3.5 });

    // nothing to explain, nothing said; and 45 minutes is not 0.8 hours
    await b.call('save_habit', { title: 'Piano', vision: 'Personal', mastery_hours: 100, levels_hours: [1] });
    await b.call('create_tasks', { tasks: [{ title: 'Scales', habit: 'Piano' }] });
    expect((await b.call('log_time', { task: 'Scales', started: ago(100), minutes: 45, focus: 1 })).task.clocked_minutes).toBeUndefined();
    expect((await b.call('list_habits')).habits[0].practice.hours).toBe(0.75);

    // what is left is what is left now, also for days before the tasks were entered here
    const past = await b.call('get_analytics', { project: 'Shop', from: addDays(today, -20), to: addDays(today, -3) });
    expect(past.burndown).toMatchObject({ hours_left: 3, hours_left_at_end: 0, open_without_an_estimate: 1, note: expect.stringContaining('No finish day') });
    expect(past.burndown.would_finish).toBeUndefined();
    expect((await b.call('get_analytics', { project: 'Shop' })).burndown).toMatchObject({ hours_left: 3, hours_added: 3 });
  });

  it('the journal: append, exact edits, title, tags, and a lock that holds', async () => {
    expect((await a.call('write_journal', { append: 'Slept well.', title: 'Monday', tags: ['#Calm', 'calm'] })).note).toMatchObject({ text: 'Slept well.', title: 'Monday', tags: ['calm'] });
    await a.call('write_journal', { append: 'Wrote a page.' });
    expect((await a.call('write_journal', { edits: [{ find: 'a page', with: 'two pages' }] })).note.text).toBe('Slept well.\n\nWrote two pages.');
    expect(await a.refused('write_journal', { edits: [{ find: 'e', with: 'x' }] })).toContain('times in the note');
    const day = (await a.call('get_journal')).days[0];
    expect(day.day_log).toContain('Chapter one');
    expect((await a.call('search', { query: 'two pages', types: ['journal'] })).results).toMatchObject([{ type: 'journal', title: 'Monday' }]);

    await a.call('write_journal', { locked: true });
    expect(await a.refused('write_journal', { append: 'more' })).toContain('locked');
    expect(await a.refused('delete_record', { kind: 'journal_note', ids: ['today'] })).toContain('locked');
    await a.call('write_journal', { locked: false, append: 'And rested.' });
    await a.call('delete_record', { kind: 'journal_note', ids: ['today'] });
    expect((await a.call('get_journal', { day_log: false })).days).toEqual([]);
    expect(await a.refused('write_journal', { title: 'Nothing here' })).toContain('no note');
  });

  it('the note of a week, a month or a quarter is another one than the day’s, with what was completed', async () => {
    const first = await a.call('write_journal', { period: 'quarter', append: 'Aim high.', title: 'Goals', tags: ['plan'] });
    expect(first).toMatchObject({ period: 'quarter', note: { text: 'Aim high.', title: 'Goals', tags: ['plan'] } });
    expect((await a.call('write_journal', { period: 'quarter', append: 'And rest.' })).note.text).toBe('Aim high.\n\nAnd rest.');
    const quarter = await a.call('get_journal', { period: 'quarter' });
    expect(quarter).toMatchObject({ period: 'quarter', from: first.from, to: first.to, note: { title: 'Goals' } });
    expect(quarter.completed).toContain('Chapter two');
    expect(quarter.completed).not.toContain('Chapter one'); // planned and clocked, not finished
    expect((await a.call('get_journal', { period: 'month' })).note).toBeUndefined();
    expect((await a.call('get_journal', { day_log: false })).days).toEqual([]); // nothing was written on today

    await a.call('write_journal', { period: 'quarter', locked: true });
    expect(await a.refused('write_journal', { period: 'quarter', append: 'more' })).toContain('locked');
    expect(await a.refused('delete_record', { kind: 'period_note', ids: [quarter.note.id] })).toContain('locked');
    await a.call('write_journal', { period: 'quarter', locked: false });
    await a.call('delete_record', { kind: 'period_note', ids: [quarter.note.id] });
    expect((await a.call('get_journal', { period: 'quarter' })).note).toBeUndefined();
  });

  it('event tags: put on, answered, cleared, taken off', async () => {
    const { scheduled } = await a.call('schedule_blocks', { blocks: [{ title: 'Call', starts: at(addDays(today, 5), '10:00'), minutes: 30 }] });
    const block = scheduled[0].id;
    expect(await a.refused('tag_block', { block, tag: 'On time?', answer: 'yes' })).toContain('save_tag makes one');
    expect(await a.refused('delete_item', { item: block })).toMatch(/not an item.*delete_record takes it off/);
    await a.call('save_tag', { label: 'On time?' });
    expect(await a.call('tag_block', { block, tag: 'On time?', answer: 'yes' })).toMatchObject({ yes: 1, no: 0 });
    expect(await a.call('tag_block', { block, tag: 'On time?', answer: 'no' })).toMatchObject({ yes: 0, no: 1 });
    expect((await a.call('tag_block', { block, tag: 'On time?', answer: 'clear' })).unanswered).toMatchObject([{ title: 'Call' }]);
    await a.call('tag_block', { block, tag: 'On time?', take_off: true });
    expect((await a.call('save_tag', { tag: 'On time?', label: 'Punctual?' })).label).toBe('Punctual?');
    await a.call('delete_record', { kind: 'event_tag', ids: ['Punctual?'] });
    expect((await a.call('list_tags')).tags).toEqual([]);
  });

  it('analytics add up, with a burndown for a project', async () => {
    const x = await a.call('get_analytics', { from: 'today' });
    expect(x.hours).toBeGreaterThan(1.9); // 25 effective + 10 + 90 minutes, whatever the day boundary
    expect(x.by_vision.map((v: Answer) => v.vision)).toContain('Write');
    const p = await a.call('get_analytics', { project: 'Novel' });
    expect(p.burndown).toMatchObject({ hours_left: expect.any(Number), note: expect.any(String) });
    expect(p.tasks_finished).toBe(2);
  });

  it('the small hours: "today" is the calendar\'s on the Agenda, and the user\'s everywhere else', async () => {
    // make the user's day turn over just ahead of now, so the clock stands late in yesterday's day
    const was = (await a.call('get_settings')).day_starts_at_hour as number;
    const hour = Number(localTime(Date.now(), TZ).slice(11, 13));
    if (hour === 23) return; // the reset cannot be put ahead of now on the same date
    await a.call('update_settings', { day_starts_at_hour: hour + 1 });
    const calendar = bucketDate(asEpochMillis(Date.now()), 0, TZ);
    const overview = await a.call('get_today');
    expect(overview.day).toBe(addDays(calendar, -1));
    expect((await a.call('get_agenda', { from: 'today', to: 'today' })).days.map((d: Answer) => d.day)).toEqual([calendar]);
    await a.call('update_settings', { day_starts_at_hour: was });
  });

  it("the day's overview has it all in one call", async () => {
    await a.call('update_tasks', { updates: [{ task: 'Notes', due: 'today' }, { task: 'Chapter one', due: 'yesterday' }] });
    const t = await a.call('get_today');
    expect(t).toMatchObject({ timezone: TZ, due: [{ title: 'Notes' }], overdue: [{ title: 'Chapter one', overdue: true }], });
    expect(titles(t.finished).sort()).toEqual(['Chapter two', 'Read the draft']);
    expect(t.hours_left_today).toBeGreaterThan(0);
    expect(titles(t.habits)).toEqual(expect.arrayContaining(['Ten hours', 'Prose']));
  });
});
