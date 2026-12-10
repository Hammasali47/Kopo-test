import { Context, Wallet } from '../context';
import { AppError } from '../errors';
import { CURRENCIES, Currency, walletAccount } from '../ledger';

export function createWallet(ctx: Context, input: { userId?: unknown; currency?: unknown }): Wallet {
  const { userId, currency } = input ?? {};
  if (typeof userId !== 'string' || !userId.trim())
    throw new AppError(400, 'VALIDATION_ERROR', 'userId must be a non-empty string');
  if (typeof currency !== 'string' || !CURRENCIES.includes(currency as Currency))
    throw new AppError(400, 'VALIDATION_ERROR', 'currency must be NGN or USD');
  if (ctx.wallets.has(userId)) throw new AppError(409, 'WALLET_EXISTS', 'wallet already exists');
  const wallet: Wallet = { userId, currency: currency as Currency };
  ctx.wallets.set(userId, wallet);
  return wallet;
}

export async function getWallet(ctx: Context, userId: string) {
  const w = ctx.wallets.get(userId);
  if (!w) throw new AppError(404, 'WALLET_NOT_FOUND', `no wallet for user ${userId}`);
  return { userId: w.userId, currency: w.currency, balanceMinor: await ctx.ledger.balance(walletAccount(userId)) };
}
