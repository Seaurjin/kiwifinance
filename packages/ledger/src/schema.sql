-- Kiwi Finance — local ledger schema (SQLite).
--
-- Conventions that the whole system depends on:
--   * Every amount is an INTEGER count of the currency's minor unit (FR-LED-13).
--     There is no REAL column holding money anywhere in this file.
--   * Nothing is hard deleted. `deleted_at` hides a row and `event_log` keeps
--     the trail, so a vanished record is always recoverable (FR-LED-12).
--   * Every transaction freezes its own FX conversion. Readers use
--     `base_amount_minor`; nothing recomputes a historical rate (FR-LED-03).

PRAGMA foreign_keys = ON;

-- ---------------------------------------------------------------------------

-- `owner_id` is the root of every access check: a child row's owner is its
-- ledger's owner. 'local' means a device-only ledger with no account behind
-- it, which is a supported state rather than a pending migration.
CREATE TABLE IF NOT EXISTS ledger (
  id                  TEXT PRIMARY KEY,
  owner_id            TEXT NOT NULL DEFAULT 'local',
  name                TEXT NOT NULL,
  base_currency       TEXT NOT NULL,
  reporting_currency  TEXT,
  created_at          TEXT NOT NULL,
  deleted_at          TEXT,
  CHECK (length(base_currency) = 3),
  CHECK (reporting_currency IS NULL OR length(reporting_currency) = 3)
);

CREATE INDEX IF NOT EXISTS ledger_owner_idx ON ledger(owner_id) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS account (
  id                    TEXT PRIMARY KEY,
  ledger_id             TEXT NOT NULL REFERENCES ledger(id),
  name                  TEXT NOT NULL,
  type                  TEXT NOT NULL CHECK (type IN ('cash','debit','credit','savings')),
  currency              TEXT NOT NULL CHECK (length(currency) = 3),
  opening_balance_minor INTEGER NOT NULL DEFAULT 0,
  archived_at           TEXT,
  deleted_at            TEXT
);

CREATE INDEX IF NOT EXISTS account_by_ledger ON account(ledger_id) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS category (
  id         TEXT PRIMARY KEY,
  ledger_id  TEXT REFERENCES ledger(id),
  parent_id  TEXT REFERENCES category(id),
  name       TEXT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('expense','income')),
  essential  INTEGER NOT NULL DEFAULT 0 CHECK (essential IN (0,1)),
  deleted_at TEXT
);

