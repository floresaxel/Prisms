/**
 * The words Prisms uses for its own things, in three language profiles:
 *
 *   - Simple: plain words ("Brief", "Before and after", "New tasks"), and the
 *     Agenda is a Calendar whose scheduled tasks are events.
 *   - Savvy (the default): project-management words ("Details",
 *     "Dependencies", "Task Defaults", "Hours Budget").
 *
 * The stored values stay 'friendly' and 'technical', the profiles' first names, so
 * a device that picked one keeps it.
 *   - Scrum: the Scrum vocabulary (epics, stories, sprint goals, capacity,
 *     definition of done).
 *
 * Picked in Settings › Language, per device (localStorage) like the other display
 * preferences: it applies the moment it is picked, with nothing to sync. Screens
 * read the words through `useTerms()`; only what the profile changes lives here.
 */
import { useSyncExternalStore } from 'react';

export const LANGUAGE_PROFILE_KEY = 'prisms.language.profile';

export type LanguageProfile = 'friendly' | 'technical' | 'scrum';
export const DEFAULT_LANGUAGE_PROFILE: LanguageProfile = 'technical';

export const LANGUAGE_PROFILES: readonly { value: LanguageProfile; label: string; description: string }[] = [
  { value: 'friendly', label: 'Simple', description: 'Plain words: a project has a brief, hours, and things that come before and after it; your calendar holds events.' },
  { value: 'technical', label: 'Savvy', description: 'Project-management words: details, an hours budget, dependencies, task defaults.' },
  { value: 'scrum', label: 'Scrum', description: 'Scrum words: epics, stories, sprint goals, capacity, a definition of done.' },
];

export const isLanguageProfile = (v: string): v is LanguageProfile => v === 'friendly' || v === 'technical' || v === 'scrum';

/** A thing's name, one and many ("Epic", "Epics"). */
export interface Noun {
  readonly one: string;
  readonly many: string;
}

export interface Terms {
  readonly profile: LanguageProfile;
  readonly vision: Noun;
  readonly roadmap: Noun;
  readonly project: Noun;
  readonly milestone: Noun;
  readonly task: Noun;
  readonly outcome: Noun;
  /** The screen that lays tasks out on the hours of the week. */
  readonly agenda: Noun;
  /** A task placed on the agenda, when the profile names it on its own ("Event"); null keeps "task timeblock" and "scheduled task". */
  readonly event: Noun | null;
  /** A project's details card and the forms that share its fields. */
  readonly pd: {
    readonly about: string;
    readonly brief: string;
    readonly briefPlaceholder: string;
    readonly dates: string;
    readonly hours: string;
    readonly deps: string;
    readonly taskDefaults: string;
    readonly linksTags: string;
    readonly name: string;
    readonly statusNote: string;
    readonly statusNotePlaceholder: string;
    readonly doneWhen: string;
    readonly doneWhenPlaceholder: string;
    readonly size: string;
    readonly starts: string;
    readonly target: string;
    readonly shouldTake: string;
    readonly budget: string;
    readonly strict: string;
    readonly estimated: string;
    readonly logged: string;
    readonly left: string;
    readonly waitsFor: string;
    readonly unlocks: string;
    readonly addBefore: string;
    readonly addAfter: string;
    /** "2 in the way": the summary of a project still held up by others. */
    readonly blocking: (n: number) => string;
    /** The kind of a link, as its chip reads: finish then start, or start together. */
    readonly kindFirst: string;
    readonly kindAfter: string;
    readonly kindTogether: string;
    readonly defaultsHint: string;
    readonly timeEach: string;
    readonly place: string;
    readonly defaultDetails: string;
    readonly steps: string;
    readonly links: string;
    readonly tags: string;
  };
}

const noun = (one: string, many: string): Noun => ({ one, many });

const FRIENDLY: Terms = {
  profile: 'friendly',
  vision: noun('Vision', 'Visions'),
  roadmap: noun('Roadmap', 'Roadmaps'),
  project: noun('Project', 'Projects'),
  milestone: noun('Milestone', 'Milestones'),
  task: noun('Task', 'Tasks'),
  outcome: noun('Outcome', 'Outcomes'),
  agenda: noun('Calendar', 'Calendars'),
  event: noun('Event', 'Events'),
  pd: {
    about: 'About',
    brief: 'Brief',
    briefPlaceholder: 'Goals, context, decisions, boundaries, open questions',
    dates: 'Dates',
    hours: 'Hours',
    deps: 'Before and after',
    taskDefaults: 'New tasks',
    linksTags: 'Links and tags',
    name: 'Name',
    statusNote: 'Where it stands',
    statusNotePlaceholder: 'In one line',
    doneWhen: 'Done when',
    doneWhenPlaceholder: 'One sentence: what is true once this is finished?',
    size: 'Size',
    starts: 'Starts',
    target: 'Target',
    shouldTake: 'Should take',
    budget: 'Budget',
    strict: 'Warn me when tasks go over',
    estimated: 'In task estimates',
    logged: 'Logged',
    left: 'Left to do',
    waitsFor: 'Waits for',
    unlocks: 'Unlocks',
    addBefore: 'Something that comes first',
    addAfter: 'Something this unlocks',
    blocking: (n) => `${n} in the way`,
    kindFirst: 'first',
    kindAfter: 'after',
    kindTogether: 'side by side',
    defaultsHint: 'New tasks in this project start with whatever you fill in here. Leave a field blank to set it task by task.',
    timeEach: 'Time each',
    place: 'Place',
    defaultDetails: 'Details',
    steps: 'Steps',
    links: 'Links',
    tags: 'Tags',
  },
};

