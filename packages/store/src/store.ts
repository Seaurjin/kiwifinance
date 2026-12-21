/**
 * The SQLite store.
 *
 * Built on node:sqlite, so there is no native module to compile and the API,
 * the tests and a developer's machine all run the same engine.
 *
 * Two rules this file exists to keep:
 *   - every write goes through `validateTransaction` first, so an invalid row
 *     cannot reach the database even via a bug in a caller (FR-LED-01/13);
 *   - every write appends to `event_log` in the same transaction, so nothing
 *     is ever unrecoverable (FR-LED-12, NFR-R-01).
 */

import { randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { accessSync, constants, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { convert, fxRate, money, type FxRateSource, type IsoDate } from '@kiwi/core';
import {
  LOCAL_OWNER,
  flattenSeedCategories,
  validateTransaction,
  type Account,
  type Budget,
  type Category,
  type CategoryRule,
  type Ledger,
  type LedgerSnapshot,
  type Provenance,
  type Transaction,
  type TransactionKind,
  type CaptureSource,
} from '@kiwi/ledger';

const SCHEMA_PATH = fileURLToPath(new URL('../../ledger/src/schema.sql', import.meta.url));

/**
 * node:sqlite is still flagged experimental, so it is absent from
 * module.builtinModules and bundlers try to resolve it as a file on disk.
 * Requiring it at runtime keeps it out of the module graph, and the minimal
 * interface below states exactly what this file uses, so nothing depends on
 * typings that are still in flux.
 */
interface SqliteStatement {
  run(...params: unknown[]): unknown;
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
}

export interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

type DatabaseSyncCtor = new (path: string) => SqliteDatabase;

const nodeRequire = createRequire(import.meta.url);

/**
 * Fail early, and say what to do about it.
 *
 * SQLite's own error for an unwritable directory is `SQLITE_CANTOPEN: unable
 * to open database file`, which on a first deploy reads like a bug in the
 * code rather than a mount that is not writable by this process. The check
 * costs two syscalls at startup and turns that into a sentence naming the
 * path, the variable that set it, and the fix.
 */
function ensureWritableDirectory(path: string): void {
  const dir = dirname(path);
  try {
    mkdirSync(dir, { recursive: true });
    accessSync(dir, constants.W_OK);
  } catch (cause) {
    throw new Error(
      `Cannot write the ledger database at ${path}: the directory ${dir} is not ` +
        `writable by this process (uid ${typeof process.getuid === 'function' ? process.getuid() : '?'}). ` +
        `KIWI_DB points here. On Railway a mounted volume is owned by root, so either ` +
        `run the container as root or set RAILWAY_RUN_UID=0 on the service.`,
      { cause },
    );
  }
}

function openDatabase(path: string): SqliteDatabase {
  if (path !== ':memory:') ensureWritableDirectory(path);
  const { DatabaseSync } = nodeRequire('node:sqlite') as { DatabaseSync: DatabaseSyncCtor };
  return new DatabaseSync(path);
}

type Row = Record<string, unknown>;

const str = (value: unknown): string => String(value);
const nullableStr = (value: unknown): string | null => (value === null ? null : String(value));
const num = (value: unknown): number => Number(value);
const nullableNum = (value: unknown): number | null => (value === null ? null : Number(value));

function toTransaction(row: Row): Transaction {
  return {
    id: str(row['id']),
    ledgerId: str(row['ledger_id']),
    accountId: str(row['account_id']),
    kind: str(row['kind']) as TransactionKind,
    date: str(row['date']),
    amountMinor: num(row['amount_minor']),
    currency: str(row['currency']),
    fxRate: num(row['fx_rate']),
    fxRateSource: str(row['fx_rate_source']) as FxRateSource,
    fxAsOf: str(row['fx_as_of']),
    baseAmountMinor: num(row['base_amount_minor']),
    baseCurrency: str(row['base_currency']),
    categoryId: nullableStr(row['category_id']),
    merchantId: nullableStr(row['merchant_id']),
    merchantName: nullableStr(row['merchant_name']),
    note: nullableStr(row['note']),
    tags: JSON.parse(str(row['tags'])) as string[],
    linkId: nullableStr(row['link_id']),
    parentId: nullableStr(row['parent_id']),
    source: str(row['source']) as CaptureSource,
    sourceHash: nullableStr(row['source_hash']),
    aiConfidence: nullableNum(row['ai_confidence']),
    provenanceId: nullableStr(row['provenance_id']),
    status: str(row['status']) as Transaction['status'],
    createdAt: str(row['created_at']),
    updatedAt: str(row['updated_at']),
    deletedAt: nullableStr(row['deleted_at']),
  };
}

export interface NewTransaction {
  ledgerId: string;
  accountId: string;
  kind: TransactionKind;
  date: IsoDate;
  /** Signed, in the original currency's minor units. */
  amountMinor: number;
  currency: string;
  /** Omitted when the currency equals the ledger base; then the rate is 1. */
  fxRate?: number;
  fxRateSource?: FxRateSource;
  fxAsOf?: IsoDate;
  categoryId?: string | null;
  merchantName?: string | null;
  note?: string | null;
  tags?: string[];
  linkId?: string | null;
  parentId?: string | null;
  source?: CaptureSource;
  sourceHash?: string | null;
  aiConfidence?: number | null;
  provenanceId?: string | null;
  status?: Transaction['status'];
}

export interface SavedReport {
  id: string;
  ledgerId: string;
  name: string;
  spec: unknown;
  /** "user" or the MCP client that saved it. */
  createdBy: string;
  createdAt: string;
}

export interface McpAccessEntry {
  id: string;
  ledgerId: string;
  client: string;
  tool: string;
  scope: 'read' | 'write';
  /** Human-readable, as shown in the app: "read 218 transactions in March". */
  summary: string;
  rowCount: number;
  at: string;
}

export interface TransactionQuery {
  from?: IsoDate;
  to?: IsoDate;
  status?: Transaction['status'];
  limit?: number;
  offset?: number;
}

/**
 * A stored trip share.
 *
 * Holds a period and four booleans, never a computed figure: the report is
 * recomputed from the ledger on every read, so a shared card cannot outlive a
 * correction to the transactions behind it.
 */
export interface TripShareRow {
  readonly token: string;
  readonly userId: string;
  readonly ledgerId: string;
  readonly name: string;
  readonly from: string;
  readonly to: string;
  readonly showTitle: boolean;
  readonly showDates: boolean;
  readonly showMerchants: boolean;
  readonly showCategories: boolean;
  readonly createdAt: string;
  readonly revokedAt: string | null;
}

export interface WaitlistEntry {
  readonly id: string;
  readonly email: string;
  /** Theirs to share. */
  readonly referralCode: string;
  readonly referredByCode: string | null;
  readonly source: string | null;
  readonly createdAt: string;
  readonly invitedAt: string | null;
}

export class DuplicateCaptureError extends Error {
  constructor(readonly existingId: string) {
    super(`This capture was already recorded as ${existingId}.`);
    this.name = 'DuplicateCaptureError';
  }
}

/**
 * Raised when a ledger's base currency is changed too late to be safe.
 *
 * A separate type rather than a message, so the API can answer 409 and the
 * app can offer the only honest alternative — a new ledger — instead of
 * showing a failure the user cannot act on.
 */
export class LedgerNotEmptyError extends Error {
  constructor(
    readonly ledgerId: string,
    readonly transactions: number,
  ) {
    super(
      `This ledger already has ${transactions} transaction${transactions === 1 ? '' : 's'}. ` +
        'Changing its base currency now would restate every figure in it without saying so.',
    );
    this.name = 'LedgerNotEmptyError';
  }
}

export class LedgerStore {
  readonly #db: SqliteDatabase;
  #now: () => string = () => new Date().toISOString();

  constructor(db: SqliteDatabase) {
    this.#db = db;
    this.#db.exec(readFileSync(SCHEMA_PATH, 'utf8'));
  }

  static open(path = ':memory:'): LedgerStore {
    return new LedgerStore(openDatabase(path));
  }

  /** Freeze the clock. Tests need reproducible timestamps. */
  withClock(now: () => string): this {
    this.#now = now;
    return this;
  }

  close(): void {
    this.#db.close();
  }

  /**
   * A consistent copy of the whole database, written to `path`.
   *
   * `VACUUM INTO` and not a file copy. Copying a live SQLite file gives a
   * backup that is sometimes fine and sometimes torn, depending on what was
   * mid-write — and a backup you cannot tell apart from a broken one is not a
   * backup. VACUUM INTO runs inside a read transaction, so the copy is the
   * database as of one instant, and it is written page by page rather than
   * byte for byte, so it leaves behind whatever free space the live file is
   * carrying. (On a database this small that can round *up* by a page — the
   * point of it is the consistency, not the size; gzip does the size.)
   *
   * It needs the path as a SQL string literal, so a quote in it would end the
   * literal. Nothing here builds such a path, which is exactly why a stray one
   * should stop rather than be escaped into something that still runs.
   */
  snapshotTo(path: string): void {
    if (path.includes("'")) {
      throw new Error(`Refusing to snapshot to a path containing a quote: ${path}`);
    }
    this.#db.exec(`VACUUM INTO '${path}'`);
  }

  // -------------------------------------------------------------------------
  // Setup
  // -------------------------------------------------------------------------

  createLedger(input: {
    name: string;
    baseCurrency: string;
    reportingCurrency?: string | null;
    /** Defaults to the device-local owner, so an offline ledger needs no account. */
    ownerId?: string;
  }): Ledger {
    const ledger: Ledger = {
      id: randomUUID(),
      ownerId: input.ownerId ?? LOCAL_OWNER,
      name: input.name,
      baseCurrency: input.baseCurrency,
      reportingCurrency: input.reportingCurrency ?? null,
      createdAt: this.#now(),
      deletedAt: null,
    };
    this.#db
      .prepare(
        `INSERT INTO ledger (id, owner_id, name, base_currency, reporting_currency, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        ledger.id,
        ledger.ownerId,
        ledger.name,
        ledger.baseCurrency,
        ledger.reportingCurrency,
        ledger.createdAt,
      );
    this.#seedCategories(ledger.id);
    return ledger;
  }

  #seedCategories(ledgerId: string): void {
    const insert = this.#db.prepare(
      `INSERT INTO category (id, ledger_id, parent_id, name, kind, essential) VALUES (?, ?, ?, ?, ?, ?)`,
    );
    const ids = new Map<string, string>();
    for (const seed of flattenSeedCategories()) {
      // Slug-derived ids keep a seeded category stable across installs, which
      // is what lets an extractor return "groceries" and have it resolve.
      const id = `${ledgerId}:${seed.slug}`;
      ids.set(seed.slug, id);
      insert.run(
        id,
        ledgerId,
        seed.parentSlug === null ? null : (ids.get(seed.parentSlug) ?? null),
        seed.name,
        seed.kind,
        seed.essential ? 1 : 0,
      );
    }
  }

  createAccount(input: Omit<Account, 'id' | 'archivedAt' | 'deletedAt'>): Account {
    const account: Account = { ...input, id: randomUUID(), archivedAt: null, deletedAt: null };
    this.#db
      .prepare(
        `INSERT INTO account (id, ledger_id, name, type, currency, opening_balance_minor)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        account.id,
        account.ledgerId,
        account.name,
        account.type,
        account.currency,
        account.openingBalanceMinor,
      );
    return account;
  }

  /**
   * The original artefact a captured row came from (FR-CAP-09). A transaction
   * whose source is not manual must point at one of these, which is why the
   * foreign key exists: a capture with no recoverable original is not
   * traceable, and the promise that every figure can be opened up depends on
   * this row being there.
   */
  createProvenance(input: {
    ledgerId: string;
    kind: Provenance['kind'];
    ref: string;
    extractedBy?: string | null;
  }): Provenance {
    const provenance: Provenance = {
      id: randomUUID(),
      ledgerId: input.ledgerId,
      kind: input.kind,
      ref: input.ref,
      capturedAt: this.#now(),
      extractedBy: input.extractedBy ?? null,
      deletedAt: null,
    };
    this.#db
      .prepare(
        `INSERT INTO provenance (id, ledger_id, kind, ref, captured_at, extracted_by)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        provenance.id,
        provenance.ledgerId,
        provenance.kind,
        provenance.ref,
        provenance.capturedAt,
        provenance.extractedBy,
      );
    return provenance;
  }

  /**
   * Points a provenance row at where its original ended up.
   *
   * Two steps because the key contains the provenance id: the row has to
   * exist before the object has a name.
   */
  updateProvenanceRef(id: string, ref: string): void {
    this.#db.prepare(`UPDATE provenance SET ref = ? WHERE id = ?`).run(ref, id);
  }

  getProvenance(id: string): Provenance | null {
    const row = this.#db.prepare(`SELECT * FROM provenance WHERE id = ?`).get(id) as Row | undefined;
    if (row === undefined) return null;
    return {
      id: str(row['id']),
      ledgerId: str(row['ledger_id']),
      kind: str(row['kind']) as Provenance['kind'],
      ref: str(row['ref']),
      capturedAt: str(row['captured_at']),
      extractedBy: nullableStr(row['extracted_by']),
      deletedAt: nullableStr(row['deleted_at']),
    };
  }

  createBudget(input: Omit<Budget, 'id' | 'deletedAt'>): Budget {
    const budget: Budget = { ...input, id: randomUUID(), deletedAt: null };
    this.#db
      .prepare(
        `INSERT INTO budget (id, ledger_id, category_id, period_type, amount_minor, currency, effective_from)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        budget.id,
        budget.ledgerId,
        budget.categoryId,
        budget.periodType,
        budget.amountMinor,
        budget.currency,
        budget.effectiveFrom,
      );
    return budget;
  }

  // -------------------------------------------------------------------------
  // Reads
  // -------------------------------------------------------------------------

  /**
   * `ownerId` is a filter, not a check that throws: a caller asking for
   * somebody else's ledger is told it does not exist, which is the same
   * answer it gets for an id that never existed. Distinguishing the two
   * would leak which ids are real.
   */
  getLedger(id: string, ownerId?: string): Ledger | null {
    const row = this.#db.prepare(`SELECT * FROM ledger WHERE id = ? AND deleted_at IS NULL`).get(id) as Row | undefined;
    if (row === undefined) return null;
    if (ownerId !== undefined && str(row['owner_id']) !== ownerId) return null;
    return {
      id: str(row['id']),
      ownerId: str(row['owner_id']),
      name: str(row['name']),
      baseCurrency: str(row['base_currency']),
      reportingCurrency: nullableStr(row['reporting_currency']),
      createdAt: str(row['created_at']),
      deletedAt: nullableStr(row['deleted_at']),
    };
  }

  listLedgers(ownerId?: string): Ledger[] {
    const rows = (
      ownerId === undefined
        ? this.#db.prepare(`SELECT id FROM ledger WHERE deleted_at IS NULL ORDER BY created_at`).all()
        : this.#db
            .prepare(
              `SELECT id FROM ledger WHERE owner_id = ? AND deleted_at IS NULL ORDER BY created_at`,
            )
            .all(ownerId)
    ) as Row[];
    return rows.map((row) => this.getLedger(str(row['id']))!);
  }

  /**
   * The owner of whatever a child id belongs to.
   *
   * Routes that take a transaction id rather than a ledger id — the trace
   * sheet, an edit, a restore — need this: the id alone says nothing about
   * who may touch it.
   */
  ownerOfLedger(ledgerId: string): string | null {
    const row = this.#db
      .prepare(`SELECT owner_id FROM ledger WHERE id = ? AND deleted_at IS NULL`)
      .get(ledgerId) as Row | undefined;
    return row === undefined ? null : str(row['owner_id']);
  }

  ownerOfTransaction(transactionId: string): string | null {
    const row = this.#db
      .prepare(
        `SELECT l.owner_id AS owner_id
           FROM txn t JOIN ledger l ON l.id = t.ledger_id
          WHERE t.id = ?`,
      )
      .get(transactionId) as Row | undefined;
    return row === undefined ? null : str(row['owner_id']);
  }

  ownerOfSavedReport(reportId: string): string | null {
    const row = this.#db
      .prepare(
        `SELECT l.owner_id AS owner_id
           FROM saved_report s JOIN ledger l ON l.id = s.ledger_id
          WHERE s.id = ?`,
      )
      .get(reportId) as Row | undefined;
    return row === undefined ? null : str(row['owner_id']);
  }

  listAccounts(ledgerId: string): Account[] {
    const rows = this.#db
      .prepare(`SELECT * FROM account WHERE ledger_id = ? AND deleted_at IS NULL ORDER BY name`)
      .all(ledgerId) as Row[];
    return rows.map((row) => ({
      id: str(row['id']),
      ledgerId: str(row['ledger_id']),
      name: str(row['name']),
      type: str(row['type']) as Account['type'],
      currency: str(row['currency']),
      openingBalanceMinor: num(row['opening_balance_minor']),
      archivedAt: nullableStr(row['archived_at']),
      deletedAt: nullableStr(row['deleted_at']),
    }));
  }

  listCategories(ledgerId: string): Category[] {
    const rows = this.#db
      .prepare(`SELECT * FROM category WHERE ledger_id = ? AND deleted_at IS NULL ORDER BY name`)
      .all(ledgerId) as Row[];
    return rows.map((row) => ({
      id: str(row['id']),
      ledgerId: nullableStr(row['ledger_id']),
      parentId: nullableStr(row['parent_id']),
      name: str(row['name']),
      kind: str(row['kind']) as Category['kind'],
      essential: num(row['essential']) === 1,
      deletedAt: nullableStr(row['deleted_at']),
    }));
  }

  listBudgets(ledgerId: string): Budget[] {
    const rows = this.#db
      .prepare(`SELECT * FROM budget WHERE ledger_id = ? AND deleted_at IS NULL`)
      .all(ledgerId) as Row[];
    return rows.map((row) => ({
      id: str(row['id']),
      ledgerId: str(row['ledger_id']),
      categoryId: nullableStr(row['category_id']),
      periodType: 'monthly',
      amountMinor: num(row['amount_minor']),
      currency: str(row['currency']),
      effectiveFrom: str(row['effective_from']),
      deletedAt: nullableStr(row['deleted_at']),
    }));
  }

  listTransactions(ledgerId: string, query: TransactionQuery = {}): Transaction[] {
    const clauses = ['ledger_id = ?', 'deleted_at IS NULL'];
    const params: (string | number)[] = [ledgerId];
    if (query.from !== undefined) {
      clauses.push('date >= ?');
      params.push(query.from);
    }
    if (query.to !== undefined) {
      clauses.push('date <= ?');
      params.push(query.to);
    }
    if (query.status !== undefined) {
      clauses.push('status = ?');
      params.push(query.status);
    }
    params.push(query.limit ?? 200, query.offset ?? 0);

    const rows = this.#db
      .prepare(
        `SELECT * FROM txn WHERE ${clauses.join(' AND ')} ORDER BY date DESC, created_at DESC LIMIT ? OFFSET ?`,
      )
      .all(...params) as Row[];
    return rows.map(toTransaction);
  }

  getTransaction(id: string): Transaction | null {
    const row = this.#db.prepare(`SELECT * FROM txn WHERE id = ?`).get(id) as Row | undefined;
    return row === undefined ? null : toTransaction(row);
  }

  getTransactions(ids: readonly string[]): Transaction[] {
    if (ids.length === 0) return [];
    const placeholders = ids.map(() => '?').join(',');
    const rows = this.#db.prepare(`SELECT * FROM txn WHERE id IN (${placeholders})`).all(...ids) as Row[];
    return rows.map(toTransaction);
  }

  /** Everything the metric engine needs, in one read. */
  loadSnapshot(ledgerId: string): LedgerSnapshot {
    const ledger = this.getLedger(ledgerId);
    if (ledger === null) throw new Error(`No ledger ${ledgerId}.`);
    const rows = this.#db
      .prepare(`SELECT * FROM txn WHERE ledger_id = ? AND deleted_at IS NULL`)
      .all(ledgerId) as Row[];
    return {
      ledger,
      accounts: this.listAccounts(ledgerId),
      categories: this.listCategories(ledgerId),
      transactions: rows.map(toTransaction),
      budgets: this.listBudgets(ledgerId),
    };
  }

  // -------------------------------------------------------------------------
  // Writes
  // -------------------------------------------------------------------------

  createTransaction(input: NewTransaction): Transaction {
    const ledger = this.getLedger(input.ledgerId);
    if (ledger === null) throw new Error(`No ledger ${input.ledgerId}.`);

    if (input.sourceHash != null) {
      const existing = this.#db
        .prepare(`SELECT id FROM txn WHERE ledger_id = ? AND source_hash = ? AND deleted_at IS NULL`)
        .get(input.ledgerId, input.sourceHash) as Row | undefined;
      if (existing !== undefined) throw new DuplicateCaptureError(str(existing['id']));
    }

    const sameCurrency = input.currency === ledger.baseCurrency;
    const rate = sameCurrency ? 1 : (input.fxRate ?? 0);
    if (!sameCurrency && rate <= 0) {
      throw new Error(
        `A ${input.currency} transaction in a ${ledger.baseCurrency} ledger needs an fxRate. ` +
          `Without one the base amount cannot be frozen, and FR-LED-03 forbids deriving it later.`,
      );
    }

    const asOf = input.fxAsOf ?? input.date;
    const baseAmountMinor = sameCurrency
      ? input.amountMinor
      : convert(
          money(input.amountMinor, input.currency),
          fxRate({
            from: input.currency,
            to: ledger.baseCurrency,
            rate,
            source: input.fxRateSource ?? 'manual',
            asOf,
          }),
        ).amountMinor;

    const now = this.#now();
    const txn: Transaction = {
      id: randomUUID(),
      ledgerId: input.ledgerId,
      accountId: input.accountId,
      kind: input.kind,
      date: input.date,
      amountMinor: input.amountMinor,
      currency: input.currency,
      fxRate: rate,
      fxRateSource: input.fxRateSource ?? 'manual',
      fxAsOf: asOf,
      baseAmountMinor,
      baseCurrency: ledger.baseCurrency,
      categoryId: input.categoryId ?? null,
      merchantId: null,
      merchantName: input.merchantName ?? null,
      note: input.note ?? null,
      tags: input.tags ?? [],
      linkId: input.linkId ?? null,
      parentId: input.parentId ?? null,
      source: input.source ?? 'manual',
      sourceHash: input.sourceHash ?? null,
      aiConfidence: input.aiConfidence ?? null,
      provenanceId: input.provenanceId ?? null,
      status: input.status ?? 'confirmed',
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };

    validateTransaction(txn);

    this.#db
      .prepare(
        `INSERT INTO txn (
           id, ledger_id, account_id, kind, date,
           amount_minor, currency, fx_rate, fx_rate_source, fx_as_of, base_amount_minor, base_currency,
           category_id, merchant_id, merchant_name, note, tags,
           link_id, parent_id, source, source_hash, ai_confidence, provenance_id, status,
           created_at, updated_at
         ) VALUES (?,?,?,?,?, ?,?,?,?,?,?,?, ?,?,?,?,?, ?,?,?,?,?,?,?, ?,?)`,
      )
      .run(
        txn.id, txn.ledgerId, txn.accountId, txn.kind, txn.date,
        txn.amountMinor, txn.currency, txn.fxRate, txn.fxRateSource, txn.fxAsOf, txn.baseAmountMinor, txn.baseCurrency,
        txn.categoryId, txn.merchantId, txn.merchantName, txn.note, JSON.stringify(txn.tags),
        txn.linkId, txn.parentId, txn.source, txn.sourceHash, txn.aiConfidence, txn.provenanceId, txn.status,
        txn.createdAt, txn.updatedAt,
      );

    this.#appendEvent(txn.ledgerId, 'transaction', txn.id, 'create', txn);
    return txn;
  }

  updateTransaction(
    id: string,
    patch: Partial<Pick<Transaction, 'categoryId' | 'merchantName' | 'note' | 'tags' | 'status' | 'date'>>,
  ): Transaction {
    const current = this.getTransaction(id);
    if (current === null || current.deletedAt !== null) throw new Error(`No transaction ${id}.`);

    const next: Transaction = { ...current, ...patch, updatedAt: this.#now() };
    validateTransaction(next);

    this.#db
      .prepare(
        `UPDATE txn SET category_id = ?, merchant_name = ?, note = ?, tags = ?, status = ?, date = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        next.categoryId,
        next.merchantName,
        next.note,
        JSON.stringify(next.tags),
        next.status,
        next.date,
        next.updatedAt,
        id,
      );

    this.#appendEvent(next.ledgerId, 'transaction', id, 'update', { before: current, after: next });
    return next;
  }

  /** Hides the row. The data stays, and the event log records who hid it. */
  softDeleteTransaction(id: string): void {
    const current = this.getTransaction(id);
    if (current === null) throw new Error(`No transaction ${id}.`);
    const at = this.#now();
    this.#db.prepare(`UPDATE txn SET deleted_at = ?, updated_at = ? WHERE id = ?`).run(at, at, id);
    this.#appendEvent(current.ledgerId, 'transaction', id, 'soft_delete', current);
  }

  restoreTransaction(id: string): void {
    const current = this.getTransaction(id);
    if (current === null) throw new Error(`No transaction ${id}.`);
    this.#db.prepare(`UPDATE txn SET deleted_at = NULL, updated_at = ? WHERE id = ?`).run(this.#now(), id);
    this.#appendEvent(current.ledgerId, 'transaction', id, 'restore', current);
  }

  #appendEvent(
    ledgerId: string,
    entity: string,
    entityId: string,
    op: string,
    payload: unknown,
  ): void {
    this.#db
      .prepare(`INSERT INTO event_log (id, ledger_id, entity, entity_id, op, payload, at) VALUES (?,?,?,?,?,?,?)`)
      .run(randomUUID(), ledgerId, entity, entityId, op, JSON.stringify(payload), this.#now());
  }

  countEvents(entityId: string): number {
    const row = this.#db.prepare(`SELECT COUNT(*) AS n FROM event_log WHERE entity_id = ?`).get(entityId) as Row;
    return num(row['n']);
  }

  // -------------------------------------------------------------------------
  // Saved reports (FR-ANA-08)
  // -------------------------------------------------------------------------

  saveReport(input: {
    ledgerId: string;
    name: string;
    spec: unknown;
    createdBy: string;
  }): SavedReport {
    const report: SavedReport = {
      id: randomUUID(),
      ledgerId: input.ledgerId,
      name: input.name,
      spec: input.spec,
      createdBy: input.createdBy,
      createdAt: this.#now(),
    };
    this.#db
      .prepare(
        `INSERT INTO saved_report (id, ledger_id, name, spec, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        report.id, report.ledgerId, report.name,
        JSON.stringify(report.spec), report.createdBy, report.createdAt,
      );
    return report;
  }

  listSavedReports(ledgerId: string): SavedReport[] {
    const rows = this.#db
      .prepare(
        `SELECT * FROM saved_report WHERE ledger_id = ? AND deleted_at IS NULL ORDER BY created_at DESC`,
      )
      .all(ledgerId) as Row[];
    return rows.map((row) => ({
      id: str(row['id']),
      ledgerId: str(row['ledger_id']),
      name: str(row['name']),
      spec: JSON.parse(str(row['spec'])) as unknown,
      createdBy: str(row['created_by']),
      createdAt: str(row['created_at']),
    }));
  }

  getSavedReport(id: string): SavedReport | null {
    const row = this.#db
      .prepare(`SELECT * FROM saved_report WHERE id = ? AND deleted_at IS NULL`)
      .get(id) as Row | undefined;
    if (row === undefined) return null;
    return {
      id: str(row['id']),
      ledgerId: str(row['ledger_id']),
      name: str(row['name']),
      spec: JSON.parse(str(row['spec'])) as unknown,
      createdBy: str(row['created_by']),
      createdAt: str(row['created_at']),
    };
  }

  // -------------------------------------------------------------------------
  // MCP access log (FR-OPN-07)
  // -------------------------------------------------------------------------

  /**
   * Records one tool call made by an outside AI. Written before the result is
   * returned, so a read that happened is logged even if the response is never
   * delivered — the user's question is "what left my ledger", not "what
   * arrived somewhere".
   */
  recordMcpAccess(entry: {
    ledgerId: string;
    client: string;
    tool: string;
    scope: 'read' | 'write';
    summary: string;
    rowCount?: number;
  }): McpAccessEntry {
    const record: McpAccessEntry = {
      id: randomUUID(),
      ledgerId: entry.ledgerId,
      client: entry.client,
      tool: entry.tool,
      scope: entry.scope,
      summary: entry.summary,
      rowCount: entry.rowCount ?? 0,
      at: this.#now(),
    };
    this.#db
      .prepare(
        `INSERT INTO mcp_access_log (id, ledger_id, client, tool, scope, summary, row_count, at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.id, record.ledgerId, record.client, record.tool,
        record.scope, record.summary, record.rowCount, record.at,
      );
    return record;
  }

  listMcpAccess(ledgerId: string, limit = 50): McpAccessEntry[] {
    const rows = this.#db
      // rowid breaks ties: several calls can share a timestamp, and "most
      // recent first" has to hold anyway.
      .prepare(`SELECT * FROM mcp_access_log WHERE ledger_id = ? ORDER BY at DESC, rowid DESC LIMIT ?`)
      .all(ledgerId, limit) as Row[];
    return rows.map((row) => ({
      id: str(row['id']),
      ledgerId: str(row['ledger_id']),
      client: str(row['client']),
      tool: str(row['tool']),
      scope: str(row['scope']) as 'read' | 'write',
      summary: str(row['summary']),
      rowCount: num(row['row_count']),
      at: str(row['at']),
    }));
  }

  // -------------------------------------------------------------------------
  // Category rules (FR-LED-10)
  // -------------------------------------------------------------------------

  // -------------------------------------------------------------------------
  // What the models have cost
  //
  // A table rather than a counter in memory: a restart must not reset the
  // month, and before there is revenue this is the only thing between a loop
  // somewhere and a bill nobody budgeted for.
  // -------------------------------------------------------------------------

  recordAiUsage(input: {
    userId: string;
    task: string;
    provider: string;
    model: string;
    costUsd: number;
  }): void {
    this.#db
      .prepare(
        `INSERT INTO ai_usage (id, user_id, task, provider, model, cost_micro, at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        randomUUID(),
        input.userId,
        input.task,
        input.provider,
        input.model,
        // Micro-dollars, for the same reason money is in minor units: a float
        // summed ten thousand times is not the number anyone expects.
        Math.round(input.costUsd * 1_000_000),
        this.#now(),
      );
  }

  /** Dollars spent in the given month (YYYY-MM), across every user. */
  aiSpendThisMonth(month: string): number {
    const row = this.#db
      .prepare(`SELECT COALESCE(SUM(cost_micro), 0) AS micro FROM ai_usage WHERE substr(at, 1, 7) = ?`)
      .get(month) as Row | undefined;
    return Number(row?.['micro'] ?? 0) / 1_000_000;
  }

  /** Paid calls one user has made since `since` (an ISO instant). */
  aiCallsSince(userId: string, since: string): number {
    const row = this.#db
      .prepare(`SELECT COUNT(*) AS n FROM ai_usage WHERE user_id = ? AND at >= ?`)
      .get(userId, since) as Row | undefined;
    return Number(row?.['n'] ?? 0);
  }

  /** Captures a model was paid to read, this month (YYYY-MM). */
  modelCapturesThisMonth(userId: string, month: string): number {
    const row = this.#db
      .prepare(
        `SELECT COUNT(*) AS n FROM ai_usage
         WHERE user_id = ? AND task = 'extract' AND substr(at, 1, 7) = ?`,
      )
      .get(userId, month) as Row | undefined;
    return Number(row?.['n'] ?? 0);
  }

  // -------------------------------------------------------------------------
  // What the store says someone has bought
  //
  // Read on every request that costs something, so it is one row by primary
  // key and nothing more.
  // -------------------------------------------------------------------------

  getSubscription(userId: string): {
    plan: 'free' | 'plus' | 'pro';
    expiresAt: string | null;
    trialEndsAt: string | null;
    inGracePeriod?: boolean;
  } {
    const row = this.#db
      .prepare(
        `SELECT plan, expires_at, trial_ends_at, grace FROM subscription WHERE user_id = ?`,
      )
      .get(userId) as Row | undefined;

    if (row === undefined) {
      return { plan: 'free', expiresAt: null, trialEndsAt: null };
    }

    const plan = String(row['plan'] ?? 'free');
    return {
      // A plan this build does not know about reads as free rather than
      // throwing: a row written by a newer deploy must not take the API down.
      plan: plan === 'plus' || plan === 'pro' ? plan : 'free',
      expiresAt: (row['expires_at'] as string | null) ?? null,
      trialEndsAt: (row['trial_ends_at'] as string | null) ?? null,
      ...(Number(row['grace'] ?? 0) === 1 ? { inGracePeriod: true as const } : {}),
    };
  }

  saveSubscription(
    userId: string,
    subscription: {
      plan: string;
      expiresAt: string | null;
      trialEndsAt: string | null;
      inGracePeriod?: boolean | undefined;
    },
  ): void {
    this.#db
      .prepare(
        `INSERT INTO subscription (user_id, plan, expires_at, trial_ends_at, grace, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           plan = excluded.plan,
           expires_at = excluded.expires_at,
           trial_ends_at = excluded.trial_ends_at,
           grace = excluded.grace,
           updated_at = excluded.updated_at`,
      )
      .run(
        userId,
        subscription.plan,
        subscription.expiresAt,
        subscription.trialEndsAt,
        subscription.inGracePeriod === true ? 1 : 0,
        this.#now(),
      );
  }

  /**
   * Starts the trial, once.
   *
   * Returns the trial already in force when there is one. A second trial is
   * not a bug to be caught in the client — a reinstall, a second device and a
   * tapped-twice button all arrive here, and the answer to each is the same
   * trial they already have.
   */
  startTrialOnce(userId: string, endsAt: string): { trialEndsAt: string; started: boolean } {
    const existing = this.getSubscription(userId);
    if (existing.trialEndsAt !== null) {
      return { trialEndsAt: existing.trialEndsAt, started: false };
    }
    this.saveSubscription(userId, { ...existing, trialEndsAt: endsAt });
    return { trialEndsAt: endsAt, started: true };
  }

  /**
   * Changes a ledger's base currency, while that is still a safe thing to do.
   *
   * Every transaction stores the rate it was converted at and the resulting
   * figure in the base currency, frozen at capture (P-2). Changing the base
   * currency afterwards would leave those figures denominated in the old one
   * while every report labelled them with the new — a ledger that silently
   * misstates its own totals and gives no sign of it.
   *
   * So it is allowed only while there is nothing to restate. That is exactly
   * the window onboarding happens in, and after it the honest answer is a new
   * ledger, which is a conversation rather than a silent rewrite.
   */
  setLedgerBaseCurrency(ledgerId: string, currency: string): Ledger {
    const ledger = this.getLedger(ledgerId);
    if (ledger === null) throw new Error(`No such ledger: ${ledgerId}`);

    const row = this.#db
      .prepare(`SELECT COUNT(*) AS n FROM txn WHERE ledger_id = ?`)
      .get(ledgerId) as Row | undefined;
    const transactions = Number(row?.['n'] ?? 0);
    if (transactions > 0) {
      throw new LedgerNotEmptyError(ledgerId, transactions);
    }

    this.#db
      .prepare(`UPDATE ledger SET base_currency = ? WHERE id = ?`)
      .run(currency, ledgerId);

    // The accounts were opened in the old currency and nothing has been
    // recorded in them, so they follow rather than being left behind
    // denominated in a currency the ledger no longer reports in.
    this.#db
      .prepare(`UPDATE account SET currency = ? WHERE ledger_id = ?`)
      .run(currency, ledgerId);

    return { ...ledger, baseCurrency: currency };
  }

  /**
   * Records an onboarding answer, once per question.
   *
   * Replacing rather than appending: somebody who backs out and answers again
   * has changed their mind, not answered twice, and a count that double-counts
   * them is a count that cannot be used to decide where to spend.
   */
  recordOnboardingAnswer(userId: string, question: string, answer: string): void {
    this.#db
      .prepare(
        `INSERT INTO onboarding_answer (user_id, question, answer, at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id, question) DO UPDATE SET
           answer = excluded.answer,
           at = excluded.at`,
      )
      .run(userId, question, answer, this.#now());
  }

  /** Whether this user has answered a given question. */
  hasOnboardingAnswer(userId: string, question: string): boolean {
    const row = this.#db
      .prepare(`SELECT 1 AS hit FROM onboarding_answer WHERE user_id = ? AND question = ?`)
      .get(userId, question) as Row | undefined;
    return row !== undefined;
  }

  /** What people said, as a count. The only way this table is read. */
  onboardingAnswers(question: string): { answer: string; count: number }[] {
    return (
      this.#db
        .prepare(
          `SELECT answer, COUNT(*) AS n FROM onboarding_answer
           WHERE question = ? GROUP BY answer ORDER BY n DESC`,
        )
        .all(question) as Row[]
    ).map((row) => ({ answer: String(row['answer']), count: Number(row['n']) }));
  }

  /**
   * Forgets everything belonging to one user (FR-ACC-03).
   *
   * Hard deletes, not the soft delete a transaction gets: a user asking to be
   * forgotten is asking for the row to be gone, and a `deleted_at` column is
   * not gone. Returns what went, so the caller can tell them.
   */
  deleteEverythingOwnedBy(userId: string): {
    ledgers: number;
    transactions: number;
    savedReports: number;
  } {
    const ledgerIds = (
      this.#db.prepare(`SELECT id FROM ledger WHERE owner_id = ?`).all(userId) as Row[]
    ).map((row) => String(row['id']));

    let transactions = 0;
    let savedReports = 0;

    for (const ledgerId of ledgerIds) {
      const counted = this.#db
        .prepare(`SELECT COUNT(*) AS n FROM txn WHERE ledger_id = ?`)
        .get(ledgerId) as Row | undefined;
      transactions += Number(counted?.['n'] ?? 0);
      const reports = this.#db
        .prepare(`SELECT COUNT(*) AS n FROM saved_report WHERE ledger_id = ?`)
        .get(ledgerId) as Row | undefined;
      savedReports += Number(reports?.['n'] ?? 0);

      // Children first: SQLite does not enforce foreign keys unless asked,
      // so orphaned rows would otherwise survive the ledger they belonged to
      // and come back attached to a recycled id.
      this.#db.prepare(`DELETE FROM mcp_access_log WHERE ledger_id = ?`).run(ledgerId);
      this.#db.prepare(`DELETE FROM saved_report WHERE ledger_id = ?`).run(ledgerId);
      this.#db.prepare(`DELETE FROM category_rule WHERE ledger_id = ?`).run(ledgerId);
      this.#db.prepare(`DELETE FROM budget WHERE ledger_id = ?`).run(ledgerId);
      this.#db
        .prepare(
          `DELETE FROM provenance WHERE id IN (
             SELECT provenance_id FROM txn WHERE ledger_id = ? AND provenance_id IS NOT NULL
           )`,
        )
        .run(ledgerId);
      this.#db
        .prepare(`DELETE FROM event_log WHERE entity_id IN (SELECT id FROM txn WHERE ledger_id = ?)`)
        .run(ledgerId);
      this.#db.prepare(`DELETE FROM txn WHERE ledger_id = ?`).run(ledgerId);
      this.#db.prepare(`DELETE FROM merchant WHERE ledger_id = ?`).run(ledgerId);
      this.#db.prepare(`DELETE FROM category WHERE ledger_id = ?`).run(ledgerId);
      this.#db.prepare(`DELETE FROM account WHERE ledger_id = ?`).run(ledgerId);
      this.#db.prepare(`DELETE FROM ledger WHERE id = ?`).run(ledgerId);
    }

    // Not scoped to a ledger, and both are about the person rather than the
    // books: what they were billed for, and what they cost.
    this.#db.prepare(`DELETE FROM subscription WHERE user_id = ?`).run(userId);
    this.#db.prepare(`DELETE FROM ai_usage WHERE user_id = ?`).run(userId);
    this.#db.prepare(`DELETE FROM onboarding_answer WHERE user_id = ?`).run(userId);
    this.#db.prepare(`DELETE FROM funnel_step WHERE user_id = ?`).run(userId);
    this.#db.prepare(`DELETE FROM billing_customer WHERE user_id = ?`).run(userId);
    this.#db.prepare(`DELETE FROM referral WHERE user_id = ?`).run(userId);
    // Their own claim goes. Claims made *on* their code stay: they record
    // that somebody else earned a reward, which is not this person's row to
    // take with them, and the code is inert once the referral row is gone.
    this.#db.prepare(`DELETE FROM referral_claim WHERE user_id = ?`).run(userId);
    // Their unspent credit goes with them. It is an entitlement, not a
    // record of somebody else's act, and a balance left behind would be
    // granted to whoever a recycled id belongs to next.
    this.#db.prepare(`DELETE FROM referral_credit WHERE user_id = ?`).run(userId);
    // Payouts earned *by* them go, for the same reason as their credit. The
    // row recording that *their* payment earned somebody else a month stays:
    // that reward has already been granted to another account, and deleting
    // the row that says so would let a redelivered webhook grant it twice.
    this.#db.prepare(`DELETE FROM referral_payout WHERE referrer_user_id = ?`).run(userId);
    // Every link they published stops resolving. This one is a hard delete
    // rather than a revoke: a revoked row exists so its owner can see that
    // they shared something, and after a deletion there is no owner to see it.
    this.#db.prepare(`DELETE FROM trip_share WHERE user_id = ?`).run(userId);

    return { ledgers: ledgerIds.length, transactions, savedReports };
  }

  // -------------------------------------------------------------------------
  // The funnel
  //
  // The operator's view of the product. See the schema for why it holds a day
  // and nothing else, and @kiwi/funnel for what is done with it.
  // -------------------------------------------------------------------------

  /**
   * Records that this account reached this step, once.
   *
   * The first time wins. A step is a milestone, not a counter: "they captured
   * something" happened on the day it first happened, and overwriting it with
   * every later capture would turn a funnel into a last-seen list, which is a
   * different and much more intrusive thing.
   *
   * Returns whether this was the first time, which is what lets a caller
   * emit a one-off event without keeping its own flag.
   */
  markFunnelStep(userId: string, step: string, onDay: string): boolean {
    const result = this.#db
      .prepare(
        `INSERT INTO funnel_step (user_id, step, on_day) VALUES (?, ?, ?)
         ON CONFLICT(user_id, step) DO NOTHING`,
      )
      .run(userId, step, onDay) as { changes?: number | bigint };
    return Number(result.changes ?? 0) > 0;
  }

  /** How many accounts reached each step. */
  funnelCounts(): Record<string, number> {
    const rows = this.#db
      .prepare(`SELECT step, COUNT(*) AS n FROM funnel_step GROUP BY step`)
      .all() as Row[];

    const counts: Record<string, number> = {};
    for (const row of rows) counts[String(row['step'])] = Number(row['n']);
    return counts;
  }

  /**
   * Days between signing up and recording something, per account.
   *
   * Only accounts that did both. The ones that never captured anything are
   * the funnel's business, not this number's: including them as a large value
   * would make a drop-off look like a delay.
   */
  daysToFirstCapture(): number[] {
    const rows = this.#db
      .prepare(
        `SELECT julianday(c.on_day) - julianday(s.on_day) AS days
           FROM funnel_step s
           JOIN funnel_step c ON c.user_id = s.user_id AND c.step = 'first_capture'
          WHERE s.step = 'signed_up'`,
      )
      .all() as Row[];
    return rows.map((row) => Math.round(Number(row['days'] ?? 0)));
  }

  /**
   * Which accounts reached a given step.
   *
   * Ids rather than a count, because an experiment's result is a rate inside
   * each arm and the arm is a function of the account id — so the split has
   * to happen where the ids are. The caller hashes them and returns counts;
   * nothing identifying reaches the report.
   *
   * This is the one funnel read that returns identifiers, and it stays in
   * the operator's route behind the admin token, like the rest of them.
   */
  funnelMembers(step: string): string[] {
    const rows = this.#db
      .prepare(`SELECT user_id FROM funnel_step WHERE step = ?`)
      .all(step) as Row[];
    return rows.map((row) => String(row['user_id']));
  }

  /** Where waitlist joins came from, by the page they were on. */
  waitlistSources(): Record<string, number> {
    const rows = this.#db
      .prepare(
        `SELECT COALESCE(source, 'unknown') AS source, COUNT(*) AS n
           FROM waitlist GROUP BY COALESCE(source, 'unknown')`,
      )
      .all() as Row[];

    const counts: Record<string, number> = {};
    for (const row of rows) counts[String(row['source'])] = Number(row['n']);
    return counts;
  }

  // -------------------------------------------------------------------------
  // Billing customers, and referrals
  // -------------------------------------------------------------------------

  /**
   * Remembers that this processor's customer is this account.
   *
   * Written when a checkout completes, because that is the one event carrying
   * both ids. Every later subscription event for that customer resolves
   * through this row — there is no other way to join them without calling the
   * processor's API, which would mean holding a key that can move money.
   *
   * Replaces in place. A customer id is stable, and a person who buys twice
   * has not become two people.
   */
  linkBillingCustomer(provider: string, customerId: string, userId: string): void {
    this.#db
      .prepare(
        `INSERT INTO billing_customer (provider, customer_id, user_id, created_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(provider, customer_id)
         DO UPDATE SET user_id = excluded.user_id`,
      )
      .run(provider, customerId, userId, this.#now());
  }

  userForBillingCustomer(provider: string, customerId: string): string | null {
    const row = this.#db
      .prepare(`SELECT user_id FROM billing_customer WHERE provider = ? AND customer_id = ?`)
      .get(provider, customerId) as Row | undefined;
    return row === undefined ? null : str(row['user_id']);
  }

  /**
   * This user's code, created on first ask.
   *
   * Most accounts never share one, so a row at sign-up would be a row for
   * nothing. Asking twice returns the same code: it goes in a link somebody
   * may already have sent.
   */
  referralCodeFor(userId: string): string {
    const existing = this.#db
      .prepare(`SELECT code FROM referral WHERE user_id = ?`)
      .get(userId) as Row | undefined;
    if (existing !== undefined) return str(existing['code']);

    const code = this.#unusedReferralCode();
    this.#db
      .prepare(`INSERT INTO referral (user_id, code, created_at) VALUES (?, ?, ?)`)
      .run(userId, code, this.#now());
    return code;
  }

  userForReferralCode(code: string): string | null {
    const row = this.#db.prepare(`SELECT user_id FROM referral WHERE code = ?`).get(code) as
      | Row
      | undefined;
    return row === undefined ? null : str(row['user_id']);
  }

  /** How many accounts came in on this code. */
  countReferralClaims(code: string): number {
    const row = this.#db
      .prepare(`SELECT COUNT(*) AS n FROM referral_claim WHERE code = ?`)
      .get(code) as Row | undefined;
    return Number(row?.['n'] ?? 0);
  }

  referralClaimedBy(userId: string): string | null {
    const row = this.#db.prepare(`SELECT code FROM referral_claim WHERE user_id = ?`).get(userId) as
      | Row
      | undefined;
    return row === undefined ? null : str(row['code']);
  }

  /**
   * Records a claim, once per account, ever.
   *
   * Returns false when this account has already claimed one. The primary key
   * would refuse the second row anyway; this reports it instead of throwing,
   * because a person tapping a link twice is not an error condition.
   */
  recordReferralClaim(userId: string, code: string): boolean {
    const result = this.#db
      .prepare(
        `INSERT INTO referral_claim (user_id, code, at) VALUES (?, ?, ?)
         ON CONFLICT(user_id) DO NOTHING`,
      )
      .run(userId, code, this.#now()) as { changes?: number | bigint };
    return Number(result.changes ?? 0) > 0;
  }

  /**
   * Records that this payer's referrer has been paid out, once, ever.
   *
   * Returns false when the row was already there. That is the whole of the
   * idempotency guarantee for the give-a-month reward, and it is deliberately
   * a primary key rather than a check in the route: processors redeliver
   * webhooks, they redeliver them out of order, and they redeliver them days
   * later. A conditional in a handler is something a retry gets past; a
   * primary key is not.
   */
  recordReferralPayout(payerId: string, referrerId: string, days: number): boolean {
    const result = this.#db
      .prepare(
        `INSERT INTO referral_payout (payer_user_id, referrer_user_id, days, at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(payer_user_id) DO NOTHING`,
      )
      .run(payerId, referrerId, days, this.#now()) as { changes?: number | bigint };
    return Number(result.changes ?? 0) > 0;
  }

  /** How many referred friends of this account went on to pay. */
  countReferralPayouts(referrerId: string): number {
    const row = this.#db
      .prepare(`SELECT COUNT(*) AS n FROM referral_payout WHERE referrer_user_id = ?`)
      .get(referrerId) as Row | undefined;
    return Number(row?.['n'] ?? 0);
  }

  /** Days granted to this account, and how many have been spent. */
  referralCredit(userId: string): { granted: number; spent: number } {
    const row = this.#db
      .prepare(`SELECT granted, spent FROM referral_credit WHERE user_id = ?`)
      .get(userId) as Row | undefined;
    return {
      granted: Number(row?.['granted'] ?? 0),
      spent: Number(row?.['spent'] ?? 0),
    };
  }

  /** Adds to what has been granted. Returns the balance afterwards. */
  grantReferralCredit(userId: string, days: number): number {
    this.#db
      .prepare(
        `INSERT INTO referral_credit (user_id, granted, spent) VALUES (?, ?, 0)
         ON CONFLICT(user_id) DO UPDATE SET granted = granted + excluded.granted`,
      )
      .run(userId, days);
    const credit = this.referralCredit(userId);
    return Math.max(0, credit.granted - credit.spent);
  }

  /**
   * Marks held days as spent.
   *
   * `spent` only ever rises, and never past `granted` — so a double call,
   * which is what a crash between this and the trial extension would produce,
   * cannot take the balance negative or hand out the same days twice.
   */
  spendReferralCredit(userId: string, days: number): void {
    this.#db
      .prepare(
        `UPDATE referral_credit SET spent = MIN(granted, spent + ?) WHERE user_id = ?`,
      )
      .run(days, userId);
  }

  // -------------------------------------------------------------------------
  // Shared trip cards
  //
  // The one row in this database meant to be read by somebody with no
  // account. See the schema for why the token is the primary key and why the
  // row holds a period rather than a report.
  // -------------------------------------------------------------------------

  /**
   * Stores a share, under a token the caller generated.
   *
   * The token comes in rather than being made here because it has to be
   * unguessable, and unguessable is a job for `node:crypto` in the server
   * rather than for this file, which has no business deciding how much
   * entropy a public URL needs.
   */
  createTripShare(share: {
    token: string;
    userId: string;
    ledgerId: string;
    name: string;
    from: string;
    to: string;
    showTitle: boolean;
    showDates: boolean;
    showMerchants: boolean;
    showCategories: boolean;
  }): void {
    this.#db
      .prepare(
        `INSERT INTO trip_share
           (token, user_id, ledger_id, name, from_date, to_date,
            show_title, show_dates, show_merchants, show_categories, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        share.token,
        share.userId,
        share.ledgerId,
        share.name,
        share.from,
        share.to,
        share.showTitle ? 1 : 0,
        share.showDates ? 1 : 0,
        share.showMerchants ? 1 : 0,
        share.showCategories ? 1 : 0,
        this.#now(),
      );
  }

  /**
   * A share by its token, or null — including when it has been revoked.
   *
   * A revoked share reads as absent rather than as revoked. Telling a caller
   * "this link existed and was withdrawn" is a fact about the person who
   * withdrew it, offered to whoever still has the URL.
   */
  tripShare(token: string): TripShareRow | null {
    const row = this.#db
      .prepare(`SELECT * FROM trip_share WHERE token = ? AND revoked_at IS NULL`)
      .get(token) as Row | undefined;
    return row === undefined ? null : this.#rowToTripShare(row);
  }

  /** Every share this account has made, revoked ones included. */
  tripSharesOf(userId: string): TripShareRow[] {
    const rows = this.#db
      .prepare(`SELECT * FROM trip_share WHERE user_id = ? ORDER BY created_at DESC`)
      .all(userId) as Row[];
    return rows.map((row) => this.#rowToTripShare(row));
  }

  /**
   * Withdraws a share, if it belongs to this account.
   *
   * Scoped to the owner in the statement rather than checked before it: a
   * check and a write are two steps, and the one that matters is the write.
   */
  revokeTripShare(userId: string, token: string): boolean {
    const result = this.#db
      .prepare(
        `UPDATE trip_share SET revoked_at = ?
          WHERE token = ? AND user_id = ? AND revoked_at IS NULL`,
      )
      .run(this.#now(), token, userId) as { changes?: number | bigint };
    return Number(result.changes ?? 0) > 0;
  }

  #rowToTripShare(row: Row): TripShareRow {
    return {
      token: str(row['token']),
      userId: str(row['user_id']),
      ledgerId: str(row['ledger_id']),
      name: str(row['name']),
      from: str(row['from_date']),
      to: str(row['to_date']),
      showTitle: Number(row['show_title']) === 1,
      showDates: Number(row['show_dates']) === 1,
      showMerchants: Number(row['show_merchants']) === 1,
      showCategories: Number(row['show_categories']) === 1,
      createdAt: str(row['created_at']),
      revokedAt: nullableStr(row['revoked_at']),
    };
  }

  // -------------------------------------------------------------------------
  // The waitlist
  //
  // The one part of the store with no ledger behind it: these are people who
  // have no account yet. It holds an email and a code, because there is
  // nothing else worth holding about somebody who has not signed up.
  // -------------------------------------------------------------------------

  /**
   * Idempotent on purpose. Someone who submits twice — a double click, a
   * second device — gets their own code back rather than an error telling
   * them they are already on a list, which is both unhelpful and a way to
   * check whether an address is on it.
   */
  joinWaitlist(input: { email: string; referredByCode?: string | null; source?: string | null }): WaitlistEntry {
    const email = input.email.trim();
    const existing = this.#db
      .prepare(`SELECT * FROM waitlist WHERE lower(email) = lower(?)`)
      .get(email) as Row | undefined;

    if (existing !== undefined) return this.#rowToWaitlist(existing);

    const entry: WaitlistEntry = {
      id: randomUUID(),
      email,
      referralCode: this.#unusedReferralCode(),
      referredByCode: input.referredByCode ?? null,
      source: input.source ?? null,
      createdAt: this.#now(),
      invitedAt: null,
    };

    this.#db
      .prepare(
        `INSERT INTO waitlist (id, email, referral_code, referred_by_code, source, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        entry.id,
        entry.email,
        entry.referralCode,
        entry.referredByCode,
        entry.source,
        entry.createdAt,
      );

    return entry;
  }

  getWaitlistByCode(code: string): WaitlistEntry | null {
    const row = this.#db
      .prepare(`SELECT * FROM waitlist WHERE referral_code = ?`)
      .get(code) as Row | undefined;
    return row === undefined ? null : this.#rowToWaitlist(row);
  }

  /**
   * Leave the waitlist, from the link in the footer of every message.
   *
   * The row goes, rather than gaining an `unsubscribed` flag. Somebody who
   * asks to be taken off a list they never had an account for is asking to be
   * forgotten, and a flag means their address is still here. A tombstone
   * would stop them being re-added silently, but nothing adds them except
   * their own form submission, so there is nothing to stop.
   *
   * Addressed by referral code, not by email: the code is already in the link
   * and in their inbox, so leaving needs no password, and the route it backs
   * cannot be used to check whether an address is on the list.
   *
   * Returns false for a code that is not there, which the route reports as
   * success anyway — see the route for why.
   */
  leaveWaitlist(code: string): boolean {
    const result = this.#db.prepare(`DELETE FROM waitlist WHERE referral_code = ?`).run(code) as {
      changes?: number | bigint;
    };
    return Number(result.changes ?? 0) > 0;
  }

  /**
   * 1-based, by join time. What everybody asks first.
   *
   * Insertion order breaks ties, because two people can join in the same
   * millisecond. An earlier version tied on the row's id, which is a random
   * UUID — so whoever joined second was sometimes told they were first, and
   * the answer changed depending on which ids had been generated. Position
   * has to follow the order people actually arrived in.
   *
   * SQLite gives that for free as `rowid`. The Postgres table carries an
   * `ordinal bigserial` for the same purpose.
   */
  waitlistPosition(id: string): number {
    const row = this.#db
      .prepare(
        `SELECT COUNT(*) AS ahead FROM waitlist
          WHERE rowid < (SELECT rowid FROM waitlist WHERE id = ?)`,
      )
      .get(id) as Row | undefined;
    return Number(row?.['ahead'] ?? 0) + 1;
  }

  countReferrals(code: string): number {
    const row = this.#db
      .prepare(`SELECT COUNT(*) AS n FROM waitlist WHERE referred_by_code = ?`)
      .get(code) as Row | undefined;
    return Number(row?.['n'] ?? 0);
  }

  waitlistSize(): number {
    const row = this.#db.prepare(`SELECT COUNT(*) AS n FROM waitlist`).get() as Row | undefined;
    return Number(row?.['n'] ?? 0);
  }

  /**
   * No 0/O or 1/I/L: this code gets read aloud and typed from a screenshot.
   */
  #unusedReferralCode(): string {
    const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const bytes = randomBytes(8);
      const code = [...bytes].map((byte) => alphabet[byte % alphabet.length]).join('');
      // Both tables, one pool: a code somebody types must never be able to
      // mean two different things depending on which route reads it.
      if (this.getWaitlistByCode(code) === null && this.userForReferralCode(code) === null) {
        return code;
      }
    }
    throw new Error('Could not find an unused referral code.');
  }

  #rowToWaitlist(row: Row): WaitlistEntry {
    return {
      id: str(row['id']),
      email: str(row['email']),
      referralCode: str(row['referral_code']),
      referredByCode: nullableStr(row['referred_by_code']),
      source: nullableStr(row['source']),
      createdAt: str(row['created_at']),
      invitedAt: nullableStr(row['invited_at']),
    };
  }

  listRules(ledgerId: string): CategoryRule[] {
    const rows = this.#db
      .prepare(`SELECT * FROM category_rule WHERE ledger_id = ? AND deleted_at IS NULL ORDER BY priority DESC`)
      .all(ledgerId) as Row[];
    return rows.map((row) => ({
      id: str(row['id']),
      ledgerId: str(row['ledger_id']),
      matchType: str(row['match_type']) as CategoryRule['matchType'],
      pattern: str(row['pattern']),
      categoryId: str(row['category_id']),
      priority: num(row['priority']),
      createdAt: str(row['created_at']),
      deletedAt: nullableStr(row['deleted_at']),
    }));
  }

  /**
   * A correction becomes a rule, so the same merchant never needs the model
   * again. Re-correcting the same merchant replaces the rule rather than
   * stacking a second one.
   */
  learnRule(input: {
    ledgerId: string;
    matchType: CategoryRule['matchType'];
    pattern: string;
    categoryId: string;
    priority?: number;
  }): CategoryRule {
    this.#db
      .prepare(
        `UPDATE category_rule SET deleted_at = ?
         WHERE ledger_id = ? AND match_type = ? AND lower(pattern) = lower(?) AND deleted_at IS NULL`,
      )
      .run(this.#now(), input.ledgerId, input.matchType, input.pattern);

    const rule: CategoryRule = {
      id: randomUUID(),
      ledgerId: input.ledgerId,
      matchType: input.matchType,
      pattern: input.pattern,
      categoryId: input.categoryId,
      priority: input.priority ?? (input.matchType === 'merchant_exact' ? 100 : 50),
      createdAt: this.#now(),
      deletedAt: null,
    };
    this.#db
      .prepare(
        `INSERT INTO category_rule (id, ledger_id, match_type, pattern, category_id, priority, created_at)
         VALUES (?,?,?,?,?,?,?)`,
      )
      .run(rule.id, rule.ledgerId, rule.matchType, rule.pattern, rule.categoryId, rule.priority, rule.createdAt);
    return rule;
  }

  /**
   * The local fast path (NFR-P-01). A hit here means no model call at all,
   * which is where the sub-50ms and most of the cost saving come from.
   */
  applyRules(ledgerId: string, input: { merchantName?: string | null; note?: string | null }): string | null {
    const merchant = (input.merchantName ?? '').toLowerCase();
    const note = (input.note ?? '').toLowerCase();

    for (const rule of this.listRules(ledgerId)) {
      const pattern = rule.pattern.toLowerCase();
      const hit =
        rule.matchType === 'merchant_exact'
          ? merchant === pattern
          : rule.matchType === 'merchant_contains'
            ? merchant.length > 0 && merchant.includes(pattern)
            : note.length > 0 && note.includes(pattern);
      if (hit) return rule.categoryId;
    }
    return null;
  }
}
