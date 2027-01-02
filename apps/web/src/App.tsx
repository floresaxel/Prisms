/**
 * App shell: render the remembered account from its local PowerSync database at
 * once, confirm the Better Auth session in the background, and only then connect
 * (sync + upload) — see `session-boot.ts`. A global toast surfaces server
 * command rejections (the row itself rolls back via sync).
 *
 * Web redesign W1: consolidated routes with old→new redirects (D3) rendered
 * inside the Layout v2 shell (grouped nav + topbar); the running-timer pill and
 * its focus-review modal are global (GlobalTimer, D7). Nav badges come from the
 * shared read layer, so the shell composition lives in <Shell> (mounted BELOW
 * PrismsDataProvider) while db lifecycle + routing stay in <AuthedApp>.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import type { PowerSyncDatabase } from '@powersync/web';
import { PowerSyncContext } from '@powersync/react';
import {
  clearReadCaches,
  createReadinessGate,
  getDeviceId,
  Layout,
  loadImportedHlcFloor,
  PrismsDataProvider,
  ReadinessProvider,
  useActivityInbox,
  useGatePending,
  useHabitAutoComplete,
  useIsHydrated,
  useReviewInbox,
  useRoadmapExpiry,
  useSharedReady,
  type BreadcrumbSpec,
  type CommandContext,
  type CommandRejection,
  type NavGroupSpec,
  type NavItemSpec,
  type ReadinessGate,
} from '@prisms/ui';

import { claimAccountClientState, clearAccountClientState } from '@prisms/ui/model/account-state';

import { bootSession, signOut, type SessionUser } from './auth';
import { GlobalTimer } from './components/GlobalTimer';
import { TaskDetailProvider } from './components/TaskDetail';
import { TimersProvider } from './components/Timers';
import { TaskStepsProvider } from './task-steps';
import { SchemaUpgradeBanner } from './components/SchemaUpgradeBanner';
import { SyncChip } from './components/SyncChip';
import { TimezoneClock } from './components/TimezoneClock';
import { buildCompleteSound } from './complete-sound';
import { isDesktop, osNotify } from './desktop';
import { clearDrafts } from './drafts';
import { rejectionMessage } from './format';
import { ScreenBoundary } from './components/ScreenBoundary';
import { dayMorph } from './components/dayMorph';
import { holdPage, revealPage, swapPage } from './components/pageSwap';
import { useFollowDeviceTimezone } from './device-timezone';
import { clearLocalAccount, connectDb, dbFor, dropDb, forgetDb } from './powersync';
import { warmGlassEdges } from './glass-edges';
import { watchRowExits } from './row-exit';
import { useTerms, type Terms, tr } from './terms';
import {
  Agenda,
  Analytics,
  Automations,
  Habits,
  isScreenLoaded,
  Journal,
  MyDay,
  preloadAllScreens,
  loadScreen,
  preloadScreen,
  Projects,
  Review,
  Roadmap,
  Settings,
  Tasks,
  Vision,
  whenIdle,
  type Route,
} from './screens';
// Not split: it is the first thing a signed-out browser sees, and small.
import { Login } from './screens/Login';
import { forgetCachedUser, readCachedUser, rememberUser, settleBootSession } from './session-boot';
import { usePendingSessionReviews } from './session-reviews';

const ROUTES = new Set<Route>(['/', '/tasks', '/agenda', '/habits', '/journal', '/vision', '/roadmap', '/projects', '/analytics', '/automations', '/review', '/settings']);

// Old flat routes → new consolidated route (+ hub tab hash), applied once on boot
// (D3) so bookmarks and mid-migration deep links never 404. The hub reads the
// hash to select its tab.
const REDIRECTS: Record<string, string> = {
  '/inbox': '/tasks',
  '/worklist': '/',
  '/kanban': '/projects#board',
  '/gantt': '/projects#timeline',
  '/flowchart': '/projects#graph',
  '/decisions': '/projects#decisions',
  '/rules': '/automations#rules',
  '/blockers': '/automations#blockers',
  '/dashboard': '/analytics',
};

/**
 * The Roadmap tab left the Projects hub for its own Plan route, so the hash a
 * `/kanban`-era bookmark (or the redirect above) lands on has to follow it —
 * a pathname-keyed REDIRECT cannot see the hash.
 */
