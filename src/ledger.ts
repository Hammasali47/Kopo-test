import { randomUUID } from 'node:crypto';
import { AppError } from './errors';

export type Currency = 'NGN' | 'USD';
export const CURRENCIES: Currency[] = ['NGN', 'USD'];

export interface LedgerEntry {
  id: string;
  txId: string;
  debit: string; // account debited
  credit: string; // account credited
  amountMinor: number; // positive integer, kobo/cents
  currency: Currency;
  reason: string;
  createdAt: string;
}
export interface Line { debit: string; credit: string; amountMinor: number }

export const walletAccount = (userId: string) => `wallet:${userId}`;
export const clearingAccount = (c: Currency) => `system:provider_clearing:${c}`;
export const receivableAccount = (c: Currency) => `system:refund_receivable:${c}`;

/**
 * Append-only double-entry ledger. Every entry debits one account and credits another for the
 * same amount, so the books always balance. There is NO stored balance: balance(account) =
 * sum(credits) - sum(debits), derived on read.
 * Methods are async and may sleep (latencyMs) to simulate DB round trips, which is what makes
 * check-then-write races real in tests.
 */
export class Ledger {
  private entries: LedgerEntry[] = [];
  private byAccount = new Map<string, LedgerEntry[]>();

  constructor(private now: () => Date = () => new Date(), private latencyMs = 0) {}

  private async io() {
    if (this.latencyMs > 0) await new Promise((r) => setTimeout(r, this.latencyMs));
    else await new Promise((r) => setImmediate(r));
  }

  async balance(account: string): Promise<number> {
    await this.io();
    return this.balanceSync(account);
  }

  private balanceSync(account: string): number {
    let sum = 0;
    for (const e of this.byAccount.get(account) ?? []) {
      if (e.credit === account) sum += e.amountMinor;
      if (e.debit === account) sum -= e.amountMinor;
    }
    return sum;
  }

  /** Atomically appends all lines as one transaction (all-or-nothing). Returns txId. */
  async post(lines: Line[], currency: Currency, reason: string): Promise<string> {
    await this.io();
    for (const l of lines) {
      if (!Number.isSafeInteger(l.amountMinor) || l.amountMinor <= 0 || l.debit === l.credit)
        throw new AppError(500, 'LEDGER_INVALID_ENTRY', 'invalid ledger entry');
    }
    const txId = randomUUID();
    const createdAt = this.now().toISOString();
    for (const l of lines) {
      const e: LedgerEntry = { id: randomUUID(), txId, ...l, currency, reason, createdAt };
      this.entries.push(e);
      for (const a of [l.debit, l.credit]) {
        if (!this.byAccount.has(a)) this.byAccount.set(a, []);
        this.byAccount.get(a)!.push(e);
      }
    }
    return txId;
  }

  entriesFor(account: string): LedgerEntry[] {
    return [...(this.byAccount.get(account) ?? [])];
  }

  /** Sum of all account balances; must always be exactly 0 per currency (the books balance). */
  trialBalance(currency: Currency): number {
    const accounts = new Set<string>();
    for (const e of this.entries) if (e.currency === currency) { accounts.add(e.debit); accounts.add(e.credit); }
    let total = 0;
    for (const a of accounts) total += this.balanceSync(a);
    return total;
  }
}
