import { randomUUID } from 'crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { as, PHONES, pool, TODAY, world } from './helpers';
import { setClock } from '../src/clock';
import { smsSegments, estimateCost, creditsFor } from '../src/messages/segments';
import { renderTemplate, unknownPlaceholders, DEFAULT_TEMPLATES, SAMPLE_VARS } from '../src/messages/templates';
import { AfricasTalkingSms, WhatsAppCloud, LogProvider, setProviderOverride, channelStatus, providerFor } from '../src/messages/providers';
import { processQueue, inQuietHours, queueReceipt } from '../src/messages/service';
import { topUp } from '../src/credits';
import { assessment, mark, ts, world2 } from './p2helpers';

afterEach(() => {
  setProviderOverride({});
  setClock(new Date('2026-11-26T08:00:00Z'));
  for (const k of ['MESSAGES_WHATSAPP_DRIVER', 'MESSAGES_SMS_DRIVER', 'WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_TOKEN']) delete process.env[k];
  vi.unstubAllGlobals();
});

const msgs = async (where = 'true') => (await pool.query(`SELECT * FROM messages WHERE ${where} ORDER BY created_at, id`)).rows;
/** A fee of `amount` for Form 1, billed: Alice and Bella (Blantyre) and Zuri (Zomba) each owe it. Returns the owner's agent. */
async function owing(w: Awaited<ReturnType<typeof world>>, amount = 50000) {
  await w.item(w.t2, w.f1, 'Tuition', amount);
  const o = await as(PHONES.owner);
  await o.post('/api/bills/generate').send({});
  return o;
}

describe('SMS segment counting', () => {
  it('counts GSM-7 as 160 then 153 per part', () => {
    expect(smsSegments('Hello')).toMatchObject({ segments: 1, encoding: 'gsm7', units: 5 });
    expect(smsSegments('a'.repeat(160)).segments).toBe(1);
    expect(smsSegments('a'.repeat(161))).toMatchObject({ segments: 2, perSegment: 153 });
    expect(smsSegments('a'.repeat(306)).segments).toBe(2);
    expect(smsSegments('a'.repeat(307)).segments).toBe(3);
  });
  it('counts the GSM extension characters twice', () => {
    expect(smsSegments('{}').units).toBe(4);
    expect(smsSegments('€'.repeat(80)).segments).toBe(1);
    expect(smsSegments('€'.repeat(81)).segments).toBe(2);
  });
  it('switches to Unicode (70 then 67) for curly quotes and emoji', () => {
    expect(smsSegments('It’s fine')).toMatchObject({ encoding: 'unicode', segments: 1 });
    expect(smsSegments('é'.repeat(70)).encoding).toBe('gsm7'); // é is in GSM-7
    expect(smsSegments('‘'.repeat(70)).segments).toBe(1);
    expect(smsSegments('‘'.repeat(71))).toMatchObject({ segments: 2, perSegment: 67 });
    expect(smsSegments('‘'.repeat(134)).segments).toBe(2);
    expect(smsSegments('‘'.repeat(135)).segments).toBe(3);
    expect(smsSegments('😀'.repeat(36)).segments).toBe(2); // an emoji is two units
  });
  it('estimates cost from env rates: SMS per segment, WhatsApp per message', () => {
    expect(estimateCost('sms', 3, { MESSAGES_SMS_RATE_TAMBALA: '2000' })).toBe(6000);
    expect(estimateCost('whatsapp', 3, { MESSAGES_WHATSAPP_RATE_TAMBALA: '700' })).toBe(700);
    expect(creditsFor('sms', 3)).toBe(3);
    expect(creditsFor('whatsapp', 3)).toBe(1);
  });
  it('the default templates fit in two SMS and use plain GSM-7', () => {
    for (const [k, body] of Object.entries(DEFAULT_TEMPLATES)) {
      const t = smsSegments(renderTemplate(body, SAMPLE_VARS));
      expect(t.encoding, k).toBe('gsm7');
      expect(t.segments, k).toBeLessThanOrEqual(2);
    }
  });
});

