/**
 * The static file server for the two built sites.
 *
 * Node's own http and fs, because a landing page and a single-page app need
 * exactly three behaviours — serve a file, fall back to index.html, set a
 * cache header — and every package that does this also does forty other
 * things that would then be running next to the ledger.
 *
 * Usage: `node scripts/serve-static.ts <directory>`
 */

import { createReadStream, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { fallbackFor, fileFor } from './static-paths.ts';

const root = resolve(process.argv[2] ?? 'dist');
const port = Number(process.env['PORT'] ?? 8080);

if (!existsSync(root)) {
  console.error(`Nothing to serve: ${root} does not exist. Build it first.`);
  process.exit(1);
}

const TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const server = createServer((request, response) => {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { allow: 'GET, HEAD' }).end();
    return;
  }

  // A single-page app routes in the browser, so an unknown path is the app,
  // not a 404 — except under /assets, where a miss is a miss and returning
  // HTML for a missing script hides the real error.
  const path = request.url ?? '/';
  const target = fileFor(root, path) ?? fallbackFor(root, path);

  if (target === null) {
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Not found');
    return;
  }

  const hashed = target.includes(`${sep}assets${sep}`);

  response.writeHead(200, {
    'content-type': TYPES[extname(target)] ?? 'application/octet-stream',
    // Built asset names carry a content hash, so they are safe to keep
    // forever. Everything else has to be re-checked or a deploy is invisible.
    'cache-control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'strict-origin-when-cross-origin',
    'x-frame-options': 'DENY',
  });

  if (request.method === 'HEAD') {
    response.end();
    return;
  }

  createReadStream(target).pipe(response);
});

server.listen(port, '0.0.0.0', () => {
  console.log(`serving ${root} on :${port}`);
});
