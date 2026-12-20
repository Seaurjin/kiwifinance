/**
 * Demo seed.
 *
 * The same shape as the golden dataset in @kiwi/ledger, but written through
 * the store's public API and dated relative to a given day, so the apps open
 * on a month that has something in it.
 *
 * Amounts match the golden dataset exactly, which means a figure on screen can
 * be checked against the metric tests.
 */

import { monthKey } from '@kiwi/core';
import type { IsoDate } from '@kiwi/core';
import type { LedgerStore } from './store.ts';

const day = (month: string, dayOfMonth: number): IsoDate =>
  `${month}-${String(dayOfMonth).padStart(2, '0')}`;

function monthKeyOffset(month: string, offset: number): string {
  const year = Number(month.slice(0, 4));
  const monthNumber = Number(month.slice(5, 7)) + offset;
  const shiftedYear = year + Math.floor((monthNumber - 1) / 12);
  const shiftedMonth = ((((monthNumber - 1) % 12) + 12) % 12) + 1;
  return `${shiftedYear}-${String(shiftedMonth).padStart(2, '0')}`;
}

const previousMonthKey = (month: string): string => monthKeyOffset(month, -1);

export interface SeedResult {
  ledgerId: string;
  accountIds: Record<'sgd' | 'savings' | 'cny' | 'jpy', string>;
}

export interface SeedOptions {
  /** Who the demo ledger belongs to. Defaults to the device-local owner. */
  readonly ownerId?: string;
}

