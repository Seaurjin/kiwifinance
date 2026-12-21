-- Kiwi Finance — the synced ledger (Postgres, on Supabase).
--
-- The SQLite schema in @kiwi/ledger is the local-first copy and stays the
-- source of truth for shape. This is the same shape in Postgres, plus the one
-- thing a shared database needs and a single-user file does not: row-level
-- security.
--
-- Two rules hold throughout.
--
--   1. **Every table has RLS enabled AND forced.** Enabling alone leaves the
--      table's owning role exempt, which is exactly the role a careless
--      server-side query runs as. `force` closes that.
--
--   2. **Ownership is reached through the ledger.** Only `ledger` carries an
--      owner; every other table proves itself by its `ledger_id`. One place
--      to check means one place to get wrong, and `rls.test.ts` fails the
--      build if a table is ever added without a policy.
--
-- The service role bypasses RLS by design (Supabase grants it `bypassrls`).
-- It is for migrations and for the FX cache writer, never for serving a user
-- request: a request runs as the user, under these policies.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table if not exists ledger (
  id                  uuid primary key default gen_random_uuid(),
  owner_id            uuid not null references auth.users(id) on delete cascade,
  name                text not null,
  base_currency       char(3) not null,
  reporting_currency  char(3),
  created_at          timestamptz not null default now(),
  deleted_at          timestamptz
);

create index if not exists ledger_owner_idx on ledger(owner_id) where deleted_at is null;

create table if not exists account (
  id                    uuid primary key default gen_random_uuid(),
  ledger_id             uuid not null references ledger(id) on delete cascade,
  name                  text not null,
  type                  text not null check (type in ('cash','debit','credit','savings')),
  currency              char(3) not null,
  opening_balance_minor bigint not null default 0,
  archived_at           timestamptz,
  deleted_at            timestamptz
);

create index if not exists account_by_ledger on account(ledger_id) where deleted_at is null;

-- `ledger_id` is nullable: a null row is a shared starter category, readable
-- by everyone and writable by no one.
create table if not exists category (
  id         uuid primary key default gen_random_uuid(),
  ledger_id  uuid references ledger(id) on delete cascade,
  parent_id  uuid references category(id),
  name       text not null,
  kind       text not null check (kind in ('expense','income')),
  essential  boolean not null default false,
  deleted_at timestamptz
);

create index if not exists category_by_parent on category(parent_id) where deleted_at is null;

create table if not exists merchant (
  id                  uuid primary key default gen_random_uuid(),
  ledger_id           uuid not null references ledger(id) on delete cascade,
  normalized_name     text not null,
  display_name        text not null,
  default_category_id uuid references category(id),
  deleted_at          timestamptz
);

create unique index if not exists merchant_unique_name
  on merchant(ledger_id, normalized_name) where deleted_at is null;

create table if not exists provenance (
  id           uuid primary key default gen_random_uuid(),
  ledger_id    uuid not null references ledger(id) on delete cascade,
  kind         text not null check (kind in ('screenshot','photo','email','api','voice','bank')),
  ref          text not null,
  captured_at  timestamptz not null,
  extracted_by text,
  deleted_at   timestamptz
);

create index if not exists provenance_by_ledger on provenance(ledger_id) where deleted_at is null;

create table if not exists txn (
  id                uuid primary key default gen_random_uuid(),
  ledger_id         uuid not null references ledger(id) on delete cascade,
  account_id        uuid not null references account(id),
  kind              text not null
                      check (kind in ('expense','income','transfer','fx_trade','adjustment')),
  date              date not null,

  -- Frozen FX columns. Written once, never recomputed (FR-LED-01/02/03).
  -- `numeric` rather than float for the rate: a stored base amount has to be
  -- reproducible from it exactly.
  amount_minor      bigint not null,
  currency          char(3) not null,
  fx_rate           numeric(20, 10) not null check (fx_rate > 0),
  fx_rate_source    text not null
                      check (fx_rate_source in ('card_statement','ecb','provider','manual')),
  fx_as_of          date not null,
  base_amount_minor bigint not null,
  base_currency     char(3) not null,

  category_id       uuid references category(id),
  merchant_id       uuid references merchant(id),
  merchant_name     text,
  note              text,
  tags              jsonb not null default '[]'::jsonb,

  link_id           uuid,
  parent_id         uuid references txn(id),

  source            text not null
                      check (source in ('manual','screenshot','photo','voice','email','api','bank')),
  source_hash       text,
  ai_confidence     real check (ai_confidence is null or (ai_confidence between 0 and 1)),
  provenance_id     uuid references provenance(id),
  status            text not null default 'confirmed'
                      check (status in ('confirmed','pending_review')),

  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  deleted_at        timestamptz,

  constraint txn_expense_sign check (kind <> 'expense' or amount_minor <= 0),
  constraint txn_income_sign  check (kind <> 'income'  or amount_minor >= 0),
  constraint txn_same_currency_rate
    check (currency <> base_currency or (fx_rate = 1 and amount_minor = base_amount_minor)),
  constraint txn_linked_pairs
    check (kind not in ('transfer','fx_trade') or link_id is not null)
);

