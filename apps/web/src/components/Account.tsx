/**
 * The account section: the plan, and the way out.
 *
 * The iOS app has both already. The two should match, and not because App
 * Review asks — it asks about the iOS app only. They should match because the
 * web app is the same product to the person using it, and "you can delete your
 * account, but only on a phone" is the kind of answer that makes somebody
 * wonder what else is only true somewhere else.
 *
 * Deletion asks for the word to be typed. A destructive button on a page
 * reached by accident loses a year of records, and a `confirm()` dialog is
 * dismissed without reading. The figures and the plan come from the server,
 * which is what will enforce them.
 */

import { BRAND } from '@kiwi/brand';
import type { AccountStatus, KiwiClient } from '@kiwi/client';
import { useCallback, useState } from 'react';

const PHRASE = 'delete';

/**
 * Where the policy pages live.
 *
 * Configuration rather than a constant: the landing site runs on pages.dev
 * until the domain is pointed at it, and a Privacy link that 404s is worse on
 * an account page than anywhere else on the site.
 */
const SITE = (
  (import.meta.env['VITE_SITE_URL'] as string | undefined) ?? `https://${BRAND.domain}`
).replace(/\/+$/, '');

export function AccountSection({
  client,
  account,
  onDeleted,
}: {
  client: KiwiClient;
  account: AccountStatus | null;
  onDeleted: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);

  const confirmed = typed.trim().toLowerCase() === PHRASE;

  const run = useCallback(async () => {
    setBusy(true);
    setResult(null);
    try {
      const response = await client.deleteAccount();
      setResult(response.message);
      setOpen(false);
      setTyped('');
      onDeleted();
    } catch (cause) {
      setResult(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }, [client, onDeleted]);

  return (
    <section>
      <h2>Your account</h2>

      {account !== null && (
        <p className="note">
          {account.onTrial
            ? `Trial — ${account.trialDaysLeft} ${account.trialDaysLeft === 1 ? 'day' : 'days'} left.`
            : account.plan === 'free'
              ? 'Free plan.'
              : `${account.plan === 'plus' ? 'Plus' : 'Pro'}.`}{' '}
          {account.usage.aiCapturesRemaining === null
            ? 'Unlimited AI capture.'
            : `${account.usage.aiCapturesRemaining} AI captures left this month. Manual entry is unlimited.`}
        </p>
      )}

      {!open ? (
        <button className="quiet" onClick={() => setOpen(true)}>
          Delete my account
        </button>
      ) : (
        <div className="danger">
          <p>
            This removes every transaction, report and setting from {BRAND.shortName}’s servers. It
            cannot be undone.
          </p>
          <p className="note">
            If you only want your data, export it first — export works on every plan, including
            after this. Your sign-in itself is held by Apple or your email provider, not by us.
          </p>

          <input
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            placeholder={`Type ${PHRASE} to confirm`}
            autoComplete="off"
            aria-label={`Type ${PHRASE} to confirm deleting your account`}
          />

          <div className="danger-actions">
            <button disabled={!confirmed || busy} onClick={() => void run()}>
              {busy ? 'Deleting…' : 'Delete everything'}
            </button>
            <button
              className="quiet"
              disabled={busy}
              onClick={() => {
                setOpen(false);
                setTyped('');
              }}
            >
              Keep my account
            </button>
          </div>
        </div>
      )}

      {result !== null && <p className="note">{result}</p>}

      <p className="note">
        <a href={`${SITE}/privacy/`} target="_blank" rel="noreferrer">
          Privacy policy
        </a>{' '}
        ·{' '}
        <a href={`${SITE}/terms/`} target="_blank" rel="noreferrer">
          Terms of use
        </a>
      </p>
    </section>
  );
}