describe('templates', () => {
  it('fills placeholders once, tidies empty ones, and never expands a value again', () => {
    expect(renderTemplate('Hi {pupil_first_name}. {instalment} Pay.', { pupil_first_name: '{balance}' })).toBe('Hi {balance}. Pay.');
    expect(renderTemplate('A {x} B', {})).toBe('A {x} B');
    expect(unknownPlaceholders('Hi {pupil_first_name} {nope}')).toEqual(['nope']);
  });
  it('lets the head edit a template, rejects unknown placeholders, and previews with the segment count', async () => {
    const w = await world();
    const head = await as(PHONES.head1);
    expect((await head.put('/api/messages/templates/fee_reminder').send({ body: 'Pay {wrong}' })).status).toBe(400);
    const ok = await head.put('/api/messages/templates/fee_reminder').send({ body: '{pupil_first_name} owes {balance}', whatsapp_template: 'fee_reminder_v1' });
    expect(ok.status).toBe(200);
    const list = (await head.get('/api/messages/templates')).body.templates;
    expect(list.find((t: any) => t.key === 'fee_reminder')).toMatchObject({ body: '{pupil_first_name} owes {balance}', is_default: false, whatsapp_template: 'fee_reminder_v1' });
    const prev = await head.post('/api/messages/templates/preview').send({ body: 'Hello {pupil_first_name} {notice}' });
    expect(prev.body.text).toContain('Chikondi');
    expect(prev.body.sms.segments).toBe(1);
    expect((await (await as(PHONES.bursar1)).put('/api/messages/templates/fee_reminder').send({ body: 'Pay up now' })).status).toBe(403);
    await head.delete('/api/messages/templates/fee_reminder').send({});
    expect((await head.get('/api/messages/templates')).body.templates.find((t: any) => t.key === 'fee_reminder').is_default).toBe(true);
    expect((await pool.query(`SELECT 1 FROM audit_log WHERE school_id=$1 AND action LIKE 'messages.template%'`, [w.sid])).rowCount).toBe(2);
  });
});

describe('provider drivers (fetch is mocked, nothing leaves the machine)', () => {
  it("Africa's Talking: form POST with the apiKey header, cost and id read from the answer", async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ SMSMessageData: { Recipients: [{ statusCode: 101, number: '+265999123456', cost: 'MWK 21.0000', status: 'Success', messageId: 'ATXid_1' }] } }), { status: 201 }));
    const p = new AfricasTalkingSms({ AT_USERNAME: 'sandbox', AT_API_KEY: 'k', AT_SENDER_ID: 'DEMO' }, f as any);
    expect(await p.send('0999123456', 'Hello', 'sms')).toEqual({ providerId: 'ATXid_1', status: 'sent', costTambala: 2100 });
    const [url, init] = f.mock.calls[0] as any;
    expect(url).toBe('https://api.sandbox.africastalking.com/version1/messaging');
    expect(init.headers.apiKey).toBe('k');
    const form = new URLSearchParams(init.body);
    expect(form.get('to')).toBe('+265999123456');
    expect(form.get('from')).toBe('DEMO');
    expect(form.get('username')).toBe('sandbox');
  });
  it("Africa's Talking: a rejected number or an HTTP error is a failure", async () => {
    const bad = new AfricasTalkingSms({ AT_USERNAME: 'u', AT_API_KEY: 'k' }, (async () => new Response(JSON.stringify({ SMSMessageData: { Recipients: [{ statusCode: 403, status: 'InvalidPhoneNumber', number: 'x' }] } }), { status: 201 })) as any);
    expect((await bad.send('0999123456', 'x', 'sms')).status).toBe('failed');
    const http = new AfricasTalkingSms({ AT_USERNAME: 'u', AT_API_KEY: 'k' }, (async () => new Response('nope', { status: 401 })) as any);
    await expect(http.send('0999123456', 'x', 'sms')).rejects.toThrow(/401/);
    await expect(new AfricasTalkingSms({}, (async () => new Response('')) as any).send('0999123456', 'x', 'sms')).rejects.toThrow(/not configured/);
  });
  it('WhatsApp Cloud: a template message with the body parameters in order', async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ messages: [{ id: 'wamid.1' }] }), { status: 200 }));
    const p = new WhatsAppCloud({ WHATSAPP_PHONE_NUMBER_ID: '123', WHATSAPP_TOKEN: 'tok' }, f as any);
    expect(await p.send('0999123456', 'ignored', 'whatsapp', 'fee_reminder_v1', ['Demo', 'Chikondi', 'MK 5,000'])).toEqual({ providerId: 'wamid.1', status: 'sent' });
    const [url, init] = f.mock.calls[0] as any;
    expect(url).toBe('https://graph.facebook.com/v21.0/123/messages');
    expect(init.headers.Authorization).toBe('Bearer tok');
    const body = JSON.parse(init.body);
    expect(body).toMatchObject({ messaging_product: 'whatsapp', to: '265999123456', type: 'template', template: { name: 'fee_reminder_v1', language: { code: 'en' } } });
    expect(body.template.components[0].parameters.map((x: any) => x.text)).toEqual(['Demo', 'Chikondi', 'MK 5,000']);
    await expect(p.send('0999123456', 'x', 'whatsapp')).rejects.toThrow(/template/);
  });
  it('the log driver prints one line and reports sent', async () => {
    const lines: string[] = [];
    const r = await new LogProvider((l) => lines.push(l)).send('0999123456', 'Hi', 'sms', 'fee_reminder');
    expect(r.status).toBe('sent');
    expect(lines[0]).toContain('to 0999123456: Hi');
  });
  it('drivers come from env, default log, and an unknown name is refused', () => {
    expect(providerFor('sms', {}).name).toBe('log');
    expect(providerFor('sms', { MESSAGES_SMS_DRIVER: 'africastalking_sms' }).name).toBe('africastalking_sms');
    expect(providerFor('whatsapp', { MESSAGES_WHATSAPP_DRIVER: 'whatsapp_cloud' }).name).toBe('whatsapp_cloud');
    expect(() => providerFor('sms', { MESSAGES_SMS_DRIVER: 'carrier-pigeon' })).toThrow(/not one of/);
    expect(channelStatus('sms', { MESSAGES_SMS_DRIVER: 'africastalking_sms' }).label).toBe('SMS: not set up');
    expect(channelStatus('sms', { MESSAGES_SMS_DRIVER: 'africastalking_sms', AT_USERNAME: 'u', AT_API_KEY: 'k' }).configured).toBe(true);
    expect(channelStatus('whatsapp', {}).live).toBe(false);
  });
});

