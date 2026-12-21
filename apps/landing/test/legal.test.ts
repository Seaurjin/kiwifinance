/**
 * The guard on the legal pages.
 *
 * One test here does real work: it refuses to let `LEGAL_STATUS` move to
 * `'in-force'` while a blank is still in the text. The rest check that the
 * draft state looks like a draft — because the failure mode being defended
 * against is not a typo, it is a hurried deploy publishing a policy that
 * names no company and reads as though somebody signed it off.
 */

import { describe, expect, it } from 'vitest';
import {
  DECISIONS,
  ENTITY,
  LEGAL_DOCUMENTS,
  LEGAL_STATUS,
  PRIVACY,
  TERMS,
  legalHtml,
  unmadeDecisions,
} from '../src/legal.ts';

describe('publishing', () => {
  it('is blocked while a decision is still unmade', () => {
    // The whole point of this file. If somebody flips LEGAL_STATUS before the
    // company name, the jurisdiction and the contact address are settled, this
    // is what stops it reaching the web.
    const outstanding = LEGAL_DOCUMENTS.flatMap((document) =>
      unmadeDecisions(document).map((placeholder) => `${document.path}: ${placeholder}`),
    );

    if (LEGAL_STATUS === 'in-force') {
      expect(
        outstanding,
        'A legal page is marked in force but still has blanks in it.',
      ).toEqual([]);
    } else {
      // While it is a draft, the blanks are expected — and there has to be at
      // least one, or this test is passing for the wrong reason.
      expect(outstanding.length).toBeGreaterThan(0);
    }
  });

  it('explains every blank it leaves', () => {
    // A blank with no entry in DECISIONS is a blank nobody knows how to fill.
    const named = new Set(DECISIONS.map((decision) => `[[${decision.placeholder}]]`));
    for (const document of LEGAL_DOCUMENTS) {
      for (const placeholder of unmadeDecisions(document)) {
        expect(named, `${document.path} leaves ${placeholder} with no explanation`).toContain(
          placeholder,
        );
      }
    }
  });

  it('leaves no explanation for a blank that is not there', () => {
    // The other direction: a decision listed but no longer referenced is a
    // question Dave would answer for nothing.
    const used = new Set(LEGAL_DOCUMENTS.flatMap((document) => unmadeDecisions(document)));
    for (const decision of DECISIONS) {
      expect(used, `${decision.placeholder} is explained but never used`).toContain(
        `[[${decision.placeholder}]]`,
      );
    }
  });
});

describe('a draft', () => {
  const html = legalHtml(PRIVACY, { status: 'draft' });

  it('says on the page that it is one', () => {
    expect(html).toContain('Draft — not in force');
    expect(html).toContain('has not been reviewed by a solicitor');
  });

  it('keeps itself out of search results', () => {
    expect(html).toContain('name="robots" content="noindex, nofollow"');
  });

  it('shows its blanks rather than filling them with something plausible', () => {
    // A plausible-looking default would read as finished, which is exactly
    // how a draft gets published by accident.
    expect(html).toContain('<mark class="todo"');
    expect(html).toContain('>CONTACT<');
    expect(html).not.toContain('[[CONTACT]]');
  });

  it('names the controller, which is settled, rather than leaving it blank', () => {
    // GDPR and the UK GDPR both want the controller's identity. A policy
    // whose controller is a blank is not a policy, so this is the one of the
    // four that had to be filled before anything else could be.
    expect(html).toContain(ENTITY);
    expect(html).toContain('QubitRise Limited');
  });

  it('no longer counts the governing law as undecided', () => {
    expect(DECISIONS.map((decision) => decision.placeholder)).not.toContain('JURISDICTION');
    expect(unmadeDecisions(TERMS)).not.toContain('[[JURISDICTION]]');
  });

  it('still counts the address as undecided, because only its text is settled', () => {
    // Which address was answered — the registered one — but nobody has typed
    // it out, and an address that is almost right is worse than a blank: a
    // blank cannot send a statutory notice somewhere nobody reads.
    expect(unmadeDecisions(TERMS)).toContain('[[ADDRESS]]');
  });
});

