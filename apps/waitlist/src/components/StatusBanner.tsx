import {
  Check,
  CheckCircle,
  Copy,
  WarningCircle,
  X,
} from '@phosphor-icons/react';
import { useEffect, useState } from 'react';

import type { ConfirmResponse } from '../lib/types.js';

export interface StatusBannerProps {
  onConfirmed?: () => void;
}

type BannerState =
  | { kind: 'none' }
  | { kind: 'confirming' }
  | { kind: 'confirmed'; data: ConfirmResponse }
  | { kind: 'confirm_error'; message: string }
  | { kind: 'unsubscribing' }
  | { kind: 'unsubscribed' }
  | { kind: 'unsubscribe_error'; message: string };

/** Deduplicates POST /api/waitlist/confirm across React StrictMode double-effects. */
const inflightConfirms = new Map<string, Promise<BannerState>>();

function confirmOnce(token: string): Promise<BannerState> {
  const existing = inflightConfirms.get(token);
  if (existing) return existing;
  const run = fetch('/api/waitlist/confirm', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  })
    .then(async (res): Promise<BannerState> => {
      let payload: ConfirmResponse | { ok: false; error?: string } | null;
      try {
        payload = (await res.json()) as ConfirmResponse | { ok: false; error?: string };
      } catch {
        payload = null;
      }
      if (!res.ok || !payload || !payload.ok) {
        return {
          kind: 'confirm_error',
          message:
            (payload && 'error' in payload && payload.error) ||
            'Could not confirm this email link.',
        };
      }
      return { kind: 'confirmed', data: payload };
    })
    .catch((): BannerState => ({
      kind: 'confirm_error',
      message: 'Network error while confirming your email. Please refresh the page.',
    }));
  inflightConfirms.set(token, run);
  return run;
}

