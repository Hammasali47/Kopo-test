import { describe, it, expect } from 'vitest';
import { reconcile } from '../src/services/reconcile';

const ours = (providerRef: string, amountMinor: number, succeededAt = '2026-12-10T09:00:00Z', currency: any = 'NGN', status = 'succeeded') =>
  ({ providerRef, amountMinor, currency, status, succeededAt });
const theirs = (providerRef: string, amountMinor: number, paidAt = '2026-12-10T09:00:01Z', currency: any = 'NGN', status = 'succeeded') =>
  ({ providerRef, amountMinor, currency, status, paidAt });

describe('reconcile', () => {
  it('counts matching payments', () => {
    const r = reconcile('2026-12-10', [ours('a', 100)], [theirs('a', 100)]);
    expect(r).toMatchObject({ matched: 1, missingFromUs: [], missingFromProvider: [], amountMismatches: [] });
  });

  it('lists payments the provider has that we do not', () => {
    const r = reconcile('2026-12-10', [], [theirs('p1', 100)]);
    expect(r.missingFromUs.map((p) => p.providerRef)).toEqual(['p1']);
  });

  it('lists payments we have that the provider does not', () => {
    const r = reconcile('2026-12-10', [ours('o1', 100)], []);
    expect(r.missingFromProvider.map((p) => p.providerRef)).toEqual(['o1']);
  });

  it('lists amount (and currency) mismatches', () => {
    const r = reconcile('2026-12-10', [ours('m1', 100), ours('m2', 100)], [theirs('m1', 90), theirs('m2', 100, undefined, 'USD')]);
    expect(r.matched).toBe(0);
    expect(r.amountMismatches).toEqual([
      { providerRef: 'm1', ours: { amountMinor: 100, currency: 'NGN' }, provider: { amountMinor: 90, currency: 'NGN' } },
      { providerRef: 'm2', ours: { amountMinor: 100, currency: 'NGN' }, provider: { amountMinor: 100, currency: 'USD' } },
    ]);
  });

  it('only considers succeeded payments on the requested UTC day', () => {
    const r = reconcile(
      '2026-12-10',
      [ours('old', 1, '2026-12-09T23:59:59Z'), ours('pending', 1, undefined, 'NGN', 'pending'), ours('ok', 5)],
      [theirs('late', 1, '2026-12-11T00:00:00Z'), theirs('failed', 1, undefined, 'NGN', 'failed'), theirs('ok', 5)],
    );
    expect(r).toMatchObject({ matched: 1, missingFromUs: [], missingFromProvider: [], amountMismatches: [] });
  });

  it('rejects malformed input', () => {
    expect(() => reconcile('12/10/2026', [], [])).toThrow(/YYYY-MM-DD/);
    expect(() => reconcile('2026-12-10', [], [{ providerRef: 'x', amountMinor: 1.5, currency: 'NGN', status: 'succeeded', paidAt: '2026-12-10T00:00:00Z' }])).toThrow(/integer/);
  });
});