const HASH_REDIRECTS: Record<string, Record<string, string>> = {
  '/projects': { '#roadmap': '/roadmap' },
};

/** The page's breadcrumb, its name in the words of the language profile. */
function crumbFor(route: Route, t: Terms): BreadcrumbSpec {
  const c = CRUMBS[route];
  const page = { '/vision': t.vision.one, '/roadmap': t.roadmap.many, '/projects': t.project.many, '/tasks': t.task.many }[route as string];
  return page ? { ...c, page } : c;
}

const CRUMBS: Record<Route, BreadcrumbSpec> = {
  '/': { section: 'My work', page: 'My Day' },
  '/tasks': { section: 'My work', get page() {
    return tr('Tasks');
  } },
  '/agenda': { section: 'My work', get page() { return tr('Agenda'); } },
  '/habits': { section: 'Track & automate', page: 'Habits & Skills' },
  '/journal': { section: 'My work', page: 'Journal' },
  '/vision': { section: 'Plan', get page() {
    return tr('Vision');
  } },
  '/roadmap': { section: 'Plan', get page() {
    return tr('Roadmaps');
  } },
  '/projects': { section: 'Plan', get page() {
    return tr('Projects');
  } },
  '/analytics': { section: 'Track & automate', page: 'Analytics' },
  '/automations': { section: 'Track & automate', page: 'Automations' },
  '/review': { section: 'Track & automate', page: 'Review' },
  '/settings': { section: 'Workspace', page: 'Settings' },
};

/**
 * Where a URL lands, and the address-bar rewrites that gets it there — pure, so
 * the landing screen can be preloaded before anything is rewritten. First hop:
 * an old→new redirect for a legacy path; second hop: a route whose HASH moved
 * to a route of its own (`/projects#roadmap`). An unknown path lands on My Day
 * and keeps its URL.
 */
function landingFor(path: string, hash: string): { route: Route; rewrites: string[] } {
  const rewrites: string[] = [];
  const redirect = REDIRECTS[path];
  let href: string;
  if (redirect) {
    rewrites.push(redirect);
    href = redirect;
  } else if (ROUTES.has(path as Route)) {
    href = path + hash;
  } else {
    return { route: '/', rewrites };
  }
  const [hrefPath = '/', hrefHash] = href.split('#');
  const moved = hrefHash ? HASH_REDIRECTS[hrefPath]?.[`#${hrefHash}`] : undefined;
  if (moved) {
    rewrites.push(moved);
    return { route: moved as Route, rewrites };
  }
  return { route: hrefPath as Route, rewrites };
}

/** Boot route: apply the old→new redirects (replaceState) if the path is legacy. */
function resolveBootRoute(): Route {
  const { route, rewrites } = landingFor(window.location.pathname, window.location.hash);
  for (const href of rewrites) window.history.replaceState({}, '', href);
  return route;
}

// Start fetching the screen this page opens on now, while the rest of the
// startup chunk is still being evaluated (see `screens.ts`).
preloadScreen(landingFor(window.location.pathname, window.location.hash).route);

/**
 * A browser test wants the local database on `window.__db` (e2e/util/db.ts). It says so
 * before any of the page's own code runs, which only whoever drives the browser can do;
 * asked for later, by a script that got into the page, it is too late (V-26). Any build
 * will do, so there is no special one to make for the tests, or to ship by mistake.
 */
const TEST_WANTS_DB =
  ['localhost', '127.0.0.1'].includes(window.location.hostname) && (window as unknown as { __PRISMS_TEST__?: boolean }).__PRISMS_TEST__ === true;

/** The element around the current screen that a page switch blurs (see navigate). */
const PAGE_SWAP_ID = 'px-page';

/** The longest the first screen waits, hidden, for its data before it blurs in anyway. */
const BOOT_MAX_WAIT_MS = 700;

