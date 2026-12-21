/**
 * The page behind a shared trip link.
 *
 * Somebody posts a card into a group chat and a friend taps it. That friend
 * has no account, no app and no reason to get one yet — so this page has to
 * be the whole experience: the card, and one honest line about where it came
 * from.
 *
 * A page of its own rather than an entry in `PAGES`, and `noindex`, because
 * these URLs are shared deliberately and should not accumulate in a search
 * index. A crawler that followed one would be publishing something a person
 * chose to send to five people.
 *
 * **The card is an `<img>` pointing at the API, not markup built here.** The
 * redaction lives in one place, on the server, and a page that re-rendered
 * the report from JSON would be a second place for it to be got wrong. The
 * image is also what a messaging app's link preview will show, which is the
 * form most people will actually see.
 *
 * The token is read from the query string, validated against the shape the
 * API issues, and only ever used inside `encodeURIComponent`. It never
 * reaches this page's markup, so there is nothing here a crafted link can
 * inject.
 */

import { BRAND } from '@kiwi/brand';

export interface TripPageOptions {
  /** Where the API lives. Empty means same origin, as on the deployed site. */
  readonly apiUrl?: string;
  readonly stylesheets?: readonly string[];
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * 32 URL-safe characters, which is what the API issues.
 *
 * Checked here only so that a malformed link gets a sentence instead of a
 * broken image. The real check is the server's, and it is a lookup.
 */
export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{32}$/;

/**
 * The inline script, as text.
 *
 * Inline because this page must work before any bundle loads: it is the first
 * thing a stranger sees of the product, and making it depend on the rest of
 * the site's JavaScript is how it quietly breaks.
 *
 * Note what the error branch does *not* say. A card that was withdrawn and a
 * token that was mistyped get the same sentence, because "this existed and was
 * taken down" is a fact about the person who took it down, offered to whoever
 * still holds the URL. The reasoning is here rather than in the script,
 * because a comment inside the script is served to every reader of the page.
 */
function script(apiUrl: string): string {
  return `
      var api = ${JSON.stringify(apiUrl)};
      var token = new URLSearchParams(location.search).get('c') || '';
      var status = document.getElementById('status');
      var frame = document.getElementById('card');

      if (!${TOKEN_PATTERN.toString()}.test(token)) {
        status.textContent = 'That link is incomplete. Ask whoever sent it to share it again.';
      } else {
        var img = document.createElement('img');
        img.alt = 'A summary of what one trip cost';
        img.className = 'trip-card';
        img.addEventListener('load', function () {
          status.textContent = '';
        });
        img.addEventListener('error', function () {
          status.textContent = 'This card is not available.';
          img.remove();
        });
        img.src = api + '/api/shared/trip/' + encodeURIComponent(token) + '.svg';
        frame.appendChild(img);
      }`;
}

/** The whole page, as one file. */
export function tripHtml(options: TripPageOptions = {}): string {
  const apiUrl = (options.apiUrl ?? '').replace(/\/+$/, '');
  const styles = (options.stylesheets ?? [])
    .map((href) => `<link rel="stylesheet" href="${escapeHtml(href)}" />`)
    .join('\n    ');

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <title>A trip, in numbers</title>
    <meta name="robots" content="noindex, nofollow" />
    ${styles}
  </head>
  <body>
    <main id="root" class="narrow">
      <div id="card" class="trip-frame"></div>
      <p id="status" role="status">Loading…</p>
      <p class="fine">
        Somebody shared this from ${escapeHtml(BRAND.name)}. It shows what they chose to show and
        nothing else — no transactions, no places, and no account behind it.
      </p>
      <p><a href="/">What ${escapeHtml(BRAND.name)} is</a></p>
    </main>
    <script>${script(apiUrl)}
    </script>
  </body>
</html>
`;
}