export function StatusBanner({ onConfirmed }: StatusBannerProps) {
  const [state, setState] = useState<BannerState>({ kind: 'none' });
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    let active = true;
    const params = new URLSearchParams(window.location.search);
    const confirmToken = params.get('confirm');
    const unsubscribeToken = params.get('unsubscribe');
    const confirmError = params.get('confirm_error');
    const alreadyUnsubscribed = params.get('unsubscribed');
    const confirmedFlag = params.get('confirmed');

    if (confirmError) {
      setState({
        kind: 'confirm_error',
        message:
          confirmError === 'expired'
            ? 'This confirmation link has expired. Enter your email below to receive a fresh link.'
            : 'This confirmation link is invalid or was already used.',
      });
      return;
    }

    if (alreadyUnsubscribed === '1') {
      setState({ kind: 'unsubscribed' });
      return;
    }

    if (confirmedFlag === '1') {
      const num = Number.parseInt(params.get('number') ?? '', 10);
      const tier = params.get('tier');
      const refCode = params.get('ref_code') ?? '';
      if (Number.isFinite(num) && num > 0 && (tier === 'founding_500' || tier === 'founding_referral' || tier === 'early_bird')) {
        const refUrl = refCode ? `${window.location.origin}/?ref=${encodeURIComponent(refCode)}` : window.location.origin;
        setState({
          kind: 'confirmed',
          data: {
            ok: true,
            alreadyConfirmed: false,
            signupNumber: num,
            perkTier: tier,
            referralCode: refCode,
            referralUrl: refUrl,
            confirmedReferrals: 0,
            referralGoal: 3,
            platformInterest: null,
          },
        });
        onConfirmed?.();
        return;
      }
    }

    if (confirmToken) {
      setState({ kind: 'confirming' });
      void confirmOnce(confirmToken).then((next) => {
        if (!active) return;
        setState(next);
        if (next.kind === 'confirmed') {
          onConfirmed?.();
          const url = new URL(window.location.href);
          url.searchParams.delete('confirm');
          window.history.replaceState({}, '', url.toString());
        }
      });
      return () => {
        active = false;
      };
    }

    if (unsubscribeToken) {
      setState({ kind: 'unsubscribing' });
      fetch('/api/waitlist/unsubscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: unsubscribeToken }),
      })
        .then(async (res) => {
          if (!active) return;
          if (!res.ok) {
            let message = 'Could not unsubscribe using this link.';
            try {
              const payload = (await res.json()) as { error?: string };
              if (payload.error) message = payload.error;
            } catch {
              /* non-JSON response */
            }
            setState({ kind: 'unsubscribe_error', message });
            return;
          }
          setState({ kind: 'unsubscribed' });
        })
        .catch(() => {
          if (!active) return;
          setState({
            kind: 'unsubscribe_error',
            message: 'Network error while unsubscribing. Please try again.',
          });
        });
      return () => {
        active = false;
      };
    }
    return undefined;
  }, [onConfirmed]);

  const dismiss = () => {
    setState({ kind: 'none' });
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.delete('confirm');
      url.searchParams.delete('confirmed');
      url.searchParams.delete('number');
      url.searchParams.delete('tier');
      url.searchParams.delete('ref_code');
      url.searchParams.delete('unsubscribe');
      url.searchParams.delete('confirm_error');
      url.searchParams.delete('unsubscribed');
      window.history.replaceState({}, '', url.toString());
    }
  };

  if (state.kind === 'none') return null;

  const copyLink = async (referralUrl: string) => {
    try {
      await navigator.clipboard.writeText(referralUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard API unavailable in older browsers.
    }
  };

  return (
    <div className="mx-auto max-w-7xl px-4 pt-6 sm:px-6 lg:px-8">
      {state.kind === 'confirming' ? (
        <div
          className="rounded-xl border border-floor bg-surface p-5 text-sm text-dim"
          role="status"
        >
          Confirming your email address...
        </div>
      ) : null}

      {state.kind === 'unsubscribing' ? (
        <div
          className="rounded-xl border border-floor bg-surface p-5 text-sm text-dim"
          role="status"
        >
          Updating your email preferences...
        </div>
      ) : null}

      {state.kind === 'unsubscribed' ? (
        <div
          className="flex items-start justify-between gap-4 rounded-xl border border-floor bg-surface p-5"
          role="status"
        >
          <div className="flex items-start gap-3">
            <CheckCircle size={20} weight="fill" className="mt-0.5 shrink-0 text-dim" />
            <div>
              <p className="text-sm font-semibold text-ink">You are unsubscribed</p>
              <p className="mt-1 text-sm text-dim">
                You will no longer receive Prisms waitlist emails.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={dismiss}
            aria-label="Dismiss message"
            className="rounded-lg p-1 text-dim hover:bg-surface-2 hover:text-ink"
          >
            <X size={18} />
          </button>
        </div>
      ) : null}

      {state.kind === 'unsubscribe_error' ? (
        <div
          className="flex items-start justify-between gap-4 rounded-xl border border-danger/30 bg-danger-bg p-5"
          role="alert"
        >
          <div className="flex items-start gap-3">
            <WarningCircle size={20} weight="fill" className="mt-0.5 shrink-0 text-danger" />
            <div>
              <p className="text-sm font-semibold text-ink">Unsubscribe unsuccessful</p>
              <p className="mt-1 text-sm text-dim">{state.message}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={dismiss}
            aria-label="Dismiss message"
            className="rounded-lg p-1 text-dim hover:bg-surface hover:text-ink"
          >
            <X size={18} />
          </button>
        </div>
      ) : null}

      {state.kind === 'confirm_error' ? (
        <div
          className="flex items-start justify-between gap-4 rounded-xl border border-danger/30 bg-danger-bg p-5"
          role="alert"
        >
          <div className="flex items-start gap-3">
            <WarningCircle size={20} weight="fill" className="mt-0.5 shrink-0 text-danger" />
            <div>
              <p className="text-sm font-semibold text-ink">Confirmation unsuccessful</p>
              <p className="mt-1 text-sm text-dim">{state.message}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={dismiss}
            aria-label="Dismiss message"
            className="rounded-lg p-1 text-dim hover:bg-surface hover:text-ink"
          >
            <X size={18} />
          </button>
        </div>
      ) : null}

      {state.kind === 'confirmed' ? (
        <div
          className="rounded-xl border border-blue-border bg-blue-tint p-6"
          role="status"
          aria-live="polite"
        >
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-start gap-3">
              <CheckCircle size={24} weight="fill" className="mt-0.5 shrink-0 text-accent" />
              <div className="space-y-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center rounded-full bg-surface px-2.5 py-0.5 font-mono text-xs font-medium text-ink border border-blue-border">
                      #{String(state.data.signupNumber).padStart(3, '0')}
                    </span>
                    <span className="inline-flex items-center rounded-full bg-accent px-2.5 py-0.5 text-xs font-semibold text-white">
                      {state.data.perkTier === 'early_bird'
                        ? 'Early Bird'
                        : 'Founding Member'}
                    </span>
                  </div>
                  <h2 className="mt-2 font-display text-xl font-medium text-ink">
                    Your spot on the Prisms waitlist is confirmed
                  </h2>
                  <p className="mt-1 max-w-2xl text-sm text-dim">
                    {state.data.perkTier === 'early_bird'
                      ? `You locked in 30% off your first year of Prisms Pro. Refer ${state.data.referralGoal} confirmed friends to upgrade automatically to Founding Member perks (${state.data.confirmedReferrals}/${state.data.referralGoal} confirmed).`
                      : 'You locked in the Founding Member badge, 50% off Prisms Pro for life, Wave 1 early access, and priority feature voting.'}
                  </p>
                </div>

                <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                  <code className="block rounded-lg border border-blue-border bg-surface px-3 py-2 font-mono text-xs text-blue-deep break-all">
                    {state.data.referralUrl}
                  </code>
                  <button
                    type="button"
                    onClick={() => copyLink(state.data.referralUrl)}
                    className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-accent px-3.5 text-xs font-semibold text-white transition-colors hover:bg-accent-press"
                  >
                    {copied ? <Check size={14} weight="bold" /> : <Copy size={14} weight="bold" />}
                    {copied ? 'Copied' : 'Copy referral link'}
                  </button>
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={dismiss}
              aria-label="Dismiss confirmation"
              className="shrink-0 rounded-lg p-1 text-dim hover:bg-surface hover:text-ink"
            >
              <X size={18} />
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
