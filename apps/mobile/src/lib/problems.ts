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

/**
 * What went wrong, without whose it was (V-28): the list is made to be shared, and an
 * error quotes whatever it was about. Addresses, emails, and anything that could be a
 * sign-in are left out; the kind of error and the place in the code are what helps.
 */
export function redact(text: string): string {
  return (
    text
      .replace(/\b(authorization|cookie|set-cookie|bearer|token|password|secret|session)\b(["']?\s*[:=]\s*["']?|\s+)(?:bearer\s+)?[^\s,;"'}]+/gi, '$1$2[left out]')
      // three long parts with dots between them: a token like the sync service's
      .replace(/\b[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}\b/g, '[token]')
      .replace(/\b[a-z][a-z0-9+.-]*:\/\/(?!localhost\/)[^\s"')<>]+/gi, (url) => `${url.split('://')[0]}://[address]`)
      .replace(/[^\s@"'<>(]+@[^\s@"'<>)]+\.[^\s@"'<>),;]+/g, '[email]')
      .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b(:\d+)?/g, '[address]')
      .replace(/\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi, '[id]')
      .replace(/\b[A-Za-z0-9+/_-]{40,}={0,2}/g, '[long value]')
  );
}

export function recordProblem(where: string, error: unknown): void {
  const e = error instanceof Error ? error : new Error(String(error));
  const message = redact(e.message).slice(0, 500);
  const last = readProblems();
  // the same thing over and over is one problem
  if (last[0]?.message === message && last[0].where === where) return;
  const next = [{ at: new Date().toISOString(), where, message, stack: redact((e.stack ?? '').split('\n').slice(0, 12).join('\n')) }, ...last].slice(0, MOST);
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
