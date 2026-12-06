import { randomUUID } from 'crypto';

export type Channel = 'sms' | 'whatsapp';
export type SendResult = { providerId: string; status: 'sent' | 'queued' | 'failed'; costTambala?: number; error?: string };
/** `to` is a local Malawi number (0999123456); each driver converts it to the form its provider wants. */
export interface MessageProvider {
  readonly name: string;
  send(to: string, body: string, channel: Channel, templateName?: string, params?: string[]): Promise<SendResult>;
}

/** 0999123456 -> 265999123456 (digits only, as WhatsApp wants it); the SMS API gets a leading +. */
export const intlDigits = (local: string) => `265${local.replace(/\D/g, '').replace(/^0/, '')}`;

type Env = Record<string, string | undefined>;
type FetchLike = typeof fetch;

/** Dev and tests: nothing leaves the machine. The message row in the outbox is the record; this also prints one line. */
export class LogProvider implements MessageProvider {
  readonly name = 'log';
  constructor(private out: (line: string) => void = (l) => console.log(l)) {}
  async send(to: string, body: string, channel: Channel, templateName?: string): Promise<SendResult> {
    this.out(`[messages:log] ${channel}${templateName ? ` template=${templateName}` : ''} to ${to}: ${body}`);
    return { providerId: `log-${randomUUID()}`, status: 'sent' };
  }
}

/**
 * Africa's Talking bulk SMS (https://developers.africastalking.com/docs/sms/sending/bulk): POST form-encoded to /version1/messaging with the
 * apiKey header; the answer lists one entry per recipient with a statusCode (100 processed, 101 sent, 102 queued) and a cost like "MWK 21.0000".
 * UNTESTED AGAINST THE LIVE API: written from the public documentation only. Try it with the sandbox username first.
 */
