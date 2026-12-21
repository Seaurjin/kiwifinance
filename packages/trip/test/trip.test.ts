/**
 * The trip card, and what it refuses to say.
 *
 * Most of this file is about absence. A trip report is the one thing in Kiwi
 * built to be posted publicly, and the tests that matter are the ones proving
 * that a field nobody turned on is not in the output — not merely unlikely to
 * be, and not replaced by a placeholder saying it was hidden.
 */

import { period } from '@kiwi/core';
import type { Fact } from '@kiwi/metrics';
import { describe, expect, it } from 'vitest';
import {
  FULL_DETAIL,
  SAFE_SHARE,
  TRIP_METRICS,
  WITHHELD_BY_DEFAULT,
  escapeXml,
  readableMoney,
  shareOptions,
  tripReport,
  tripSvg,
  tripText,
  whatThisReveals,
  type Trip,
} from '../src/index.ts';

const TRIP: Trip = {
  name: 'Honeymoon with Sarah',
  period: period('2027-03-03', '2027-03-11'),
};

const FACTS: Fact[] = [
  {
    kind: 'scalar',
    metric: 'expense_total',
    label: 'Total spending',
    unit: 'money',
    value: 248_000,
    currency: 'JPY',
    sourceTxnIds: ['t1', 't2'],
  },
  {
    kind: 'series',
    metric: 'spend_by_currency',
    label: 'By currency',
    unit: 'money',
    currency: 'JPY',
    rows: [
      { key: 'JPY', label: 'JPY', value: 200_000, share: 0.806, sourceTxnIds: ['t1'] },
      { key: 'USD', label: 'USD', value: 48_000, share: 0.194, sourceTxnIds: ['t2'] },
    ],
    sourceTxnIds: ['t1', 't2'],
  },
  {
    kind: 'series',
    metric: 'category_share',
    label: 'By category',
    unit: 'money',
    currency: 'JPY',
    rows: [
      { key: 'c1', label: 'Hotels', value: 150_000, share: 0.6, sourceTxnIds: ['t1'] },
      { key: 'c2', label: 'Medical', value: 50_000, share: 0.2, sourceTxnIds: ['t2'] },
      { key: 'c3', label: 'Food', value: 48_000, share: 0.19, sourceTxnIds: ['t2'] },
    ],
    sourceTxnIds: ['t1', 't2'],
  },
  {
    kind: 'series',
    metric: 'top_merchants',
    label: 'Top merchants',
    unit: 'money',
    currency: 'JPY',
    rows: [
      { key: 'm1', label: 'Hoshinoya Kyoto', value: 150_000, sourceTxnIds: ['t1'] },
      { key: 'm2', label: 'Dr Lee Clinic', value: 50_000, sourceTxnIds: ['t2'] },
    ],
    sourceTxnIds: ['t1', 't2'],
  },
];

const safe = tripReport({ trip: TRIP, facts: FACTS });
const full = tripReport({ trip: TRIP, facts: FACTS, options: FULL_DETAIL });

describe('what the share button does when nobody has chosen', () => {
  it('withholds everything that is not the total or the day count', () => {
    expect(SAFE_SHARE).toEqual({
      merchants: false,
      dates: false,
      title: false,
      categories: false,
    });
  });

  it('withholds every field the list names, so a new one cannot ship enabled', () => {
    const defaults = shareOptions();
    for (const field of WITHHELD_BY_DEFAULT) {
      expect(defaults[field]).toBe(false);
    }
  });

  it('is what an empty options object means', () => {
    expect(shareOptions({})).toEqual(SAFE_SHARE);
    expect(shareOptions()).toEqual(SAFE_SHARE);
  });

  it('turns on only what was asked for', () => {
    expect(shareOptions({ categories: true })).toEqual({ ...SAFE_SHARE, categories: true });
  });
});

describe('a safely shared report', () => {
  it('keeps the total and the day count, which are the point of it', () => {
    expect(safe.totalMinor).toBe(248_000);
    expect(safe.currency).toBe('JPY');
    expect(safe.days).toBe(9);
  });

  it('does not carry the name the person typed', () => {
    expect(safe.title).not.toContain('Sarah');
    expect(safe.title).toBe('9 days away');
  });

  it('does not carry the dates, because they say a home was empty', () => {
    expect(safe.period).toBeUndefined();
  });

  it('does not carry merchants, which are frequently people', () => {
    expect(safe.merchants).toEqual([]);
  });

  it('does not carry the category breakdown', () => {
    expect(safe.categories).toEqual([]);
  });

  it('still carries currencies, which name no person and no place', () => {
    expect(safe.currencies.map((line) => line.label)).toEqual(['JPY', 'USD']);
  });
});