create index if not exists txn_by_date     on txn(ledger_id, date)        where deleted_at is null;
create index if not exists txn_by_category on txn(ledger_id, category_id) where deleted_at is null;
create index if not exists txn_by_account  on txn(ledger_id, account_id)  where deleted_at is null;
create index if not exists txn_by_status   on txn(ledger_id, status)      where deleted_at is null;
create index if not exists txn_by_link     on txn(link_id)                where link_id is not null;

-- Re-importing the same screenshot must not create a second row (FR-CAP-12).
create unique index if not exists txn_source_hash_unique
  on txn(ledger_id, source_hash) where source_hash is not null and deleted_at is null;

create table if not exists category_rule (
  id          uuid primary key default gen_random_uuid(),
  ledger_id   uuid not null references ledger(id) on delete cascade,
  match_type  text not null
                check (match_type in ('merchant_exact','merchant_contains','note_contains')),
  pattern     text not null,
  category_id uuid not null references category(id),
  priority    integer not null default 0,
  created_at  timestamptz not null default now(),
  deleted_at  timestamptz
);

create index if not exists rule_by_ledger
  on category_rule(ledger_id, priority desc) where deleted_at is null;

create table if not exists budget (
  id             uuid primary key default gen_random_uuid(),
  ledger_id      uuid not null references ledger(id) on delete cascade,
  category_id    uuid references category(id),
  period_type    text not null default 'monthly' check (period_type = 'monthly'),
  amount_minor   bigint not null check (amount_minor >= 0),
  currency       char(3) not null,
  effective_from text not null,
  deleted_at     timestamptz
);

create index if not exists budget_by_ledger on budget(ledger_id) where deleted_at is null;

-- Append-only. Nothing in the application ever updates or deletes here, and
-- the policies below say so rather than relying on it.
create table if not exists event_log (
  id        uuid primary key default gen_random_uuid(),
  ledger_id uuid not null references ledger(id) on delete cascade,
  entity    text not null check (entity in ('transaction','account','category','budget','rule')),
  entity_id uuid not null,
  op        text not null check (op in ('create','update','soft_delete','restore')),
  payload   jsonb not null,
  at        timestamptz not null default now()
);

create index if not exists event_by_entity on event_log(entity, entity_id, at);

create table if not exists saved_report (
  id         uuid primary key default gen_random_uuid(),
  ledger_id  uuid not null references ledger(id) on delete cascade,
  name       text not null,
  spec       jsonb not null,
  created_by text not null,
  created_at timestamptz not null default now(),
  deleted_at timestamptz
);

create index if not exists saved_report_by_ledger
  on saved_report(ledger_id) where deleted_at is null;

-- Every read an outside AI makes (FR-OPN-07). Append-only.
create table if not exists mcp_access_log (
  id         uuid primary key default gen_random_uuid(),
  ledger_id  uuid not null references ledger(id) on delete cascade,
  client     text not null,
  tool       text not null,
  scope      text not null check (scope in ('read','write')),
  summary    text not null,
  row_count  integer not null default 0,
  at         timestamptz not null default now()
);

create index if not exists mcp_access_by_ledger on mcp_access_log(ledger_id, at desc);

-- Reference data, owned by nobody: historical rates are the same fact for
-- every user. Readable by anyone signed in, written only by the service role.
create table if not exists fx_rate_cache (
  from_currency char(3) not null,
  to_currency   char(3) not null,
  as_of         date not null,
  rate          numeric(20, 10) not null check (rate > 0),
  source        text not null,
  fetched_at    timestamptz not null default now(),
  primary key (from_currency, to_currency, as_of, source)
);