const TECHNICAL: Terms = {
  ...FRIENDLY,
  profile: 'technical',
  agenda: noun('Agenda', 'Agendas'),
  event: null,
  pd: {
    ...FRIENDLY.pd,
    about: 'General',
    brief: 'Details',
    briefPlaceholder: 'Goals, context, decisions, scope, open questions',
    dates: 'Schedule',
    hours: 'Hours Budget',
    deps: 'Dependencies',
    taskDefaults: 'Task Defaults',
    linksTags: 'Links & Tags',
    statusNote: 'Status',
    statusNotePlaceholder: 'Current status, in one line',
    doneWhen: 'Completion criteria',
    doneWhenPlaceholder: 'What has to be true for this project to be complete?',
    starts: 'Start date',
    target: 'Target date',
    shouldTake: 'Duration',
    strict: 'Strict budget (warn when estimates exceed it)',
    estimated: 'Estimated',
    left: 'Remaining',
    waitsFor: 'Depends on',
    unlocks: 'Blocks',
    addBefore: 'Add a dependency',
    addAfter: 'Add a dependent project',
    blocking: (n) => `${n} blocking`,
    kindFirst: 'finish-to-start',
    kindAfter: 'finish-to-start',
    kindTogether: 'start-to-start',
    defaultsHint: 'Defaults applied to every new task in this project. Leave a field blank to set it per task.',
    timeEach: 'Estimate',
    place: 'Location',
    defaultDetails: 'Description',
  },
};

const SCRUM: Terms = {
  profile: 'scrum',
  vision: noun('Product vision', 'Product visions'),
  roadmap: noun('Release plan', 'Release plans'),
  project: noun('Epic', 'Epics'),
  milestone: noun('Sprint goal', 'Sprint goals'),
  task: noun('Story', 'Stories'),
  outcome: noun('Goal', 'Goals'),
  agenda: noun('Agenda', 'Agendas'),
  event: null,
  pd: {
    ...TECHNICAL.pd,
    about: 'Overview',
    brief: 'Description',
    briefPlaceholder: 'Why this epic matters, who it is for, scope, open questions',
    dates: 'Timeline',
    hours: 'Capacity',
    taskDefaults: 'Story defaults',
    linksTags: 'Links and labels',
    statusNote: 'Status update',
    doneWhen: 'Definition of done',
    doneWhenPlaceholder: 'What must be true for this epic to be done?',
    size: 'T-shirt size',
    starts: 'Start',
    target: 'Target',
    budget: 'Capacity',
    strict: 'Warn when stories exceed capacity',
    waitsFor: 'Blocked by',
    unlocks: 'Blocks',
    addBefore: 'Add a blocker',
    addAfter: 'Add a blocked epic',
    blocking: (n) => `${n} ${n === 1 ? 'blocker' : 'blockers'}`,
    defaultsHint: 'Every new story in this epic starts with these. Leave a field blank to set it per story.',
    steps: 'Checklist',
    tags: 'Labels',
  },
};

const BY_PROFILE: Record<LanguageProfile, Terms> = { friendly: FRIENDLY, technical: TECHNICAL, scrum: SCRUM };

export const termsFor = (profile: LanguageProfile): Terms => BY_PROFILE[profile];

/** A name in the middle of a sentence: "Sprint goal" → "sprint goal". */
export const lower = (s: string): string => (s ? s.charAt(0).toLowerCase() + s.slice(1) : s);

/** "a story", "an epic". */
export const article = (s: string): string => `${/^[aeiou]/i.test(s) ? 'an' : 'a'} ${s}`;

// --- the stored preference ------------------------------------------------

const listeners = new Set<() => void>();

function readProfile(): LanguageProfile {
  try {
    const stored = localStorage.getItem(LANGUAGE_PROFILE_KEY) ?? '';
    return isLanguageProfile(stored) ? stored : DEFAULT_LANGUAGE_PROFILE;
  } catch {
    return DEFAULT_LANGUAGE_PROFILE;
  }
}

