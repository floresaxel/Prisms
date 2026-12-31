/**
 * A project's own details kept in `attributes` beside what it delivers
 * (outcomes.ts): a status note, why it matters, tags and key links.
 */
import { readExtras, withExtras, type ProjectExtras } from './outcomes';

export interface ProjectDetailLink {
  readonly id: string;
  readonly label: string;
  readonly url: string;
}

export interface ProjectDetails extends ProjectExtras {
  /** Short live pulse / current focus note ("API locked, building v1"). */
  readonly statusNote: string;
  /** Why it matters, in a line: written where projects are weighed (Projects › Decisions). */
  readonly why: string;
  /** Short normalized tags for visual categorization & filtering. */
  readonly tags: readonly string[];
  /** Key external links (Figma, repo, spec, live URL). */
  readonly links: readonly ProjectDetailLink[];
}

type Attrs = Readonly<Record<string, unknown>>;
const MAX_NOTE = 240;
const MAX_TAGS = 12;
const MAX_TAG_LEN = 32;
const MAX_LINKS = 12;
const MAX_LINK_LABEL = 64;
const MAX_LINK_URL = 500;

/** Normalize a list of project tags: trimmed, lowercase, deduplicated, bounded. */
export function normalizeProjectTags(raw: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const clean = item.trim().toLowerCase().replace(/\s+/g, ' ').slice(0, MAX_TAG_LEN);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= MAX_TAGS) break;
  }
  return out;
}

/** Validate & normalize an external URL (http/https only; returns null if unsafe/empty). */
export function sanitizeProjectUrl(raw: string): string | null {
  const trimmed = raw.trim().slice(0, MAX_LINK_URL);
  if (!trimmed) return null;
  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : trimmed.includes('.') && !trimmed.includes(' ') && !trimmed.includes(':') ? `https://${trimmed}` : trimmed;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function readProjectDetails(attributes: unknown): ProjectDetails {
  const base = readExtras(attributes);
  const a = attributes && typeof attributes === 'object' ? (attributes as Attrs) : {};
  const statusNote = typeof a['status_note'] === 'string' ? a['status_note'].slice(0, MAX_NOTE) : '';
  const why = typeof a['why'] === 'string' ? a['why'].slice(0, MAX_NOTE) : '';
  const rawTags = Array.isArray(a['tags']) ? a['tags'].filter((t): t is string => typeof t === 'string') : [];
  const tags = normalizeProjectTags(rawTags);
  const rawLinks = Array.isArray(a['links']) ? a['links'] : [];
  const links: ProjectDetailLink[] = [];
  const seenLinkIds = new Set<string>();
  for (let i = 0; i < rawLinks.length && links.length < MAX_LINKS; i++) {
    const item = rawLinks[i];
    if (!item || typeof item !== 'object') continue;
    const rec = item as Attrs;
    const url = typeof rec['url'] === 'string' ? sanitizeProjectUrl(rec['url']) : null;
    if (!url) continue;
    const rawId = typeof rec['id'] === 'string' && rec['id'].trim() ? rec['id'].trim().slice(0, 64) : `lnk-${i}`;
    const id = seenLinkIds.has(rawId) ? `${rawId}-${i}` : rawId;
    seenLinkIds.add(id);
    const labelRaw = typeof rec['label'] === 'string' ? rec['label'].trim().slice(0, MAX_LINK_LABEL) : '';
    const fallbackLabel = (() => {
      try {
        return new URL(url).hostname.replace(/^www\./, '');
      } catch {
        return 'Link';
      }
    })();
    links.push({ id, label: labelRaw || fallbackLabel, url });
  }
  return { ...base, statusNote, why, tags, links };
}

/** Patch project details onto `attributes` while preserving every other key. */
export function withProjectDetails(attributes: Attrs, patch: Partial<ProjectDetails>): Record<string, unknown> {
  const next = withExtras(attributes, patch);
  if ('statusNote' in patch) {
    const v = (patch.statusNote ?? '').trim().slice(0, MAX_NOTE);
    if (v) next['status_note'] = v;
    else delete next['status_note'];
  }
  if ('why' in patch) {
    const v = (patch.why ?? '').trim().slice(0, MAX_NOTE);
    if (v) next['why'] = v;
    else delete next['why'];
  }
  if ('tags' in patch) {
    const tags = normalizeProjectTags(patch.tags ?? []);
    if (tags.length > 0) next['tags'] = tags;
    else delete next['tags'];
  }
  if ('links' in patch) {
    const links: { id: string; label: string; url: string }[] = [];
    for (const l of (patch.links ?? []).slice(0, MAX_LINKS)) {
      const url = sanitizeProjectUrl(l.url);
      if (!url) continue;
      links.push({
        id: l.id.slice(0, 64),
        label: l.label.trim().slice(0, MAX_LINK_LABEL) || new URL(url).hostname.replace(/^www\./, ''),
        url,
      });
    }
    if (links.length > 0) next['links'] = links;
    else delete next['links'];
  }
  return next;
}
