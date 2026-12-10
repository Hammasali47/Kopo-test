# Kopo wallet service

Small wallet + payments service: Node.js, TypeScript, Express, in-memory store.

## Run

```bash
npm i
npm run dev        # http://localhost:3000 (PORT env to change)
npm test           # vitest
npm run typecheck
```

`WEBHOOK_SECRET` env sets the provider HMAC secret (default `test_webhook_secret`).

## API

```bash
# create wallets
curl -X POST localhost:3000/wallets -H 'content-type: application/json' -d '{"userId":"alice","currency":"NGN"}'
curl -X POST localhost:3000/wallets -H 'content-type: application/json' -d '{"userId":"bob","currency":"NGN"}'
curl localhost:3000/wallets/alice                       # balance derived from the ledger

# top-up (pending) -> provider later calls the webhook
curl -X POST localhost:3000/topups -H 'content-type: application/json' -d '{"userId":"alice","amountMinor":500000,"currency":"NGN"}'

# transfer (Idempotency-Key required)
curl -X POST localhost:3000/transfers -H 'content-type: application/json' -H 'Idempotency-Key: k-1' \
  -d '{"fromUserId":"alice","toUserId":"bob","amountMinor":120000,"currency":"NGN"}'

# webhook: signature = hex HMAC-SHA256(secret, raw body) in X-Provider-Signature
# event: {"eventId","type":"payment.succeeded"|"payment.refunded","providerRef","amountMinor"}  (refund amount is a delta)

# daily reconciliation (see data/provider-report.sample.json)
curl -X POST localhost:3000/reconciliation -H 'content-type: application/json' \
  -d "{\"date\":\"2026-12-10\",\"report\":$(cat data/provider-report.sample.json)}"
```

Errors are `{ "error": { "code", "message" } }`:

| Status | Code | Meaning |
|---|---|---|
| 400 | `VALIDATION_ERROR` | bad/missing field, amount not a positive integer, bad date |
| 400 | `IDEMPOTENCY_KEY_REQUIRED` | missing `Idempotency-Key` header |
| 401 | `INVALID_SIGNATURE` | webhook signature missing/wrong |
| 404 | `WALLET_NOT_FOUND` | unknown user |
| 409 | `IDEMPOTENCY_KEY_REUSED` | same key, different body |
| 422 | `INSUFFICIENT_FUNDS` | would overdraw |
| 422 | `CURRENCY_MISMATCH` | request/wallet currencies differ |
| 422 | `SAME_WALLET` | from and to are the same user |

## Design decisions

- **Money** is whole minor units (kobo/cents), validated as safe positive integers. No floats anywhere.
- **Ledger** is append-only double entry: each entry debits one account and credits another for the same amount, so books always balance (`trialBalance` is 0). Balance = credits − debits, derived on read; there is no balance column to edit. Accounts: `wallet:<user>`, `system:provider_clearing:<CUR>` (the provider's side of top-ups/refunds), `system:refund_receivable:<CUR>` (refund money a user already spent).
- **No overdraw under concurrency**: a per-wallet exclusive lock (`KeyedMutex`) wraps *check balance → post entries*. It models `SELECT … FOR UPDATE` on the debited wallet. It is correct for this single-process in-memory store only. The ledger sleeps on every call, so interleaving is real: the test fires two simultaneous transfers that together exceed the balance and exactly one succeeds. A counter-test with `useLocks:false` shows both succeed (overdraw), proving the test would catch a missing lock.
- **Idempotency**: the record (key → body hash + response promise) is stored *synchronously* before any await, so a retry while the first call is still running awaits the same promise and gets exactly the first response. Same key + different body → 409. Business errors (e.g. 422) are stored and replayed too; unexpected crashes remove the record so a retry can run.
- **Webhook**: HMAC-SHA256 over the raw bytes (`express.raw`), timing-safe compare, 401 on mismatch. Events are deduped by `eventId`, and the top-up is a state machine (credit only on the first `succeeded`), so credit happens exactly once even with redelivery under new ids. The handler validates, enqueues and answers 200 immediately; a serial queue applies events in order per process. A `refunded` event arriving before `succeeded` is buffered in `pendingRefundMinor` and applied right after the credit.
- **Partial refund after the user spent the money**: the wallet never goes negative. We claw back whatever balance is available, and book the remainder to `refund_receivable` (debit receivable, credit clearing), tracked as the top-up's shortfall. Why: a negative wallet would break the no-overdraw invariant and hide a debt inside a user balance, while the provider has already taken the full refund from us, so we must record that we are owed it. Collection (offset against future top-ups, support follow-up) is an out-of-band process.
- **Reconciliation** (`POST /reconciliation`): compares gross *succeeded* payments for one UTC day against a provider report and lists payments missing on either side and amount/currency mismatches. Refunds are out of scope for it.

## What I would change for production

- PostgreSQL: `SELECT … FOR UPDATE` (or SERIALIZABLE with retry) on wallet rows, unique constraints on idempotency key and webhook `eventId`, and a DB-level check/trigger that every transaction balances.
- Durable webhook inbox table plus a worker (ack after the insert), retries with backoff, dead-letter queue.
- Idempotency: key TTL, in-progress timeout/ownership, scope keys per authenticated client.
- Multi-instance safety: DB or distributed locks instead of the in-process mutex.
- Auth/authorization, rate limits, request logging, metrics, alerting on refund shortfalls and reconciliation breaks.
- Reconciliation as a scheduled job reading the provider's real report, persisting results; per-currency system accounts config; money formatting for display.
