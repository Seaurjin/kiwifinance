/**
 * The funnel's arithmetic, and the floor that keeps it from naming anybody.
 *
 * Two tests here are about a real failure. A step nobody reached must appear
 * as a zero rather than be left out, because a broken signup flow would
 * otherwise read as a short report. And a free-text answer given by one
 * person must not appear at all, because this report gets pasted into
 * messages.
 */

import { describe, expect, it } from 'vitest';
import {
  FUNNEL_STEPS,
  STEP_MEANING,
  formatFunnel,
  funnelRows,
  isFunnelStep,
  median,
  tally,
} from '../src/index.ts';

describe('the steps', () => {
  it('are in funnel order', () => {
    expect(FUNNEL_STEPS).toEqual(['signed_up', 'first_capture', 'trial_started', 'paid']);
  });

  it('each say what they mean, for whoever reads this in six months', () => {
    for (const step of FUNNEL_STEPS) {
      expect(STEP_MEANING[step].length).toBeGreaterThan(20);
    }
  });

  it('recognise their own names and nothing else', () => {
    expect(isFunnelStep('paid')).toBe(true);
    expect(isFunnelStep('PAID')).toBe(false);
    expect(isFunnelStep('clicked_button')).toBe(false);
    expect(isFunnelStep(42)).toBe(false);
  });
});

describe('funnelRows', () => {
  const rows = funnelRows({ signed_up: 100, first_capture: 60, trial_started: 30, paid: 9 });

  it('reports each step against the one before it and against the top', () => {
    expect(rows[1]).toMatchObject({ count: 60, ofPrevious: 0.6, ofTop: 0.6 });
    expect(rows[3]).toMatchObject({ count: 9, ofPrevious: 0.3, ofTop: 0.09 });
  });

  it('gives the first step no previous, because there is none', () => {
    expect(rows[0]!.ofPrevious).toBeNull();
    expect(rows[0]!.ofTop).toBe(1);
  });

  it('shows a step nobody reached as a zero', () => {
    // The most interesting row in the table. Leaving it out is how a broken
    // signup flow looks like a short report.
    const broken = funnelRows({ signed_up: 50 });
    expect(broken).toHaveLength(4);
    expect(broken[1]).toMatchObject({ step: 'first_capture', count: 0, ofPrevious: 0 });
  });

  it('does not divide by zero on an empty database', () => {
    const empty = funnelRows({});
    expect(empty.every((row) => row.ofTop === 0)).toBe(true);
    expect(empty.some((row) => Number.isNaN(row.ofTop))).toBe(false);
  });

  it('does not hide a step larger than the one before it', () => {
    // Somebody who paid without ever capturing anything is possible, and it
    // is a signal worth seeing rather than an inconsistency worth smoothing.
    const odd = funnelRows({ signed_up: 10, first_capture: 2, trial_started: 5 });
    expect(odd[2]!.ofPrevious).toBe(2.5);
  });
});

describe('median', () => {
  it('takes the middle, or the mean of the middle two', () => {
    expect(median([1, 2, 3])).toBe(2);
    expect(median([1, 2, 3, 4])).toBe(2.5);
  });

  it('does not care what order it was given', () => {
    expect(median([9, 1, 5])).toBe(5);
  });

  it('is null for nothing, rather than zero', () => {
    // Zero days to first capture and "nobody has captured anything" are very
    // different facts to read off a report.
    expect(median([])).toBeNull();
  });

  it('is not dragged by one outlier, which is why it is not a mean', () => {
    expect(median([1, 1, 1, 1, 400])).toBe(1);
  });
});

describe('tally', () => {
  it('sorts by count and gives each a share', () => {
    const rows = tally({ reddit: 10, friend: 30 });
    expect(rows[0]).toMatchObject({ label: 'friend', count: 30, share: 0.75 });
    expect(rows[1]!.label).toBe('reddit');
  });

  it('folds anything below the floor into other', () => {
    // A free-text answer given by one person can identify them, and this
    // report is the sort of thing that gets pasted into a message.
    const rows = tally({ reddit: 10, 'my brother sent it': 1, 'a podcast': 2 });
    expect(rows.map((row) => row.label)).toEqual(['reddit', 'other']);
    expect(rows[1]!.count).toBe(3);
  });

  it('keeps the folded answers out of the labels entirely', () => {
    const rows = tally({ 'dave at number 42': 1 });
    expect(JSON.stringify(rows)).not.toContain('dave');
  });

  it('counts shares against the real total, folded rows included', () => {
    const rows = tally({ reddit: 6, a: 1, b: 1 });
    expect(rows[0]!.share).toBe(0.75);
  });

  it('breaks ties by name, so the report does not reshuffle itself', () => {
    expect(tally({ b: 5, a: 5 }).map((row) => row.label)).toEqual(['a', 'b']);
  });

  it('is empty for nothing', () => {
    expect(tally({})).toEqual([]);
  });

  it('takes a different floor when the caller knows better', () => {
    expect(tally({ a: 1 }, { minimum: 1 })).toHaveLength(1);
  });
});

describe('formatFunnel', () => {
  it('prints a line per step, with both percentages', () => {
    const text = formatFunnel(funnelRows({ signed_up: 100, first_capture: 60 }));
    const lines = text.split('\n');
    expect(lines).toHaveLength(4);
    expect(lines[1]).toContain('60.0% of top');
    expect(lines[1]).toContain('60.0% of previous');
    expect(lines[0]).not.toContain('of previous');
  });
});
