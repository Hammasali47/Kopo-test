import express, { Express } from 'express';
import swaggerUi from 'swagger-ui-express';
import { openapi } from './openapi';
import { AppOptions, Context, createContext } from './context';
import { createTopupService } from './services/topups';
import { createWebhookService } from './services/webhook';
import { walletsRouter } from './routes/wallets';
import { transfersRouter } from './routes/transfers';
import { topupsRouter } from './routes/topups';
import { webhooksRouter } from './routes/webhooks';
import { reconciliationRouter } from './routes/reconciliation';
import { errorHandler } from './routes/util';

export type AppContext = Context & { idle(): Promise<void> };

export function createApp(opts: AppOptions = {}): { app: Express; ctx: AppContext } {
  const base = createContext(opts);
  const topups = createTopupService(base);
  const webhook = createWebhookService(base, topups);
  const ctx: AppContext = Object.assign(base, { idle: () => webhook.idle() });

  const app = express();
  // Raw body ONLY for the webhook: the HMAC is computed over the exact bytes received.
  app.use('/webhooks/provider', express.raw({ type: '*/*' }));
  app.use(express.json());
  app.get('/', (_req, res) => res.redirect('/docs'));
  app.get('/openapi.json', (_req, res) => res.json(openapi));
  app.use('/docs', swaggerUi.serve, swaggerUi.setup(openapi));
  app.use(walletsRouter(ctx));
  app.use(transfersRouter(ctx));
  app.use(topupsRouter(topups));
  app.use(webhooksRouter(webhook));
  app.use(reconciliationRouter(ctx, topups));
  app.use(errorHandler);
  return { app, ctx };
}
