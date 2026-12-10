import { Context } from '../context';
import { AppError } from '../errors';
import { CURRENCIES, Currency, walletAccount } from '../ledger';

export interface TransferInput { fromUserId: string; toUserId: string; amountMinor: number; currency: Currency }

/** Validates the raw body into a TransferInput (400 VALIDATION_ERROR). */
export function parseTransferInput(body: any): TransferInput {
  const b = body ?? {};
  for (const k of ['fromUserId', 'toUserId'])
    if (typeof b[k] !== 'string' || !b[k].trim())
      throw new AppError(400, 'VALIDATION_ERROR', `${k} must be a non-empty string`);
  if (!Number.isSafeInteger(b.amountMinor) || b.amountMinor <= 0)
    throw new AppError(400, 'VALIDATION_ERROR', 'amountMinor must be a positive integer (minor units)');
  if (!CURRENCIES.includes(b.currency))
    throw new AppError(400, 'VALIDATION_ERROR', 'currency must be NGN or USD');
  return { fromUserId: b.fromUserId, toUserId: b.toUserId, amountMinor: b.amountMinor, currency: b.currency };
}

export async function transfer(ctx: Context, input: TransferInput) {
  const { fromUserId, toUserId, amountMinor, currency } = input;
  const from = ctx.wallets.get(fromUserId);
  const to = ctx.wallets.get(toUserId);
  if (!from || !to) throw new AppError(404, 'WALLET_NOT_FOUND', 'sender or recipient wallet not found');
  if (fromUserId === toUserId) throw new AppError(422, 'SAME_WALLET', 'cannot transfer to the same wallet');
  if (from.currency !== currency || to.currency !== currency)
    throw new AppError(422, 'CURRENCY_MISMATCH', 'transfers must be in the currency of both wallets');

  const fromAcc = walletAccount(fromUserId);
  // Overdraw prevention: the balance check and the ledger write are one critical section
  // per sending wallet, so two concurrent debits are serialized and the second sees the first.
  const transferId = await ctx.withLocks([fromAcc], async () => {
    const balance = await ctx.ledger.balance(fromAcc);
    if (balance < amountMinor) throw new AppError(422, 'INSUFFICIENT_FUNDS', 'insufficient funds');
    return ctx.ledger.post([{ debit: fromAcc, credit: walletAccount(toUserId), amountMinor }], currency, 'transfer');
  });
  return { transferId, status: 'completed', fromUserId, toUserId, amountMinor, currency };
}
