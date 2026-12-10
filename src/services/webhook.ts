import { createHmac, timingSafeEqual } from 'node:crypto';
import { AppError } from '../errors';
import { Context } from '../context';
import { clearingAccount, receivableAccount, walletAccount } from '../ledger';
import { Topup, TopupService } from './topups';

export const SIGNATURE_HEADER = 'x-provider-signature';

export interface ProviderEvent {
  eventId: string;
  type: 'payment.succeeded' | 'payment.refunded';
  providerRef: string;
  amountMinor: number; // for refunds: the refunded amount (a delta, not cumulative)
  occurredAt: string;
}

export function sign(rawBody: Buffer | string, secret: string): string {
  return createHmac('sha256', secret).update(rawBody).digest('hex');
}

export function verifySignature(rawBody: Buffer, header: string | undefined, secret: string): boolean {
  if (!header) return false;
  const expected = Buffer.from(sign(rawBody, secret), 'hex');
  const given = Buffer.from(header, 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Runs jobs one at a time so events for a topup are never processed concurrently. */
class SerialQueue {
  private tail: Promise<void> = Promise.resolve();
  push(job: () => Promise<void>) {
    this.tail = this.tail.then(job).catch((err) => console.error('webhook processing failed', err));
  }
  idle() { return this.tail; }
}

function parseEvent(raw: Buffer): ProviderEvent {
  let e: any;
  try { e = JSON.parse(raw.toString('utf8')); } catch { throw new AppError(400, 'INVALID_JSON', 'body is not valid JSON'); }
  const ok = e && typeof e.eventId === 'string' && e.eventId &&
    (e.type === 'payment.succeeded' || e.type === 'payment.refunded') &&
    typeof e.providerRef === 'string' && e.providerRef &&
    Number.isSafeInteger(e.amountMinor) && e.amountMinor > 0;
  if (!ok) throw new AppError(400, 'VALIDATION_ERROR', 'invalid event payload');
  return e as ProviderEvent;
}

export interface WebhookService {
  /** Verifies, dedupes, enqueues. Returns quickly; processing is async. */
  ingest(raw: Buffer, signature: string | undefined): { received: true; duplicate?: true };
  idle(): Promise<void>;
  unmatched: ProviderEvent[];
}

export function createWebhookService(ctx: Context, topups: TopupService): WebhookService {
  const queue = new SerialQueue();
  const seen = new Set<string>();
  const unmatched: ProviderEvent[] = [];

  async function credit(t: Topup) {
    const w = walletAccount(t.userId);
    await ctx.withLocks([w], async () => {
      await ctx.ledger.post([{ debit: clearingAccount(t.currency), credit: w, amountMinor: t.amountMinor }],
        t.currency, `topup ${t.providerRef}`);
    });
    t.creditedMinor = t.amountMinor;
  }

  /**
   * Refund policy when the user has already spent the money: the wallet must never go negative,
   * so we claw back only what the wallet currently holds and book the remainder as a receivable
   * (user owes us). The provider is still repaid in full (clearing is credited the whole amount),
   * we absorb the shortfall as a tracked debt instead of blocking the provider's refund or
   * reversing the user's other (already settled) transfers.
   */
  async function applyRefund(t: Topup, amount: number) {
    const remaining = t.creditedMinor - t.refundedMinor;
    const amt = Math.min(amount, remaining);
    if (amount > remaining) t.needsReview = `refund ${amount} exceeds refundable ${remaining}`;
    if (amt <= 0) return;
    const w = walletAccount(t.userId);
    await ctx.withLocks([w], async () => {
      const bal = await ctx.ledger.balance(w);
      const recovered = Math.max(0, Math.min(bal, amt));
      const shortfall = amt - recovered;
      const lines = [];
      if (recovered > 0) lines.push({ debit: w, credit: clearingAccount(t.currency), amountMinor: recovered });
      if (shortfall > 0) lines.push({ debit: receivableAccount(t.currency), credit: clearingAccount(t.currency), amountMinor: shortfall });
      await ctx.ledger.post(lines, t.currency, `refund ${t.providerRef}`);
      t.refundShortfallMinor += shortfall;
    });
    t.refundedMinor += amt;
  }

  async function process(e: ProviderEvent) {
    const t = topups.findByProviderRef(e.providerRef);
    if (!t) { unmatched.push(e); return; }
    if (e.type === 'payment.succeeded') {
      if (t.status === 'succeeded' || t.needsReview) return;
      if (e.amountMinor !== t.amountMinor) {
        t.needsReview = `succeeded amount ${e.amountMinor} != expected ${t.amountMinor}`;
        return;
      }
      t.status = 'succeeded';
      t.succeededAt = e.occurredAt;
      await credit(t);
      if (t.pendingRefundMinor > 0) {
        const p = t.pendingRefundMinor;
        t.pendingRefundMinor = 0;
        await applyRefund(t, p);
      }
    } else if (t.status === 'succeeded') {
      await applyRefund(t, e.amountMinor);
    } else {
      t.pendingRefundMinor += e.amountMinor; // refund arrived before success: hold until credited
    }
  }

  return {
    ingest(raw, signature) {
      if (!verifySignature(raw, signature, ctx.webhookSecret))
        throw new AppError(401, 'INVALID_SIGNATURE', 'signature verification failed');
      const event = parseEvent(raw);
      if (seen.has(event.eventId)) return { received: true, duplicate: true };
      seen.add(event.eventId); // synchronous => concurrent duplicates cannot both pass
      queue.push(() => process(event));
      return { received: true };
    },
    idle: () => queue.idle(),
    unmatched,
  };
}
