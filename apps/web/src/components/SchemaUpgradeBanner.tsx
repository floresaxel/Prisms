/**
 * The upgrade prompt above the screens (§7.13, M9): this device is too old to
 * sync some changes — the server rejected them with `client_too_old`, which
 * arrives as `schema_version_block` items in the synced, server-owned
 * `sync_review_items` (`useReviewInbox`).
 *
 * Every other open review item is counted by the Review tab's badge in the
 * sidebar only; it gets no notice above the screens.
 */
import { useReviewInbox } from '@prisms/ui';

const SCHEMA_BLOCK = 'schema_version_block';

export function SchemaUpgradeBanner() {
  const blocked = useReviewInbox().filter((i) => i.itemType === SCHEMA_BLOCK).length;

  if (blocked === 0) return null;

  return (
    <div className="px-banner px-banner--upgrade" data-testid="schema-upgrade-banner" role="alert">
      <strong>Update required.</strong> This device&rsquo;s app version is too old to sync some changes
      {blocked > 1 ? ` (${blocked} blocked)` : ''}. Update Prisms to continue syncing.
    </div>
  );
}
