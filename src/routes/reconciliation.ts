import { Router } from 'express';
import { Context } from '../context';
import { reconcile } from '../services/reconcile';
import { asyncHandler } from './util';
import type { Topup } from '../services/topups';

export function reconciliationRouter(_ctx: Context, topups: { listTopups(): Topup[] }) {
  const r = Router();
  // POST /reconciliation  { date: "YYYY-MM-DD", report: [ ...provider report rows ] }
  r.post(
    '/reconciliation',
    asyncHandler(async (req, res) => {
      const { date, report } = req.body ?? {};
      res.status(200).json(reconcile(date, topups.listTopups() as any, report));
    }),
  );
  return r;
}
