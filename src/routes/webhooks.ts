import { Router } from 'express';
import { AppError } from '../errors';
import { SIGNATURE_HEADER, WebhookService } from '../services/webhook';
import { asyncHandler } from './util';

export function webhooksRouter(webhook: WebhookService) {
  const r = Router();
  r.post('/webhooks/provider', asyncHandler(async (req, res) => {
    if (!Buffer.isBuffer(req.body)) throw new AppError(400, 'INVALID_BODY', 'raw body required');
    res.status(200).json(webhook.ingest(req.body, req.header(SIGNATURE_HEADER)));
  }));
  return r;
}
