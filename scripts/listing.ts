/**
 * Prints the App Store listing, field by field, ready to paste.
 *
 * Filling in App Store Connect means moving a dozen strings into a dozen
 * boxes, each with its own limit, in a form that loses what you typed if you
 * navigate away. Printing them here with their counts means the copying is
 * mechanical and the counting has already been done — and it is one command
 * rather than a scroll through a source file.
 *
 *   pnpm listing
 *   pnpm listing --locale en-GB
 */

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
} from '@kiwi/brand/listing';

const RULE = '─'.repeat(72);

function field(label: string, value: string, limit?: number): void {
  const count =
    limit === undefined
      ? `${value.length}`
      : `${value.length}/${limit}${value.length > limit ? '  OVER' : ''}`;
  console.log(`\n${RULE}\n${label}  (${count})\n${RULE}\n${value}`);
}

const locale = (() => {
  const index = process.argv.indexOf('--locale');
  const given = index === -1 ? undefined : process.argv[index + 1];
  if (given !== undefined && KEYWORDS[given] === undefined) {
    console.error(`No keywords for ${given}. Have: ${Object.keys(KEYWORDS).join(', ')}`);
    process.exit(1);
  }
  return given ?? 'en-US';
})();

console.log(`\nApp Store listing — ${locale}`);

field('Name', APP_NAME, LIMITS.name);
field('Subtitle', SUBTITLE, LIMITS.subtitle);
field('Keywords', KEYWORDS[locale] ?? '', LIMITS.keywords);
field('Promotional text', PROMOTIONAL_TEXT, LIMITS.promotionalText);
field('Description', DESCRIPTION, LIMITS.description);
field("What's New", WHATS_NEW, LIMITS.whatsNew);

console.log(`\n${RULE}\nScreenshots  (${SCREENSHOTS.length})\n${RULE}`);
for (const [index, shot] of SCREENSHOTS.entries()) {
  console.log(`\n${index + 1}. ${shot.caption}`);
  console.log(`   shows: ${shot.shows}`);
}

for (const page of PRODUCT_PAGES) {
  console.log(`\n${RULE}\nCustom product page: ${page.slug}\n${RULE}`);
  console.log(`for: ${page.audience}`);
  console.log(`\npromotional text  (${page.promotionalText.length}/${LIMITS.promotionalText})`);
  console.log(page.promotionalText);
  for (const [index, shot] of page.screenshots.entries()) {
    console.log(`\n${index + 1}. ${shot.caption}`);
    console.log(`   shows: ${shot.shows}`);
  }
}

console.log(
  `\n${RULE}\nThe other keyword fields: ${Object.keys(KEYWORDS)
    .filter((each) => each !== locale)
    .join(', ')}  (--locale)\n`,
);
