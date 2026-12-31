// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from '../src/App.js';

describe('Prisms pre-launch waitlist landing page', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    window.history.replaceState({}, '', '/');

    globalThis.IntersectionObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
      root = null;
      rootMargin = '';
      thresholds = [];
    } as unknown as typeof IntersectionObserver;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();

      if (url.endsWith('/api/waitlist/stats')) {
        return new Response(
          JSON.stringify({
            foundingCap: 500,
            confirmedCount: 42,
            foundingRemaining: 458,
            referralGoal: 3,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.endsWith('/api/waitlist') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            ok: true,
            message: 'Check your inbox to confirm your email and lock in your spot.',
            preferenceToken: 'pref-token-1234567890123456',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.endsWith('/api/waitlist/preferences') && init?.method === 'POST') {
        return new Response(JSON.stringify({ ok: true, platform: 'desktop' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (url.endsWith('/api/waitlist/confirm') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            ok: true,
            alreadyConfirmed: false,
            signupNumber: 43,
            perkTier: 'founding_500',
            referralCode: 'PRISM123',
            referralUrl: 'https://prisms.app/?ref=PRISM123',
            confirmedReferrals: 0,
            referralGoal: 3,
            platformInterest: 'desktop',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      return new Response(JSON.stringify({ ok: false }), { status: 404 });
    }) as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('validates email input, submits, and saves optional platform preference', async () => {
    render(<App />);

    await waitFor(() => {
      expect(screen.getByText(/458 of 500/i)).toBeInTheDocument();
    });

    const emailInputs = screen.getAllByLabelText(/email address/i);
    const submitButtons = screen.getAllByRole('button', { name: /join waitlist/i });
    const heroInput = emailInputs[0]!;
    const heroSubmit = submitButtons[1]!; // [0] is header CTA, [1] is hero form submit

    fireEvent.change(heroInput, { target: { value: 'invalid-email' } });
    fireEvent.click(heroSubmit);
    expect(await screen.findByRole('alert')).toHaveTextContent(/valid email address/i);

    fireEvent.change(heroInput, { target: { value: 'dev@example.com' } });
    fireEvent.click(heroSubmit);

    expect(await screen.findByText(/check your inbox to confirm/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Desktop' }));
    expect(await screen.findByText(/preference saved/i)).toBeInTheDocument();
  });

  it('renders confirmation receipt banner when ?confirm= token is present', async () => {
    window.history.replaceState({}, '', '/?confirm=valid-token-1234567890abcdef');
    render(<App />);

    expect(
      await screen.findByText(/your spot on the prisms waitlist is confirmed/i),
    ).toBeInTheDocument();
    expect(screen.getByText('#043')).toBeInTheDocument();
    expect(screen.getByText('https://prisms.app/?ref=PRISM123')).toBeInTheDocument();
  });

  it('does not expose any self-hosting copy anywhere on the page', async () => {
    const { container } = render(<App />);
    await waitFor(() => {
      expect(screen.getByText(/458 of 500/i)).toBeInTheDocument();
    });
    expect(container.textContent?.toLowerCase()).not.toMatch(
      /self-host|self host|self_host|own server|own hardware|docker/,
    );
  });
});
