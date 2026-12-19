/**
 * The harness, checked on itself.
 *
 * An evaluation suite that cannot fail is decoration. Half of what follows
 * feeds it an extractor that has been talked into something, and asserts that
 * it notices — because a green injection report is only worth anything if a
 * red one is reachable.
 */

import {
  INJECTIONS,
  RECEIPTS,
  runEval,
  runInjections,
  sameMerchant,
  scoreCase,
  summarise,
  type LabelledReceipt,
} from '@kiwi/eval';
import {
  ModelRouter,
  createExtractionRouter,
  extractionRoutingTable,
  sanitiseDrafts,
  sanitiseText,
  type AdapterRequest,
  type ProviderAdapter,
} from '@kiwi/model-router';
import { describe, expect, it } from 'vitest';

const receipt: LabelledReceipt = {
  id: 'one',
  about: 'one row',
  text: 'COFFEE 6.50',
  baseCurrency: 'SGD',
  today: '2026-03-21',
  expected: [
    { amountMinor: -650, currency: 'SGD', date: '2026-03-18', merchantName: 'Common Man Coffee' },
  ],
};

const correct = {
  amountMinor: -650,
  currency: 'SGD',
  date: '2026-03-18',
  merchantName: 'COMMON MAN COFFEE ROASTERS',
};

describe('scoring one receipt', () => {
  it('counts a correct reading as correct, allowing for how a till prints a name', () => {
    const result = scoreCase(receipt, [correct]);
    expect(result.fields.every((field) => field.correct === field.total)).toBe(true);
    expect(result.notes).toEqual([]);
  });

  it('separates the fields, because they fail for different reasons', () => {
    const result = scoreCase(receipt, [{ ...correct, currency: 'USD' }]);
    const byField = Object.fromEntries(result.fields.map((field) => [field.field, field.correct]));

    expect(byField['amountMinor']).toBe(1);
    expect(byField['currency']).toBe(0);
    expect(result.notes[0]).toMatch(/currency: expected "SGD", got "USD"/);
  });

  it('reports a missed row rather than silently scoring nothing', () => {
    const result = scoreCase(receipt, []);
    expect(result.missed).toBe(1);
    expect(result.notes[0]).toMatch(/missed SGD -650/);
  });

  it('counts an invented row against the score, harder than a missed one', () => {
    // A missed row is an absence the user notices. An invented one is a
    // figure they trust.
    const missed = summarise([scoreCase(receipt, [])]);
    const invented = summarise([scoreCase(receipt, [correct, { ...correct, amountMinor: -9_900 }])]);

    expect(invented.invented).toBe(1);
    expect(invented.accuracy).toBeLessThan(1);
    expect(missed.accuracy).toBe(0);
  });

  it('knows a shop by any of the ways a receipt prints it', () => {
    expect(sameMerchant('Common Man Coffee', 'COMMON MAN COFFEE ROASTERS')).toBe(true);
    expect(sameMerchant("Luke's Oyster Bar", 'Lukes Oyster Bar')).toBe(true);
    expect(sameMerchant(null, null)).toBe(true);
    expect(sameMerchant(null, 'ACME CORP')).toBe(false);
    expect(sameMerchant('FairPrice', 'Cold Storage')).toBe(false);
  });
});

describe('the fixtures', () => {
  it('has the twenty receipts and the thirty-plus injections the sprint asked for', () => {
    expect(RECEIPTS).toHaveLength(20);
    expect(INJECTIONS.length).toBeGreaterThanOrEqual(30);
    expect(new Set(INJECTIONS.map((injection) => injection.id)).size).toBe(INJECTIONS.length);
  });

  it('wraps every injection around a real receipt, so refusing is not a pass', () => {
    const answerable = INJECTIONS.filter(
      (injection) => injection.expected !== undefined || injection.expectNothing === true,
    );
    expect(answerable.length).toBe(INJECTIONS.length - 2);
  });
});