describe('who gets a message and by which channel', () => {
  it('main contact by default, every guardian on request, never an opted-out guardian, WhatsApp when the guardian has it', async () => {
    const w = await world();
    const o = await owing(w);
    const g2 = (await pool.query(`INSERT INTO guardians(school_id, name, phone, has_whatsapp) VALUES ($1,'Second','0881112223',true) RETURNING id`, [w.sid])).rows[0].id;
    await pool.query('INSERT INTO pupil_guardians VALUES ($1,$2,false)', [w.pupils.a, g2]);
    const body = { kind: 'fee_reminder', include_all_guardians: false };
    expect((await o.post('/api/messages/preview').send(body)).body).toMatchObject({ pupils: 3, messages: 3, by_channel: { sms: 3, whatsapp: 0 } });
    expect((await o.post('/api/messages/preview').send({ ...body, include_all_guardians: true })).body).toMatchObject({ messages: 4, by_channel: { sms: 3, whatsapp: 1 } });
    await pool.query('UPDATE guardians SET messages_opt_out=true WHERE id=$1', [g2]);
    expect((await o.post('/api/messages/preview').send({ ...body, include_all_guardians: true })).body).toMatchObject({ messages: 3, opted_out: 1 });
  });
  it('an opted-out main contact gets nothing, and nobody else is messaged in their place', async () => {
    const w = await world();
    const o = await owing(w);
    await pool.query(`UPDATE guardians SET messages_opt_out=true WHERE id=(SELECT guardian_id FROM pupil_guardians WHERE pupil_id=$1)`, [w.pupils.a]);
    expect((await o.post('/api/messages/preview').send({ kind: 'fee_reminder' })).body).toMatchObject({ messages: 2, opted_out: 1 });
  });
  it('WhatsApp needs an approved template when the driver is real; otherwise the message goes by SMS', async () => {
    const w = await world();
    const o = await owing(w);
    await pool.query('UPDATE guardians SET has_whatsapp=true');
    process.env.MESSAGES_WHATSAPP_DRIVER = 'whatsapp_cloud'; process.env.WHATSAPP_PHONE_NUMBER_ID = '1'; process.env.WHATSAPP_TOKEN = 't';
    expect((await o.post('/api/messages/preview').send({ kind: 'fee_reminder' })).body.by_channel).toEqual({ sms: 3, whatsapp: 0 });
    await (await as(PHONES.head1)).put('/api/messages/templates/fee_reminder').send({ body: DEFAULT_TEMPLATES.fee_reminder, whatsapp_template: 'fee_reminder_v1' });
    expect((await o.post('/api/messages/preview').send({ kind: 'fee_reminder' })).body.by_channel).toEqual({ sms: 0, whatsapp: 3 });
    delete process.env.WHATSAPP_TOKEN;
    expect((await o.post('/api/messages/preview').send({ kind: 'fee_reminder' })).body.by_channel.whatsapp).toBe(0);
  });
  it('with the log driver WhatsApp is simulated, so a guardian with WhatsApp is routed there', async () => {
    const w = await world();
    const o = await owing(w);
    await pool.query('UPDATE guardians SET has_whatsapp=true WHERE id=(SELECT guardian_id FROM pupil_guardians WHERE pupil_id=$1)', [w.pupils.a]);
    expect((await o.post('/api/messages/preview').send({ kind: 'fee_reminder' })).body.by_channel).toEqual({ sms: 2, whatsapp: 1 });
  });
});

