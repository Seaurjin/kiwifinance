/**
 * The page behind the unsubscribe link.
 *
 * Every message carries that link, and a link that leads nowhere is worse
 * than no link: it is the one thing a person reaching for it needs to work,
 * and in most of the markets this product is aimed at it is also the law.
 *
 * It is a page of its own rather than an entry in `PAGES`, because it belongs
 * in neither the sitemap nor the footer. Nobody should arrive here from a
 * search result, and a crawler following it would be asking to be taken off a
 * list it is not on.
 *
 * It does the work with a POST from an inline script, and says what happened
 * without it: GET would let a mail client that prefetches links unsubscribe
 * somebody who never clicked, which is a real behaviour of real clients and
 * not a hypothetical.
 */

import { BRAND } from '@kiwi/brand';

export interface UnsubscribeOptions {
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
 * The inline script, as text.
 *
 * Inline because this page must work before any bundle loads and must not
 * pull one in: it is the last thing a person interacts with, and making it
 * depend on the rest of the site's JavaScript is how it quietly breaks.
 *
 * The code is read from the query string and sent as a path segment, encoded.
 * It never reaches the page's markup, so there is nothing here to escape at
 * render time and nothing a crafted link can inject.
 */
function script(apiUrl: string): string {
  return `
      var api = ${JSON.stringify(apiUrl)};
      var code = new URLSearchParams(location.search).get('code') || '';
      var status = document.getElementById('status');
      var button = document.getElementById('go');

      if (!/^[A-Z0-9]{4,16}$/.test(code.toUpperCase())) {
        status.textContent = 'That link is missing its code. Reply to any message we sent you and we will take you off by hand.';
        button.disabled = true;
      } else {
        button.addEventListener('click', function () {
          button.disabled = true;
          status.textContent = 'Working…';
          fetch(api + '/api/waitlist/' + encodeURIComponent(code.toUpperCase()) + '/unsubscribe', {
            method: 'POST',
          })
            .then(function (response) {
              if (!response.ok) throw new Error(String(response.status));
              button.hidden = true;
              status.textContent = 'Done. Your address is off the list and has been deleted. Nothing further will arrive.';
            })
            .catch(function () {
              button.disabled = false;
              status.textContent = 'That did not go through. Try once more, or reply to any message we sent you.';
            });
        });
      }`;
}

/** The whole page, as one file. */
export function unsubscribeHtml(options: UnsubscribeOptions = {}): string {
  const apiUrl = (options.apiUrl ?? '').replace(/\/+$/, '');
  const styles = (options.stylesheets ?? [])
    .map((href) => `<link rel="stylesheet" href="${escapeHtml(href)}" />`)
    .join('\n    ');

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <title>Leave the ${escapeHtml(BRAND.name)} list</title>
    <meta name="robots" content="noindex, nofollow" />
    ${styles}
  </head>
  <body>
    <main id="root" class="narrow">
      <h1>Leave the list</h1>
      <p>
        One click and your address is deleted from the ${escapeHtml(BRAND.name)} waitlist. We keep
        no record that you were on it, and nothing further will arrive.
      </p>
      <p><button id="go" type="button">Take me off the list</button></p>
      <p id="status" role="status"></p>
      <p class="fine">
        This has nothing to do with an account. If you have one, your data is untouched — delete
        it from inside the app, under <em>Your account</em>.
      </p>
    </main>
    <script>${script(apiUrl)}
    </script>
  </body>
</html>
`;
}
