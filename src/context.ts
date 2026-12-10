import { Ledger, Currency } from './ledger';
import { KeyedMutex } from './locks';

export interface Wallet { userId: string; currency: Currency }

export interface AppOptions {
  webhookSecret?: string;
  now?: () => Date;
  ledgerLatencyMs?: number; // simulate DB latency so races are observable in tests
  useLocks?: boolean; // default true; tests set false to prove the race is real without the lock
}

/** Shared dependencies passed to every service. */
export interface Context {
  ledger: Ledger;
  mutex: KeyedMutex;
  wallets: Map<string, Wallet>;
  now: () => Date;
  webhookSecret: string;
  useLocks: boolean;
  /** run fn holding exclusive locks on the given accounts (no-op locking if useLocks=false) */
  withLocks<T>(accounts: string[], fn: () => Promise<T>): Promise<T>;
}

export function createContext(o: AppOptions = {}): Context {
  const now = o.now ?? (() => new Date());
  const mutex = new KeyedMutex();
  const useLocks = o.useLocks ?? true;
  return {
    ledger: new Ledger(now, o.ledgerLatencyMs ?? 0),
    mutex,
    wallets: new Map(),
    now,
    webhookSecret: o.webhookSecret ?? process.env.WEBHOOK_SECRET ?? 'test_webhook_secret',
    useLocks,
    withLocks: (accounts, fn) => (useLocks ? mutex.runExclusive(accounts, fn) : fn()),
  };
}
