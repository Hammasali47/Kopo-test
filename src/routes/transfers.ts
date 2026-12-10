import { Router } from 'express';
import { Context } from '../context';
import { AppError } from '../errors';
import { IdempotencyStore, hashTransfer } from '../idempotency';
import { parseTransferInput, transfer } from '../services/transfers';
import { asyncHandler } from './util';

export function transfersRouter(ctx: Context) {
  const r = Router();
  const store = new IdempotencyStore();
  r.post('/transfers', asyncHandler(async (req, res) => {
    const key = req.header('Idempotency-Key');
    if (!key?.trim()) throw new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header is required');
    const input = parseTransferInput(req.body);
    const out = await store.execute(`POST /transfers:${key}`, hashTransfer(input), async () => ({
      status: 201,
      body: await transfer(ctx, input),
    }));
    if (out.replayed) res.setHeader('Idempotent-Replayed', 'true');
    res.status(out.status).json(out.body);
  }));
  return r;
}