export function seedDemo(store: LedgerStore, today: IsoDate, options: SeedOptions = {}): SeedResult {
  const thisMonth = monthKey(today);
  const lastMonth = previousMonthKey(thisMonth);
  const cat = (ledgerId: string, slug: string) => `${ledgerId}:${slug}`;

  const ledger = store.createLedger({
    name: 'Personal',
    baseCurrency: 'SGD',
    ...(options.ownerId !== undefined ? { ownerId: options.ownerId } : {}),
  });
  const id = ledger.id;

  const sgd = store.createAccount({ ledgerId: id, name: 'DBS Multiplier', type: 'debit', currency: 'SGD', openingBalanceMinor: 320_000 });
  const savings = store.createAccount({ ledgerId: id, name: 'Savings', type: 'savings', currency: 'SGD', openingBalanceMinor: 1_500_000 });
  const cny = store.createAccount({ ledgerId: id, name: 'Alipay', type: 'cash', currency: 'CNY', openingBalanceMinor: 480_000 });
  const jpy = store.createAccount({ ledgerId: id, name: 'JPY cash', type: 'cash', currency: 'JPY', openingBalanceMinor: 42_000 });

  const prov = (kind: 'screenshot' | 'photo' | 'email', ref: string, model: string) =>
    store.createProvenance({ ledgerId: id, kind, ref, extractedBy: model }).id;

  store.createBudget({ ledgerId: id, categoryId: null, periodType: 'monthly', amountMinor: 100_000, currency: 'SGD', effectiveFrom: lastMonth });
  store.createBudget({ ledgerId: id, categoryId: cat(id, 'food'), periodType: 'monthly', amountMinor: 30_000, currency: 'SGD', effectiveFrom: lastMonth });

  // --- this month -----------------------------------------------------------
  store.createTransaction({ ledgerId: id, accountId: sgd.id, kind: 'expense', date: day(thisMonth, 2), amountMinor: -4_500, currency: 'SGD', categoryId: cat(id, 'groceries'), merchantName: 'FairPrice' });
  store.createTransaction({ ledgerId: id, accountId: sgd.id, kind: 'expense', date: day(thisMonth, 5), amountMinor: -8_850, currency: 'SGD', categoryId: cat(id, 'restaurants'), merchantName: 'Tiong Bahru Bakery' });

  // 30,000 JPY at 0.0090 = 270.00 SGD. JPY has no minor unit.
  store.createTransaction({
    ledgerId: id, accountId: jpy.id, kind: 'expense', date: day(thisMonth, 8),
    amountMinor: -30_000, currency: 'JPY', fxRate: 0.009, fxRateSource: 'card_statement',
    // Also tagged claimable, so the tax pack has something in it without
    // adding money that would move the totals away from the golden dataset.
    categoryId: cat(id, 'flights'), merchantName: 'JAL', tags: ['travel', 'deductible'],
    source: 'screenshot', provenanceId: prov('screenshot', 'demo/jal-boarding.png', 'stub-extractor@0'), aiConfidence: 0.97,
  });

  // 210.00 CNY at 0.1860 = 39.06 SGD.
  store.createTransaction({
    ledgerId: id, accountId: cny.id, kind: 'expense', date: day(thisMonth, 11),
    amountMinor: -21_000, currency: 'CNY', fxRate: 0.186, fxRateSource: 'card_statement',
    categoryId: cat(id, 'groceries'), merchantName: 'Hema',
    source: 'screenshot', provenanceId: prov('screenshot', 'demo/hema-alipay.png', 'stub-extractor@0'), aiConfidence: 0.91,
  });

  store.createTransaction({ ledgerId: id, accountId: sgd.id, kind: 'expense', date: day(thisMonth, 12), amountMinor: -3_200, currency: 'SGD', categoryId: null, merchantName: null, note: 'card reader, no receipt' });
  store.createTransaction({ ledgerId: id, accountId: sgd.id, kind: 'income', date: day(thisMonth, 25), amountMinor: 650_000, currency: 'SGD', categoryId: cat(id, 'salary'), merchantName: 'Employer' });

  // Transfer pair — must not read as income or expense.
  const transferLink = 'link-transfer-demo';
  store.createTransaction({ ledgerId: id, accountId: sgd.id, kind: 'transfer', date: day(thisMonth, 15), amountMinor: -100_000, currency: 'SGD', linkId: transferLink });
  store.createTransaction({ ledgerId: id, accountId: savings.id, kind: 'transfer', date: day(thisMonth, 15), amountMinor: 100_000, currency: 'SGD', linkId: transferLink });

  // FX trade: 500.00 SGD buys 2,688.00 CNY. The spread is not spending.
  const fxLink = 'link-fx-demo';
  store.createTransaction({ ledgerId: id, accountId: sgd.id, kind: 'fx_trade', date: day(thisMonth, 18), amountMinor: -50_000, currency: 'SGD', linkId: fxLink });
  store.createTransaction({ ledgerId: id, accountId: cny.id, kind: 'fx_trade', date: day(thisMonth, 18), amountMinor: 268_800, currency: 'CNY', fxRate: 0.186, fxRateSource: 'card_statement', linkId: fxLink });

  // Waiting in the confirmation queue.
  store.createTransaction({
    ledgerId: id, accountId: sgd.id, kind: 'expense', date: day(thisMonth, 20),
    amountMinor: -2_500, currency: 'SGD', categoryId: cat(id, 'coffee'), merchantName: 'Common Man Coffee',
    source: 'screenshot', provenanceId: prov('photo', 'demo/coffee-receipt.jpg', 'stub-extractor@0'), aiConfidence: 0.42, status: 'pending_review',
  });
  store.createTransaction({
    ledgerId: id, accountId: cny.id, kind: 'expense', date: day(thisMonth, 19),
    amountMinor: -6_800, currency: 'CNY', fxRate: 0.186, fxRateSource: 'card_statement',
    categoryId: null, merchantName: '滴滴出行',
    source: 'screenshot', provenanceId: prov('screenshot', 'demo/didi-wechat.png', 'stub-extractor@0'), aiConfidence: 0.55, status: 'pending_review',
  });

  // --- last month, so period-over-period has something to compare -----------
  store.createTransaction({ ledgerId: id, accountId: sgd.id, kind: 'expense', date: day(lastMonth, 10), amountMinor: -12_000, currency: 'SGD', categoryId: cat(id, 'groceries'), merchantName: 'FairPrice' });
  store.createTransaction({ ledgerId: id, accountId: sgd.id, kind: 'expense', date: day(lastMonth, 14), amountMinor: -6_000, currency: 'SGD', categoryId: cat(id, 'restaurants'), merchantName: 'Tiong Bahru Bakery' });
  store.createTransaction({ ledgerId: id, accountId: sgd.id, kind: 'income', date: day(lastMonth, 25), amountMinor: 650_000, currency: 'SGD', categoryId: cat(id, 'salary'), merchantName: 'Employer' });

  // A monthly subscription, four charges back, with a price rise on the last
  // one. Recurring detection needs a cadence to find, and a cadence is not
  // visible inside a single month.
  const subscription: [number, number][] = [
    [-5, -1_998],
    [-4, -1_998],
    [-3, -1_998],
    [-2, -2_298],
  ];
  for (const [offset, amountMinor] of subscription) {
    store.createTransaction({
      ledgerId: id,
      accountId: sgd.id,
      kind: 'expense',
      date: day(monthKeyOffset(thisMonth, offset), 6),
      amountMinor,
      currency: 'SGD',
      categoryId: cat(id, 'streaming'),
      merchantName: 'Netflix',
    });
  }

  // A correction the user already made, so the fast path has something in it.
  store.learnRule({ ledgerId: id, matchType: 'merchant_exact', pattern: 'FairPrice', categoryId: cat(id, 'groceries') });
  store.learnRule({ ledgerId: id, matchType: 'merchant_contains', pattern: '滴滴', categoryId: cat(id, 'rideshare') });

  return { ledgerId: id, accountIds: { sgd: sgd.id, savings: savings.id, cny: cny.id, jpy: jpy.id } };
}