-- ---------------------------------------------------------------------------
-- Row-level security
--
-- `enable` turns policies on for ordinary roles; `force` applies them to the
-- table's owner as well. Both, on every table, every time.
-- ---------------------------------------------------------------------------

alter table ledger enable row level security;
alter table ledger force row level security;

create policy ledger_owner_select on ledger for select using (owner_id = auth.uid());
create policy ledger_owner_insert on ledger for insert with check (owner_id = auth.uid());
create policy ledger_owner_update on ledger for update
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());
-- No delete policy: rows are soft-deleted (FR-LED-12), so nothing is removed.

-- One predicate, reused by every child table.
--
-- `set search_path` is not decoration. Without it the function resolves `ledger`
-- and `auth.uid()` against whatever search_path the caller happens to have, so
-- anyone able to set their own search_path could point `ledger` at a table they
-- control and make this predicate return true. Supabase's own advisor flags the
-- function without it.
create or replace function owns_ledger(target uuid) returns boolean
language sql stable security invoker
set search_path = public, auth as $$
  select exists (select 1 from ledger where ledger.id = target and ledger.owner_id = auth.uid());
$$;

alter table account enable row level security;
alter table account force row level security;
create policy account_owner_select on account for select using (owns_ledger(ledger_id));
create policy account_owner_insert on account for insert with check (owns_ledger(ledger_id));
create policy account_owner_update on account for update
  using (owns_ledger(ledger_id)) with check (owns_ledger(ledger_id));

alter table category enable row level security;
alter table category force row level security;
-- A null ledger_id is a shared starter category: everyone reads it, nobody
-- edits it.
create policy category_owner_select on category for select
  using (ledger_id is null or owns_ledger(ledger_id));
create policy category_owner_insert on category for insert
  with check (ledger_id is not null and owns_ledger(ledger_id));
create policy category_owner_update on category for update
  using (ledger_id is not null and owns_ledger(ledger_id))
  with check (ledger_id is not null and owns_ledger(ledger_id));

alter table merchant enable row level security;
alter table merchant force row level security;
create policy merchant_owner_select on merchant for select using (owns_ledger(ledger_id));
create policy merchant_owner_insert on merchant for insert with check (owns_ledger(ledger_id));
create policy merchant_owner_update on merchant for update
  using (owns_ledger(ledger_id)) with check (owns_ledger(ledger_id));

alter table provenance enable row level security;
alter table provenance force row level security;
create policy provenance_owner_select on provenance for select using (owns_ledger(ledger_id));
create policy provenance_owner_insert on provenance for insert with check (owns_ledger(ledger_id));
create policy provenance_owner_update on provenance for update
  using (owns_ledger(ledger_id)) with check (owns_ledger(ledger_id));

alter table txn enable row level security;
alter table txn force row level security;
create policy txn_owner_select on txn for select using (owns_ledger(ledger_id));
create policy txn_owner_insert on txn for insert with check (owns_ledger(ledger_id));
create policy txn_owner_update on txn for update
  using (owns_ledger(ledger_id)) with check (owns_ledger(ledger_id));

alter table category_rule enable row level security;
alter table category_rule force row level security;
create policy category_rule_owner_select on category_rule for select using (owns_ledger(ledger_id));
create policy category_rule_owner_insert on category_rule for insert with check (owns_ledger(ledger_id));
create policy category_rule_owner_update on category_rule for update
  using (owns_ledger(ledger_id)) with check (owns_ledger(ledger_id));

alter table budget enable row level security;
alter table budget force row level security;
create policy budget_owner_select on budget for select using (owns_ledger(ledger_id));
create policy budget_owner_insert on budget for insert with check (owns_ledger(ledger_id));
create policy budget_owner_update on budget for update
  using (owns_ledger(ledger_id)) with check (owns_ledger(ledger_id));

-- Append-only: select and insert only, so a trail cannot be rewritten by the
-- account it is a trail of.
alter table event_log enable row level security;
alter table event_log force row level security;
create policy event_log_owner_select on event_log for select using (owns_ledger(ledger_id));
create policy event_log_owner_insert on event_log for insert with check (owns_ledger(ledger_id));