/**
 * Once the first screen is up, get ready what the next actions need, each in an idle
 * moment of its own: the edge glass's shader (the first scroll), the check-off sound
 * (the first click), then the other screens one by one, so switches never hitch.
 * Returns a cancel function.
 */
function getReady(): () => void {
  let cancel = whenIdle(() => {
    warmGlassEdges();
    cancel = whenIdle(() => {
      buildCompleteSound();
      cancel = preloadAllScreens();
    });
  });
  return () => cancel();
}

/**
 * First load — a reload, or the first screen after signing in: the page area
 * starts hidden and blurred, and blurs in once the first screen's chunk is here,
 * the local shared data has hydrated, and any screen-local reads inside `#px-page`
 * have settled, so what blurs in is the fully drawn page rather than a skeleton
 * or elements streaming top-to-bottom. A first sign-in can wait seconds on its
 * first sync, so after BOOT_MAX_WAIT_MS it blurs in regardless. The sidebar is
 * never held.
 */
function useBootReveal(route: Route, pageGate: ReadinessGate): (el: HTMLDivElement | null) => void {
  const hydrated = useIsHydrated();
  const sharedReady = useSharedReady();
  const gatePending = useGatePending(pageGate);
  const pageRef = useRef<HTMLDivElement | null>(null);
  // a ref callback runs at commit, before the first paint
  const holdRef = useCallback((el: HTMLDivElement | null) => {
    pageRef.current = el;
    if (el) holdPage(el);
  }, []);
  const [firstRoute] = useState(route);
  const [chunkReady, setChunkReady] = useState(false);
  const [capped, setCapped] = useState(false);
  useEffect(() => {
    let live = true;
    void loadScreen(firstRoute)
      .catch(() => undefined)
      .then(() => {
        if (live) setChunkReady(true);
      });
    const t = window.setTimeout(() => {
      if (live) setCapped(true);
    }, BOOT_MAX_WAIT_MS);
    return () => {
      live = false;
      window.clearTimeout(t);
    };
  }, [firstRoute]);
  const stopReady = useRef<(() => void) | null>(null);
  useEffect(
    () => () => {
      stopReady.current?.();
      stopReady.current = null;
    },
    [],
  );
  useEffect(() => {
    const el = pageRef.current;
    const ready = chunkReady && hydrated && sharedReady && gatePending === 0;
    if (!el || !(capped || ready)) return;
    // two frames: post-hydration effects, ResizeObservers and layout settle before reveal
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => {
        if (!capped && pageGate.pending() > 0) return;
        revealPage(el);
        // not before: anything done sooner holds up the first screen itself
        stopReady.current ??= getReady();
      });
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [capped, chunkReady, hydrated, sharedReady, gatePending, pageGate]);
  return holdRef;
}

/** Isolated null-rendering runner so 30s/300s habit checks never re-render Shell or Layout. */
function HabitAutoCompleter({ ctx }: { ctx: CommandContext }) {
  useHabitAutoComplete(ctx);
  return null;
}

/** The same for the expiry sweep: a temporary roadmap whose last day is over files itself in the archive. */
function RoadmapExpiry({ ctx }: { ctx: CommandContext }) {
  useRoadmapExpiry(ctx);
  return null;
}

/** Instantiate ONLY the active screen element instead of allocating all 12 per Shell render. */
function renderScreen(route: Route, ctx: CommandContext, navigate: (href: string) => void): ReactNode {
  switch (route) {
    case '/':
      return <MyDay ctx={ctx} onNavigate={navigate} />;
    case '/tasks':
      return <Tasks ctx={ctx} />;
    case '/agenda':
      return <Agenda ctx={ctx} onNavigate={navigate} />;
    case '/habits':
      return <Habits ctx={ctx} />;
    case '/journal':
      return <Journal ctx={ctx} />;
    case '/vision':
      return <Vision ctx={ctx} onNavigate={navigate} />;
    case '/roadmap':
      return <Roadmap ctx={ctx} onNavigate={navigate} />;
    case '/projects':
      return <Projects ctx={ctx} onNavigate={navigate} />;
    case '/analytics':
      return <Analytics />;
    case '/automations':
      return <Automations ctx={ctx} />;
    case '/review':
      return <Review ctx={ctx} />;
    case '/settings':
      return <Settings ctx={ctx} />;
    default:
      return <MyDay ctx={ctx} onNavigate={navigate} />;
  }
}