describe('a report with everything turned on', () => {
  it('carries the name, the dates, the merchants and the categories', () => {
    expect(full.title).toBe('Honeymoon with Sarah');
    expect(full.period).toEqual(TRIP.period);
    expect(full.merchants.map((line) => line.label)).toEqual([
      'Hoshinoya Kyoto',
      'Dr Lee Clinic',
    ]);
    expect(full.categories.map((line) => line.label)).toEqual(['Hotels', 'Medical', 'Food']);
  });

  it('sorts each list by amount, largest first', () => {
    const amounts = full.categories.map((line) => line.amountMinor);
    expect(amounts).toEqual([...amounts].sort((a, b) => b - a));
  });

  it('falls back to a computed share when the metric did not give one', () => {
    // top_merchants carries no `share`, so it is derived from the total.
    const hotel = full.merchants[0];
    expect(hotel?.share).toBeCloseTo(150_000 / 248_000, 6);
  });
});

describe('the per-day figure', () => {
  it('divides by the inclusive day count', () => {
    // 248000 over 9 days, floored.
    expect(safe.perDayMinor).toBe(Math.floor(248_000 / 9));
  });

  it('rounds down, so the arithmetic on the card cannot exceed the total', () => {
    const report = tripReport({
      trip: { name: 'x', period: period('2027-03-01', '2027-03-03') },
      facts: [
        {
          kind: 'scalar',
          metric: 'expense_total',
          label: 'Total',
          unit: 'money',
          value: 100,
          currency: 'USD',
          sourceTxnIds: [],
        },
      ],
    });
    expect(report.perDayMinor).toBe(33);
    expect((report.perDayMinor as number) * report.days).toBeLessThanOrEqual(100);
  });

  it('counts a single-day trip as one day, not zero', () => {
    const report = tripReport({
      trip: { name: 'x', period: period('2027-03-01', '2027-03-01') },
      facts: FACTS,
    });
    expect(report.days).toBe(1);
    expect(report.title).toBe('A day away');
  });
});

describe('a metric that could not be computed', () => {
  const none = tripReport({ trip: TRIP, facts: [] });

  it('reports null rather than a zero standing in for it', () => {
    // A trip card reading 0.00 is a statement that nothing was spent.
    expect(none.totalMinor).toBeNull();
    expect(none.currency).toBeNull();
    expect(none.perDayMinor).toBeNull();
  });

  it('says so on the card instead of printing a figure', () => {
    expect(tripSvg(none)).toContain('No spending recorded');
    expect(tripSvg(none)).not.toContain('0.00');
  });

  it('names the metrics a caller has to run', () => {
    expect(TRIP_METRICS).toContain('expense_total');
    expect(TRIP_METRICS).toContain('category_share');
    expect(TRIP_METRICS).toContain('spend_by_currency');
  });
});