export class AfricasTalkingSms implements MessageProvider {
  readonly name = 'africastalking_sms';
  constructor(private env: Env = process.env, private fetchFn: FetchLike = (...a) => fetch(...a)) {}
  static configured(env: Env = process.env) { return !!(env.AT_USERNAME && env.AT_API_KEY); }
  async send(to: string, body: string, channel: Channel): Promise<SendResult> {
    if (channel !== 'sms') throw new Error('The SMS driver only sends SMS');
    const { AT_USERNAME: username, AT_API_KEY: apiKey, AT_SENDER_ID: senderId } = this.env;
    if (!username || !apiKey) throw new Error('Africa\'s Talking is not configured (AT_USERNAME and AT_API_KEY)');
    const base = this.env.AT_BASE_URL || (username === 'sandbox' ? 'https://api.sandbox.africastalking.com' : 'https://api.africastalking.com');
    const form = new URLSearchParams({ username, to: `+${intlDigits(to)}`, message: body });
    if (senderId) form.set('from', senderId);
    const res = await this.fetchFn(`${base}/version1/messaging`, {
      method: 'POST',
      headers: { apiKey, Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
    const text = await res.text();
    let data: any = null;
    try { data = JSON.parse(text); } catch { /* not JSON */ }
    if (!res.ok) throw new Error(`Africa's Talking answered ${res.status}: ${(data?.SMSMessageData?.Message ?? text).toString().slice(0, 200)}`);
    const rec = data?.SMSMessageData?.Recipients?.[0];
    if (!rec) throw new Error(`Africa's Talking: ${(data?.SMSMessageData?.Message ?? 'no recipient in the answer').toString().slice(0, 200)}`);
    const cost = /([\d.]+)\s*$/.exec(String(rec.cost ?? ''));
    const costTambala = cost ? Math.round(Number(cost[1]) * 100) : undefined;
    if (rec.statusCode === 100 || rec.statusCode === 101 || rec.statusCode === 102 || rec.status === 'Success') {
      return { providerId: String(rec.messageId ?? ''), status: rec.statusCode === 102 ? 'queued' : 'sent', costTambala };
    }
    return { providerId: String(rec.messageId ?? ''), status: 'failed', costTambala, error: `Africa's Talking: ${rec.status ?? rec.statusCode}` };
  }
}

/**
 * WhatsApp Business Cloud API (Meta Graph API): POST /{phone-number-id}/messages with a Bearer token. Only approved TEMPLATE messages are sent
 * (a business can only start a conversation with a template). Our message text is the preview; Meta sends the approved template text with the
 * body parameters in order, so the template on Meta must have one {{n}} per placeholder in the same order as in the school's template.
 * UNTESTED AGAINST THE LIVE API: written from the public documentation only.
 */
export class WhatsAppCloud implements MessageProvider {
  readonly name = 'whatsapp_cloud';
  constructor(private env: Env = process.env, private fetchFn: FetchLike = (...a) => fetch(...a)) {}
  static configured(env: Env = process.env) { return !!(env.WHATSAPP_PHONE_NUMBER_ID && env.WHATSAPP_TOKEN); }
  async send(to: string, _body: string, channel: Channel, templateName?: string, params: string[] = []): Promise<SendResult> {
    if (channel !== 'whatsapp') throw new Error('The WhatsApp driver only sends WhatsApp messages');
    const { WHATSAPP_PHONE_NUMBER_ID: phoneId, WHATSAPP_TOKEN: token } = this.env;
    if (!phoneId || !token) throw new Error('WhatsApp is not configured (WHATSAPP_PHONE_NUMBER_ID and WHATSAPP_TOKEN)');
    if (!templateName) throw new Error('WhatsApp needs an approved template name for this message');
    const base = this.env.WHATSAPP_GRAPH_URL || `https://graph.facebook.com/${this.env.WHATSAPP_API_VERSION || 'v21.0'}`;
    const res = await this.fetchFn(`${base}/${phoneId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messaging_product: 'whatsapp', to: intlDigits(to), type: 'template',
        template: {
          name: templateName, language: { code: this.env.WHATSAPP_TEMPLATE_LANG || 'en' },
          components: params.length ? [{ type: 'body', parameters: params.map((text) => ({ type: 'text', text })) }] : [],
        },
      }),
    });
    const text = await res.text();
    let data: any = null;
    try { data = JSON.parse(text); } catch { /* not JSON */ }
    if (!res.ok) throw new Error(`WhatsApp answered ${res.status}: ${(data?.error?.message ?? text).toString().slice(0, 200)}`);
    const id = data?.messages?.[0]?.id;
    if (!id) throw new Error('WhatsApp did not return a message id');
    return { providerId: String(id), status: 'sent' };
  }
}

export const smsDriverName = (env: Env = process.env) => (env.MESSAGES_SMS_DRIVER || 'log').trim();
export const whatsappDriverName = (env: Env = process.env) => (env.MESSAGES_WHATSAPP_DRIVER || 'log').trim();

let override: Partial<Record<Channel, MessageProvider>> = {};
/** Tests only: swap a driver in. Pass {} to go back to the env choice. */
export const setProviderOverride = (o: Partial<Record<Channel, MessageProvider>>) => { override = o; };

const logger = new LogProvider();
/** The driver for a channel, chosen by env (default log). An unknown driver name is an error, not a silent fallback. */
export function providerFor(channel: Channel, env: Env = process.env): MessageProvider {
  if (override[channel]) return override[channel]!;
  if (channel === 'sms') {
    const d = smsDriverName(env);
    if (d === 'log') return logger;
    if (d === 'africastalking_sms') return new AfricasTalkingSms(env);
    throw new Error(`MESSAGES_SMS_DRIVER "${d}" is not one of: log, africastalking_sms`);
  }
  const d = whatsappDriverName(env);
  if (d === 'log') return logger;
  if (d === 'whatsapp_cloud') return new WhatsAppCloud(env);
  throw new Error(`MESSAGES_WHATSAPP_DRIVER "${d}" is not one of: log, whatsapp_cloud`);
}

/** Can this channel be used right now? The log driver always can (it only simulates). A real driver needs its env keys. */
export function channelStatus(channel: Channel, env: Env = process.env): { driver: string; configured: boolean; live: boolean; label: string } {
  const name = channel === 'sms' ? 'SMS' : 'WhatsApp';
  if (override[channel]) return { driver: override[channel]!.name, configured: true, live: override[channel]!.name !== 'log', label: `${name}: ready` };
  const driver = channel === 'sms' ? smsDriverName(env) : whatsappDriverName(env);
  if (driver === 'log') return { driver, configured: true, live: false, label: `${name}: test mode (messages are only logged, nothing is sent)` };
  const ok = channel === 'sms' ? driver === 'africastalking_sms' && AfricasTalkingSms.configured(env) : driver === 'whatsapp_cloud' && WhatsAppCloud.configured(env);
  return ok ? { driver, configured: true, live: true, label: `${name}: ready (${driver})` } : { driver, configured: false, live: false, label: `${name}: not set up` };
}
