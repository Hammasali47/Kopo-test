import { NextFunction, Request, RequestHandler, Response } from 'express';
import { AppError } from '../errors';

export const asyncHandler =
  (fn: (req: Request, res: Response) => Promise<void> | void): RequestHandler =>
  (req, res, next) => {
    Promise.resolve(fn(req, res)).catch(next);
  };

export function errorHandler(err: any, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof AppError)
    return void res.status(err.status).json({ error: { code: err.code, message: err.message } });
  if (err?.type === 'entity.parse.failed' || err instanceof SyntaxError)
    return void res.status(400).json({ error: { code: 'INVALID_JSON', message: 'malformed JSON body' } });
  console.error(err);
  res.status(500).json({ error: { code: 'INTERNAL', message: 'internal error' } });
}
