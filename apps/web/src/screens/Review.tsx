/**
 * Review, under two hash tabs. Timeline (#timeline) is the day's clocked sessions
 * as bars on a video editor's tracks, to move and trim (LogTimeline.tsx). Inbox
 * (#inbox, where the screen opens) is the rest of this file:
 *
 * Review inbox screen (§7.13, M10): the durable conflict/rejection inbox for
 * every `item_type` — command/dependency rejections, HLC conflicts, stale
 * suggestions, automation backstop/drift, schema-version blocks, import/sync
 * warnings. Items are server-owned and synced down (`useReviewInbox`); the user
 * opens the list and CLOSES an item (resolve or dismiss) through the
 * `review.resolve`/`review.dismiss` commands — optimistic, so a closed item
 * leaves the list instantly and reconciles when the server confirms.
 *
 * A session clocked out with "Review later" is a regular (info) item here too —
 * set its focus multiple, then Save (`SessionReviewRow`) — counted with the rest.
 *
 * "Clear all" — at the right end of the filter row, over the list, and only while
 * the list has items — closes every item the current filter shows at once,
 * after a confirmation that warns each item is best reviewed on its own: inbox
 * items are dismissed, and session reviews are saved as recorded (1.0× multiple,
 * clock-out unchanged). Testids: review-clear-all, review-clear-all-dialog,
 * review-clear-all-confirm, review-clear-all-cancel.
 */
import { useState } from 'react';
import { createPortal } from 'react-dom';

import {
  Ic,
  ListSkeleton,
  Modal,
  useCommands,
  useLongSessions,
  useReviewInbox,
  useReviewInboxHydrated,
  useUserSettings,
  type CommandContext,
  type ReviewItemView,
} from '@prisms/ui';
import { PageHead } from '../components/PageHead';

import { TabBar, useHashTab, type TabSpec } from '../components/HashTabs';
import { LogTimeline } from '../components/LogTimeline';
import { LongSessionRow } from '../components/LongSessionRow';
import { SessionReviewRow } from '../components/SessionReviewRow';
import { usePendingSessionReviews } from '../session-reviews';

const TABS: readonly TabSpec[] = [
  { key: 'inbox', label: 'Inbox', icon: 'inbox' },
  { key: 'timeline', label: 'Timeline', icon: 'gantt' },
];

type SeverityFilter = 'all' | 'error' | 'warning' | 'info';

/** item_type → a human, scannable label. */
const ITEM_TYPE_LABEL: Record<string, string> = {
  command_rejection: 'Change rejected',
  dependency_rejection: 'Dependency rejected',
  hlc_conflict: 'Edit conflict',
  stale_suggestion: 'Stale suggestion',
  automation_backstop: 'Automation filled in',
  automation_drift: 'Automation drift',
  schema_version_block: 'Update required',
  import_warning: 'Import warning',
  sync_warning: 'Sync warning',
  long_session: 'Long session',
};

/** Pull a human reason out of the item's JSON `detail`, if any. */
function detailReason(detail: string): string | null {
  if (!detail) return null;
  try {
    const d = JSON.parse(detail) as Record<string, unknown>;
    if (typeof d['reason'] === 'string' && d['reason'] !== '') return d['reason'];
    if (typeof d['reject_code'] === 'string') return String(d['reject_code']);
    return null;
  } catch {
    return detail === '""' ? null : detail;
  }
}

const SEV_ICON: Record<string, 'alert' | 'info'> = { error: 'alert', warning: 'alert', info: 'info' };

