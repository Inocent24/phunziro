// SMS length: GSM-7 text fits 160 characters in one SMS and 153 per part when it is split; anything outside GSM-7 (curly quotes, many accented
// letters, emoji) switches the whole message to Unicode (UCS-2): 70 in one SMS and 67 per part.
const GSM_BASIC = '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
const GSM_EXT = '^{}\\[~]|€\f';
const basic = new Set(GSM_BASIC);
const ext = new Set(GSM_EXT);

export type SmsCount = { segments: number; encoding: 'gsm7' | 'unicode'; units: number; perSegment: number };

export function smsSegments(text: string): SmsCount {
  let units = 0;
  let gsm = true;
  for (const ch of text) {
    if (basic.has(ch)) units += 1;
    else if (ext.has(ch)) units += 2;
    else { gsm = false; break; }
  }
  if (gsm) {
    if (units === 0) return { segments: 0, encoding: 'gsm7', units, perSegment: 160 };
    return { segments: units <= 160 ? 1 : Math.ceil(units / 153), encoding: 'gsm7', units, perSegment: units <= 160 ? 160 : 153 };
  }
  const u = text.length; // UTF-16 code units, which is what UCS-2 SMS counts (an emoji is 2)
  return { segments: u <= 70 ? 1 : Math.ceil(u / 67), encoding: 'unicode', units: u, perSegment: u <= 70 ? 70 : 67 };
}

/** Env rates in tambala (1 kwacha = 100 tambala). Read when used, so tests and a restarted server see the current values. */
export function rates(env: Record<string, string | undefined> = process.env) {
  const n = (v: string | undefined, d: number) => { const x = Number(v); return Number.isFinite(x) && x >= 0 ? Math.round(x) : d; };
  return { smsPerSegment: n(env.MESSAGES_SMS_RATE_TAMBALA, 2100), whatsappPerMessage: n(env.MESSAGES_WHATSAPP_RATE_TAMBALA, 700) };
}

export function estimateCost(channel: 'sms' | 'whatsapp', segments: number, env: Record<string, string | undefined> = process.env): number {
  const r = rates(env);
  return channel === 'sms' ? segments * r.smsPerSegment : r.whatsappPerMessage;
}
/** Message credits a send uses: one per SMS segment, one per WhatsApp message. */
export const creditsFor = (channel: 'sms' | 'whatsapp', segments: number) => (channel === 'sms' ? Math.max(1, segments) : 1);
