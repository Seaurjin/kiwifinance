/**
 * Resolving a URL to a file on disk.
 *
 * Split out of the server so it can be tested: "a request cannot reach
 * outside the directory" is a property that regresses silently and is
 * invisible in a passing deploy.
 */

import { existsSync, statSync } from 'node:fs';
import { join, normalize, resolve, sep } from 'node:path';

export interface Fs {
  exists(path: string): boolean;
  isDirectory(path: string): boolean;
}

export const realFs: Fs = {
  exists: (path) => existsSync(path),
  isDirectory: (path) => existsSync(path) && statSync(path).isDirectory(),
};

/**
 * The file a URL path names, or null if it names nothing inside `root`.
 *
 * The containment check is the point. `startsWith(root)` alone would also
 * match a sibling called `dist-old`, so the separator is part of the test.
 */
export function fileFor(root: string, urlPath: string, fs: Fs = realFs): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath.split('?')[0] ?? '/');
  } catch {
    // A malformed escape is not a path. Refusing beats guessing.
    return null;
  }

  // A NUL byte truncates a path in some filesystem calls; anything containing
  // one is refused rather than normalised.
  if (decoded.includes('\0')) return null;

  const candidate = resolve(join(root, normalize(decoded)));
  if (candidate !== root && !candidate.startsWith(root + sep)) return null;
  if (!fs.exists(candidate)) return null;

  if (fs.isDirectory(candidate)) {
    const index = join(candidate, 'index.html');
    return fs.exists(index) ? index : null;
  }
  return candidate;
}

/**
 * What to serve when the path matched no file.
 *
 * A single-page app routes in the browser, so an unknown path is the app.
 * Under /assets it is not: returning HTML for a missing script hides the real
 * error behind a syntax error in the console.
 */
export function fallbackFor(root: string, urlPath: string, fs: Fs = realFs): string | null {
  if (urlPath.startsWith('/assets/')) return null;
  return fileFor(root, '/index.html', fs);
}
