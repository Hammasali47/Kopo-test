import { Router } from 'express';
import { Context } from '../context';
import { createWallet, getWallet } from '../services/wallets';
import { asyncHandler } from './util';

export function walletsRouter(ctx: Context) {
  const r = Router();
  r.post('/wallets', asyncHandler(async (req, res) => {
    createWallet(ctx, req.body);
    res.status(201).json(await getWallet(ctx, req.body.userId));
  }));
  r.get('/wallets/:userId', asyncHandler(async (req, res) => {
    res.json(await getWallet(ctx, String(req.params.userId)));
  }));
  return r;
}
