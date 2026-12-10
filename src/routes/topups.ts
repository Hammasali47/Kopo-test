import { Router } from 'express';
import { AppError } from '../errors';
import { TopupService } from '../services/topups';
import { asyncHandler } from './util';

export function topupsRouter(topups: TopupService) {
  const r = Router();
  r.post('/topups', asyncHandler(async (req, res) => {
    const t = topups.createTopup(req.body);
    res.status(201).json({ topupId: t.id, providerRef: t.providerRef, status: t.status });
  }));
  r.get('/topups/:id', asyncHandler(async (req, res) => {
    const t = topups.getTopup(String(req.params.id));
    if (!t) throw new AppError(404, 'TOPUP_NOT_FOUND', 'topup not found');
    res.json(t);
  }));
  return r;
}
