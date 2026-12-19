/**
 * The check that makes the brand config load-bearing rather than decorative.
 *
 * A config nothing is forced to use decays: someone types the name into a
 * string literal, it works, and a year later renaming the product is a
 * hundred-file search. This scanner finds the name typed anywhere outside
 * this package and fails the build.
 *
 * What it looks for: the product word followed by anything that is not a
 * capital letter. `KiwiClient` is an identifier and survives a rename
 * untouched — renaming a class is a refactor, not a product decision.
 * `"Kiwi Finance"`, `Kiwi's` and a bare `Kiwi` in a sentence are all text a
 * person reads, so they have to come from the config.
 *
 * Comments are stripped first: a comment explaining the product by name is
 * documentation, not a string that reaches a user.
 */

export interface NameUsage {
  readonly file: string;
  readonly line: number;
  readonly text: string;
}

/**
 * Removes line and block comments well enough for this purpose.
 *
 * It is not a parser: a `//` inside a string literal takes the rest of that
 * line with it. That errs towards missing a violation rather than inventing
 * one, which is the right way round for a check that fails a build.
 */
export function stripComments(source: string): string {
  let out = '';
  let index = 0;
  let inString: string | null = null;

  while (index < source.length) {
    const char = source[index] ?? '';
    const next = source[index + 1] ?? '';

    if (inString !== null) {
      out += char;
      if (char === '\\') {
        out += next;
        index += 2;
        continue;
      }
      if (char === inString) inString = null;
      index += 1;
      continue;
    }

    if (char === '"' || char === "'" || char === '`') {
      inString = char;
      out += char;
      index += 1;
      continue;
    }

    if (char === '/' && next === '/') {
      while (index < source.length && source[index] !== '\n') index += 1;
      continue;
    }

    if (char === '/' && next === '*') {
      index += 2;
      while (index < source.length && !(source[index] === '*' && source[index + 1] === '/')) {
        // Keep newlines so reported line numbers stay true.
        if (source[index] === '\n') out += '\n';
        index += 1;
      }
      index += 2;
      continue;
    }

    out += char;
    index += 1;
  }

  return out;
}

/** The product word typed as text rather than read from the config. */
export function findNameUsages(file: string, source: string, word: string): NameUsage[] {
  const pattern = new RegExp(`${word}(?![A-Z])`, 'g');
  const usages: NameUsage[] = [];

  stripComments(source)
    .split('\n')
    .forEach((line, index) => {
      if (pattern.test(line)) {
        usages.push({ file, line: index + 1, text: line.trim().slice(0, 120) });
      }
      pattern.lastIndex = 0;
    });

  return usages;
}
