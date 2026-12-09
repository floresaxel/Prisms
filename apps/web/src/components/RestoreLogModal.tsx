/**
 * Edited time-log indicator (`*`) and small "Restore original?" confirmation
 * dialog, shared across Task Details › Time log, Journal › Day log › All logs,
 * and Review › Session review.
 */
import { useState } from 'react';
import { createPortal } from 'react-dom';

import { isoToEpochMillis } from '@prisms/core';
import { Modal } from '@prisms/ui';

import { formatClock, useClockFormatPref } from '../clock-format';
import { clockTimeOf } from '../time-log-edit';

export interface RestoreTarget {
  entryId: string;
  startedAt: string;
  endedAt: string | null;
  originalStartedAt: string | null;
  originalEndedAt: string | null;
  timezone: string;
  onRestore: () => Promise<void>;
}

/** Clickable `*` indicator next to an edited session. */
export function EditedAsterisk({
  testId,
  onClick,
  title = 'Edited — click to restore original time',
}: {
  testId: string;
  onClick?: () => void;
  title?: string;
}) {
  if (!onClick) {
    return (
      <span className="px-edited-mark px-edited-mark--static" data-testid={testId} title="Edited from original recorded time">
        *
      </span>
    );
  }
  return (
    <button
      type="button"
      className="px-edited-mark"
      data-testid={testId}
      aria-label={title}
      title={title}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
    >
      *
    </button>
  );
}

function formatRange(startIso: string, endIso: string | null, tz: string, clock: '12h' | '24h'): string {
  const from = formatClock(clockTimeOf(isoToEpochMillis(startIso), tz), clock);
  const to = endIso === null ? 'running' : formatClock(clockTimeOf(isoToEpochMillis(endIso), tz), clock);
  return `${from} – ${to}`;
}

/** Small centered confirmation dialog ("Restore original?") shown when clicking `*`. */
export function RestoreLogModal({
  target,
  onClose,
}: {
  target: RestoreTarget | null;
  onClose: () => void;
}) {
  const clock = useClockFormatPref();
  const [busy, setBusy] = useState(false);

  async function confirm() {
    if (!target || busy) return;
    setBusy(true);
    try {
      await target.onRestore();
      onClose();
    } finally {
      setBusy(false);
    }
  }

  const origStart = target ? (target.originalStartedAt ?? target.startedAt) : null;
  const origEnd = target ? (target.endedAt === null ? null : (target.originalEndedAt ?? target.endedAt)) : null;

  const modal = (
    <Modal
      open={target !== null}
      title="Restore original?"
      onClose={() => {
        if (!busy) onClose();
      }}
      actions={
        <>
          <button
            type="button"
            className="px-btn"
            data-testid="restore-original-cancel"
            disabled={busy}
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            type="button"
            className="px-btn px-btn--primary"
            data-testid="restore-original-confirm"
            disabled={busy}
            onClick={() => void confirm()}
          >
            Restore original
          </button>
        </>
      }
    >
      {target && origStart && (
        <div className="px-restore-lines" data-testid="restore-original-dialog">
          <p className="px-muted" style={{ margin: 0 }}>
            Restore this session back to its original recorded time?
          </p>
          <div className="px-restore-row">
            <span className="px-muted">Original</span>
            <strong className="px-num" data-testid="restore-original-range">
              {formatRange(origStart, origEnd, target.timezone, clock)}
            </strong>
          </div>
          <div className="px-restore-row">
            <span className="px-muted">Edited</span>
            <span className="px-num" data-testid="restore-edited-range">
              {formatRange(target.startedAt, target.endedAt, target.timezone, clock)}
            </span>
          </div>
        </div>
      )}
    </Modal>
  );

  return typeof document === 'undefined' ? modal : createPortal(modal, document.body);
}
