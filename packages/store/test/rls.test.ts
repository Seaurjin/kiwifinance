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

  it.each(tables)('%s has at least one policy', (table) => {
    const policies = [...sql.matchAll(/create policy \w+ on (\w+)/g)].map((match) => match[1]);
    expect(policies).toContain(table);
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

  it('grants no delete anywhere, because nothing is hard deleted', () => {
    expect(sql).not.toMatch(/for delete/);
  });
});
