export interface TurnstileResult {
  success: boolean;
  errorCodes?: string[];
}

interface SiteverifyResponse {
  success: boolean;
  'error-codes'?: string[];
}

export async function verifyTurnstileToken(
  token: string | undefined,
  secretKey: string | undefined,
  remoteIp: string | undefined,
  options: { allowDevBypass: boolean; fetchImpl?: typeof fetch },
): Promise<TurnstileResult> {
  if (!secretKey) {
    if (options.allowDevBypass) {
      return { success: true };
    }
    return { success: false, errorCodes: ['missing-secret'] };
  }

  if (!token || token.trim().length === 0) {
    return { success: false, errorCodes: ['missing-input-response'] };
  }

  const form = new URLSearchParams();
  form.set('secret', secretKey);
  form.set('response', token.trim());
  if (remoteIp) {
    form.set('remoteip', remoteIp);
  }

  const fetchFn = options.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchFn('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
  } catch {
    return { success: false, errorCodes: ['network-error'] };
  }

  if (!response.ok) {
    return { success: false, errorCodes: ['verification-unavailable'] };
  }

  const payload = (await response.json()) as SiteverifyResponse;
  return {
    success: Boolean(payload.success),
    errorCodes: payload['error-codes'],
  };
}