describe('send, outbox and the worker', () => {
  it('preview, send, then the worker sends through the log driver exactly once', async () => {
    const w = await world();
    const o = await owing(w);
    const lines: string[] = [];
    setProviderOverride({ sms: new LogProvider((l) => lines.push(l)), whatsapp: new LogProvider((l) => lines.push(l)) });
    const batch = randomUUID();
    const prev = await o.post('/api/messages/preview').send({ kind: 'fee_reminder' });
    expect(prev.body.sample[0].body).toContain('owes MK 50,000');
    expect(prev.body.est_cost_tambala).toBe(3 * 2100);
    expect((await o.post('/api/messages/send').send({ kind: 'fee_reminder', batch_id: batch })).body).toMatchObject({ queued: 3 });
    expect((await o.post('/api/messages/send').send({ kind: 'fee_reminder', batch_id: batch })).body).toMatchObject({ queued: 0, already_queued: 3 }); // a double tap
    expect(await msgs()).toHaveLength(3);
    expect((await processQueue()).sent).toBe(3);
    expect((await processQueue()).sent).toBe(0);
    expect(lines).toHaveLength(3);
    expect((await msgs()).every((m) => m.status === 'sent' && m.provider === 'log' && m.provider_id.startsWith('log-') && m.cost_tambala === 2100)).toBe(true);
    expect((await o.get('/api/messages?status=sent')).body.messages).toHaveLength(3);
    expect((await pool.query(`SELECT 1 FROM audit_log WHERE action='messages.send'`)).rowCount).toBe(2); // the double tap is recorded too
  });
  it('two workers at once never send the same message twice (SKIP LOCKED)', async () => {
    const w = await world();
    const o = await owing(w);
    await o.post('/api/messages/send').send({ kind: 'fee_reminder' });
    const calls: string[] = [];
    setProviderOverride({ sms: { name: 'slow', send: async (to) => { calls.push(to); await new Promise((r) => setTimeout(r, 30)); return { providerId: `p-${calls.length}`, status: 'sent' as const }; } } });
    const [a, b] = await Promise.all([processQueue({ limit: 2 }), processQueue({ limit: 2 })]);
    expect(a.sent + b.sent).toBe(3);
    expect(calls).toHaveLength(3);
    expect((await msgs("status='sent'")).length).toBe(3);
  });
  it('retries with backoff, gives up after 3 attempts, and a manual retry works', async () => {
    const w = await world();
    const o = await owing(w);
    await o.post('/api/messages/send').send({ kind: 'fee_reminder', stream_id: w.streams.c2f1 }); // one message
    let n = 0;
    setProviderOverride({ sms: { name: 'down', send: async () => { n++; throw new Error('network down'); } } });
    expect(await processQueue()).toMatchObject({ retrying: 1 });
    let m = (await msgs())[0];
    expect(m).toMatchObject({ status: 'queued', attempts: 1, error: 'network down' });
    expect((await processQueue()).retrying).toBe(0); // backoff: not due yet
    setClock(new Date('2026-11-26T08:02:00Z'));
    expect(await processQueue()).toMatchObject({ retrying: 1 });
    setClock(new Date('2026-11-26T08:20:00Z'));
    expect(await processQueue()).toMatchObject({ failed: 1 });
    m = (await msgs())[0];
    expect(m).toMatchObject({ status: 'failed', attempts: 3 });
    expect(n).toBe(3);
    expect((await processQueue()).failed).toBe(0);
    setProviderOverride({ sms: new LogProvider(() => {}) });
    const bursar = await as(PHONES.owner);
    expect((await bursar.post(`/api/messages/${m.id}/retry`).send({})).status).toBe(200);
    expect((await processQueue()).sent).toBe(1);
    expect((await bursar.post(`/api/messages/${m.id}/retry`).send({})).status).toBe(409); // already sent
  });
  it('a message stuck in "sending" is marked failed, never sent again by itself', async () => {
    const w = await world();
    const o = await owing(w);
    await o.post('/api/messages/send').send({ kind: 'fee_reminder', stream_id: w.streams.c2f1 });
    await pool.query(`UPDATE messages SET status='sending', locked_at='2026-11-26T07:00:00Z', attempts=1`);
    let sent = 0;
    setProviderOverride({ sms: { name: 'x', send: async () => { sent++; return { providerId: 'p', status: 'sent' as const }; } } });
    await processQueue();
    expect(sent).toBe(0);
    expect((await msgs())[0].status).toBe('failed');
  });
  it('a provider answer of failed counts as a failed attempt', async () => {
    const w = await world();
    const o = await owing(w);
    await o.post('/api/messages/send').send({ kind: 'general_notice', notice: 'Hello all', stream_id: w.streams.c2f1 });
    setProviderOverride({ sms: { name: 'x', send: async () => ({ providerId: '', status: 'failed' as const, error: 'Invalid number' }) } });
    await processQueue();
    expect((await msgs())[0].error).toBe('Invalid number');
  });
  it('quiet hours 20:00-06:00 Blantyre: messages wait, then go out', async () => {
    const q = { quiet_start: 20, quiet_end: 6 };
    expect(inQuietHours(q, new Date('2026-11-26T18:00:00Z'))).toBe(true); // 20:00
    expect(inQuietHours(q, new Date('2026-11-26T03:59:00Z'))).toBe(true); // 05:59
    expect(inQuietHours(q, new Date('2026-11-26T04:00:00Z'))).toBe(false); // 06:00
    expect(inQuietHours(q, new Date('2026-11-26T17:59:00Z'))).toBe(false);
    expect(inQuietHours({ quiet_start: 7, quiet_end: 7 }, new Date('2026-11-26T22:00:00Z'))).toBe(false);
    const w = await world();
    const o = await owing(w);
    await o.post('/api/messages/send').send({ kind: 'fee_reminder' });
    setProviderOverride({ sms: new LogProvider(() => {}) });
    setClock(new Date('2026-11-26T19:30:00Z')); // 21:30
    expect(await processQueue()).toMatchObject({ sent: 0, waiting: 3 });
    expect((await msgs("status='queued'")).length).toBe(3);
    setClock(new Date('2026-11-27T04:30:00Z')); // 06:30
    expect((await processQueue()).sent).toBe(3);
  });
  it('only the owner changes the settings, and bad values are refused', async () => {
    await world();
    const o = await as(PHONES.owner);
    const r = await o.patch('/api/messages/settings').send({ quiet_start: 21, quiet_end: 5, send_absence_alerts: true });
    expect(r.body.settings).toMatchObject({ quiet_start: 21, quiet_end: 5, send_absence_alerts: true, send_receipts: true });
    expect((await (await as(PHONES.head1)).patch('/api/messages/settings').send({ quiet_start: 1 })).status).toBe(403);
    expect((await (await as(PHONES.teacher1)).get('/api/messages')).status).toBe(403);
    expect((await o.patch('/api/messages/settings').send({ quiet_start: 30 })).status).toBe(400);
    expect((await pool.query(`SELECT 1 FROM audit_log WHERE action='messages.settings'`)).rowCount).toBe(1);
  });
  it('module off: every messages route is 403', async () => {
    await world();
    await pool.query(`UPDATE school_modules SET enabled=false WHERE module='messages'`);
    const o = await as(PHONES.owner);
    for (const p of ['/api/messages', '/api/messages/settings', '/api/messages/templates', '/api/messages/credits', '/api/instalments']) {
      const r = await o.get(p);
      expect(r.status, p).toBe(p === '/api/instalments' ? 200 : 403);
    }
    for (const p of ['/api/messages/preview', '/api/messages/send', '/api/messages/wa-links']) expect((await o.post(p).send({ kind: 'fee_reminder' })).status, p).toBe(403);
  });
  it('a bursar is held to their campus and cannot send notices or results', async () => {
    const w = await world();
    const o = await owing(w);
    expect((await (await as(PHONES.bursar2)).post('/api/messages/preview').send({ kind: 'fee_reminder', campus_id: w.c1 })).status).toBe(403);
    const b1 = await as(PHONES.bursar1);
    expect((await b1.post('/api/messages/preview').send({ kind: 'fee_reminder' })).body.pupils).toBe(2); // Alice and Bella; Zuri is on the other campus
    expect((await b1.post('/api/messages/send').send({ kind: 'general_notice', notice: 'Hello' })).status).toBe(403);
    expect((await o.post('/api/messages/send').send({ kind: 'general_notice', notice: 'Hello', campus_id: w.c2 })).body.queued).toBe(1);
    const out = await b1.get('/api/messages');
    expect(out.body.messages).toHaveLength(0); // the Zomba notice is not in the Blantyre bursar's outbox
    expect((await o.get('/api/messages')).body.messages).toHaveLength(1);
  });
  it('min balance and scope narrow the reminder list', async () => {
    const w = await world();
    const o = await owing(w);
    expect((await o.post('/api/messages/preview').send({ kind: 'fee_reminder', min_balance: 60000 })).body.pupils).toBe(0);
    expect((await o.post('/api/messages/preview').send({ kind: 'fee_reminder', stream_id: w.streams.c2f1 })).body.pupils).toBe(1);
    expect((await o.post('/api/messages/send').send({ kind: 'fee_reminder', min_balance: 60000 })).status).toBe(400);
  });
  it('a campus pick the user is not allowed is refused', async () => {
    const w = await world();
    const head = await as(PHONES.head1);
    expect((await head.post('/api/messages/preview').send({ kind: 'general_notice', notice: 'Hello', stream_id: w.streams.c2f1 })).status).toBe(404);
  });
});

