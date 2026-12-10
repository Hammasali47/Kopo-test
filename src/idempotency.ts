import { createHash } from 'node:crypto';
import { AppError } from './errors';
import { TransferInput } from './services/transfers';

export interface StoredResponse { status: number; body: any }

export const hashTransfer = (i: TransferInput) =>
  createHash('sha256').update(JSON.stringify([i.fromUserId, i.toUserId, i.amountMinor, i.currency])).digest('hex');

export class IdempotencyStore {
  private records = new Map<string, { hash: string; promise: Promise<StoredResponse> }>();

  /** Returns the response plus whether it was a replay of an earlier/in-flight call. */
  async execute(scopeKey: string, hash: string, fn: () => Promise<StoredResponse>): Promise<StoredResponse & { replayed: boolean }> {
    const existing = this.records.get(scopeKey);
    if (existing) {
      if (existing.hash !== hash)
        throw new AppError(409, 'IDEMPOTENCY_KEY_REUSED', 'Idempotency-Key was already used with a different request body');
      return { ...(await existing.promise), replayed: true };
    }
    // Stored synchronously (before any await): a concurrent retry finds this and awaits the same promise.
    const promise = fn().catch((err) => {
      if (err instanceof AppError) return { status: err.status, body: { error: { code: err.code, message: err.message } } };
      this.records.delete(scopeKey); // unexpected failure: let the client retry for real
      throw err;
    });
    this.records.set(scopeKey, { hash, promise });
    return { ...(await promise), replayed: false };
  }
}
