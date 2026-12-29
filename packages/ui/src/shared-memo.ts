/**
 * One answer per question, however many components ask it.
 *
 * `useMemo` remembers per component, so six places reading the same worklist worked it out
 * six times on every change. A function made with `sharedMemo` keeps its last answers
 * for everyone: the result is SHARED, so nobody may write to it (sort a copy).
 */

const caches = new Set<() => void>();

/**
 * `compute`, asked once per set of inputs. Inputs are compared by identity, so it answers
 * from memory only for the very same rows, context and time. Keeps the last two answers:
 * a covered page asks about data one step older than the page being looked at.
 */
export function sharedMemo<A extends readonly unknown[], T>(compute: (...inputs: A) => T, keep = 2): ((...inputs: A) => T) & { clear(): void } {
  /** Newest first. */
  let answers: { inputs: A; value: T }[] = [];
  const ask = (...inputs: A): T => {
    const at = answers.findIndex((a) => a.inputs.length === inputs.length && a.inputs.every((x, i) => Object.is(x, inputs[i])));
    if (at === 0) return answers[0]!.value;
    const found = at > 0 ? answers.splice(at, 1)[0]! : { inputs, value: compute(...inputs) };
    answers = [found, ...answers].slice(0, keep);
    return found.value;
  };
  const clear = (): void => {
    answers = [];
  };
  caches.add(clear);
  return Object.assign(ask, { clear });
}

/** Forget every shared answer (sign-out, account switch, test reset): they are made of the account's rows. */
export function clearSharedMemos(): void {
  for (const clear of caches) clear();
}