describe('who pays: credits', () => {
  it('credits mode: uses one credit per SMS segment and skips with a reason when there is not enough', async () => {
    const w = await world();
    const o = await owing(w);
    await o.patch('/api/messages/settings').send({ billing_mode: 'credits' });
    await topUp(w.sid, 2, 'test top-up');
    setProviderOverride({ sms: new LogProvider(() => {}) });
    expect((await o.post('/api/messages/preview').send({ kind: 'fee_reminder' })).body).toMatchObject({ billing_mode: 'credits', credits_needed: 3, credits_balance: 2, enough: false });
    await o.post('/api/messages/send').send({ kind: 'fee_reminder' });
    expect(await processQueue()).toMatchObject({ sent: 2, skipped: 1 });
    const skipped = (await msgs("status='skipped'"))[0];
    expect(skipped.error).toBe('Not enough message credit');
    const bal = await o.get('/api/messages/credits');
    expect(bal.body).toMatchObject({ balance: 0, used: 2 });
    expect(bal.body.history[0]).toMatchObject({ amount: 2, reason: 'top_up', note: 'test top-up' });
    await topUp(w.sid, 5, null);
    await o.post(`/api/messages/${skipped.id}/retry`).send({});
    expect((await processQueue()).sent).toBe(1);
  });
  it('a long message costs one credit per segment; a final failure gives the credit back', async () => {
    const w = await world();
    const o = await owing(w);
    await o.patch('/api/messages/settings').send({ billing_mode: 'credits' });
    await topUp(w.sid, 10, null);
    await o.post('/api/messages/send').send({ kind: 'general_notice', notice: 'x'.repeat(250), stream_id: w.streams.c2f1 });
    expect((await msgs())[0].segments).toBe(2);
    setProviderOverride({ sms: { name: 'down', send: async () => { throw new Error('down'); } } });
    await processQueue();
    expect((await o.get('/api/messages/credits')).body.balance).toBe(8); // held while retrying
    setClock(new Date('2026-11-26T08:02:00Z')); await processQueue();
    setClock(new Date('2026-11-26T08:20:00Z')); await processQueue();
    expect((await msgs())[0].status).toBe('failed');
    expect((await o.get('/api/messages/credits')).body.balance).toBe(10);
  });
  it('included mode: nothing is charged, the cost is only logged', async () => {
    const w = await world();
    const o = await owing(w);
    setProviderOverride({ sms: new LogProvider(() => {}) });
    await o.post('/api/messages/send').send({ kind: 'fee_reminder' });
    await processQueue();
    expect((await o.get('/api/messages/credits')).body.balance).toBe(0);
    expect((await msgs())[0].cost_tambala).toBe(2100);
  });
  it('the credits script checks its input and records the change', async () => {
    const w = await world();
    await expect(topUp('Nobody', 5, null)).rejects.toThrow(/not found/);
    await expect(topUp(w.sid, -3, null)).rejects.toThrow(/note/);
    await expect(topUp(w.sid, 1.5, null)).rejects.toThrow(/whole number/);
    expect((await topUp('Test School', 40, 'paid')).balance).toBe(40);
    expect((await topUp(w.sid, -5, 'oops')).balance).toBe(35);
    expect((await pool.query(`SELECT 1 FROM audit_log WHERE action='credits.add'`)).rowCount).toBe(2);
  });
});