function onStorage(e: StorageEvent): void {
  if (e.key !== null && e.key !== LANGUAGE_PROFILE_KEY) return;
  for (const l of [...listeners]) l();
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  if (listeners.size === 1) window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(cb);
    if (listeners.size === 0) window.removeEventListener('storage', onStorage);
  };
}

export function setLanguageProfilePref(profile: string): void {
  if (!isLanguageProfile(profile)) return;
  try {
    localStorage.setItem(LANGUAGE_PROFILE_KEY, profile);
  } catch {
    /* best-effort */
  }
  for (const l of [...listeners]) l();
}

/** The live language profile. Re-renders its caller when Settings changes it. */
export function useLanguageProfile(): LanguageProfile {
  return useSyncExternalStore(subscribe, readProfile, () => DEFAULT_LANGUAGE_PROFILE);
}

/** The words of the live profile. */
export function useTerms(): Terms {
  return termsFor(useLanguageProfile());
}

/** "3 projects", in the live profile's words ("3 epics"). For the names of things, in the singular. */
export const plural = (n: number, word: string): string => tr(`${n} ${word}${n === 1 ? '' : 's'}`);

/** The live profile, read outside React (a helper building a label while a screen renders). */
export const currentLanguageProfile = (): LanguageProfile => readProfile();

// --- the names of things inside a sentence ----------------------------------

const THINGS = ['vision', 'roadmap', 'project', 'milestone', 'task', 'outcome'] as const;
/** "a scheduled task", "Task timeblocks", "Blocking task timeblock": a task placed on the agenda. */
const EVENT_RE = /\b(?:(an?|An?)(\s+))?(?:(blocking|Blocking)\s+task\s+timeblock(s)?\b|(?:task\s+timeblock|scheduled\s+task)(s)?\b)/gi;
const AGENDA_RE = /\b(?:(an?|An?)(\s+))?(agendas?)\b/gi;
const THING_RE = /\b(?:(an?|An?|AN?)(\s+))?(visions?|roadmaps?|projects?|milestones?|tasks?|outcomes?)\b/gi;

/** Puts `word` in the case of `like`: "Story" for "Task", "STORY" for "TASK", "story" for "task". */
function inCaseOf(like: string, word: string): string {
  if (like.length > 1 && like === like.toUpperCase()) return word.toUpperCase();
  return like.charAt(0) === like.charAt(0).toUpperCase() ? word.charAt(0).toUpperCase() + word.slice(1) : word;
}

/**
 * A sentence written in Prisms' own words ("Add a milestone to this project"),
 * in the words of the live profile ("Add a sprint goal to this epic"). Every
 * name of a thing is swapped, singular or plural, keeping its case, and an "a"
 * or "an" right before it follows the new word ("a project" → "an epic").
 * Profiles that keep the things' names return the sentence as it came.
 *
 * For text Prisms writes, never for what the user typed: a project called
 * "Project X" must stay "Project X".
 */
export function tr(text: string, profile: LanguageProfile = readProfile()): string {
  const t = termsFor(profile);
  let out = text;
  // the agenda's own words first: "scheduled task" must become "event" before "task" is renamed
  if (t.event) {
    const ev = t.event;
    out = out.replace(EVENT_RE, (m: string, art: string | undefined, gap: string | undefined, blocking: string | undefined, many1: string | undefined, many2: string | undefined) => {
      const word = lower(many1 || many2 ? ev.many : ev.one);
      const lead = blocking ?? m.replace(/^(an?\s+)/i, '');
      const named = blocking ? `${blocking} ${word}` : inCaseOf(lead, word);
      return art ? `${inCaseOf(art, /^[aeiou]/i.test(named) ? 'an' : 'a')}${gap}${named}` : named;
    });
  }
  if (t.agenda.one !== 'Agenda') {
    const ag = t.agenda;
    out = out.replace(AGENDA_RE, (_m: string, art: string | undefined, gap: string | undefined, word: string) => {
      const next = inCaseOf(word, lower(/s$/i.test(word) ? ag.many : ag.one));
      return art ? `${inCaseOf(art, /^[aeiou]/i.test(next) ? 'an' : 'a')}${gap}${next}` : next;
    });
  }
  if (THINGS.every((k) => t[k] === FRIENDLY[k])) return out;
  return out.replace(THING_RE, (_m, art: string | undefined, gap: string | undefined, word: string) => {
    const base = word.toLowerCase();
    const plural = !THINGS.includes(base as (typeof THINGS)[number]);
    const key = (plural ? base.slice(0, -1) : base) as (typeof THINGS)[number];
    const next = inCaseOf(word, lower(plural ? t[key].many : t[key].one));
    if (!art) return next;
    const a = /^[aeiou]/i.test(next) ? 'an' : 'a';
    return `${inCaseOf(art, a)}${gap}${next}`;
  });
}