function ReviewRow({ item, onResolve, onDismiss }: { item: ReviewItemView; onResolve: () => void; onDismiss: () => void }) {
  const label = ITEM_TYPE_LABEL[item.itemType] ?? item.itemType;
  const reason = detailReason(item.detail);
  const when = item.createdAt ? new Date(item.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
  return (
    <li className="px-trow" data-testid={`review-item-${item.id}`}>
      <span className={`px-sev px-sev--${item.severity}`} data-testid={`review-severity-${item.id}`} title={item.severity}>
        <Ic name={SEV_ICON[item.severity] ?? 'info'} />
      </span>
      <div className="px-t-main">
        <div className="px-t-title">
          {item.title || label}
          <span className="px-muted" style={{ fontWeight: 400 }} data-testid={`review-type-${item.id}`}>{label}</span>
        </div>
        {reason && <div className="px-t-meta" data-testid={`review-reason-${item.id}`}>{reason}</div>}
      </div>
      {when && <span className="px-page-sub px-num">{when}</span>}
      <button className="px-btn px-btn--sm px-btn--primary" data-testid={`resolve-${item.id}`} onClick={onResolve}>Resolve</button>
      <button className="px-btn px-btn--sm" data-testid={`dismiss-${item.id}`} onClick={onDismiss}>Dismiss</button>
    </li>
  );
}

export function Review({ ctx }: { ctx: CommandContext }) {
  const [tab, select, panelRef] = useHashTab(TABS, 'inbox');
  /** The Timeline's day (null: today), kept while the Inbox is open. */
  const [day, setDay] = useState<string | null>(null);
  const items = useReviewInbox();
  const commands = useCommands(ctx);
  const hydrated = useReviewInboxHydrated();
  const [filter, setFilter] = useState<SeverityFilter>('all');
  const longSessions = useLongSessions(items);
  const { timezone, focusFactorEnabled } = useUserSettings();
  // sessions closed with "Review later": regular (info) review items until cleared
  const pendingSessions = usePendingSessionReviews();
  const total = items.length + pendingSessions.length;

  const counts = { error: 0, warning: 0, info: pendingSessions.length };
  for (const it of items) if (it.severity in counts) counts[it.severity as keyof typeof counts] += 1;
  const shown = filter === 'all' ? items : items.filter((it) => it.severity === filter);
  const shownSessions = filter === 'all' || filter === 'info' ? pendingSessions : [];
  const pills: { key: SeverityFilter; label: string; n: number }[] = [
    { key: 'all', label: 'All', n: total },
    { key: 'error', label: 'Errors', n: counts.error },
    { key: 'warning', label: 'Warnings', n: counts.warning },
    { key: 'info', label: 'Info', n: counts.info },
  ];

  // ── Clear all: everything the current filter shows, once confirmed ──
  const [askClearAll, setAskClearAll] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [clearError, setClearError] = useState<string | null>(null);
  const shownCount = shown.length + shownSessions.length;

  async function clearAll() {
    setClearing(true);
    setClearError(null);
    const results = await Promise.allSettled([
      ...shown.map((item) => commands.dismissReviewItem(item.id)),
      // saved as recorded: a 1.0× multiple and the clock-out left as it is
      ...shownSessions.map((s) =>
        commands.review({ entryId: s.entry.id, focusFactor: 1.0, completedSession: s.entry.completed_session === true && s.taskDone }),
      ),
    ]);
    setClearing(false);
    const failed = results.filter((r) => r.status === 'rejected').length;
    if (failed > 0) setClearError(`${failed} item${failed === 1 ? '' : 's'} could not be cleared — try again.`);
    else setAskClearAll(false);
  }

  const clearAllModal = (
    <Modal
      open={askClearAll}
      title="Clear all review items?"
      onClose={() => {
        if (!clearing) setAskClearAll(false);
      }}
      actions={
        <>
          <button type="button" className="px-btn" data-testid="review-clear-all-cancel" disabled={clearing} onClick={() => setAskClearAll(false)}>
            Cancel
          </button>
          <button type="button" className="px-btn px-btn--danger" data-testid="review-clear-all-confirm" disabled={clearing} onClick={() => void clearAll()}>
            {clearing ? 'Clearing…' : `Clear ${shownCount}`}
          </button>
        </>
      }
    >
      <div data-testid="review-clear-all-dialog">
        <p style={{ marginTop: 0 }}>
          For the best accuracy, each item should be reviewed on its own — sessions especially, so {focusFactorEnabled ? 'their focus multiple and clock-out time are' : 'their clock-out time is'} right.
        </p>
        <p className="px-muted" style={{ marginBottom: 0 }}>
          Clearing all {shownCount === 1 ? 'this item' : `${shownCount} items`} at once dismisses them, and saves any session reviews as recorded ({focusFactorEnabled ? '1.0× multiple, ' : ''}clock-out unchanged). Are you sure?
        </p>
        {clearError && (
          <p style={{ marginBottom: 0, color: 'var(--px-danger)' }} role="alert" data-testid="review-clear-all-error">
            {clearError}
          </p>
        )}
      </div>
    </Modal>
  );

  const inbox = (
    <>
      {/* as wide as the list, so Clear all sits over the list's right edge */}
      <div className="px-rv-filters" style={{ maxWidth: 920 }}>
        {pills.map((p) => (
          <button key={p.key} className={`px-rv-f${filter === p.key ? ' px-rv-f--on' : ''}`} data-testid={`review-filter-${p.key}`} onClick={() => setFilter(p.key)}>
            {p.label} · {p.n}
          </button>
        ))}
        {shownCount > 0 && (
          <button
            type="button"
            className="px-btn px-btn--sm"
            style={{ marginLeft: 'auto' }}
            data-testid="review-clear-all"
            onClick={() => {
              setClearError(null);
              setAskClearAll(true);
            }}
          >
            Clear all
          </button>
        )}
      </div>

      {total === 0 ? (
        hydrated ? (
          <div className="px-list-empty" data-testid="review-empty">Nothing to review — you&rsquo;re all caught up.</div>
        ) : (
          <ListSkeleton />
        )
      ) : (
        <ul className="px-rows" style={{ maxWidth: 920 }} aria-busy={!hydrated || undefined}>
          {shown.map((item) => {
            const session = longSessions.get(item.id);
            return session ? (
              <LongSessionRow
                key={item.id}
                item={item}
                session={session}
                timezone={timezone}
                onResolve={() => void commands.resolveReviewItem(item.id)}
                onDismiss={() => void commands.dismissReviewItem(item.id)}
                onClockOut={(entryId, endedAt) => commands.clockOut(entryId, endedAt)}
                onAdjust={(entryId, endedAt) => commands.adjustEntryEnd(entryId, endedAt)}
              />
            ) : (
              <ReviewRow
                key={item.id}
                item={item}
                onResolve={() => void commands.resolveReviewItem(item.id)}
                onDismiss={() => void commands.dismissReviewItem(item.id)}
              />
            );
          })}
          {shownSessions.map((s) => (
            <SessionReviewRow key={s.entry.id} s={s} timezone={timezone} ctx={ctx} />
          ))}
        </ul>
      )}
    </>
  );

  return (
    <section data-testid="review-inbox">
      <PageHead>
        <h1>Review <span className="px-muted" data-testid="review-count">({total})</span></h1>
      </PageHead>
      {typeof document === 'undefined' ? clearAllModal : createPortal(clearAllModal, document.body)}
      <TabBar tabs={TABS} active={tab} onSelect={select} />
      <div ref={panelRef} role="tabpanel">
        {tab === 'timeline' ? <LogTimeline ctx={ctx} day={day} onDay={setDay} /> : inbox}
      </div>
    </section>
  );
}