/** The pointer (or the keyboard) is on a screen's tab: fetch it now, ahead of the click. */
function preloadHref(href: string): void {
  const path = (href.split('#')[0] || '/') as Route;
  if (ROUTES.has(path)) preloadScreen(path);
}

/** Shell composition — mounted inside PrismsDataProvider so it can read the
 *  inbox/review counts for the nav badges. Layout itself stays presentational. */
function Shell({
  user,
  route,
  navRoute,
  navigate,
  pageGate,
  ctx,
  connected,
  rejections,
  onClearRejections,
  trouble,
  onClearTrouble,
  onSignOut,
}: {
  user: SessionUser;
  route: Route;
  /** Where the user is going: the sidebar and breadcrumb move at once, while
   *  `route` (the screen) follows when the page swap has blurred the old one out. */
  navRoute: Route;
  navigate: (href: string) => void;
  pageGate: ReadinessGate;
  ctx: CommandContext;
  connected: boolean;
  rejections: CommandRejection[];
  onClearRejections: () => void;
  trouble: string | null;
  onClearTrouble: () => void;
  onSignOut: () => void;
}) {
  const inboxCount = useActivityInbox().length;
  // the inbox plus the sessions put off with "Review later"
  const reviewCount = useReviewInbox().length + usePendingSessionReviews().length;
  const pageRef = useBootReveal(route, pageGate);
  // the account's timezone follows the device's ("Use this device's timezone", logged in the day log)
  useFollowDeviceTimezone(ctx);
  // a row taken out of any list on the page collapses away instead of vanishing
  useEffect(() => watchRowExits(document.getElementById(PAGE_SWAP_ID)), []);

  // the words of the language profile (Settings › Language)
  const terms = useTerms();
  const groups: NavGroupSpec[] = useMemo(
    () => [
      {
        label: 'Plan',
        // top-down, the way the tree is: a vision owns roadmaps, a roadmap owns
        // projects. Each level is managed on its own screen (I1). It comes first:
        // the plan sets what the day's work is for.
        items: [
          { key: 'vision', label: terms.vision.one, href: '/vision', icon: 'pentagon' },
          { key: 'roadmap', label: terms.roadmap.many, href: '/roadmap', icon: 'route' },
          { key: 'projects', label: terms.project.many, href: '/projects', icon: 'layers' },
        ],
      },
      {
        label: 'My work',
        items: [
          { key: 'tasks', label: terms.task.many, href: '/tasks', icon: 'list', badge: inboxCount },
          { key: 'myday', label: 'My Day', href: '/', icon: 'sun' },
          { key: 'agenda', label: tr('Agenda'), href: '/agenda', icon: 'cal' },
          { key: 'journal', label: 'Journal', href: '/journal', icon: 'book' },
        ],
      },
      {
        // what runs on its own and what it adds up to: habits that repeat,
        // the hours they log, and the rules that act for you
        label: 'Track & automate',
        items: [
          { key: 'habits', label: 'Habits & Skills', href: '/habits', icon: 'repeat' },
          { key: 'dashboard', label: 'Analytics', href: '/analytics', icon: 'chart' },
          { key: 'review', label: 'Review', href: '/review', icon: 'bell', badge: reviewCount, badgeTone: 'alert' },
          { key: 'automations', label: 'Automations', href: '/automations', icon: 'zap' },
        ],
      },
    ],
    [inboxCount, reviewCount, terms],
  );
  const foot: NavItemSpec[] = useMemo(() => [{ key: 'settings', label: 'Settings', href: '/settings', icon: 'sliders' }], []);

  // The same element until something it is given changes, so the open screen is not
  // rendered again for a badge in the sidebar. The profile is one of those things:
  // Settings stays mounted through a change of it, and has to show the new words.
  const screen = useMemo(() => renderScreen(route, ctx, navigate), [route, ctx, navigate, terms.profile]);

  return (
    <TaskStepsProvider>
    <TimersProvider ctx={ctx}>
    <TaskDetailProvider ctx={ctx}>
    <Layout
      groups={groups}
      foot={foot}
      // the brand mark opens a collapsed sidebar; once open it goes to My Day
      brandHref="/"
      // the roadmap is a canvas: the board runs edge to edge under the top bar (the
      // sidebar is wherever the pin keeps it, as on every screen)
      // the journal is a sheet in a frame, and scrolls inside itself; so is my day
      bleed={route === '/roadmap' || route === '/journal' || route === '/'}
      // the agenda too, though its page still scrolls (the rail goes under the calendar in a small window),
      // and tasks: their projects' names are on the ground, the tasks on the sheet
      frame={route === '/journal' || route === '/agenda' || route === '/tasks' || route === '/'}
      active={navRoute}
      onNavigate={navigate}
      onIntent={preloadHref}
      breadcrumb={crumbFor(navRoute, terms)}
      clock={<TimezoneClock ctx={ctx} />}
      timer={<GlobalTimer away={navRoute === '/'} />}
      user={{ name: user.name, email: user.email }}
      sync={<SyncChip connected={connected} />}
      footer={
        <>
          {isDesktop() && (
            <button
              className="px-btn"
              data-testid="desktop-notify"
              onClick={() => void osNotify('Prisms', 'Desktop notifications are working.')}
            >
              Test notification
            </button>
          )}
          <button className="px-btn" data-testid="sign-out" onClick={onSignOut}>
            Sign out
          </button>
        </>
      }
    >
      <SchemaUpgradeBanner />
      {trouble !== null && (
        <div className="px-error" role="alert" data-testid="sign-out-trouble" onClick={onClearTrouble}>
          {trouble}
        </div>
      )}
      {rejections.length > 0 && (
        <div className="px-error" data-testid="rejection-toast" onClick={onClearRejections}>
          {rejections.map((r) => rejectionMessage(r.reject_code)).join(' ')}
        </div>
      )}
      {/* The page area: stays mounted across screens so a sidebar switch can blur
          the old page out and the new one in (navigate → swapPage). */}
      {/* data-route: the screen actually shown (it lags navRoute during a swap) */}
      <div id={PAGE_SWAP_ID} data-route={route} ref={pageRef}>
        <ReadinessProvider gate={pageGate}>
          {/* keyed by route: a screen that failed to load does not take the next one down with it. And by
              the language profile, so a change made in another tab renames everything on this one too
              (not Settings, where the change is made: it keeps its place and its Saved note) */}
          <ScreenBoundary key={route === '/settings' ? route : `:${terms.profile}`}>{screen}</ScreenBoundary>
        </ReadinessProvider>
      </div>
    </Layout>
    </TaskDetailProvider>
    </TimersProvider>
    </TaskStepsProvider>
  );
}

