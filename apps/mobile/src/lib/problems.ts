/**
 * Things that went wrong on this phone, kept here (never sent anywhere) so they
 * can be shared from Settings when someone wants to look into them.
 */
export interface Problem {
  at: string;
  where: string;
  message: string;
  stack: string;
}

const KEY = 'prisms.phone.problems';
const MOST = 8;

export function readProblems(): Problem[] {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown;
    return Array.isArray(list) ? (list as Problem[]) : [];
  } catch {
    return [];
  }
}

export function recordProblem(where: string, error: unknown): void {
  const e = error instanceof Error ? error : new Error(String(error));
  const last = readProblems();
  // the same thing over and over is one problem
  if (last[0]?.message === e.message && last[0].where === where) return;
  const next = [{ at: new Date().toISOString(), where, message: e.message, stack: (e.stack ?? '').split('\n').slice(0, 12).join('\n') }, ...last].slice(0, MOST);
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* noting a problem must never be one */
  }
}

export const clearProblems = (): void => localStorage.removeItem(KEY);

export const problemText = (list: readonly Problem[], version: string, system: string): string => [`Prisms ${version} on ${system}`, ...list.map((p) => `${p.at} · ${p.where}\n${p.message}\n${p.stack}`)].join('\n\n');

interface ErrorUtilsLike {
  getGlobalHandler: () => (error: unknown, fatal?: boolean) => void;
  setGlobalHandler: (handler: (error: unknown, fatal?: boolean) => void) => void;
}

/**
 * A phone ends the app at the first error nobody caught, even one in a tap. Once
 * the app is on screen such an error is noted and said instead, and the app
 * stays. In development the usual red screen is left alone.
 */
export function stayUp(say: () => void): void {
  const utils = (globalThis as { ErrorUtils?: ErrorUtilsLike }).ErrorUtils;
  if (__DEV__ || !utils) return;
  utils.setGlobalHandler((error) => {
    recordProblem('app', error);
    say();
  });
}