alter table saved_report enable row level security;
alter table saved_report force row level security;
create policy saved_report_owner_select on saved_report for select using (owns_ledger(ledger_id));
create policy saved_report_owner_insert on saved_report for insert with check (owns_ledger(ledger_id));
create policy saved_report_owner_update on saved_report for update
  using (owns_ledger(ledger_id)) with check (owns_ledger(ledger_id));

alter table mcp_access_log enable row level security;
alter table mcp_access_log force row level security;
create policy mcp_access_log_owner_select on mcp_access_log for select using (owns_ledger(ledger_id));
create policy mcp_access_log_owner_insert on mcp_access_log for insert with check (owns_ledger(ledger_id));

-- Shared reference data. Readable by anyone signed in; written by the service
-- role, which bypasses RLS and therefore needs no policy.
alter table fx_rate_cache enable row level security;
alter table fx_rate_cache force row level security;
create policy fx_rate_cache_read on fx_rate_cache for select using (auth.role() = 'authenticated');

-- ---------------------------------------------------------------------------
-- The waitlist
--
-- The one table with no ledger behind it: these are people who do not have an
-- account yet, so ownership cannot be the rule. Nothing may read it through
-- the API's user token — the only reader is the service role, which bypasses
-- RLS. A policy that let anyone select would hand out the whole email list.
-- ---------------------------------------------------------------------------

create table if not exists waitlist (
  id               uuid primary key default gen_random_uuid(),
  -- Arrival order, for the position somebody is told. A timestamp alone ties
  -- when two people join in the same millisecond, and the id is random.
  ordinal          bigserial not null,
  email            text not null,
  referral_code    text not null,
  referred_by_code text,
  source           text,
  created_at       timestamptz not null default now(),
  invited_at       timestamptz
);

create unique index if not exists waitlist_email_unique on waitlist(lower(email));
create unique index if not exists waitlist_code_unique on waitlist(referral_code);
create index if not exists waitlist_referred_by on waitlist(referred_by_code);

alter table waitlist enable row level security;
alter table waitlist force row level security;

-- Deliberately no policy at all: with RLS forced and nothing granted, every
-- ordinary role reads nothing and writes nothing. Joining goes through the
-- API, which runs as the service role for this one table, so the list cannot
-- be enumerated by anyone holding an anon key.

-- ---------------------------------------------------------------------------
-- What the models have cost
--
-- Not a user's data: it is the operator's spend, recorded per user so one
-- account cannot spend the month's budget on its own. Nobody reads it through
-- an API token, so it has RLS forced and no policy, like the waitlist.
-- ---------------------------------------------------------------------------

create table if not exists ai_usage (
  id         uuid primary key default gen_random_uuid(),
  user_id    text not null,
  task       text not null,
  provider   text not null,
  model      text not null,
  cost_micro bigint not null default 0,
  at         timestamptz not null default now()
);

-- `at at time zone 'UTC'` is required, not stylistic: date_trunc(text, timestamptz)
-- is STABLE, because its answer depends on the session's TimeZone, and Postgres
-- refuses a non-immutable expression in an index. Converting to a plain
-- timestamp first selects date_trunc(text, timestamp), which is IMMUTABLE — and
-- UTC is also the month the budget guard counts in, so the index matches the
-- query rather than merely compiling.
create index if not exists ai_usage_by_month
  on ai_usage(date_trunc('month', at at time zone 'UTC'));
create index if not exists ai_usage_by_user on ai_usage(user_id, at);

alter table ai_usage enable row level security;
alter table ai_usage force row level security;

-- Deliberately no policy: only the service role reads this.

-- What the store says a user has bought; see the SQLite schema for why the
-- app is never asked. Row-level security is on and there is no policy: only
-- the API's service role writes here, and a client reads its own entitlement
-- through the API, which resolves it rather than handing over the row.
create table if not exists subscription (
  user_id       uuid primary key references auth.users(id) on delete cascade,
  plan          text not null default 'free',
  expires_at    timestamptz,
  trial_ends_at timestamptz,
  grace         boolean not null default false,
  updated_at    timestamptz not null default now()
);

alter table subscription enable row level security;
alter table subscription force row level security;

