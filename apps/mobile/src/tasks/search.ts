/** How well a name answers what was typed (pure; unit-tested). 0 is not at all. */

const fold = (t: string) =>
  t
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

const PARTS = /[\s\-_/.,:;!?()[\]{}“”"'’#&+]+/;

/**
 * Every word typed has to be somewhere in the title or in `rest` (its project, its
 * steps…). A title that starts with it beats one that has it, which beats `rest`.
 */
export function rank(query: string, title: string, rest: string): number {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return 0;
  const [name, other] = [fold(title), fold(rest)];
  if (name.startsWith(fold(query).trim())) return 100;
  const parts = name.split(PARTS);
  let score = 0;
  for (const w of words) {
    if (parts.some((p) => p.startsWith(w))) score += 10;
    else if (name.includes(w)) score += 6;
    else if (other.includes(w)) score += 2;
    else return 0;
  }
  return score / words.length;
}
