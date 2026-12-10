import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { createApp, AppContext } from '../src/app';
import { sign } from '../src/services/webhook';

const SECRET = 'test_webhook_secret';
let app: ReturnType<typeof createApp>['app'];
let ctx: AppContext;
let n = 0;

beforeEach(async () => {
  ({ app, ctx } = createApp({ webhookSecret: SECRET }));
  await request(app).post('/wallets').send({ userId: 'u1', currency: 'NGN' }).expect(201);
  await request(app).post('/wallets').send({ userId: 'u2', currency: 'NGN' }).expect(201);
});

const topup = async (amountMinor = 10_000) =>
  (await request(app).post('/topups').send({ userId: 'u1', amountMinor, currency: 'NGN' }).expect(201)).body;

const send = (event: object, secret = SECRET) => {
  const raw = JSON.stringify(event);
  return request(app).post('/webhooks/provider')
    .set('Content-Type', 'application/json').set('X-Provider-Signature', sign(raw, secret)).send(raw);
};
const evt = (type: string, providerRef: string, amountMinor: number, eventId = `evt_${++n}`) =>
  ({ eventId, type, providerRef, amountMinor, occurredAt: '2026-12-10T10:00:00.000Z' });
const balance = async (u = 'u1') => (await request(app).get(`/wallets/${u}`)).body.balanceMinor as number;

describe('provider webhook', () => {
  it('rejects a bad signature with 401 and credits nothing', async () => {
    const t = await topup();
    const res = await send(evt('payment.succeeded', t.providerRef, 10_000), 'wrong_secret');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('INVALID_SIGNATURE');
    await ctx.idle();
    expect(await balance()).toBe(0);
    expect((await request(app).get(`/topups/${t.topupId}`)).body.status).toBe('pending');
  });

  it('answers 200 before processing completes, then credits exactly once', async () => {
    const slow = createApp({ webhookSecret: SECRET, ledgerLatencyMs: 100 });
    await request(slow.app).post('/wallets').send({ userId: 'u1', currency: 'NGN' }).expect(201);
    const t = (await request(slow.app).post('/topups').send({ userId: 'u1', amountMinor: 10_000, currency: 'NGN' })).body;
    const raw = JSON.stringify(evt('payment.succeeded', t.providerRef, 10_000));
    const res = await request(slow.app).post('/webhooks/provider')
      .set('Content-Type', 'application/json').set('X-Provider-Signature', sign(raw, SECRET)).send(raw);
    expect(res.status).toBe(200);
    expect(slow.ctx.ledger.entriesFor('wallet:u1')).toHaveLength(0); // ledger write still in flight
    await slow.ctx.idle();
    expect(slow.ctx.ledger.entriesFor('wallet:u1')).toHaveLength(1);
    expect(await slow.ctx.ledger.balance('wallet:u1')).toBe(10_000);
  });

  it('ignores duplicate eventId and a re-sent success with a new eventId', async () => {
    const t = await topup();
    const e = evt('payment.succeeded', t.providerRef, 10_000, 'evt_dup');
    await send(e);
    const dup = await send(e);
    expect(dup.body).toEqual({ received: true, duplicate: true });
    await send(evt('payment.succeeded', t.providerRef, 10_000, 'evt_other'));
    await ctx.idle();
    expect(await balance()).toBe(10_000);
    expect(ctx.ledger.entriesFor('wallet:u1')).toHaveLength(1);
  });

  it('handles refunded arriving before succeeded', async () => {
    const t = await topup();
    await send(evt('payment.refunded', t.providerRef, 4_000));
    await ctx.idle();
    expect(await balance()).toBe(0);
    await send(evt('payment.succeeded', t.providerRef, 10_000));
    await ctx.idle();
    expect(await balance()).toBe(6_000);
    const got = (await request(app).get(`/topups/${t.topupId}`)).body;
    expect(got).toMatchObject({ status: 'succeeded', creditedMinor: 10_000, refundedMinor: 4_000, pendingRefundMinor: 0, refundShortfallMinor: 0 });
    expect(ctx.ledger.trialBalance('NGN')).toBe(0);
  });

  it('partial refund after the user spent the money: never negative, shortfall recorded, books balance', async () => {
    const t = await topup(10_000);
    await send(evt('payment.succeeded', t.providerRef, 10_000));
    await ctx.idle();
    await request(app).post('/transfers').set('Idempotency-Key', 'k1')
      .send({ fromUserId: 'u1', toUserId: 'u2', amountMinor: 9_000, currency: 'NGN' }).expect(201);
    expect(await balance()).toBe(1_000);
    await send(evt('payment.refunded', t.providerRef, 4_000));
    await ctx.idle();
    expect(await balance()).toBe(0); // clawed back only the 1,000 that was left
    const got = (await request(app).get(`/topups/${t.topupId}`)).body;
    expect(got.refundedMinor).toBe(4_000);
    expect(got.refundShortfallMinor).toBe(3_000);
    expect(ctx.ledger.balance('system:refund_receivable:NGN')).resolves.toBe(-3_000);
    expect(ctx.ledger.trialBalance('NGN')).toBe(0);
  });
});