CREATE INDEX IF NOT EXISTS category_by_parent ON category(parent_id) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS merchant (
  id                  TEXT PRIMARY KEY,
  ledger_id           TEXT NOT NULL REFERENCES ledger(id),
  normalized_name     TEXT NOT NULL,
  display_name        TEXT NOT NULL,
  default_category_id TEXT REFERENCES category(id),
  deleted_at          TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS merchant_unique_name
  ON merchant(ledger_id, normalized_name) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS provenance (
  id           TEXT PRIMARY KEY,
  ledger_id    TEXT NOT NULL REFERENCES ledger(id),
  kind         TEXT NOT NULL CHECK (kind IN ('screenshot','photo','email','api','voice','bank')),
  ref          TEXT NOT NULL,
  captured_at  TEXT NOT NULL,
  extracted_by TEXT,
  deleted_at   TEXT
);

-- ---------------------------------------------------------------------------
-- Transactions
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS txn (
  id                TEXT PRIMARY KEY,
  ledger_id         TEXT NOT NULL REFERENCES ledger(id),
  account_id        TEXT NOT NULL REFERENCES account(id),
  kind              TEXT NOT NULL
                      CHECK (kind IN ('expense','income','transfer','fx_trade','adjustment')),
  date              TEXT NOT NULL,

  -- Frozen FX columns. Written once, never recomputed (FR-LED-01/02/03).
  amount_minor      INTEGER NOT NULL,
  currency          TEXT NOT NULL CHECK (length(currency) = 3),
  fx_rate           REAL NOT NULL CHECK (fx_rate > 0),
  fx_rate_source    TEXT NOT NULL
                      CHECK (fx_rate_source IN ('card_statement','ecb','provider','manual')),
  fx_as_of          TEXT NOT NULL,
  base_amount_minor INTEGER NOT NULL,
  base_currency     TEXT NOT NULL CHECK (length(base_currency) = 3),

  category_id       TEXT REFERENCES category(id),
  merchant_id       TEXT REFERENCES merchant(id),
  merchant_name     TEXT,
  note              TEXT,
  tags              TEXT NOT NULL DEFAULT '[]',

  link_id           TEXT,
  parent_id         TEXT REFERENCES txn(id),

  source            TEXT NOT NULL
                      CHECK (source IN ('manual','screenshot','photo','voice','email','api','bank')),
  source_hash       TEXT,
  ai_confidence     REAL CHECK (ai_confidence IS NULL OR (ai_confidence BETWEEN 0 AND 1)),
  provenance_id     TEXT REFERENCES provenance(id),
  status            TEXT NOT NULL DEFAULT 'confirmed'
                      CHECK (status IN ('confirmed','pending_review')),

  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL,
  deleted_at        TEXT,

  -- Sign convention: outflows negative, inflows positive.
  CHECK (kind <> 'expense' OR amount_minor <= 0),
  CHECK (kind <> 'income'  OR amount_minor >= 0),
  -- A same-currency transaction cannot carry a rate other than 1.
  CHECK (currency <> base_currency OR (fx_rate = 1.0 AND amount_minor = base_amount_minor)),
  -- Both legs of a transfer or FX trade must be linked.
  CHECK (kind NOT IN ('transfer','fx_trade') OR link_id IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS txn_by_date      ON txn(ledger_id, date)        WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS txn_by_category  ON txn(ledger_id, category_id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS txn_by_account   ON txn(ledger_id, account_id)  WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS txn_by_status    ON txn(ledger_id, status)      WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS txn_by_link      ON txn(link_id)                WHERE link_id IS NOT NULL;

-- Re-importing the same screenshot must not create a second row (FR-CAP-12).
CREATE UNIQUE INDEX IF NOT EXISTS txn_source_hash_unique
  ON txn(ledger_id, source_hash) WHERE source_hash IS NOT NULL AND deleted_at IS NULL;

-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS category_rule (
  id          TEXT PRIMARY KEY,
  ledger_id   TEXT NOT NULL REFERENCES ledger(id),
  match_type  TEXT NOT NULL
                CHECK (match_type IN ('merchant_exact','merchant_contains','note_contains')),
  pattern     TEXT NOT NULL,
  category_id TEXT NOT NULL REFERENCES category(id),
  priority    INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL,
  deleted_at  TEXT
);

CREATE INDEX IF NOT EXISTS rule_by_ledger
  ON category_rule(ledger_id, priority DESC) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS budget (
  id             TEXT PRIMARY KEY,
  ledger_id      TEXT NOT NULL REFERENCES ledger(id),
  category_id    TEXT REFERENCES category(id),
  period_type    TEXT NOT NULL DEFAULT 'monthly' CHECK (period_type = 'monthly'),
  amount_minor   INTEGER NOT NULL CHECK (amount_minor >= 0),
  currency       TEXT NOT NULL CHECK (length(currency) = 3),
  effective_from TEXT NOT NULL,
  deleted_at     TEXT
);

CREATE INDEX IF NOT EXISTS budget_by_ledger ON budget(ledger_id) WHERE deleted_at IS NULL;

-- ---------------------------------------------------------------------------
-- Append-only trail. Nothing in the application ever UPDATEs or DELETEs here.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS event_log (
  id        TEXT PRIMARY KEY,
  ledger_id TEXT NOT NULL REFERENCES ledger(id),
  entity    TEXT NOT NULL CHECK (entity IN ('transaction','account','category','budget','rule')),
  entity_id TEXT NOT NULL,
  op        TEXT NOT NULL CHECK (op IN ('create','update','soft_delete','restore')),
  payload   TEXT NOT NULL,
  at        TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS event_by_entity ON event_log(entity, entity_id, at);

-- A report the user (or their own AI) saved. The spec is the whole thing:
-- re-running it later reproduces the report, and exporting it produces a Skill.
CREATE TABLE IF NOT EXISTS saved_report (
  id         TEXT PRIMARY KEY,
  ledger_id  TEXT NOT NULL REFERENCES ledger(id),
  name       TEXT NOT NULL,
  spec       TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  deleted_at TEXT
);

CREATE INDEX IF NOT EXISTS saved_report_by_ledger
  ON saved_report(ledger_id) WHERE deleted_at IS NULL;

-- Every read an outside AI makes, so the user can see what left the ledger
-- and when (FR-OPN-07). Append-only, like event_log.
CREATE TABLE IF NOT EXISTS mcp_access_log (
  id         TEXT PRIMARY KEY,
  ledger_id  TEXT NOT NULL REFERENCES ledger(id),
  client     TEXT NOT NULL,
  tool       TEXT NOT NULL,
  scope      TEXT NOT NULL CHECK (scope IN ('read','write')),
  summary    TEXT NOT NULL,
  row_count  INTEGER NOT NULL DEFAULT 0,
  at         TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS mcp_access_by_ledger ON mcp_access_log(ledger_id, at DESC);

-- Historical rates are cached forever and never refreshed: a March conversion
-- must still read the same a year later (FR-LED-03).
CREATE TABLE IF NOT EXISTS fx_rate_cache (
  from_currency TEXT NOT NULL CHECK (length(from_currency) = 3),
  to_currency   TEXT NOT NULL CHECK (length(to_currency) = 3),
  as_of         TEXT NOT NULL,
  rate          REAL NOT NULL CHECK (rate > 0),
  source        TEXT NOT NULL,
  fetched_at    TEXT NOT NULL,
  PRIMARY KEY (from_currency, to_currency, as_of, source)
);

-- ---------------------------------------------------------------------------
-- The waitlist.
--
-- The one table with no ledger behind it: these are people who do not have an
-- account yet. It holds an email and a referral code and nothing else — there
-- is no profile to build before someone has even signed up.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS waitlist (
  id               TEXT PRIMARY KEY,
  email            TEXT NOT NULL,
  -- Theirs to share. Short, and without the characters people mishear.
  referral_code    TEXT NOT NULL,
  -- Whose link brought them, if any. Not a foreign key: a code that no longer
  -- exists should not stop somebody joining.
  referred_by_code TEXT,
  source           TEXT,
  created_at       TEXT NOT NULL,
  invited_at       TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS waitlist_email_unique ON waitlist(lower(email));
CREATE UNIQUE INDEX IF NOT EXISTS waitlist_code_unique ON waitlist(referral_code);
CREATE INDEX IF NOT EXISTS waitlist_referred_by ON waitlist(referred_by_code);

-- ---------------------------------------------------------------------------
-- What the models have cost.
--
-- Appended once per paid call, and read by the budget guard before the next
-- one. Pre-revenue this is the only thing standing between a loop somewhere
-- and a bill nobody budgeted for, so it is a table rather than a counter in
-- memory: a restart must not reset the month.
--
-- Cost is stored in micro-dollars as an integer, for the same reason money is
-- stored in minor units everywhere else in this file.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS ai_usage (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  task       TEXT NOT NULL,
  provider   TEXT NOT NULL,
  model      TEXT NOT NULL,
  cost_micro INTEGER NOT NULL DEFAULT 0,
  at         TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS ai_usage_by_month ON ai_usage(substr(at, 1, 7));
CREATE INDEX IF NOT EXISTS ai_usage_by_user ON ai_usage(user_id, at);

-- What the store says a user has bought.
--
-- One row per user, replaced in place: the authority is the App Store, and
-- RevenueCat's webhook is how Kiwi hears about it. The app is never asked
-- what plan it is on — it knows, and it is the last thing that should be
-- believed about it, because the MCP surface makes claiming `pro` worth
-- somebody's afternoon.
--
-- The plan is kept when a subscription expires rather than reset to free, so
-- a lapse stays legible and the app can offer to resubscribe instead of
-- pretending the person was never a customer.
CREATE TABLE IF NOT EXISTS subscription (
  user_id       TEXT PRIMARY KEY,
  plan          TEXT NOT NULL DEFAULT 'free',
  expires_at    TEXT,
  trial_ends_at TEXT,
  grace         INTEGER NOT NULL DEFAULT 0,
  updated_at    TEXT NOT NULL
);

-- One answer to one question, asked once at onboarding.
--
-- Deliberately not a profile table. "How did you find us" is the only thing
-- worth asking a new user before they have used anything, the answer is only
-- ever read back as a count, and a table that can hold exactly that cannot
-- grow into a place where a birthday and a job title end up.
CREATE TABLE IF NOT EXISTS onboarding_answer (
  user_id  TEXT NOT NULL,
  question TEXT NOT NULL,
  answer   TEXT NOT NULL,
  at       TEXT NOT NULL,
  PRIMARY KEY (user_id, question)
);

-- Which Stripe customer is which account.
--
-- A Payment Link purchase arrives as two webhooks that cannot be joined
-- without this row: the checkout carries the account id and no price, and the
-- subscription carries the price and no account id. Both carry the customer,
-- so the first event records the link and the second resolves through it.
--
-- `provider` is here because there will be a second one. Apple's purchases
-- come through RevenueCat and need no row — RevenueCat is told the account id
-- and sends it back — but a processor that does not do that would land here
-- beside Stripe rather than in a second table.
CREATE TABLE IF NOT EXISTS billing_customer (
  provider    TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  user_id     TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  PRIMARY KEY (provider, customer_id)
);

CREATE INDEX IF NOT EXISTS billing_customer_by_user ON billing_customer(user_id);

-- A user's own referral code.
--
-- The same shape as the waitlist's, and the codes are drawn from one pool so
-- that a code someone types can never mean two different things. Created on
-- first read rather than at sign-up: most accounts never share one, and a row
-- per account for a feature most of them ignore is a row for nothing.
CREATE TABLE IF NOT EXISTS referral (
  user_id    TEXT PRIMARY KEY,
  code       TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS referral_code_unique ON referral(code);

-- Who came in on whose code.
--
-- One row per account, ever: the primary key is the claimant, which is what
-- makes "claim once" a property of the schema rather than of a check somebody
-- can forget. The code is stored rather than the referrer's id so that a
-- deleted referrer leaves a claim that is inert instead of one that points at
-- nobody.
CREATE TABLE IF NOT EXISTS referral_claim (
  user_id TEXT PRIMARY KEY,
  code    TEXT NOT NULL,
  at      TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS referral_claim_by_code ON referral_claim(code);

-- A month earned because somebody brought a paying customer.
--
-- One row per *payer*, ever: the primary key is the friend who paid, which is
-- what makes "pay out once" a property of the schema rather than of a check
-- that a redelivered webhook can slip past. Processors retry, and they retry
-- the event rather than the decision.
--
-- The referrer is stored as an id and not a code: unlike a sign-up claim,
-- this row is a record of something granted, and it has to say to whom.
CREATE TABLE IF NOT EXISTS referral_payout (
  payer_user_id    TEXT PRIMARY KEY,
  referrer_user_id TEXT NOT NULL,
  days             INTEGER NOT NULL,
  at               TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS referral_payout_referrer ON referral_payout(referrer_user_id);

-- ---------------------------------------------------------------------------
-- A shared trip card.
--
-- The one row in this database designed to be read by somebody with no
-- account, so its shape is the access control: the token is the primary key,
-- there is no other way in, and what the row holds is a period and four
-- booleans rather than any part of the report. The figures are recomputed
-- from the ledger on every read, so a card cannot outlive a correction to the
-- transactions behind it.
--
-- `revoked_at` rather than a delete, so that a person who revokes a link can
-- still see that they shared one and when. A revoked row serves nothing.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS trip_share (
  token      TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  ledger_id  TEXT NOT NULL,
  -- What the person called it. Served only when show_title is 1.
  name       TEXT NOT NULL,
  from_date  TEXT NOT NULL,
  to_date    TEXT NOT NULL,
  -- One column each rather than a JSON blob: a boolean that governs what
  -- leaves the building should be visible in a schema diff, and a typo in a
  -- JSON key would silently read as false here and as true somewhere else.
  show_title      INTEGER NOT NULL DEFAULT 0,
  show_dates      INTEGER NOT NULL DEFAULT 0,
  show_merchants  INTEGER NOT NULL DEFAULT 0,
  show_categories INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  revoked_at TEXT
);

CREATE INDEX IF NOT EXISTS trip_share_owner ON trip_share(user_id);

-- Days of Plus granted by Kiwi and not yet spent.
--
-- Held rather than applied immediately, because a referrer who is themselves
-- paying would otherwise watch the gift expire in calendar time underneath a
-- subscription that already covers everything it grants. The balance is spent
-- the moment the account is no longer covered.
--
-- Two integers rather than a running balance: a balance that is written on
-- every read is a number that cannot be audited after the fact, and "granted
-- 60, spent 30" answers a support question that "30" does not.
CREATE TABLE IF NOT EXISTS referral_credit (
  user_id TEXT PRIMARY KEY,
  granted INTEGER NOT NULL DEFAULT 0,
  spent   INTEGER NOT NULL DEFAULT 0
);

-- How far each account got.
--
-- One row per account per step, holding a day and nothing else. That is
-- enough to answer the only analytics question worth asking before launch —
-- of the people who arrive, how many record something, start a trial, pay —
-- and too little to reconstruct what anybody did.
--
-- The shape is the privacy property rather than a policy about it: there is
-- no column for a property, a path, a device or a session, so this table
-- cannot grow into a behavioural log without somebody deciding to make it
-- one. The day rather than the timestamp, for the same reason: time to first
-- capture is interesting in days and nothing here needs the hour.
--
-- It exists at all because the funnel is the one number the operator must be
-- able to read without logging in to somebody else's dashboard.
CREATE TABLE IF NOT EXISTS funnel_step (
  user_id TEXT NOT NULL,
  step    TEXT NOT NULL,
  on_day  TEXT NOT NULL,
  PRIMARY KEY (user_id, step)
);

CREATE INDEX IF NOT EXISTS funnel_step_by_step ON funnel_step(step, on_day);
