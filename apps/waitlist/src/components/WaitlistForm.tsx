import {
  ArrowRight,
  CheckCircle,
  PaperPlaneTilt,
  WarningCircle,
} from '@phosphor-icons/react';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';

import {
  PLATFORM_OPTIONS,
  type PlatformInterest,
  type SignupSuccessResponse,
} from '../lib/types.js';

declare global {
  interface Window {
    turnstile?: {
      render: (
        container: HTMLElement,
        options: {
          sitekey: string;
          theme?: 'light' | 'dark' | 'auto';
          size?: 'normal' | 'compact' | 'flexible';
          callback: (token: string) => void;
          'expired-callback'?: () => void;
          'error-callback'?: () => void;
        },
      ) => string;
      reset: (widgetId: string) => void;
      remove: (widgetId: string) => void;
    };
  }
}

export interface WaitlistFormProps {
  id?: string;
  inputRef?: React.RefObject<HTMLInputElement | null>;
  onSubmitted?: () => void;
}

const TURNSTILE_SCRIPT_ID = 'cf-turnstile-script';

function readAttribution(): {
  referralCode?: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
} {
  if (typeof window === 'undefined') return {};
  const params = new URLSearchParams(window.location.search);
  return {
    referralCode: params.get('ref') ?? undefined,
    utmSource: params.get('utm_source') ?? undefined,
    utmMedium: params.get('utm_medium') ?? undefined,
    utmCampaign: params.get('utm_campaign') ?? undefined,
  };
}