function AuthedApp({
  user,
  sessionChecked,
  onSignOut,
}: {
  user: SessionUser;
  /** The server has said who is signed in (or cannot be asked). Sync waits for it; the screens do not. */
  sessionChecked: boolean;
  onSignOut: () => void;
}) {
  const dbRef = useRef<PowerSyncDatabase | null>(null);
  // the instance `early-open.ts` started opening at load, when this is the remembered account
  if (dbRef.current === null) dbRef.current = dbFor(user.id);
  const db = dbRef.current;
  const clearedRef = useRef(false);

  // §13.2/S9-F1: end this account's LOCAL presence on sign-out — warn if there
  // are unsynced commands (they'd be lost), then wipe the replica + queue and the
  // in-memory read caches so nothing of this account survives for the next login.
  const handleSignOut = useCallback(async () => {
    try {
      const cleared = await clearLocalAccount(db, (pending) =>
        window.confirm(`${pending} unsynced change(s) will be lost. Sign out anyway?`),
      );
      if (!cleared) return; // user cancelled at the unsynced-changes warning
      clearedRef.current = true; // signal the unmount cleanup not to double-disconnect
    } catch (e) {
      // V-17: a sign-in form on screen would say this browser holds nothing of theirs any more
      console.error('sign-out cleanup failed', e);
      setTrouble('Your data could not be removed from this browser, so you are still signed in. Close other Prisms tabs and try again.');
      return;
    }
    onSignOut();
  }, [db, onSignOut]);

  // §13.1/R20: re-observe the persisted import HLC floor before any command is
  // minted, so a post-import reload still orders new edits after imported state.
  const flooredRef = useRef(false);
  if (!flooredRef.current) {
    flooredRef.current = true;
    loadImportedHlcFloor();
  }

  const [rejections, setRejections] = useState<CommandRejection[]>([]);
  /** Why signing out did not work. */
  const [trouble, setTrouble] = useState<string | null>(null);
  const [route, setRoute] = useState<Route>(resolveBootRoute);
  const [connected, setConnected] = useState(false);

  // e2e-only: expose the PowerSync handle so a Playwright spec can page-eval the
  // LOCAL replica — e.g. the journal lazy-load proof asserts the seeded past-month
  // rows are NOT local until their month is viewed. V-26: only on the dev server, or
  // when the test asked for it (below). Being served on localhost says nothing: that is
  // where people run the real thing too.
  if (import.meta.env.DEV || TEST_WANTS_DB) {
    (window as unknown as { __db?: PowerSyncDatabase }).__db = db;
  }

  useEffect(() => {
    // Not before the server has said who is signed in. This device's queue
    // belongs to `user`; connecting would upload it under whatever session the
    // browser holds, and if that is someone else's, post `user`'s changes into
    // their account. Local reads need no session, so the screens are already up.
    if (!sessionChecked) return;
    let cancelled = false;
    let stopUpload: (() => void) | undefined;
    connectDb(db, (r) => setRejections(r))
      .then((stop) => {
        stopUpload = stop;
        if (cancelled) stop();
        else setConnected(true);
      })
      .catch((e: unknown) => console.error('powersync connect failed', e));
    return () => {
      cancelled = true;
      stopUpload?.();
      // sign-out already ran disconnectAndClear; don't double-disconnect.
      if (!clearedRef.current) void db.disconnect();
    };
  }, [db, sessionChecked]);

  // Moving to another screen blurs the whole page out, gets the next screen
  // ready, and blurs it in (pageSwap.ts). The sidebar follows the click at once
  // (navRoute); the screen itself (route) changes mid-swap. Staying on the same
  // screen (a new hash) does nothing.
  const [navRoute, setNavRoute] = useState<Route>(route);
  const navRef = useRef(route);
  const swapSeq = useRef(0);
  const pageGate = useMemo(() => createReadinessGate(), []);
  const navigate = useCallback((href: string) => {
    window.history.pushState({}, '', href);
    const next = (href.split('#')[0] || '/') as Route;
    const from = navRef.current;
    if (next === from) return;
    navRef.current = next;
    setNavRoute(next);
    const seq = ++swapSeq.current;
    void swapPage(
      document.getElementById(PAGE_SWAP_ID),
      loadScreen(next),
      () => seq === swapSeq.current,
      () => setRoute(next),
      { gate: pageGate, instant: isScreenLoaded(next), morph: dayMorph(from, next) },
    );
  }, [pageGate]);


  const ctx: CommandContext = useMemo(() => ({ userId: user.id, deviceId: getDeviceId() }), [user.id]);

  return (
    <PowerSyncContext.Provider value={db}>
      {/* §7.14 (Fix A): the shared read layer is mounted ABOVE the router, so its
          9 base subscriptions + FactContext/TreeIndex are created once per session
          and survive navigation (navigate() only swaps the screen below). */}
      <PrismsDataProvider db={db}>
        <HabitAutoCompleter ctx={ctx} />
        <RoadmapExpiry ctx={ctx} />
        <Shell
          user={user}
          route={route}
          navRoute={navRoute}
          navigate={navigate}
          pageGate={pageGate}
          ctx={ctx}
          connected={connected}
          rejections={rejections}
          onClearRejections={() => setRejections([])}
          trouble={trouble}
          onClearTrouble={() => setTrouble(null)}
          onSignOut={() => void handleSignOut()}
        />
      </PrismsDataProvider>
    </PowerSyncContext.Provider>
  );
}

