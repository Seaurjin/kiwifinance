/**
 * Row-level security, checked statically.
 *
 * There is no Postgres here to run the schema against, so this reads it
 * instead and asserts the properties that matter. That is worth doing on its
 * own terms: the failure mode for RLS is not a crash, it is a table that
 * quietly has no policy and returns everyone's rows to everyone. A missing
 * policy is invisible at runtime until it is a breach.
 *
 * What it cannot check: that the policies are *correct* against a live
 * database. That needs a Postgres and belongs with the first real Supabase
 * project — it is listed as such on the board.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const schema = readFileSync(
  fileURLToPath(new URL('../postgres/schema.sql', import.meta.url)),
  'utf8',
);

/** Strips `--` comments so a commented-out policy cannot pass for a real one. */
const sql = schema
  .split('\n')
  .map((line) => (line.trimStart().startsWith('--') ? '' : line))
  .join('\n');

const tables = [...sql.matchAll(/create table if not exists (\w+)/g)].map((match) => match[1]!);

/**
 * Tables that deliberately have no policy at all.
 *
 * With RLS forced and nothing granted, every ordinary role reads nothing and
 * writes nothing — which for the waitlist is exactly right: it is a list of
 * email addresses belonging to people who have no account yet, so there is no
 * owner to scope it to and nobody who should be able to enumerate it. Only
 * the service role, which bypasses RLS, touches it. The same goes for
 * `ai_usage`, which is the operator's model spend rather than anyone's data.
 *
 * `subscription` is the third: it is what the App Store said, and the only
 * writer is the billing webhook. A client reads its plan through `GET
 * /api/account`, which resolves the entitlement rather than handing over the
 * row — so a policy letting someone select their own subscription would widen
 * the surface without serving any caller that exists. A client that could
 * write here could grant itself Pro.
 *
 * `onboarding_answer` is the fourth, for the same shape of reason: one answer
 * to one question, written through the API and read back only as a count.
 *
 * `billing_customer` is the fifth: a payment processor's customer ids, joined
 * to accounts by the webhook. No client has any business reading them.
 *
 * `referral` and `referral_claim` are the last two, and they are the ones
 * where the decision looks wrong. A user's referral code is their own row, so
 * why not a policy letting them select it? Because the code is the one field
 * here designed to be passed around, and a policy that returns "the row whose
 * user_id is me" is one predicate change away from one that returns anybody's
 * code. The API hands each caller their own and nobody else's. A claim grants
 * a reward, so a client that could write one would grant itself the reward.
 *
 * `funnel_step` is the operator's view of the product: written by the API,
 * read by one route behind an admin secret. A client that could write to it
 * could inflate every number the operator makes decisions on.
 *
 * `referral_payout` and `referral_credit`: one records that a reward has been
 * granted and the other *is* the reward, in days. A client that could insert
 * into either could grant itself a year of Plus without paying for it.
 *
 * `trip_share` is the last and the odd one, because it is the only row in the
 * database designed to be read by somebody with no account. It is still
 * deny-all: the public route looks a single row up by its token, and a client
 * that could select from the table could enumerate every shared card in the
 * product, while one that could insert could publish somebody else's ledger.
 */
const DENY_ALL = new Set([
  'waitlist',
  'ai_usage',
  'subscription',
  'onboarding_answer',
  'billing_customer',
  'referral',
  'referral_claim',
  'referral_payout',
  'referral_credit',
  'trip_share',
  'funnel_step',
]);

describe('the Postgres schema', () => {
  it('declares the tables the local schema has', () => {
    expect(tables).toEqual(
      expect.arrayContaining([
        'ledger',
        'account',
        'category',
        'merchant',
        'provenance',
        'txn',
        'category_rule',
        'budget',
        'event_log',
        'saved_report',
        'mcp_access_log',
        'fx_rate_cache',
        'waitlist',
        'ai_usage',
        'subscription',
        'onboarding_answer',
        'billing_customer',
        'referral',
        'referral_claim',
        'referral_payout',
        'referral_credit',
        'trip_share',
        'funnel_step',
      ]),
    );
  });

  it.each(tables)('%s has row-level security enabled', (table) => {
    expect(sql).toContain(`alter table ${table} enable row level security;`);
  });

  it.each(tables)('%s has row-level security forced, not merely enabled', (table) => {
    // Without `force`, the table's owning role is exempt — and that is the
    // role a server-side query runs as.
    expect(sql).toContain(`alter table ${table} force row level security;`);
  });

  it.each(tables)('%s has at least one policy, or none on purpose', (table) => {
    const policies = [...sql.matchAll(/create policy \w+ on (\w+)/g)].map((match) => match[1]);
    if (DENY_ALL.has(table)) {
      // Adding one here should be a decision somebody argues for, not a
      // tidy-up that silently opens an email list.
      expect(policies).not.toContain(table);
    } else {
      expect(policies).toContain(table);
    }
  });

  it('scopes every policy to the signed-in user, never to a constant', () => {
    const policies = [...sql.matchAll(/create policy [\s\S]*?;/g)].map((match) => match[0]);
    expect(policies.length).toBeGreaterThan(10);
    for (const policy of policies) {
      expect(policy, policy.slice(0, 80)).toMatch(/auth\.uid\(\)|owns_ledger|auth\.role\(\)/);
    }
  });

  it('reaches ownership through the ledger, so there is one place to get it wrong', () => {
    // Only `ledger` names owner_id directly; everything else goes through the
    // shared predicate.
    const direct = [...sql.matchAll(/create policy (\w+) on (\w+)[\s\S]*?;/g)].filter((match) =>
      match[0].includes('owner_id = auth.uid()'),
    );
    expect(direct.map((match) => match[2])).toEqual(['ledger', 'ledger', 'ledger']);
  });

  it('keeps the append-only tables append-only', () => {
    for (const table of ['event_log', 'mcp_access_log']) {
      expect(sql).toContain(`create policy ${table}_owner_select on ${table} for select`);
      expect(sql).toContain(`create policy ${table}_owner_insert on ${table} for insert`);
      expect(sql).not.toContain(`on ${table} for update`);
      expect(sql).not.toContain(`on ${table} for delete`);
    }
  });

  /**
   * Both of these were found by applying this schema to a real Supabase
   * project: the index was rejected outright, and the function drew a security
   * advisory. Neither is visible without a Postgres, so they are pinned here.
   */
  it('pins owns_ledger to a search_path it does not get to choose', () => {
    const definition = /create or replace function owns_ledger[\s\S]*?\$\$/.exec(sql)?.[0] ?? '';
    expect(definition).not.toBe('');
    expect(definition).toMatch(/set search_path = public, auth/);
  });

  it('indexes the model spend on an immutable expression', () => {
    const index = /create index if not exists ai_usage_by_month[\s\S]*?;/.exec(sql)?.[0] ?? '';
    expect(index).not.toBe('');
    // date_trunc(text, timestamptz) is STABLE, so Postgres refuses it in an
    // index; the cast to a plain timestamp is what makes it immutable.
    expect(index).toMatch(/at at time zone 'UTC'/);
  });

  it('grants no delete anywhere, because nothing is hard deleted', () => {
    expect(sql).not.toMatch(/for delete/);
  });
});
