/**
 * Your code, and somebody else's.
 *
 * Two jobs on one block, which is right because they are the same subject and
 * wrong to separate: here is your code to share, and here is where you type
 * the one you were sent. Splitting them puts the claim field somewhere people
 * do not look for it, and the window for using a code is the first day.
 *
 * The claim field disappears once it has been used. It cannot be used twice,
 * and leaving a dead input on the page invites somebody to try.
 */

import type { AccountStatus, KiwiClient } from '@kiwi/client';
import { useCallback, useState } from 'react';

export function Referral({
  client,
  account,
  onClaimed,
}: {
  client: KiwiClient;
  account: AccountStatus;
  onClaimed: () => void;
}) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const { referral } = account;
  const share = `${window.location.origin}/?r=${referral.code}`;

  const claim = useCallback(async () => {
    setBusy(true);
    setNote(null);
    try {
      const response = await client.claimReferral(code.trim());
      setNote(response.message);
      setCode('');
      onClaimed();
    } catch (cause) {
      setNote(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }, [client, code, onClaimed]);

  const copy = useCallback(() => {
    // Best effort. `navigator.clipboard` is absent over plain HTTP and
    // refused when the page is not focused, and neither is worth an error
    // message — the code is on screen and can be selected.
    void navigator.clipboard
      ?.writeText(share)
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      })
      .catch(() => undefined);
  }, [share]);

  return (
    <section>
      <h2>Invite someone</h2>

      <p className="note">
        You both get {referral.days} days added to your trial. If they go on to subscribe, you get
        another {referral.monthDays} days of Plus. Your code is <strong>{referral.code}</strong>.
      </p>

      <div className="danger-actions">
        <button className="quiet" onClick={copy}>
          {copied ? 'Copied' : 'Copy invite link'}
        </button>
      </div>

      {referral.claims > 0 && (
        <p className="note">
          {referral.claims} {referral.claims === 1 ? 'person has' : 'people have'} joined on your
          code — {referral.daysEarned} days earned
          {referral.daysEarned >= referral.maxDays
            ? `, which is the ${referral.maxDays}-day maximum. Your link still works.`
            : '.'}
        </p>
      )}

      {referral.payingFriends > 0 && (
        <p className="note">
          {referral.payingFriends}{' '}
          {referral.payingFriends === 1 ? 'of them subscribed' : 'of them subscribed'} — that is{' '}
          {referral.payingFriends * referral.monthDays} more days of Plus.
        </p>
      )}

      {/*
        Held days are days we owe but have not applied, which happens when a
        month is earned while this account is itself subscribed. Saying so is
        not optional: an unexplained zero where somebody expected a reward is
        a support ticket, and "we gave you nothing" is what it looks like.
      */}
      {referral.heldDays > 0 && (
        <p className="note">
          {referral.heldDays} days of Plus are waiting for you. They start the day your
          subscription ends, so none of them go to waste.
        </p>
      )}

      {!referral.claimed && (
        <div className="danger-actions">
          <input
            value={code}
            onChange={(event) => setCode(event.target.value.toUpperCase())}
            placeholder="Someone's code"
            autoComplete="off"
            aria-label="A referral code you were sent"
          />
          <button disabled={busy || code.trim().length < 4} onClick={() => void claim()}>
            {busy ? 'Checking…' : 'Use it'}
          </button>
        </div>
      )}

      {note !== null && <p className="note">{note}</p>}
    </section>
  );
}