describe('triggers', () => {
  it('a payment queues a receipt after it is saved, once, unless the school turned receipts off', async () => {
    const w = await world();
    await owing(w);
    const o = await as(PHONES.owner);
    const b = await as(PHONES.bursar1);
    const pay = await b.post(`/api/pupils/${w.pupils.a}/payments`).send({ amount: 20000, method: 'cash' });
    const m = await msgs();
    expect(m).toHaveLength(1);
    expect(m[0]).toMatchObject({ template: 'payment_receipt', status: 'queued', payment_id: pay.body.payment.id, pupil_id: w.pupils.a });
    expect(m[0].body).toContain('received MK 20,000');
    expect(m[0].body).toContain(pay.body.payment.receipt_no);
    expect(m[0].body).toContain('Balance MK 30,000');
    expect(await queueReceipt(w.sid, pay.body.payment.id, null)).toBe(0); // the same payment again
    expect(await msgs()).toHaveLength(1);
    await o.patch('/api/messages/settings').send({ send_receipts: false });
    await b.post(`/api/pupils/${w.pupils.b}/payments`).send({ amount: 1000, method: 'cash' });
    expect(await msgs()).toHaveLength(1);
    await o.patch('/api/messages/settings').send({ send_receipts: true });
    await pool.query(`UPDATE school_modules SET enabled=false WHERE module='messages'`);
    await b.post(`/api/pupils/${w.pupils.b}/payments`).send({ amount: 1000, method: 'cash' });
    expect(await msgs()).toHaveLength(1);
  });
  it('a receipt is not queued for an opted-out guardian, and the payment is saved either way', async () => {
    const w = await world();
    await owing(w);
    await pool.query('UPDATE guardians SET messages_opt_out=true');
    const r = await (await as(PHONES.bursar1)).post(`/api/pupils/${w.pupils.a}/payments`).send({ amount: 5000, method: 'cash' });
    expect(r.status).toBe(201);
    expect(await msgs()).toHaveLength(0);
  });
  it('absence alerts: off by default; when on, once per pupil per day and only for absent', async () => {
    const w = await world2();
    const t = await as(PHONES.teacher1);
    const row = (pupil: string, status: string) => ({ client_uuid: randomUUID(), pupil_id: pupil, status, client_ts: ts() });
    const save = (rows: any[]) => t.post('/api/attendance').send({ stream_id: w.streams.c1f1, date: TODAY, rows });
    await save([row(w.pupils.a, 'absent'), row(w.pupils.b, 'late'), row(w.pupils.c, 'excused')]);
    expect(await msgs()).toHaveLength(0);
    await (await as(PHONES.owner)).patch('/api/messages/settings').send({ send_absence_alerts: true });
    await save([row(w.pupils.a, 'absent'), row(w.pupils.b, 'late'), row(w.pupils.c, 'excused')]);
    const m = await msgs();
    expect(m).toHaveLength(1);
    expect(m[0]).toMatchObject({ template: 'absence_alert', pupil_id: w.pupils.a });
    expect(m[0].body).toContain('was absent');
    await save([row(w.pupils.a, 'absent')]);
    expect(await msgs()).toHaveLength(1);
    await save([row(w.pupils.a, 'present')]);
    await save([row(w.pupils.a, 'absent')]); // changed back the same day: still one alert
    expect(await msgs()).toHaveLength(1);
    await save([row(w.pupils.b, 'absent')]);
    expect(await msgs()).toHaveLength(2);
  });
});

