/** Rules and blockers in plain words. They are kept as small JSON trees; a phone says what they do. */

interface Test {
  fact: string;
  op: string;
  value: unknown;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The tests inside a condition tree, with whether all of them must hold. */
function testsOf(tree: unknown): { all: boolean; tests: Test[] } {
  if (!isRecord(tree)) return { all: true, tests: [] };
  const list = Array.isArray(tree['all']) ? tree['all'] : Array.isArray(tree['any']) ? tree['any'] : 'fact' in tree ? [tree] : [];
  return { all: !Array.isArray(tree['any']), tests: list.filter((t): t is Record<string, unknown> => isRecord(t) && typeof t['fact'] === 'string').map((t) => ({ fact: String(t['fact']), op: String(t['op'] ?? 'eq'), value: t['value'] })) };
}

const percent = (v: unknown): string => (typeof v === 'number' ? `${Math.round(v * 100)}%` : String(v));

function testWords({ fact, op, value }: Test): string {
  if (fact === 'node.title') return `its name has “${String(value)}”`;
  if (fact === 'weather.precip_prob') return op === 'lt' || op === 'lte' ? `rain is less likely than ${percent(value)}` : `rain is more likely than ${percent(value)}`;
  if (fact === 'graph.unfinished_predecessors') return 'something before it is not done';
  if (fact === 'project.phase') return `its project is ${String(value)}`;
  const how = { eq: 'is', neq: 'is not', gt: 'is over', gte: 'is at least', lt: 'is under', lte: 'is at most', matches: 'has' }[op] ?? op;
  return `${fact.replace(/[._]/g, ' ')} ${how} ${String(value)}`;
}

/** "its name has “lecture” and …", or null when there is nothing to test. */
export function conditionWords(tree: unknown): string | null {
  const { all, tests } = testsOf(tree);
  return tests.length === 0 ? null : tests.map(testWords).join(all ? ' and ' : ' or ');
}

/** When a rule goes off: "When a task is done and its name has “lecture”". */
export function whenWords(trigger: string, conditions: unknown): string {
  const when = trigger === 'task_created' ? 'When a task is added' : 'When a task is done';
  const only = conditionWords(conditions);
  return only === null ? when : `${when} and ${only}`;
}

/** What it then does: "add “Follow-up: (its name)”". */
export function thenWords(actions: unknown): string {
  if (!Array.isArray(actions)) return 'nothing yet';
  const titles = actions.flatMap((a) => {
    const template = isRecord(a) && isRecord(a['template']) ? a['template'] : null;
    return template && typeof template['title'] === 'string' ? [template['title'].replace(/\{trigger\.title\}/g, '(its name)')] : [];
  });
  if (titles.length === 0) return actions.length === 0 ? 'nothing yet' : 'add a task';
  return `add ${titles.map((t) => `“${t}”`).join(' and ')}`;
}