export function App() {
  // The account this browser was last signed in as. Its screens render NOW, from
  // its local database (which `early-open.ts` is already opening), and the server
  // is asked in the background whether that is still who is signed in.
  const [remembered] = useState(readCachedUser);
  const [user, setUser] = useState<SessionUser | null>(remembered);
  // The server has answered (or could not be asked). Until then nothing syncs.
  const [sessionChecked, setSessionChecked] = useState(false);
  /** Said on the sign-in form after a sign-out that the server does not know of yet. */
  const [left, setLeft] = useState<string | null>(null);
  const userRef = useRef(user);
  userRef.current = user;
  // Bumped by every sign-in and sign-out, so a boot check that answers AFTER one
  // does not overrule what the user just did.
  const authEpoch = useRef(0);

  useEffect(() => {
    let live = true;
    const epoch = authEpoch.current;
    void bootSession().then((answer) => {
      if (!live || authEpoch.current !== epoch) return;
      const outcome = settleBootSession(remembered, answer);
      // The remembered account's screens may already have filled the in-memory
      // read cache; another account must never see a frame of them (S8-F2).
      const dropRemembered = () => {
        if (!remembered) return;
        clearReadCaches();
        clearDrafts();
      };
      switch (outcome.action) {
        case 'keep':
          claimAccountClientState(outcome.user.id);
          rememberUser(outcome.user);
          setUser(outcome.user);
          break;
        case 'switch':
          dropRemembered();
          if (remembered) {
            void dropDb(remembered.id);
            clearAccountClientState(remembered.id);
          }
          claimAccountClientState(outcome.user.id);
          rememberUser(outcome.user);
          setUser(outcome.user);
          break;
        case 'sign-in':
          // the session ran out. What this device keeps for the account waits for it, and
          // goes if the next one to sign in is somebody else (claimAccountClientState)
          dropRemembered();
          if (remembered) forgetDb(remembered.id);
          forgetCachedUser();
          setUser(null);
          break;
        case 'offline':
          // keep the remembered account on screen and sync when the network
          // allows — what an offline load has always done
          break;
      }
      setSessionChecked(true);
    });
    return () => {
      live = false;
    };
  }, [remembered]);

  const handleAuthed = useCallback((u: SessionUser) => {
    authEpoch.current += 1;
    claimAccountClientState(u.id);
    rememberUser(u);
    setLeft(null);
    setUser(u);
    setSessionChecked(true); // signing in IS the server's answer
  }, []);

  const handleSignOut = useCallback(async () => {
    const epoch = ++authEpoch.current;
    // V-17: this device first, whatever becomes of the request. Offline it fails, and
    // everything below used to be skipped with it. Transition immediately so a stalled
    // network never leaves AuthedApp mounted over a wiped database.
    const leaving = userRef.current;
    forgetCachedUser();
    clearDrafts(); // what was typed belongs to the account that just left
    if (leaving) {
      clearAccountClientState(leaving.id);
      // its database was just cleared: the next sign-in gets a fresh instance
      forgetDb(leaving.id);
    }
    setLeft(null);
    setUser(null);
    setSessionChecked(true); // nobody is signed in: known, so the form shows (not "Loading…")
    const told = await signOut();
    if (authEpoch.current === epoch && !told) {
      setLeft('You are signed out here, and your data is gone from this browser. The server could not be reached to end the session there; that happens the next time Prisms opens in this browser.');
    }
  }, []);

  // Only a browser with nobody remembered waits for the server before it shows anything.
  if (!user && !sessionChecked) return <div className="px-auth" data-testid="loading">Loading…</div>;
  if (!user) return <Login onAuthed={handleAuthed} notice={left} />;
  // keyed by account: a switch is a fresh app, not this one re-pointed
  return <AuthedApp key={user.id} user={user} sessionChecked={sessionChecked} onSignOut={handleSignOut} />;
}
