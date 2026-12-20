/**
 * The landing page.
 *
 * One script, no framework: it has to open fast on a phone from a link
 * somebody shared, and there is nothing here that needs a render tree.
 *
 * The page makes one claim and then proves it rather than illustrating it —
 * what the product does with a receipt is the whole pitch, so the three
 * principles are stated as constraints, not features.
 */

import { BRAND } from '@kiwi/brand';

const API = (import.meta.env['VITE_API_URL'] as string | undefined) ?? '';

/** A referral code arrives as ?r=CODE and is kept across the submit. */
const referredBy = new URLSearchParams(window.location.search).get('r')?.toUpperCase() ?? '';

const root = document.querySelector<HTMLElement>('#root')!;

/**
 * Which page somebody joined from.
 *
 * The same form is on the home page and on every segment page, and the only
 * way to know which of them is worth writing more of is to record it. The
 * server clamps this to a slug, so it is sent as one.
 */
function sourceOfThisPage(): string {
  const path = window.location.pathname.replace(/^\/+|\/+$/g, '');
  return path === '' ? 'landing' : path;
}

const PRINCIPLES = [
  {
    title: 'Numbers never come from the model',
    body: 'An AI chooses which figures to compute. A deterministic engine computes them, and every number on screen opens onto the transactions behind it.',
  },
  {
    title: 'Multi-currency from the first row',
    body: 'Each transaction stores what you paid, the rate at the time, and what that was in your own currency. A yen has no cents and nothing here assumes it does.',
  },
  {
    title: 'Your data is yours',
    body: 'Export everything, any time, with no paywall. Connect your own Claude or ChatGPT over MCP and it reads only what you allow — read-only unless you say otherwise.',
  },
];

function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (character) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character] ?? character,
  );
}

function render(): void {
  root.innerHTML = `
    <header class="hero">
      <p class="eyebrow">${escapeHtml(BRAND.name)}</p>
      <h1>Record it in one tap.<br />Ask anything. Take it anywhere.</h1>
      <p class="lede">
        Share a receipt into ${escapeHtml(BRAND.shortName)} and it is read, checked and waiting for
        you to confirm. Ask for a report in a sentence and the engine computes it — the words
        around the figures are checked against the figures.
      </p>

      <form id="join" novalidate>
        <input
          id="email"
          type="email"
          inputmode="email"
          autocomplete="email"
          placeholder="you@example.com"
          aria-label="Email address"
          required
        />
        <button type="submit" id="submit">Join the waitlist</button>
      </form>
      <p class="fine" id="status">
        ${referredBy === '' ? 'No spam, one email when it opens.' : `Invited by a friend — code ${escapeHtml(referredBy)}.`}
      </p>
    </header>

    <section class="principles">
      ${PRINCIPLES.map(
        (principle) => `
          <article>
            <h2>${escapeHtml(principle.title)}</h2>
            <p>${escapeHtml(principle.body)}</p>
          </article>`,
      ).join('')}
    </section>

    <footer>
      <p>${escapeHtml(BRAND.name)} · iOS and web · built in the open</p>
    </footer>
  `;

  attachJoinForm();
}

/**
 * Wire up whichever join form is on the page.
 *
 * There are two kinds of page here: this one, rendered by the script, and the
 * segment pages, which are static HTML generated at build time and already
 * carry the same form in their markup. Both end up here.
 */
function attachJoinForm(): void {
  document.querySelector<HTMLFormElement>('#join')?.addEventListener('submit', (event) => {
    event.preventDefault();
    void join();
  });
}

async function join(): Promise<void> {
  const email = document.querySelector<HTMLInputElement>('#email')!.value.trim();
  const button = document.querySelector<HTMLButtonElement>('#submit')!;
  const status = document.querySelector<HTMLParagraphElement>('#status')!;

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    status.textContent = 'That does not look like an email address.';
    status.className = 'fine warn';
    return;
  }

  button.disabled = true;
  button.textContent = 'Joining…';

  try {
    const response = await fetch(`${API}/api/waitlist`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email,
        ...(referredBy === '' ? {} : { referredBy }),
        source: sourceOfThisPage(),
      }),
    });

    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { message?: string };
      throw new Error(body.message ?? `The server answered ${response.status}.`);
    }

    const { code, position, referrals } = (await response.json()) as {
      code: string;
      position: number;
      referrals: number;
    };

    showJoined(code, position, referrals);
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : String(error);
    status.className = 'fine warn';
    button.disabled = false;
    button.textContent = 'Join the waitlist';
  }
}

/**
 * The share link is the whole referral mechanism: a URL with their code in
 * it. No account, nothing to log into, and the code reveals nothing about
 * anyone — not even whether the person who shared it is still on the list.
 */
function showJoined(code: string, position: number, referrals: number): void {
  const link = `${window.location.origin}/?r=${code}`;

  document.querySelector<HTMLFormElement>('#join')!.outerHTML = `
    <div class="joined">
      <p class="position">You are number <strong>${position}</strong> in line.</p>
      <p>Move up by sharing this link. ${referrals === 0 ? 'Nobody has used it yet.' : `${referrals} ${referrals === 1 ? 'person has' : 'people have'} used it.`}</p>
      <div class="share">
        <input id="link" readonly value="${escapeHtml(link)}" aria-label="Your invite link" />
        <button id="copy" type="button">Copy</button>
      </div>
    </div>
  `;

  document.querySelector<HTMLParagraphElement>('#status')!.remove();

  document.querySelector<HTMLButtonElement>('#copy')!.addEventListener('click', () => {
    const input = document.querySelector<HTMLInputElement>('#link')!;
    input.select();
    void navigator.clipboard?.writeText(link).catch(() => {
      // Clipboard access can be refused; the field is selected either way, so
      // the fallback is the one everybody already knows.
    });
    document.querySelector<HTMLButtonElement>('#copy')!.textContent = 'Copied';
  });
}

/**
 * A segment page arrives with its content already in the markup — it has to,
 * because something that does not run the script is the whole audience for it
 * — so the script must not paint over it. The form it carries is the tell.
 */
if (document.querySelector('#join') === null) {
  render();
} else {
  attachJoinForm();
}