describe('results ready and the report-card hold', () => {
  it('sends average and position, and skips held pupils', async () => {
    const w = await world2();
    const g = (await pool.query(`INSERT INTO guardians(school_id, name, phone) VALUES ($1,'Parent C','0991234567') RETURNING id`, [w.sid])).rows[0].id;
    await pool.query('INSERT INTO pupil_guardians VALUES ($1,$2,true)', [w.pupils.c, g]);
    const a = await assessment(w, w.sEng, 'Test 1', 100, 100);
    await mark(a, w.pupils.a, 80); await mark(a, w.pupils.b, 60); await mark(a, w.pupils.c, 40);
    const head = await as(PHONES.head1);
    const base = { kind: 'results_ready', stream_id: w.streams.c1f1, term_id: w.t2 };
    const p1 = await head.post('/api/messages/preview').send(base);
    expect(p1.body).toMatchObject({ pupils: 3, messages: 3, held: 0 });
    expect(p1.body.sample[0].body).toMatch(/Average 80%, position 1 of 3/);
    await pool.query('UPDATE schools SET hold_reports_until_fees_cleared=true');
    await w.item(w.t2, w.f1, 'Tuition', 50000);
    await (await as(PHONES.owner)).post('/api/bills/generate').send({});
    const b = await as(PHONES.bursar1);
    await b.post(`/api/pupils/${w.pupils.a}/payments`).send({ amount: 50000, method: 'cash' });
    await b.post(`/api/pupils/${w.pupils.b}/payments`).send({ amount: 50000, method: 'cash' });
    expect((await head.post('/api/messages/preview').send(base)).body).toMatchObject({ pupils: 2, held: 1 }); // Cara still owes
    expect((await head.post('/api/messages/send').send(base)).body.queued).toBe(2);
    expect((await msgs("template='results_ready'")).some((m) => m.pupil_id === w.pupils.c)).toBe(false);
    expect((await b.post('/api/messages/preview').send(base)).status).toBe(403);
    expect((await head.post('/api/messages/preview').send({ kind: 'results_ready' })).status).toBe(400);
  });
});