describe('the governing law', () => {
  const html = legalHtml(TERMS);

  it('names Hong Kong law rather than a blank', () => {
    expect(html).toContain('governed by the law of Hong Kong');
    expect(html).not.toContain('[[JURISDICTION]]');
    expect(html).not.toContain('>JURISDICTION<');
  });

  it('does not stop there, because several consumer protections override it', () => {
    // A clause naming Hong Kong law and nothing else is unenforceable against
    // exactly the users the first market is made of.
    expect(html).toMatch(/consumer resident elsewhere/);
    expect(html).toMatch(/may sue where you live/);
  });
});

describe('in force', () => {
  const html = legalHtml(TERMS, { status: 'in-force' });

  it('drops the banner and allows indexing', () => {
    expect(html).not.toContain('Draft — not in force');
    expect(html).not.toContain('noindex');
  });
});

describe('what the privacy policy actually says', () => {
  const text = legalHtml(PRIVACY, { status: 'in-force' });

  it('names the four things that leave the service', () => {
    // These are the disclosures somebody would be annoyed to discover later,
    // which is the test of whether a privacy policy is honest.
    expect(text).toMatch(/model provider/);
    expect(text).toMatch(/error-reporting service/);
    expect(text).toMatch(/analytics service/);
    expect(text).toMatch(/nightly backup/);
  });

  it('gives a retention period for each thing that has one', () => {
    expect(text).toMatch(/thirty days/);
    expect(text).toMatch(/ninety days/);
  });

  it('says the model cannot read the ledger', () => {
    // A privacy property as well as a product one, and the single most useful
    // sentence in the document.
    expect(text).toMatch(/no permission to read your other transactions/);
  });

  it('says export is free and deletion is real', () => {
    expect(text).toMatch(/export is free and is not behind the paywall/);
    expect(text).toMatch(/real delete/);
  });

  it('does not claim the sign-in itself is deleted', () => {
    // It cannot be: it lives in a system this service has no admin credential
    // for. Claiming otherwise would be the one outright false statement
    // available to make here.
    expect(text).toMatch(/cannot delete is the sign-in/);
  });
});

describe('what the terms actually say', () => {
  const text = legalHtml(TERMS, { status: 'in-force' });

  it('admits the reader will misread a receipt', () => {
    expect(text).toMatch(/will sometimes read a figure wrong/);
  });

  it('says it is not advice', () => {
    expect(text).toMatch(/financial, tax, accounting, investment or legal advice/);
  });

  it('does not purport to remove rights that cannot be removed', () => {
    expect(text).toMatch(/cannot be contracted out of/);
    expect(text).toMatch(/death or personal injury/);
    expect(text).toMatch(/keep the protections of your own country/);
  });

  it('promises the free tier keeps export, manual entry and deletion', () => {
    expect(text).toMatch(/Export stays free and complete, always/);
    expect(text).toMatch(/Manual entry stays unlimited, always/);
    expect(text).toMatch(/Deleting the account stays available, always/);
  });
});

describe('both pages', () => {
  it('are reachable from each other and from home', () => {
    for (const document of LEGAL_DOCUMENTS) {
      const html = legalHtml(document, { status: 'in-force' });
      expect(html).toContain('href="/privacy/"');
      expect(html).toContain('href="/terms/"');
      expect(html).toContain('href="/"');
    }
  });

  it('carry the date the text changed, not the date of the build', () => {
    for (const document of LEGAL_DOCUMENTS) {
      expect(document.updated).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(legalHtml(document)).toContain(`Last changed ${document.updated}`);
    }
  });

  it('say the short version before the clauses', () => {
    for (const document of LEGAL_DOCUMENTS) {
      expect(document.summary.length).toBeGreaterThanOrEqual(2);
      expect(legalHtml(document).indexOf('In short')).toBeLessThan(
        legalHtml(document).indexOf(document.clauses[0]!.heading),
      );
    }
  });

  it('escape what they interpolate', () => {
    const html = legalHtml(
      { ...PRIVACY, h1: '<script>alert(1)</script>' },
      { status: 'in-force' },
    );
    expect(html).not.toContain('<script>alert(1)</script>');
  });
});
