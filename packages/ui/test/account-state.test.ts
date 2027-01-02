/**
 * V-17: nothing of one account is left on a shared device for the next, and what belongs
 * to the device stays.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const A = '01a2a953-8ac6-76a3-895d-5822a5240b98';
const B = '01a2a953-8ac6-76a3-895d-5822a5240b99';
const PROJECT = '01a2a953-8ac6-76a3-895d-5822a5240baa';

class MemoryStorage {
  private readonly map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  key = (i: number) => [...this.map.keys()][i] ?? null;
  getItem = (k: string) => this.map.get(k) ?? null;
  setItem = (k: string, v: string) => void this.map.set(k, v);
  removeItem = (k: string) => void this.map.delete(k);
  keys = () => [...this.map.keys()].sort();
}

let store: MemoryStorage;
beforeEach(() => {
  store = new MemoryStorage();
  vi.stubGlobal('localStorage', store);
  vi.stubGlobal('window', { localStorage: store, addEventListener: () => undefined, removeEventListener: () => undefined });
  vi.resetModules();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

/** How the device is set, by whoever uses it. */
const DEVICE = { 'prisms.clock.format': '24h', 'prisms.sidebar.collapsed': '1', 'prisms.agenda.snap': '15', 'prisms.language.profile': 'scrum', 'prisms.device_id': 'web-01a2a953-8ac6-76a3', 'prisms.hlc_last': '01a2a9538ac6-0000-web-1', 'prisms.id_last_ms': '1798600000000', 'somebody.else': A };
/** What an account's use of it leaves. */
const ACCOUNT = {
  'prisms.journal.filter': JSON.stringify({ tag: 'therapy', project: { id: PROJECT, title: 'Leave him' }, vision: null }),
  'prisms.journal.locked': JSON.stringify({ '2026-06-01': true }),
  'prisms.hlc_floor': 'ffffffffffff-0000-x',
  'prisms.myday.pins': '[]',
  [`prisms.break.${A}`]: JSON.stringify({ id: PROJECT, startedAt: 1, minutes: 10, tasks: [{ taskId: PROJECT, title: 'PRIVATE' }], prompted: false }),
  [`prisms.device-tz.${A}`]: 'Europe/Lisbon',
  'prisms.tasks.collapsed-projects': JSON.stringify([PROJECT]),
  [`prisms.roadmap.open.${PROJECT}`]: '[]',
  [`prisms.roadmap.unfolded.${PROJECT}`]: '1',
};
const fill = () => {
  for (const [k, v] of Object.entries({ ...DEVICE, ...ACCOUNT })) store.setItem(k, v);
};

describe('signing out', () => {
  it('clears what the account left, and leaves the device as it was', async () => {
    fill();
    const { clearAccountClientState } = await import('../src/model/account-state');
    clearAccountClientState(A);
    expect(store.keys()).toEqual(Object.keys(DEVICE).sort());
  });

  it('clears it in memory too', async () => {
    fill();
    const { clearAccountClientState } = await import('../src/model/account-state');
    const { loadBreak } = await import('../src/model/break');
    const runtime = await import('../src/powersync/client-runtime');
    const filter = await import('../src/model/journal-filter');
    expect(loadBreak(A)?.tasks).toHaveLength(1);
    runtime.loadImportedHlcFloor(store);
    expect(runtime.createHlc('web-1', null)() > 'ffff').toBe(true); // the imported floor holds
    clearAccountClientState(A);
    expect(loadBreak(A)).toBeNull();
    expect(runtime.createHlc('web-1', null)() > 'ffff').toBe(false);
    // the module read its filter when it loaded; writing the empty one back is what clearing it does
    filter.resetJournalFilterForTests();
    expect(store.getItem('prisms.journal.filter')).toBeNull();
  });
});

describe('signing in', () => {
  it('as the same person keeps everything', async () => {
    const { claimAccountClientState } = await import('../src/model/account-state');
    claimAccountClientState(A);
    fill();
    claimAccountClientState(A);
    expect(store.getItem('prisms.journal.filter')).toContain('therapy');
    expect(store.getItem(`prisms.break.${A}`)).not.toBeNull();
  });

  it('as somebody else clears it first, also when nobody signed out', async () => {
    const { claimAccountClientState } = await import('../src/model/account-state');
    claimAccountClientState(A);
    fill();
    claimAccountClientState(B);
    expect(store.keys()).toEqual([...Object.keys(DEVICE), 'prisms.account'].sort());
    expect(store.getItem('prisms.account')).toBe(B);
  });

  it('works without any storage', async () => {
    const { claimAccountClientState, clearAccountClientState } = await import('../src/model/account-state');
    expect(() => (claimAccountClientState(A, null), clearAccountClientState(A, null))).not.toThrow();
  });
});

describe('every key an account’s data could end up under', () => {
  it('is one of those cleared: the rule is tried on all the keys the code has', async () => {
    const { readFileSync, readdirSync } = await import('node:fs');
    const path = await import('node:path');
    const url = await import('node:url');
    const root = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '../../..');
    const files = (dir: string): string[] => readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(`${dir}/${e.name}`) : /\.tsx?$/.test(e.name) ? [`${dir}/${e.name}`] : []));
    const keys = new Set<string>();
    for (const f of ['packages/ui/src', 'apps/web/src', 'apps/mobile/src'].flatMap(files)) for (const m of readFileSync(path.join(root, f), 'utf8').matchAll(/['"`](prisms\.[a-zA-Z0-9_.-]+)(\$\{)?/g)) keys.add(m[1]! + (m[2] || m[1]!.endsWith('.') ? PROJECT : ''));
    expect(keys.size).toBeGreaterThan(25);
    const { clearAccountClientState } = await import('../src/model/account-state');
    for (const k of keys) store.setItem(k, '1');
    clearAccountClientState(A);
    // one that is new here: is it how the device is set, or what an account did? Then name it in account-state.ts
    expect(store.keys()).toEqual([
      'prisms.agenda.list', 'prisms.agenda.range', 'prisms.agenda.snap', 'prisms.agenda.span', 'prisms.agenda.view', 'prisms.analytics.completion-view', 'prisms.capture.clock-in', 'prisms.clock.format',
      'prisms.device_id', 'prisms.dueDate.format', 'prisms.hlc_last', 'prisms.id_last_ms', 'prisms.language.profile',
      'prisms.mobile.habits.range', 'prisms.mobile.myday.done-open', 'prisms.mobile.plan.finished', 'prisms.mobile.tasks.dates', 'prisms.mobile.tasks.folds', 'prisms.mobile.tasks.page',
      'prisms.myday.list', 'prisms.myday.sides', 'prisms.myday.tab', 'prisms.noteDate.format',
      'prisms.phone.analytics-range', 'prisms.phone.asked-to-notify', 'prisms.phone.remind-blocks', 'prisms.phone.remind-habits', 'prisms.phone.remind-lead',
      'prisms.roadmap.flowLayout', 'prisms.roadmap.flowZoom', 'prisms.roadmap.view', 'prisms.server', 'prisms.server.who', 'prisms.sidebar.collapsed', 'prisms.sidebar.pinned', 'prisms.sign_out_left',
      'prisms.tasks.collapsed-projects', 'prisms.user', 'prisms.vision.shapeView', 'prisms.weather_prefs', 'prisms.week.format',
    ].sort());
  });
});
