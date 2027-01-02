/**
 * A task named in a note is a plain markdown link, `[the line](prisms://task/<id>)`:
 * the address the phone app already opens (`apps/mobile/src/lib/link-target.ts`), and
 * one that still reads as a link in an exported .md. Here it opens the details card.
 */
const TASK_LINK = /^prisms:\/\/task\/([0-9a-f-]{16,64})$/i;

export const taskLinkUrl = (taskId: string): string => `prisms://task/${taskId}`;

/** The tasks a note's markdown names, each once. */
export const taskIdsIn = (markdown: string): string[] => [...new Set([...markdown.matchAll(/\]\(prisms:\/\/task\/([0-9a-f-]{16,64})\)/gi)].map((m) => m[1]!))];

/** The task `url` names, or null when it is any other address. */
export const taskIdOfLink = (url: string | null | undefined): string | null => TASK_LINK.exec(url ?? '')?.[1] ?? null;
