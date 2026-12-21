/**
 * The App Store copy, measured.
 *
 * App Store Connect refuses a field one character over its limit, and the
 * place you find out is the submission form at the end of a day spent on a
 * build. These tests move that discovery to the commit that caused it.
 *
 * They also check a few things the form will happily accept and a reviewer
 * will not: a claim the software does not support, a keyword field repeating
 * words Apple already indexes, a caption too long to read on a phone.
 */

import { describe, expect, it } from 'vitest';
import { BRAND } from '../src/index.ts';
import {
  APP_NAME,
  DESCRIPTION,
  KEYWORDS,
  LIMITS,
  PRODUCT_PAGES,
  PROMOTIONAL_TEXT,
  SCREENSHOTS,
  SUBTITLE,
  WHATS_NEW,
} from '../src/listing.ts';

describe('the fields fit', () => {
  it.each([
    ['name', APP_NAME, LIMITS.name],
    ['subtitle', SUBTITLE, LIMITS.subtitle],
    ['promotional text', PROMOTIONAL_TEXT, LIMITS.promotionalText],
    ['description', DESCRIPTION, LIMITS.description],
    ["what's new", WHATS_NEW, LIMITS.whatsNew],
  ])('%s is within %#', (field, value, limit) => {
    expect(value.length, `${field} is ${value.length} characters, limit ${limit}`).toBeLessThanOrEqual(
      limit,
    );
    expect(value.trim()).not.toBe('');
  });

  it.each(Object.entries(KEYWORDS))('keywords for %s fit in 100 characters', (locale, keywords) => {
    expect(keywords.length, `${locale} is ${keywords.length} characters`).toBeLessThanOrEqual(
      LIMITS.keywords,
    );
  });

  it.each(Object.entries(KEYWORDS))('keywords for %s waste nothing on spaces', (_locale, keywords) => {
    // A space after a comma costs a character and buys nothing: Apple splits
    // on the comma either way.
    expect(keywords).not.toContain(', ');
  });

  it.each(Object.entries(KEYWORDS))(
    'keywords for %s do not repeat the name or subtitle',
    (_locale, keywords) => {
      // Apple indexes those fields separately. Repeating them spends
      // characters on words that are already covered.
      const covered = new Set(
        `${APP_NAME} ${SUBTITLE}`
          .toLowerCase()
          .split(/[^a-z]+/)
          .filter((word) => word.length > 3),
      );
      for (const keyword of keywords.split(',')) {
        for (const word of keyword.split(' ')) {
          expect(covered, `"${word}" is already in the name or subtitle`).not.toContain(word);
        }
      }
    },
  );

  it('covers the four launch markets', () => {
    expect(Object.keys(KEYWORDS).sort()).toEqual(['en-AU', 'en-CA', 'en-GB', 'en-US']);
  });
});

describe('the copy says what is true', () => {
  it('leads with the product name from the config', () => {
    expect(APP_NAME.startsWith(BRAND.name)).toBe(true);
    expect(DESCRIPTION).toContain(BRAND.shortName);
  });

  it('puts what it is in the name, where the store indexes it', () => {
    // "Kiwi Finance" alone tells somebody searching for an expense tracker
    // nothing at all.
    expect(APP_NAME.toLowerCase()).toContain('expense tracker');
  });

  it('says plainly that it does not connect to a bank', () => {
    // The single most common reason an app like this gets one star: somebody
    // installed it expecting sync. Saying so filters them out before they
    // install rather than after.
    expect(DESCRIPTION).toMatch(/does not connect to your bank/i);
  });

  it('promises the free things that the server actually never gates', () => {
    // These four are NEVER_GATED in @kiwi/pricing and enforced by a test
    // there. Promising them here is only safe because of that.
    expect(DESCRIPTION).toMatch(/[Ee]xport/);
    expect(DESCRIPTION).toMatch(/manual entry/i);
    expect(DESCRIPTION).toMatch(/free on every plan/i);
  });

  it('states the subscription terms Apple requires in a description', () => {
    expect(DESCRIPTION).toMatch(/renew until cancelled/i);
    expect(DESCRIPTION).toMatch(/App Store settings/i);
  });

  it('does not claim the model computes anything', () => {
    // The product's first principle, and a claim the other way would be both
    // false and the thing a reviewer could check in thirty seconds.
    expect(DESCRIPTION).toMatch(/deterministic engine computes them/i);
  });

  it('makes its pitch before anybody stops reading', () => {
    // The store shows roughly three lines before "more".
    const opening = DESCRIPTION.split('\n\n')[0]!;
    expect(opening.length).toBeLessThan(400);
    expect(opening).toMatch(/receipt/i);
  });
});

describe('the screenshots', () => {
  it('have captions short enough to read on a phone', () => {
    for (const shot of SCREENSHOTS) {
      expect(shot.caption.length, shot.caption).toBeLessThanOrEqual(LIMITS.caption);
    }
  });

  it('say what to photograph, not only what to write under it', () => {
    // A caption with no instruction behind it is a caption somebody has to
    // guess a screenshot for, six weeks later.
    for (const shot of SCREENSHOTS) {
      expect(shot.shows.length).toBeGreaterThan(20);
    }
  });

  it('lead with what it does and then why to trust it', () => {
    expect(SCREENSHOTS[0]!.caption).toMatch(/receipt/i);
    expect(SCREENSHOTS[1]!.caption).toMatch(/rows|number/i);
  });

  it('fit in the ten Apple allows', () => {
    expect(SCREENSHOTS.length).toBeLessThanOrEqual(10);
    expect(SCREENSHOTS.length).toBeGreaterThanOrEqual(3);
  });
});

describe('the custom product pages', () => {
  it('are three, each for a distinct audience', () => {
    expect(PRODUCT_PAGES.map((page) => page.slug)).toEqual(['expats', 'students', 'ai']);
  });

  it('each fit the promotional text limit', () => {
    for (const page of PRODUCT_PAGES) {
      expect(
        page.promotionalText.length,
        `${page.slug} is ${page.promotionalText.length} characters`,
      ).toBeLessThanOrEqual(LIMITS.promotionalText);
    }
  });

  it('each have their own screenshots rather than the shared ones', () => {
    // A page that reuses the default screenshots is a tracking link, not a
    // custom page, and will convert like the default one.
    const shared = new Set(SCREENSHOTS.map((shot) => shot.caption));
    for (const page of PRODUCT_PAGES) {
      expect(page.screenshots.length).toBeGreaterThanOrEqual(3);
      const overlap = page.screenshots.filter((shot) => shared.has(shot.caption));
      expect(overlap.length, `${page.slug} reuses the shared screenshots`).toBeLessThanOrEqual(1);
    }
  });

  it('each say who the page is for, for whoever maintains it', () => {
    for (const page of PRODUCT_PAGES) {
      expect(page.audience.length).toBeGreaterThan(30);
    }
  });

  it('have captions short enough to read', () => {
    for (const page of PRODUCT_PAGES) {
      for (const shot of page.screenshots) {
        expect(shot.caption.length, shot.caption).toBeLessThanOrEqual(LIMITS.caption);
      }
    }
  });
});