-- One answer to one question, asked once at onboarding; see the SQLite schema.
-- Deny-all like the waitlist: it is read back as a count by the operator, and
-- there is no client that needs to select from it.
create table if not exists onboarding_answer (
  user_id  uuid not null references auth.users(id) on delete cascade,
  question text not null,
  answer   text not null,
  at       timestamptz not null default now(),
  primary key (user_id, question)
);

alter table onboarding_answer enable row level security;
alter table onboarding_answer force row level security;

-- Which Stripe customer is which account; see the SQLite schema for why the
-- row has to exist at all. Deny-all: only the webhook route writes it, and no
-- client has any business reading a processor's customer ids.
create table if not exists billing_customer (
  provider    text not null,
  customer_id text not null,
  user_id     uuid not null references auth.users(id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (provider, customer_id)
);

create index if not exists billing_customer_by_user on billing_customer(user_id);

alter table billing_customer enable row level security;
alter table billing_customer force row level security;

-- A user's own referral code; see the SQLite schema.
--
-- Deny-all although it is the user's own row, which looks wrong and is not: a
-- policy allowing a user to select their own row would also have to be
-- written so that it cannot be used to look up somebody else's code, and a
-- code is the one field here that is designed to be passed around. The API
-- reads it for the owner and hands back only theirs.
create table if not exists referral (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  code       text not null,
  created_at timestamptz not null default now()
);

create unique index if not exists referral_code_unique on referral(code);

alter table referral enable row level security;
alter table referral force row level security;

-- Who came in on whose code; see the SQLite schema. Deny-all: a reward is
-- granted by the server and a client that could write here would grant itself
-- one.
create table if not exists referral_claim (
  user_id uuid primary key references auth.users(id) on delete cascade,
  code    text not null,
  at      timestamptz not null default now()
);

create index if not exists referral_claim_by_code on referral_claim(code);

alter table referral_claim enable row level security;
alter table referral_claim force row level security;

-- A month earned because somebody brought a paying customer; see the SQLite
-- schema. The primary key is the payer, which is what makes "pay out once" a
-- property of the schema rather than of a check a redelivered webhook can
-- slip past. Deny-all: this row is granted access, and a client that could
-- write it could grant itself a year.
create table if not exists referral_payout (
  payer_user_id    uuid primary key references auth.users(id) on delete cascade,
  referrer_user_id uuid not null references auth.users(id) on delete cascade,
  days             integer not null,
  at               timestamptz not null default now()
);

create index if not exists referral_payout_referrer on referral_payout(referrer_user_id);

alter table referral_payout enable row level security;
alter table referral_payout force row level security;

-- Days of Plus granted by Kiwi and not yet spent; see the SQLite schema for
-- why they are held rather than applied. Deny-all, for the same reason: it is
-- an entitlement, and the server is the only thing that may write one.
create table if not exists referral_credit (
  user_id uuid primary key references auth.users(id) on delete cascade,
  granted integer not null default 0,
  spent   integer not null default 0
);

alter table referral_credit enable row level security;
alter table referral_credit force row level security;

-- A shared trip card; see the SQLite schema for why the token is the primary
-- key and why the row holds a period rather than a report. Deny-all: it is
-- read by one public route that looks a row up by its token, and a client
-- that could select from the table could enumerate every shared card in the
-- product. A client that could insert could publish somebody else's ledger.
create table if not exists trip_share (
  token      text primary key,
  user_id    uuid not null references auth.users(id) on delete cascade,
  ledger_id  uuid not null references ledger(id) on delete cascade,
  name       text not null,
  from_date  date not null,
  to_date    date not null,
  show_title      boolean not null default false,
  show_dates      boolean not null default false,
  show_merchants  boolean not null default false,
  show_categories boolean not null default false,
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);

create index if not exists trip_share_owner on trip_share(user_id);

alter table trip_share enable row level security;
alter table trip_share force row level security;

-- How far each account got; see the SQLite schema for the shape and why it is
-- that shape. Deny-all: it is the operator's view of the product, written by
-- the API and read by one route behind an admin secret. No client has any
-- reason to select from it, and a client that could write to it could inflate
-- every number the operator makes decisions on.
create table if not exists funnel_step (
  user_id uuid not null references auth.users(id) on delete cascade,
  step    text not null,
  on_day  date not null,
  primary key (user_id, step)
);

create index if not exists funnel_step_by_step on funnel_step(step, on_day);

alter table funnel_step enable row level security;
alter table funnel_step force row level security;
