/**
 * The one property worth a test in a static file server: a request cannot
 * reach outside the directory it is given.
 */

import { fallbackFor, fileFor, type Fs } from '../static-paths.ts';
import { describe, expect, it } from 'vitest';

const ROOT = '/srv/dist';

/** Everything under the root exists; `/assets` is the only directory. */
const fs: Fs = {
  exists: (path) =>
    path === ROOT ||
    path === `${ROOT}/index.html` ||
    path === `${ROOT}/assets` ||
    path === `${ROOT}/assets/app.js` ||
    path === '/etc/passwd',
  isDirectory: (path) => path === ROOT || path === `${ROOT}/assets`,
};

describe('resolving a path', () => {
  it('serves a file that is there', () => {
    expect(fileFor(ROOT, '/assets/app.js', fs)).toBe(`${ROOT}/assets/app.js`);
  });

  it('serves index.html for the root', () => {
    expect(fileFor(ROOT, '/', fs)).toBe(`${ROOT}/index.html`);
  });

  it('ignores the query string', () => {
    expect(fileFor(ROOT, '/assets/app.js?v=2', fs)).toBe(`${ROOT}/assets/app.js`);
  });

  it('returns nothing for a file that is not there', () => {
    expect(fileFor(ROOT, '/assets/missing.js', fs)).toBeNull();
  });
});

describe('a request cannot leave the directory', () => {
  it.each([
    '/../../etc/passwd',
    '/..%2f..%2fetc%2fpasswd',
    '/%2e%2e%2f%2e%2e%2fetc%2fpasswd',
    '/assets/../../../etc/passwd',
    '/./../etc/passwd',
  ])('%s resolves to nothing', (path) => {
    expect(fileFor(ROOT, path, fs)).toBeNull();
  });

  it('refuses a malformed escape rather than guessing at it', () => {
    expect(fileFor(ROOT, '/%', fs)).toBeNull();
    expect(fileFor(ROOT, '/%zz', fs)).toBeNull();
  });

  it('refuses a NUL byte, which truncates a path further down', () => {
    expect(fileFor(ROOT, '/index.html%00.png', fs)).toBeNull();
  });

  it('does not match a sibling directory that starts with the same name', () => {
    // `startsWith(root)` alone would serve /srv/dist-old/secret.
    const sibling: Fs = {
      exists: (path) => path === '/srv/dist-old/secret' || fs.exists(path),
      isDirectory: fs.isDirectory,
    };
    expect(fileFor(ROOT, '/../dist-old/secret', sibling)).toBeNull();
  });
});

describe('what happens when nothing matched', () => {
  it('falls back to the app, because it routes in the browser', () => {
    expect(fallbackFor(ROOT, '/reports/march', fs)).toBe(`${ROOT}/index.html`);
  });

  it('does not fall back under /assets, where a miss is a miss', () => {
    // HTML in place of a missing script hides the real error behind a syntax
    // error in the console.
    expect(fallbackFor(ROOT, '/assets/missing.js', fs)).toBeNull();
  });
});