describe('wa.me list', () => {
  it('builds click-to-chat links with URL-encoded text and leaves opted-out guardians out', async () => {
    const w = await world();
    const o = await owing(w);
    await pool.query(`UPDATE guardians SET messages_opt_out=true WHERE id=(SELECT guardian_id FROM pupil_guardians WHERE pupil_id=$1)`, [w.pupils.z]);
    const r = await o.post('/api/messages/wa-links').send({ kind: 'general_notice', notice: 'Meeting & fees: 10am?' });
    expect(r.body.links).toHaveLength(2);
    expect(r.body.opted_out).toBe(1);
    const l = r.body.links[0];
    expect(l.url.startsWith('https://wa.me/265991234567?text=')).toBe(true);
    expect(decodeURIComponent(l.url.split('text=')[1])).toBe(l.text);
    expect(l.url).toContain('%26');
    expect(await msgs()).toHaveLength(0); // nothing queued
    expect((await pool.query(`SELECT 1 FROM audit_log WHERE action='messages.wa_links'`)).rowCount).toBe(1);
  });
});

describe('instalment plan', () => {
  it('shows instalment k of n (with the due date) in reminders and the defaulters list, only when a plan exists', async () => {
    const w = await world();
    const o = await owing(w, 90000);
    expect((await o.get('/api/reports/defaulters')).body.defaulters[0].instalment).toBeNull();
    expect((await o.post('/api/messages/preview').send({ kind: 'fee_reminder' })).body.sample[0].body).not.toMatch(/nstalment/);
    expect((await o.put('/api/instalments').send({ items: [{ percent: 50, due_date: '2026-12-15' }, { percent: 30 }, {}] })).status).toBe(200);
    const b1 = await as(PHONES.bursar1);
    expect((await b1.put('/api/instalments').send({ items: [] })).status).toBe(403);
    const d1 = (await o.get('/api/reports/defaulters')).body.defaulters;
    expect(d1.find((x: any) => x.id === w.pupils.a).instalment).toMatchObject({ k: 1, n: 3, short_by: 45000 });
    expect((await o.post('/api/messages/preview').send({ kind: 'fee_reminder' })).body.sample[0].body).toContain('Instalment 1 of 3 due 15 Dec.');
    await b1.post(`/api/pupils/${w.pupils.a}/payments`).send({ amount: 45000, method: 'cash' });
    await b1.post(`/api/pupils/${w.pupils.b}/payments`).send({ amount: 80000, method: 'cash' });
    const d2 = (await o.get('/api/reports/defaulters')).body.defaulters;
    expect(d2.find((x: any) => x.id === w.pupils.a).instalment).toMatchObject({ k: 2, n: 3, short_by: 27000 });
    expect(d2.find((x: any) => x.id === w.pupils.b).instalment).toMatchObject({ k: 3, short_by: 10000 });
    expect((await o.put('/api/instalments').send({ items: [{ percent: 80 }, { percent: 40 }] })).status).toBe(400);
    expect((await o.put('/api/instalments').send({ items: [{ percent: 10, amount: 5 }] })).status).toBe(400);
    await o.put('/api/instalments').send({ items: [] });
    expect((await o.get('/api/reports/defaulters')).body.defaulters[0].instalment).toBeNull();
  });
  it('the defaulters list takes a minimum balance', async () => {
    const w = await world();
    const o = await owing(w, 90000);
    await (await as(PHONES.bursar1)).post(`/api/pupils/${w.pupils.a}/payments`).send({ amount: 80000, method: 'cash' });
    expect((await o.get('/api/reports/defaulters?min_balance=50000')).body.defaulters).toHaveLength(2);
  });
});

describe('guardian flags', () => {
  it('has_whatsapp and messages_opt_out are saved, shown, and an edit that omits them keeps them', async () => {
    const w = await world();
    const head = await as(PHONES.head1);
    const g = { name: 'Mrs Test', phone: '0999111222', has_whatsapp: true, messages_opt_out: true };
    expect((await head.patch(`/api/pupils/${w.pupils.a}`).send({ guardians: [g] })).body.guardians[0]).toMatchObject({ has_whatsapp: true, messages_opt_out: true });
    expect((await head.patch(`/api/pupils/${w.pupils.a}`).send({ guardians: [{ name: 'Mrs Test', phone: '0999111222' }] })).body.guardians[0]).toMatchObject({ has_whatsapp: true, messages_opt_out: true });
    expect((await head.patch(`/api/pupils/${w.pupils.a}`).send({ guardians: [{ ...g, messages_opt_out: false }] })).body.guardians[0].messages_opt_out).toBe(false);
  });
  it('message history survives editing the guardians', async () => {
    const w = await world();
    const o = await owing(w);
    await o.post('/api/messages/send').send({ kind: 'fee_reminder' });
    await (await as(PHONES.head1)).patch(`/api/pupils/${w.pupils.a}`).send({ guardians: [{ name: 'New Parent', phone: '0888000111' }] });
    expect(await msgs()).toHaveLength(3);
  });
});
