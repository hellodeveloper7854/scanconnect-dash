import { randomUUID } from 'node:crypto';
import { env } from './env.js';
import { toWhatsAppNumber } from './phone.js';

/**
 * Gupshup WhatsApp Enterprise "Send a Template Notification" client
 * (POST /GatewayAPI/rest, simple text template, no header/footer/buttons).
 * Body variables are passed as var1, var2, ... in template order.
 */

export function isGupshupConfigured(): boolean {
  const g = env.gupshup;
  return Boolean(g.userId && g.token && g.templateId);
}

/** True when SOS alerts can be sent (credentials + the approved SOS template id). */
export function isSosAlertConfigured(): boolean {
  const g = env.gupshup;
  return Boolean(g.userId && g.token && g.sosTemplateId);
}

export class GupshupError extends Error {}

/**
 * Sends a template to `phone` (the order-message template by default, or the one
 * given as `templateIdOverride`). Throws GupshupError on any non-success response.
 */
export async function sendTemplateMessage(
  phone: string,
  vars: string[],
  templateIdOverride?: string,
  /**
   * Send only the fields in Gupshup's own working example for a plain text
   * template (no isHSM / isTemplate / linkTrackingEnabled / msg_id). Used for the
   * SOS alert, whose approved template Gupshup confirmed with exactly this request.
   */
  minimal = false,
): Promise<void> {
  const { userId, token, baseUrl } = env.gupshup;
  const templateId = templateIdOverride ?? env.gupshup.templateId;

  const form = new URLSearchParams({
    send_to: toWhatsAppNumber(phone), // country code first, no "+"; other countries keep their own code
    msg_type: 'text',
    userid: userId!,
    auth_scheme: 'plain',
    v: '1.1',
    format: 'json',
    method: 'SendMessage',
    whatsAppTemplateId: templateId!,
  });
  if (!minimal) {
    form.set('isHSM', 'true');
    form.set('isTemplate', 'true');
    form.set('linkTrackingEnabled', 'true');
    form.set('msg_id', randomUUID());
  }
  vars.forEach((value, i) => form.set(`var${i + 1}`, value));

  let response: Response;
  try {
    response = await fetch(`${baseUrl}/GatewayAPI/rest`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form,
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    throw new GupshupError(`Could not reach Gupshup: ${err instanceof Error ? err.message : String(err)}`);
  }

  const body = (await response.json().catch(() => null)) as { response?: { status?: string; details?: string } } | null;
  if (!response.ok || body?.response?.status !== 'success') {
    throw new GupshupError(body?.response?.details ?? `Gupshup returned HTTP ${response.status}`);
  }
}
