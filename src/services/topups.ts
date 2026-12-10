import { randomBytes, randomUUID } from 'node:crypto';
import { AppError } from '../errors';
import { Context } from '../context';
import { CURRENCIES, Currency } from '../ledger';

export interface Topup {
  id: string;
  userId: string;
  currency: Currency;
  amountMinor: number;
  providerRef: string;
  status: 'pending' | 'succeeded';
  succeededAt: string | null;
  creditedMinor: number;
  refundedMinor: number; // total taken back from the provider's perspective (wallet clawback + shortfall)
  refundShortfallMinor: number; // part of refunds the user had already spent (owed by user, booked to receivable)
  pendingRefundMinor: number; // refunds that arrived before "succeeded"
  needsReview: string | null;
}

export interface TopupService {
  createTopup(input: unknown): Topup;
  getTopup(id: string): Topup | undefined;
  findByProviderRef(ref: string): Topup | undefined;
  listTopups(): Topup[];
}

export function createTopupService(ctx: Context): TopupService {
  const byId = new Map<string, Topup>();
  const byRef = new Map<string, Topup>();
  return {
    createTopup(input: unknown): Topup {
      const b = (input ?? {}) as Record<string, unknown>;
      const { userId, amountMinor, currency } = b;
      if (typeof userId !== 'string' || !userId)
        throw new AppError(400, 'VALIDATION_ERROR', 'userId is required');
      if (typeof amountMinor !== 'number' || !Number.isSafeInteger(amountMinor) || amountMinor <= 0)
        throw new AppError(400, 'VALIDATION_ERROR', 'amountMinor must be a positive integer');
      if (!CURRENCIES.includes(currency as Currency))
        throw new AppError(400, 'VALIDATION_ERROR', 'currency must be NGN or USD');
      const wallet = ctx.wallets.get(userId);
      if (!wallet) throw new AppError(404, 'WALLET_NOT_FOUND', 'wallet not found');
      if (wallet.currency !== currency)
        throw new AppError(422, 'CURRENCY_MISMATCH', 'currency differs from wallet currency');
      const t: Topup = {
        id: randomUUID(), userId, currency: currency as Currency, amountMinor,
        providerRef: `prv_${randomBytes(8).toString('hex')}`,
        status: 'pending', succeededAt: null, creditedMinor: 0, refundedMinor: 0,
        refundShortfallMinor: 0, pendingRefundMinor: 0, needsReview: null,
      };
      byId.set(t.id, t);
      byRef.set(t.providerRef, t);
      return t;
    },
    getTopup: (id) => byId.get(id),
    findByProviderRef: (ref) => byRef.get(ref),
    listTopups: () => [...byId.values()],
  };
}
