import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { AppOptions } from '../src/context';
import { clearingAccount, walletAccount } from '../src/ledger';

async function setup(opts: AppOptions = {}, funds = 100) {
  const { app, ctx } = createApp(opts);
  await request(app).post('/wallets').send({ userId: 'alice', currency: 'NGN' }).expect(201);
  await request(app).post('/wallets').send({ userId: 'bob', currency: 'NGN' }).expect(201);
  await request(app).post('/wallets').send({ userId: 'usd', currency: 'USD' }).expect(201);
  await ctx.ledger.post([{ debit: clearingAccount('NGN'), credit: walletAccount('alice'), amountMinor: funds }], 'NGN', 'seed');
  return { app, ctx };
}
const body = (amountMinor: number, extra: object = {}) => ({ fromUserId: 'alice', toUserId: 'bob', amountMinor, currency: 'NGN', ...extra });
const send = (app: any, key: string, b: object) => request(app).post('/transfers').set('Idempotency-Key', key).send(b);
const bal = async (app: any, u: string) => (await request(app).get(`/wallets/${u}`)).body.balanceMinor;

describe('transfers', () => {
  it('idempotent retry returns the exact first response and moves money once', async () => {
    const { app, ctx } = await setup();
    const a = await send(app, 'k1', body(30));
    const b = await send(app, 'k1', body(30));
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect(b.body).toEqual(a.body);
    expect(b.headers['idempotent-replayed']).toBe('true');
    expect(await bal(app, 'alice')).toBe(70);
    expect(await bal(app, 'bob')).toBe(30);
    expect(ctx.ledger.entriesFor(walletAccount('bob'))).toHaveLength(1);
    expect(ctx.ledger.trialBalance('NGN')).toBe(0);
  });

  it('concurrent same-key call while first is in progress gets the same response', async () => {
    const { app, ctx } = await setup({ ledgerLatencyMs: 10 });
    const [a, b] = await Promise.all([send(app, 'k2', body(30)), send(app, 'k2', body(30))]);
    expect(a.status).toBe(201);
    expect(b.body).toEqual(a.body);
    expect(ctx.ledger.entriesFor(walletAccount('bob'))).toHaveLength(1);
  });

  it('same key with a different body returns 409', async () => {
    const { app } = await setup();
    await send(app, 'k3', body(10)).expect(201);
    const r = await send(app, 'k3', body(11));
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('concurrent transfers cannot overdraw a wallet (lock)', async () => {
    const { app, ctx } = await setup({ ledgerLatencyMs: 5 });
    const rs = await Promise.all([send(app, 'a', body(80)), send(app, 'b', body(80))]);
    expect(rs.map((r) => r.status).sort()).toEqual([201, 422]);
    expect(rs.find((r) => r.status === 422)!.body.error.code).toBe('INSUFFICIENT_FUNDS');
    expect(await bal(app, 'alice')).toBe(20);
    expect(ctx.ledger.trialBalance('NGN')).toBe(0);
  });

  it('without the lock the same race DOES overdraw (test is sensitive)', async () => {
    const { app } = await setup({ ledgerLatencyMs: 5, useLocks: false });
    const rs = await Promise.all([send(app, 'a', body(80)), send(app, 'b', body(80))]);
    expect(rs.every((r) => r.status === 201)).toBe(true);
    expect(await bal(app, 'alice')).toBe(-60);
  });

  it('rejects currency mismatch and unknown wallets', async () => {
    const { app } = await setup();
    const r = await send(app, 'c1', body(10, { currency: 'USD' }));
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('CURRENCY_MISMATCH');
    const r2 = await send(app, 'c2', body(10, { toUserId: 'usd' }));
    expect(r2.body.error.code).toBe('CURRENCY_MISMATCH');
    expect((await send(app, 'c3', body(10, { toUserId: 'nobody' }))).status).toBe(404);
  });

  it.each([0, -5, 10.5, '10'])('rejects amount %s', async (amt) => {
    const { app } = await setup();
    const r = await send(app, 'bad' + String(amt), body(amt as number));
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('requires Idempotency-Key', async () => {
    const { app } = await setup();
    const r = await request(app).post('/transfers').send(body(10));
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });
});