/** What a boot decided to do about demo data, and why — the startup log says it. */
export interface DemoSeedDecision {
  /** The ledger the startup line names, or null when there is none to name. */
  readonly ledgerId: string | null;
  /** One line for the log, so a surprising decision is visible rather than silent. */
  readonly describe: string;
}

export interface SeedOnceOptions extends SeedOptions {
  readonly env?: NodeJS.ProcessEnv | Record<string, string | undefined>;
}

/**
 * Seed the demo ledger at most once, and never into production.
 *
 * `seedDemo` on its own is right for a test and for an in-memory dev server,
 * both of which start empty every time. Against Railway's volume it is not:
 * the database survives the restart, so an unconditional seed writes a *new*
 * demo ledger on every boot — and with Serverless sleeping the service after
 * ten idle minutes, a boot is an ordinary event. The file grows, and the
 * ledger list fills with identical "Personal" ledgers nobody asked for.
 *
 * Two rules, in order:
 *   1. production never seeds. Demo rows do not belong in a real database,
 *      and a real user's ledgers come from their own sign-up.
 *   2. anywhere else, seed only into an empty store.
 *
 * `KIWI_SEED_DEMO=1` overrides rule 1, for a staging deployment that wants
 * something on screen.
 */
export function seedDemoOnce(
  store: LedgerStore,
  today: IsoDate,
  options: SeedOnceOptions = {},
): DemoSeedDecision {
  const { env = process.env, ...seedOptions } = options;
  const existing = store.listLedgers(seedOptions.ownerId);
  const first = existing[0]?.id ?? null;

  if (existing.length > 0) {
    return { ledgerId: first, describe: `demo data: already present (${existing.length} ledger(s))` };
  }

  const forced = (env['KIWI_SEED_DEMO'] ?? '') !== '';
  if (env['NODE_ENV'] === 'production' && !forced) {
    return { ledgerId: null, describe: 'demo data: not seeded (production)' };
  }

  const seeded = seedDemo(store, today, seedOptions);
  return { ledgerId: seeded.ledgerId, describe: 'demo data: seeded an empty store' };
}