export function WaitlistForm({ id, inputRef, onSubmitted }: WaitlistFormProps) {
  const emailId = useId();
  const errorId = useId();
  const helperId = useId();
  const honeypotId = useId();
  const turnstileRef = useRef<HTMLDivElement | null>(null);
  const turnstileWidgetId = useRef<string | null>(null);

  const siteKey = import.meta.env.VITE_TURNSTILE_SITE_KEY as string | undefined;

  const [email, setEmail] = useState('');
  const [honeypot, setHoneypot] = useState('');
  const [turnstileToken, setTurnstileToken] = useState<string | undefined>();
  const [status, setStatus] = useState<'idle' | 'submitting' | 'success' | 'error'>('idle');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [result, setResult] = useState<SignupSuccessResponse | null>(null);
  const [selectedPlatform, setSelectedPlatform] = useState<PlatformInterest | null>(null);
  const [prefSaved, setPrefSaved] = useState(false);
  const [resendState, setResendState] = useState<'idle' | 'sending' | 'sent' | 'error'>('idle');
  const [resendMessage, setResendMessage] = useState<string | null>(null);

  const isSuccess = status === 'success';
  useEffect(() => {
    if (!siteKey || typeof window === 'undefined' || isSuccess) return undefined;

    const cleanupWidget = () => {
      if (turnstileWidgetId.current && window.turnstile) {
        window.turnstile.remove(turnstileWidgetId.current);
        turnstileWidgetId.current = null;
      }
      setTurnstileToken(undefined);
    };

    const mountWidget = () => {
      if (!turnstileRef.current || !window.turnstile || turnstileWidgetId.current) return;
      turnstileWidgetId.current = window.turnstile.render(turnstileRef.current, {
        sitekey: siteKey,
        theme: 'light',
        callback: (token) => setTurnstileToken(token),
        'expired-callback': () => setTurnstileToken(undefined),
        'error-callback': () => setTurnstileToken(undefined),
      });
    };

    if (window.turnstile) {
      mountWidget();
      return cleanupWidget;
    }

    let script = document.getElementById(TURNSTILE_SCRIPT_ID) as HTMLScriptElement | null;
    if (!script) {
      script = document.createElement('script');
      script.id = TURNSTILE_SCRIPT_ID;
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      script.async = true;
      script.defer = true;
      document.head.appendChild(script);
    }

    const onLoad = () => mountWidget();
    script.addEventListener('load', onLoad);
    return () => {
      script?.removeEventListener('load', onLoad);
      cleanupWidget();
    };
  }, [siteKey, isSuccess]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = email.trim();

    if (!trimmed || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      setStatus('error');
      setErrorMsg('Please enter a valid email address.');
      return;
    }

    if (siteKey && !turnstileToken) {
      setStatus('error');
      setErrorMsg('Please complete the security verification first.');
      return;
    }

    setStatus('submitting');
    setErrorMsg(null);

    try {
      const response = await fetch('/api/waitlist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: trimmed,
          website: honeypot,
          turnstileToken,
          ...readAttribution(),
        }),
      });

      let payload: SignupSuccessResponse | { ok: false; error?: string } | null;
      try {
        payload = (await response.json()) as SignupSuccessResponse | { ok: false; error?: string };
      } catch {
        payload = null;
      }

      if (!response.ok || !payload || !payload.ok) {
        setStatus('error');
        setErrorMsg(
          (payload && 'error' in payload && payload.error) || 'Could not save your email. Please try again.',
        );
        if (turnstileWidgetId.current && window.turnstile) {
          window.turnstile.reset(turnstileWidgetId.current);
          setTurnstileToken(undefined);
        }
        return;
      }

      setResult(payload);
      setStatus('success');
      onSubmitted?.();
    } catch {
      setStatus('error');
      setErrorMsg('Network error. Please check your connection and try again.');
    }
  };

  const handlePlatformSelect = async (platform: PlatformInterest) => {
    setSelectedPlatform(platform);
    setPrefSaved(false);
    if (!result?.preferenceToken) return;

    try {
      const response = await fetch('/api/waitlist/preferences', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          preferenceToken: result.preferenceToken,
          platform,
        }),
      });
      if (response.ok) {
        setPrefSaved(true);
      }
    } catch {
      // Non-blocking micro-step.
    }
  };

  const handleResend = async () => {
    setResendState('sending');
    setResendMessage(null);
    try {
      const response = await fetch('/api/waitlist/resend', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim() }),
      });
      const payload = (await response.json()) as {
        ok: boolean;
        message?: string;
        error?: string;
        devConfirmUrl?: string;
      };

      if (!response.ok || !payload.ok) {
        setResendState('error');
        setResendMessage(payload.error ?? 'Could not resend right now. Please try shortly.');
        return;
      }

      setResendState('sent');
      setResendMessage(payload.message ?? 'Fresh confirmation link sent.');
      if (payload.devConfirmUrl) {
        setResult((prev) => (prev ? { ...prev, devConfirmUrl: payload.devConfirmUrl } : prev));
      }
    } catch {
      setResendState('error');
      setResendMessage('Network error while resending.');
    }
  };

  if (status === 'success' && result) {
    return (
      <div
        id={id}
        className="rounded-xl border border-blue-border bg-blue-tint p-5 text-ink"
        role="status"
        aria-live="polite"
      >
        <div className="flex items-start gap-3">
          <CheckCircle size={22} weight="fill" className="mt-0.5 shrink-0 text-accent" />
          <div className="min-w-0 flex-1 space-y-3">
            <div>
              <p className="text-sm font-semibold text-ink">Confirmation email sent</p>
              <p className="mt-1 text-sm text-dim">{result.message}</p>
            </div>

            {result.preferenceToken ? (
              <div className="space-y-2 border-t border-blue-border pt-3">
                <p className="text-xs font-medium text-ink">
                  Optional: which platform will you use first?
                </p>
                <div className="flex flex-wrap gap-2">
                  {PLATFORM_OPTIONS.map((option) => {
                    const active = selectedPlatform === option.value;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        onClick={() => handlePlatformSelect(option.value)}
                        className={`inline-flex h-8 items-center justify-center rounded-lg border px-3 text-xs font-medium transition-colors ${
                          active
                            ? 'border-accent bg-accent text-white'
                            : 'border-floor bg-surface text-ink hover:border-accent/60'
                        }`}
                      >
                        {option.label}
                      </button>
                    );
                  })}
                </div>
                {prefSaved ? (
                  <p className="text-xs font-medium text-success">Preference saved.</p>
                ) : null}
              </div>
            ) : null}

            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-1 text-xs">
              <button
                type="button"
                onClick={handleResend}
                disabled={resendState === 'sending'}
                className="inline-flex items-center gap-1.5 font-semibold text-blue-deep underline-offset-2 hover:underline disabled:opacity-60"
              >
                <PaperPlaneTilt size={14} weight="bold" />
                {resendState === 'sending' ? 'Sending...' : 'Resend confirmation email'}
              </button>

              {result.devConfirmUrl ? (
                <a
                  href={result.devConfirmUrl}
                  className="font-mono text-xs font-medium text-blue-deep underline underline-offset-2"
                >
                  Local preview: confirm email now
                </a>
              ) : null}
            </div>

            {resendMessage ? (
              <p
                className={`text-xs ${resendState === 'error' ? 'text-danger' : 'text-dim'}`}
              >
                {resendMessage}
              </p>
            ) : null}
          </div>
        </div>
      </div>
    );
  }

  return (
    <form id={id} onSubmit={handleSubmit} noValidate className="w-full space-y-2">
      <label htmlFor={emailId} className="block text-sm font-medium text-ink">
        Email address
      </label>

      <div className="flex flex-col gap-2.5 sm:flex-row">
        <input
          ref={inputRef}
          id={emailId}
          name="email"
          type="email"
          autoComplete="email"
          inputMode="email"
          required
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
            if (status === 'error') {
              setStatus('idle');
              setErrorMsg(null);
            }
          }}
          placeholder="you@domain.com"
          aria-invalid={status === 'error'}
          aria-describedby={status === 'error' ? errorId : helperId}
          className="h-12 min-w-0 flex-1 rounded-lg border border-floor bg-surface px-3.5 text-[15px] text-ink placeholder:text-dim/75 transition-colors focus:border-accent focus:outline-none"
        />

        <button
          type="submit"
          disabled={status === 'submitting'}
          className="inline-flex h-12 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-accent px-5 text-[15px] font-semibold text-white transition-all hover:bg-accent-press active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-70"
        >
          <span>{status === 'submitting' ? 'Joining...' : 'Join waitlist'}</span>
          <ArrowRight size={16} weight="bold" aria-hidden="true" />
        </button>
      </div>

      {/* Hidden honeypot input for automated bot traps */}
      <div className="hidden" aria-hidden="true">
        <label htmlFor={honeypotId}>Website</label>
        <input
          id={honeypotId}
          name="website"
          type="text"
          tabIndex={-1}
          autoComplete="off"
          value={honeypot}
          onChange={(e) => setHoneypot(e.target.value)}
        />
      </div>

      {siteKey ? <div ref={turnstileRef} className="pt-1" /> : null}

      {status === 'error' && errorMsg ? (
        <p id={errorId} role="alert" className="flex items-center gap-1.5 text-sm text-danger">
          <WarningCircle size={16} weight="fill" className="shrink-0" />
          <span>{errorMsg}</span>
        </p>
      ) : (
        <p id={helperId} className="text-xs text-dim">
          Confirm once by email to lock in your queue number and launch perk.
        </p>
      )}
    </form>
  );
}