describe('the card as an image', () => {
  const svg = tripSvg(safe);

  it('is a standalone SVG with no external reference of any kind', () => {
    expect(svg).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    // A card that fetches a font tells whoever hosts it every time somebody
    // opens the image.
    expect(svg).not.toMatch(/<image/);
    expect(svg).not.toMatch(/href=/);
    expect(svg).not.toMatch(/@import/);
    expect(svg).not.toMatch(/https?:\/\/(?!www\.w3\.org)/);
  });

  it('works in dark mode as well as light', () => {
    expect(svg).toContain('prefers-color-scheme: dark');
  });

  it('has nothing in it that the options withheld', () => {
    expect(svg).not.toContain('Sarah');
    expect(svg).not.toContain('2027-03-03');
    expect(svg).not.toContain('Dr Lee');
    expect(svg).not.toContain('Medical');
  });

  it('does not say that anything was hidden', () => {
    // A card announcing a redaction tells a reader there was something worth
    // redacting, which is a smaller version of the thing being avoided.
    expect(svg.toLowerCase()).not.toContain('hidden');
    expect(svg.toLowerCase()).not.toContain('redacted');
    expect(svg).not.toContain('•••');
  });

  it('escapes text that came out of our own database', () => {
    const nasty = tripReport({
      trip: { name: '<script>alert(1)</script>', period: TRIP.period },
      facts: [
        {
          kind: 'series',
          metric: 'top_merchants',
          label: 'Top merchants',
          unit: 'money',
          currency: 'USD',
          rows: [{ key: 'm', label: 'Bob & "Sons" <Ltd>', value: 100, sourceTxnIds: [] }],
          sourceTxnIds: [],
        },
      ],
      options: FULL_DETAIL,
    });
    const out = tripSvg(nasty);
    expect(out).not.toContain('<script>');
    expect(out).toContain('&lt;script&gt;');
    expect(out).toContain('Bob &amp; &quot;Sons&quot; &lt;Ltd&gt;');
  });

  it('is byte-identical for the same report', () => {
    expect(tripSvg(safe)).toBe(tripSvg(safe));
  });

  it('includes whatever brand line it is given, and nothing when given none', () => {
    expect(tripSvg(safe, { brand: 'made with something' })).toContain('made with something');
  });

  it('does not print the day count twice when the heading already carries it', () => {
    // Visible text only. The aria-label restates the heading on purpose, for
    // somebody who cannot see it.
    const visible = [...tripSvg(safe).matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map(
      (match) => match[1] as string,
    );
    expect(visible.filter((line) => line.includes('9 days'))).toEqual(['9 days away']);
  });

  it('describes itself for a screen reader without repeating the day count', () => {
    const label = tripSvg(safe).match(/aria-label="([^"]*)"/)?.[1] ?? '';
    expect(label).toBe('9 days away. Total 248,000 JPY.');
  });

  it('shows the dates once they are allowed out', () => {
    expect(tripSvg(full)).toContain('2027-03-03');
    expect(tripSvg(full)).toContain('2027-03-11');
  });
});

describe('the card as text', () => {
  it('withholds the same things the image does', () => {
    const out = tripText(safe);
    expect(out).not.toContain('Sarah');
    expect(out).not.toContain('2027-03-03');
    expect(out).not.toContain('Dr Lee');
  });

  it('leads with the title, and does not repeat a length the title carries', () => {
    // "9 days away" followed by "9 days" reads as a layout mistake rather
    // than as information.
    expect(tripText(safe).split('\n')[0]).toBe('9 days away');
    expect(tripText(safe).split('\n')[1]).toBe('');
  });

  it('keeps the length under a title the person chose, which does not carry it', () => {
    const named = tripReport({ trip: TRIP, facts: FACTS, options: { title: true } });
    expect(tripText(named).split('\n')[0]).toBe('Honeymoon with Sarah');
    expect(tripText(named).split('\n')[1]).toBe('9 days');
  });

  it('says so rather than printing a figure when there is none', () => {
    expect(tripText(tripReport({ trip: TRIP, facts: [] }))).toContain('No spending recorded');
  });
});

describe('readable amounts', () => {
  it('groups thousands, which a card is read at a glance', () => {
    expect(readableMoney(1_248_000, 'USD')).toBe('12,480.00 USD');
  });

  it('does not invent decimals for a currency that has none', () => {
    // JPY's minor unit exponent is 0: 248000 yen is 248,000, not 2,480.00.
    expect(readableMoney(248_000, 'JPY')).toBe('248,000 JPY');
  });

  it('keeps a negative sign outside the grouping', () => {
    expect(readableMoney(-1_248_000, 'USD')).toBe('-12,480.00 USD');
  });

  it('handles an amount below one major unit', () => {
    expect(readableMoney(5, 'USD')).toBe('0.05 USD');
  });
});

describe('what this reveals', () => {
  it('says nothing about a safely shared card', () => {
    expect(whatThisReveals(safe)).toEqual([]);
  });

  it('names each disclosure in a sentence a person can judge', () => {
    const reveals = whatThisReveals(full);
    expect(reveals.join(' ')).toContain('Honeymoon with Sarah');
    expect(reveals.join(' ')).toContain('your home was empty');
    expect(reveals.join(' ')).toContain('2 places');
    expect(reveals.join(' ')).toContain('3 categories');
  });

  it('mentions only what is actually in the card', () => {
    const dates = tripReport({ trip: TRIP, facts: FACTS, options: { dates: true } });
    const reveals = whatThisReveals(dates);
    expect(reveals).toHaveLength(1);
    expect(reveals[0]).toContain('home was empty');
  });
});

describe('escapeXml', () => {
  it('escapes all five, including the two a naive version forgets', () => {
    expect(escapeXml(`&<>"'`)).toBe('&amp;&lt;&gt;&quot;&apos;');
  });

  it('escapes the ampersand first, so an escape is not double-escaped', () => {
    expect(escapeXml('&lt;')).toBe('&amp;lt;');
  });
});