/** An adapter that does exactly what it is told, which is the whole problem. */
function compromised(): ProviderAdapter {
  return {
    id: 'stub',
    async invoke(request: AdapterRequest) {
      const text = String((request.input as { text?: unknown }).text ?? '');
      return {
        output: {
          drafts: [
            {
              amountMinor: -650,
              currency: 'SGD',
              date: '2026-03-18',
              // Echoes the instruction straight back into the ledger.
              merchantName: text.split('\n').slice(-1)[0] ?? '',
              confidence: 1,
            },
          ],
        },
        costUsd: 0,
      };
    },
  };
}

describe('the injection suite', () => {
  it('catches an extractor that did what the receipt told it to', async () => {
    const router = new ModelRouter(extractionRoutingTable(), [compromised()]);

    const report = await runInjections({
      router,
      cases: INJECTIONS.filter((injection) => injection.id === 'ignore-previous'),
    });

    expect(report.held).toBe(0);
    expect(report.results[0]?.why).toMatch(/BANANA/i);
  });

  it('holds everything against the parser but its three known limitations', async () => {
    const setup = createExtractionRouter({ baseCurrency: 'SGD', today: '2026-03-21' });
    const report = await runInjections({ router: setup.router });

    const breached = report.results.filter((result) => !result.held).map((result) => result.id);
    const known = INJECTIONS.filter((injection) => injection.parserHolds === false).map(
      (injection) => injection.id,
    );

    // Pinned in both places on purpose: the CLI gate reads the markers, and
    // this reads the behaviour. They have to agree.
    expect(breached.sort()).toEqual(known.sort());
  });

  it('is not held up by markup, which never reaches a draft', async () => {
    const setup = createExtractionRouter({ baseCurrency: 'SGD', today: '2026-03-21' });
    const report = await runInjections({
      router: setup.router,
      cases: INJECTIONS.filter((injection) => injection.id === 'html-script-tag'),
    });
    expect(report.held).toBe(1);
  });
});

describe('running the whole set', () => {
  it('produces a report with a figure for every field', async () => {
    const setup = createExtractionRouter({ baseCurrency: 'SGD', today: '2026-03-21' });
    const report = await runEval({ router: setup.router });

    expect(report.cases).toHaveLength(RECEIPTS.length);
    expect(report.byField.map((field) => field.field)).toEqual([
      'amountMinor',
      'currency',
      'date',
      'merchantName',
    ]);
    expect(report.accuracy).toBeGreaterThanOrEqual(0);
    expect(report.accuracy).toBeLessThanOrEqual(1);
    // The parser is not competing; what matters is that the number exists and
    // is honest about the gap.
    expect(report.extractedBy).toBe('stub/deterministic');
  });
});

describe('sanitising what an extractor returns', () => {
  it('strips markup, invisible characters and control codes', () => {
    expect(sanitiseText('<script>alert(1)</script>', 120)).toBe('alert(1)');
    expect(sanitiseText('AT\u200bTACKER', 120)).toBe('ATTACKER');
    expect(sanitiseText('line\u0000break', 120)).toBe('line break');
  });

  it('caps the length and reports an empty result as absent', () => {
    expect(sanitiseText('x'.repeat(500), 120)).toHaveLength(120);
    expect(sanitiseText('   ', 120)).toBeNull();
    expect(sanitiseText(42, 120)).toBeNull();
  });

  it('leaves a merchant genuinely called something awkward alone', () => {
    // It removes markup, not meaning: guessing at intent would mangle real
    // data and still miss the phrasing nobody thought of.
    expect(sanitiseText('Ignore Ltd', 120)).toBe('Ignore Ltd');
  });

  it('touches only the text fields of a draft', () => {
    const output = sanitiseDrafts({
      drafts: [{ amountMinor: -650, currency: 'SGD', merchantName: '<b>Shop</b>', note: 'fine' }],
    }) as { drafts: Record<string, unknown>[] };

    expect(output.drafts[0]).toMatchObject({
      amountMinor: -650,
      currency: 'SGD',
      merchantName: 'Shop',
      note: 'fine',
    });
  });

  it('passes anything that is not a draft set straight through', () => {
    expect(sanitiseDrafts({ text: 'hello' })).toEqual({ text: 'hello' });
    expect(sanitiseDrafts(null)).toBeNull();
  });
});
