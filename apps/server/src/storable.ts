/**
 * Text as Postgres can keep it, and errors as a log may.
 *
 * JSON allows two things in a string that Postgres does not: the character NUL, and half of
 * a character that takes two (cut an emoji in the middle, as a title at its longest is, and
 * that is what is left). A change with either came back as a server error. The app keeps
 * what it could not send and tries again, so one such title stopped everything after it
 * from being saved, for good.
 */

/** Without NUL, and with � for half a character (read by code point, only a lone half is a surrogate): what a person sees there anyway. */
const storableText = (text: string): string => text.replaceAll('\u0000', '').replace(/\p{Surrogate}/gu, '\ufffd');

/**
 * `value` with every text in it storable, names of fields too. What needs nothing comes back
 * as it is, not copied. Calls itself, so the value has to have been held to a depth before
 * (core's JsonLimits: every request's is).
 */
export function storable<T>(value: T): T {
  if (typeof value === 'string') return storableText(value) as T;
  if (Array.isArray(value)) {
    const items = value.map((item: unknown) => storable(item));
    return (items.some((item, i) => item !== value[i]) ? items : value) as T;
  }
  if (typeof value !== 'object' || value === null) return value;
  const entries = Object.entries(value);
  const clean = entries.map(([key, item]) => [storableText(key), storable(item as unknown)] as const);
  return (clean.some(([key, item], i) => key !== entries[i]![0] || item !== entries[i]![1]) ? Object.fromEntries(clean) : value) as T;
}

interface DatabaseError {
  code?: unknown;
  constraint_name?: unknown;
  table_name?: unknown;
  routine?: unknown;
}

/**
 * An error for the log, without what the user wrote. Drizzle's message for a failed query
 * is the query and all its values, a journal note among them if that is what was being
 * saved; Postgres's own quotes the value it did not like.
 */
export function errorSummary(error: unknown): string {
  for (let at: unknown = error, i = 0; at instanceof Error && i < 5; at = at.cause, i += 1) {
    const { code, constraint_name, table_name, routine } = at as DatabaseError;
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) {
      return ['database error', code, constraint_name ?? table_name ?? routine].filter((part) => typeof part === 'string').join(' ');
    }
  }
  const { name, message, stack } = error instanceof Error ? error : { name: 'Error', message: typeof error, stack: undefined };
  if (/^Failed query/i.test(message)) return `${name}: a query failed`;
  // where it happened helps, and is ours
  const line = stack?.split('\n').find((l) => l.trimStart().startsWith('at '))?.trim();
  return `${name}: ${message.slice(0, 300)}${line ? ` ${line}` : ''}`;
}

/** SQLSTATEs for "that text cannot be stored": what was sent is at fault, not the server. */
export const isUnstorable = (error: unknown): boolean => /^database error (22021|22P05)/.test(errorSummary(error));
