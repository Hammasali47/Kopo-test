const err = (desc: string) => ({
  description: desc,
  content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
});
const json = (schema: unknown, example?: unknown) => ({
  content: { 'application/json': { schema, ...(example ? { example } : {}) } },
});
const currency = { type: 'string', enum: ['NGN', 'USD'] };
const minor = { type: 'integer', minimum: 1, description: 'Whole minor units (kobo/cents). Never a float.' };

export const openapi = {
  openapi: '3.0.3',
  info: {
    title: 'Kopo Wallet & Payments API',
    version: '1.0.0',
    description:
      'Wallets backed by an append-only double-entry ledger (balances are derived, never stored), idempotent transfers, provider top-ups via signed webhooks, and daily reconciliation.\n\nAll amounts are integers in minor units. All errors use `{ "error": { "code", "message" } }`.',
  },
  servers: [{ url: '/' }],
  tags: [
    { name: 'Wallets' }, { name: 'Transfers' }, { name: 'Top-ups' },
    { name: 'Webhooks' }, { name: 'Reconciliation' },
  ],
  paths: {
    '/wallets': {
      post: {
        tags: ['Wallets'], summary: 'Create a wallet (one currency per user)',
        requestBody: { required: true, ...json({
          type: 'object', required: ['userId', 'currency'],
          properties: { userId: { type: 'string' }, currency },
        }, { userId: 'alice', currency: 'NGN' }) },
        responses: {
          201: { description: 'Created', ...json({ $ref: '#/components/schemas/Wallet' }) },
          400: err('VALIDATION_ERROR'), 409: err('WALLET_EXISTS'),
        },
      },
    },
    '/wallets/{userId}': {
      get: {
        tags: ['Wallets'], summary: 'Get wallet with balance derived from the ledger',
        parameters: [{ name: 'userId', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: 'OK', ...json({ $ref: '#/components/schemas/Wallet' }) },
          404: err('WALLET_NOT_FOUND'),
        },
      },
    },
    '/transfers': {
      post: {
        tags: ['Transfers'], summary: 'Move money between two wallets (idempotent)',
        description:
          'Same `Idempotency-Key` + same body returns exactly the first response (even while the first call is still running; replays carry `Idempotent-Replayed: true`). Same key + different body returns 409. The balance check and ledger write run under a per-wallet lock, so concurrent transfers cannot overdraw.',
        parameters: [{ name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string' } }],
        requestBody: { required: true, ...json({
          type: 'object', required: ['fromUserId', 'toUserId', 'amountMinor', 'currency'],
          properties: { fromUserId: { type: 'string' }, toUserId: { type: 'string' }, amountMinor: minor, currency },
        }, { fromUserId: 'alice', toUserId: 'bob', amountMinor: 5000, currency: 'NGN' }) },
        responses: {
          201: { description: 'Completed', ...json({ $ref: '#/components/schemas/Transfer' }) },
          400: err('VALIDATION_ERROR | IDEMPOTENCY_KEY_REQUIRED'),
          404: err('WALLET_NOT_FOUND'),
          409: err('IDEMPOTENCY_KEY_REUSED (same key, different body)'),
          422: err('INSUFFICIENT_FUNDS | CURRENCY_MISMATCH | SAME_WALLET'),
        },
      },
    },
    '/topups': {
      post: {
        tags: ['Top-ups'], summary: 'Create a pending top-up with a provider reference',
        description: 'The wallet is credited only when the provider\'s `payment.succeeded` webhook arrives.',
        requestBody: { required: true, ...json({
          type: 'object', required: ['userId', 'amountMinor', 'currency'],
          properties: { userId: { type: 'string' }, amountMinor: minor, currency },
        }, { userId: 'alice', amountMinor: 10000, currency: 'NGN' }) },
        responses: {
          201: { description: 'Pending top-up', ...json({
            type: 'object',
            properties: { topupId: { type: 'string' }, providerRef: { type: 'string' }, status: { type: 'string', example: 'pending' } },
          }) },
          400: err('VALIDATION_ERROR'), 404: err('WALLET_NOT_FOUND'),
        },
      },
    },
    '/topups/{id}': {
      get: {
        tags: ['Top-ups'], summary: 'Get a top-up (status, credited/refunded amounts, shortfall)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'OK' }, 404: err('TOPUP_NOT_FOUND') },
      },
    },
    '/webhooks/provider': {
      post: {
        tags: ['Webhooks'], summary: 'Provider result callback',
        description:
          'Signature = hex HMAC-SHA256 of the **raw body** using the shared secret (default `test_webhook_secret`), sent in `X-Provider-Signature`. Duplicate `eventId`s are ignored. Answers 200 immediately; processing is queued. A `payment.refunded` that arrives before `payment.succeeded` is held and applied after the credit. If a refund exceeds what the user still holds, the wallet never goes negative: the available balance is clawed back and the remainder is booked as a receivable (`refundShortfallMinor`).',
        parameters: [{ name: 'X-Provider-Signature', in: 'header', required: true, schema: { type: 'string' } }],
        requestBody: { required: true, ...json({
          type: 'object', required: ['eventId', 'type', 'providerRef', 'amountMinor'],
          properties: {
            eventId: { type: 'string' },
            type: { type: 'string', enum: ['payment.succeeded', 'payment.refunded'] },
            providerRef: { type: 'string' },
            amountMinor: { type: 'integer', description: 'Payment amount, or the refund amount (delta) for refunds' },
            occurredAt: { type: 'string', format: 'date-time' },
          },
        }, { eventId: 'evt_1', type: 'payment.succeeded', providerRef: 'prv_abc', amountMinor: 10000, occurredAt: '2026-12-10T10:00:00Z' }) },
        responses: {
          200: { description: 'Accepted (or duplicate)', ...json({
            type: 'object',
            properties: { received: { type: 'boolean' }, duplicate: { type: 'boolean' } },
          }) },
          400: err('Malformed event'), 401: err('INVALID_SIGNATURE'),
        },
      },
    },
    '/reconciliation': {
      post: {
        tags: ['Reconciliation'], summary: 'Compare our successful top-ups for a UTC day with a provider report',
        description: 'Sample report: `data/provider-report.sample.json`.',
        requestBody: { required: true, ...json({
          type: 'object', required: ['date', 'report'],
          properties: {
            date: { type: 'string', example: '2026-12-10' },
            report: { type: 'array', items: {
              type: 'object',
              properties: {
                providerRef: { type: 'string' }, amountMinor: { type: 'integer' },
                currency, status: { type: 'string', example: 'succeeded' },
                paidAt: { type: 'string', format: 'date-time' },
              },
            } },
          },
        }) },
        responses: {
          200: { description: 'Differences', ...json({
            type: 'object',
            properties: {
              date: { type: 'string' }, matched: { type: 'integer' },
              missingFromUs: { type: 'array', items: { type: 'object' }, description: 'Provider has, we do not' },
              missingFromProvider: { type: 'array', items: { type: 'object' }, description: 'We have, provider does not' },
              amountMismatches: { type: 'array', items: { type: 'object' } },
            },
          }) },
          400: err('VALIDATION_ERROR'),
        },
      },
    },
  },
  components: {
    schemas: {
      Error: {
        type: 'object',
        properties: { error: { type: 'object', properties: { code: { type: 'string' }, message: { type: 'string' } } } },
      },
      Wallet: {
        type: 'object',
        properties: { userId: { type: 'string' }, currency, balanceMinor: { type: 'integer', description: 'Derived from the ledger' } },
      },
      Transfer: {
        type: 'object',
        properties: {
          transferId: { type: 'string' }, status: { type: 'string', example: 'completed' },
          fromUserId: { type: 'string' }, toUserId: { type: 'string' }, amountMinor: { type: 'integer' }, currency,
        },
      },
    },
  },
};
