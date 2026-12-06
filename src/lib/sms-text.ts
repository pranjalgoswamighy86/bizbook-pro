/**
 * 2Factor custom OTP SMS delivery (text-only).
 *
 * Uses the legacy custom-OTP endpoint because BizBook Pro generates and
 * verifies the OTP itself:
 *   /API/V1/{apiKey}/SMS/{phone}/{otp}/{template}?sid={senderId}
 *
 * Do not use the provider-generated OTP or voice-call endpoints here.
 */

export interface SmsTextPayload {
  to: string;
  otp: string;
  purpose: 'login' | 'register' | 'reset' | 'workspace_switch';
}

export interface SmsTextResult {
  ok: boolean;
  sessionId?: string;
  error?: string;
}

const TWOFACTOR_BASE = 'https://2factor.in/API/V1';
const SMS_TIMEOUT_MS = 10_000;

function normalizeIndianPhone(input: string): string | null {
  const digits = input.replace(/\D/g, '');
  if (digits.length === 10) return `91${digits}`;
  if (digits.length === 11 && digits.startsWith('0')) return `91${digits.slice(1)}`;
  if (digits.length === 12 && digits.startsWith('91')) return digits;
  if (digits.length === 13 && digits.startsWith('0091')) return `91${digits.slice(3)}`;
  return null;
}

export async function sendSmsTextOnly(payload: SmsTextPayload): Promise<SmsTextResult> {
  const apiKey = process.env.TWOFACTOR_API_KEY;
  const templateName = process.env.TWOFACTOR_TEMPLATE_NAME;
  const senderId = process.env.TWOFACTOR_SENDER_ID;

  if (!apiKey || !templateName) {
    return { ok: false, error: 'TWOFACTOR_API_KEY or TWOFACTOR_TEMPLATE_NAME not configured' };
  }

  const phone = normalizeIndianPhone(payload.to);
  if (!phone) {
    return { ok: false, error: 'Invalid phone format (expected an Indian mobile number)' };
  }

  const url = new URL(
    `${TWOFACTOR_BASE}/${encodeURIComponent(apiKey)}/SMS/${encodeURIComponent(phone)}/${encodeURIComponent(payload.otp)}/${encodeURIComponent(templateName)}`,
  );
  if (senderId) url.searchParams.set('sid', senderId);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), SMS_TIMEOUT_MS);

  try {
    console.log(`[SMS] Sending custom OTP text message (purpose: ${payload.purpose})`);
    const response = await fetch(url.toString(), {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });

    let data: { Status?: string; status?: string; Details?: string; details?: string; Error?: string; error?: string };
    try {
      data = await response.json() as typeof data;
    } catch {
      return { ok: false, error: `2Factor returned non-JSON response (HTTP ${response.status})` };
    }

    if (!response.ok) {
      return { ok: false, error: data.Details || data.details || data.Error || data.error || `2Factor HTTP ${response.status}` };
    }

    if (data.Status === 'Success' || data.status === 'Success') {
      return { ok: true, sessionId: data.Details || data.details || undefined };
    }

    return {
      ok: false,
      error: data.Details || data.details || data.Error || data.error || '2Factor SMS delivery failed',
    };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Unknown SMS error';
    return { ok: false, error: message.includes('abort') ? '2Factor SMS request timed out' : message };
  } finally {
    clearTimeout(timeout);
  }
}
