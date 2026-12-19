/**
 * The product name may be typed in exactly one place.
 *
 * R-6: the name stays "Kiwi Finance" for now, but renaming it has to be one
 * edit. This test is what makes that promise checkable — it reads the source
 * the way a rename would have to, and fails if the name was typed instead of
 * read from the config.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BRAND } from '@kiwi/brand';
import { findNameUsages, stripComments } from '@kiwi/brand/scan';
import { globSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../..', import.meta.url));

/** The word a rename would have to chase. */
const WORD = BRAND.shortName;

const PATTERNS = [
  'apps/*/src/**/*.{ts,tsx}',
  'apps/*/*.{ts,tsx}',
  'apps/*/index.html',
  'apps/*/app.config.js',
  'apps/mobile/native/**/*.swift',
  'apps/mobile/native/**/Info.plist',
  'apps/mobile/plugins/*.js',
  'packages/*/src/**/*.{ts,tsx}',
];

/** This package is where the name lives, so it is the one place exempt. */
const EXEMPT = [/^packages\/brand\//];

function sourceFiles(): string[] {
  return PATTERNS.flatMap((pattern) => globSync(pattern, { cwd: root }))
    .filter((file) => !EXEMPT.some((exempt) => exempt.test(file)))
    .sort();
}

describe('the product name is not typed anywhere but the config', () => {
  it('finds source to check at all', () => {
    // A glob that silently matches nothing would make this suite pass for
    // the wrong reason.
    expect(sourceFiles().length).toBeGreaterThan(20);
  });

  it('is read from @kiwi/brand everywhere a person can see it', () => {
    const usages = sourceFiles().flatMap((file) =>
      findNameUsages(file, readFileSync(`${root}/${file}`, 'utf8'), WORD),
    );

    const report = usages.map((usage) => `  ${usage.file}:${usage.line}  ${usage.text}`).join('\n');
    expect(
      usages,
      `The product name is typed into source instead of read from @kiwi/brand.\n` +
        `Renaming the product has to stay a single edit to packages/brand/brand.json.\n${report}\n`,
    ).toEqual([]);
  });
});

describe('the scanner itself', () => {
  it('ignores an identifier, because renaming a class is not a product decision', () => {
    expect(findNameUsages('a.ts', 'const client = new KiwiClient();', 'Kiwi')).toEqual([]);
  });

  it('catches text a person reads', () => {
    expect(findNameUsages('a.ts', 'const title = "Kiwi Finance";', 'Kiwi')).toHaveLength(1);
    expect(findNameUsages('a.tsx', '<h1>Kiwi</h1>', 'Kiwi')).toHaveLength(1);
    expect(findNameUsages('a.ts', "throw new Error('Kiwi could not read that');", 'Kiwi')).toHaveLength(1);
  });

  it('does not count a comment, which no user reads', () => {
    expect(findNameUsages('a.ts', '// Kiwi reads a receipt here.', 'Kiwi')).toEqual([]);
    expect(findNameUsages('a.ts', '/**\n * Kiwi for iOS.\n */\nexport const x = 1;', 'Kiwi')).toEqual([]);
  });

  it('keeps line numbers true across a stripped block comment', () => {
    const source = '/**\n * nothing\n */\nconst t = "Kiwi";';
    expect(findNameUsages('a.ts', source, 'Kiwi')[0]?.line).toBe(4);
  });

  it('leaves string contents alone when stripping', () => {
    expect(stripComments('const url = "https://example.com/x";')).toContain('https://example.com/x');
  });
});
