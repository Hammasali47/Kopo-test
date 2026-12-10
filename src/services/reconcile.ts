import { AppError } from '../errors';
import { CURRENCIES, Currency } from '../ledger';

export interface OurTopup {
  providerRef: string;
  amountMinor: number;
  currency: Currency;
  status: string;
  succeededAt?: string;
}
export interface ProviderPayment {
  providerRef: string;
  amountMinor: number;
  currency: Currency;
  status: string;
  paidAt: string;
}
export interface AmountMismatch {
  providerRef: string;
  ours: { amountMinor: number; currency: Currency };
  provider: { amountMinor: number; currency: Currency };
}
export interface ReconciliationResult {
  date: string;
  matched: number;
  missingFromUs: ProviderPayment[]; // provider has it, we don't
  missingFromProvider: OurTopup[]; // we have it, provider doesn't
  amountMismatches: AmountMismatch[];
}

const bad = (m: string) => new AppError(400, 'VALIDATION_ERROR', m);

function checkRow(r: any, tsField: string, where: string, tsOptional: boolean) {
  if (!r || typeof r !== 'object') throw bad(`${where}: row must be an object`);
  if (typeof r.providerRef !== 'string' || !r.providerRef) throw bad(`${where}: providerRef required`);
  if (!Number.isSafeInteger(r.amountMinor) || r.amountMinor <= 0) throw bad(`${where}: amountMinor must be a positive integer`);
  if (!CURRENCIES.includes(r.currency)) throw bad(`${where}: currency must be one of ${CURRENCIES.join(', ')}`);
  if (typeof r.status !== 'string') throw bad(`${where}: status required`);
  const ts = r[tsField];
  if (ts === undefined && tsOptional) return;
  if (typeof ts !== 'string' || Number.isNaN(Date.parse(ts))) throw bad(`${where}: ${tsField} must be an ISO timestamp`);
}

const onDate = (ts: string | undefined, date: string) =>
  !!ts && !Number.isNaN(Date.parse(ts)) && new Date(ts).toISOString().slice(0, 10) === date;

/**
 * Compares gross SUCCEEDED payments for one UTC day. Refunds are out of scope here (they are
 * separate events/ledger entries); a refunded payment still appears as its original success.
 */
export function reconcile(date: string, ourTopups: OurTopup[], providerReport: ProviderPayment[]): ReconciliationResult {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date)))
    throw bad('date must be YYYY-MM-DD');
  if (!Array.isArray(ourTopups) || !Array.isArray(providerReport)) throw bad('report must be an array');
  ourTopups.forEach((r, i) => checkRow(r, 'succeededAt', `ourTopups[${i}]`, true));
  providerReport.forEach((r, i) => checkRow(r, 'paidAt', `report[${i}]`, false));

  const ours = new Map(ourTopups.filter((t) => t.status === 'succeeded' && onDate(t.succeededAt, date)).map((t) => [t.providerRef, t]));
  const theirs = new Map(providerReport.filter((p) => p.status === 'succeeded' && onDate(p.paidAt, date)).map((p) => [p.providerRef, p]));

  const result: ReconciliationResult = { date, matched: 0, missingFromUs: [], missingFromProvider: [], amountMismatches: [] };
  for (const [ref, p] of theirs) {
    const o = ours.get(ref);
    if (!o) result.missingFromUs.push(p);
    else if (o.amountMinor !== p.amountMinor || o.currency !== p.currency)
      result.amountMismatches.push({
        providerRef: ref,
        ours: { amountMinor: o.amountMinor, currency: o.currency },
        provider: { amountMinor: p.amountMinor, currency: p.currency },
      });
    else result.matched++;
  }
  for (const [ref, o] of ours) if (!theirs.has(ref)) result.missingFromProvider.push(o);
  return result;
}
