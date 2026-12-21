/**
 * Kiwi web.
 *
 * The page shows a report, not a hand-assembled dashboard: it asks the API for
 * a standard report's fact set and renders the blocks it gets back. That means
 * the built-in view and a report the user writes themselves go down the same
 * path, and no figure on screen was computed by this app.
 */

import { BRAND } from '@kiwi/brand';
import {
  KiwiClient,
  formatPeriod,
  isScalar,
  isSeries,
  type AccountStatus,
  type ReportPlan,
} from '@kiwi/client';
import type { FactSet } from '@kiwi/report-spec';
import type { Category, Ledger, Transaction } from '@kiwi/ledger';
import type { ScalarFact, SeriesFact } from '@kiwi/metrics';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { BarSeries, KpiRow, SeriesTable } from './components/Facts.tsx';
import { AccountSection } from './components/Account.tsx';
import { Referral } from './components/Referral.tsx';
import { AskBar } from './components/Ask.tsx';
import { SignIn } from './components/SignIn.tsx';
import { authApi, currentToken, sessionStore, signInConfigured } from './session.ts';
import { CaptureBar } from './components/Capture.tsx';
import { SourceDrawer, TraceDrawer, TransactionRows } from './components/Transactions.tsx';

// The token comes from the session when there is one, and from the
// development token when there is no Supabase project. Either way the client
// asks for it per request rather than holding it, so a refresh is invisible
// from here.
const client = new KiwiClient(import.meta.env['VITE_API_URL'] ?? '', { token: currentToken });

const REPORT_TABS = [
  { id: 'monthly_review', label: 'This month' },
  { id: 'fx_exposure', label: 'FX exposure' },
  { id: 'budget_replan', label: 'Budget' },
  { id: 'subscription_audit', label: 'Subscriptions' },
  { id: 'large_anomalies', label: 'Unusual' },
  { id: 'tax_pack', label: 'Tax pack' },
] as const;

interface McpEntry {
  id: string;
  client: string;
  tool: string;
  scope: 'read' | 'write';
  summary: string;
  at: string;
}

type Drill = { label: string; ids: readonly string[] };

export default function App() {
  const [ledger, setLedger] = useState<Ledger | null>(null);
  const [accountId, setAccountId] = useState<string>('');
  const [pendingCount, setPendingCount] = useState(0);
  const [categories, setCategories] = useState<Category[]>([]);
  const [reportId, setReportId] = useState<string>('monthly_review');
  const [factSet, setFactSet] = useState<FactSet | null>(null);
  const [plan, setPlan] = useState<ReportPlan | null>(null);
  /** Set when a planned report has been saved, so it can be exported as a Skill. */
  const [savedReportId, setSavedReportId] = useState<string | null>(null);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [pending, setPending] = useState<Transaction[]>([]);
  const [drill, setDrill] = useState<Drill | null>(null);
  const [openTxn, setOpenTxn] = useState<string | null>(null);
  const [mcpAccess, setMcpAccess] = useState<McpEntry[]>([]);
  const [skill, setSkill] = useState<{ slug: string; files: Record<string, string> } | null>(null);
  /** The plan, as the server reports it. Never worked out here. */
  const [account, setAccount] = useState<AccountStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [signedIn, setSignedIn] = useState(!signInConfigured || sessionStore?.signedIn === true);

  const categoryNames = useMemo(
    () => new Map(categories.map((category) => [category.id, category.name])),
    [categories],
  );

  const load = useCallback(
    async (ledgerId: string, report: string) => {
      const [overview, categoryList, reportResult, recent, review, access, status] =
        await Promise.all([
          client.overview(ledgerId),
          client.categories(ledgerId),
          client.standardReport(ledgerId, report),
          client.transactions(ledgerId, { limit: 20 }),
          client.transactions(ledgerId, { status: 'pending_review', limit: 20 }),
          client.mcpAccess(ledgerId),
          client.account(),
        ]);

      setLedger(overview.ledger);
      setAccountId(overview.accounts[0]?.id ?? '');
      setPendingCount(overview.pendingCount);
      setCategories(categoryList.categories);
      setFactSet(reportResult.factSet);
      setTransactions(recent.transactions);
      setPending(review.transactions);
      setMcpAccess(access.entries);
      setAccount(status);
    },
    [],
  );

  const refresh = useCallback(async () => {
    if (ledger === null) return;
    if (plan !== null) {
      // A planned report is re-planned rather than re-fetched, so a capture
      // made while it is open shows up in it.
      const again = await client.planReport(ledger.id, plan.question);
      setPlan(again.plan);
      setFactSet(again.factSet);
      return;
    }
    await load(ledger.id, reportId);
  }, [ledger, reportId, plan, load]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const { ledgers } = await client.listLedgers();
        const first = ledgers[0];
        if (first === undefined) {
          setError('No ledger yet. Start the API with `pnpm --filter @kiwi/api dev`.');
          return;
        }
        if (!cancelled) await load(first.id, reportId);
      } catch (cause) {
        if (!cancelled) {
          setError(
            cause instanceof Error
              ? `${cause.message} — is the API running on :8787?`
              : String(cause),
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // Report changes are handled by the tab handler so the whole page does not
    // remount when only one block needs refetching.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function switchReport(next: string) {
    setReportId(next);
    setPlan(null);
    setSavedReportId(null);
    if (ledger !== null) await load(ledger.id, next);
  }

  if (signInConfigured && !signedIn && authApi !== null && sessionStore !== null) {
    return (
      <SignIn
        api={authApi}
        store={sessionStore}
        onSignedIn={() => {
          setSignedIn(true);
          window.location.reload();
        }}
      />
    );
  }

  if (loading) return <div className="app"><p className="spinner">Loading…</p></div>;

  if (error !== null) {
    return (
      <div className="app">
        <header className="masthead">
          <div className="eyebrow">{BRAND.name}</div>
          <h1>Can’t reach the ledger</h1>
        </header>
        <p className="note error">{error}</p>
      </div>
    );
  }

  return (
    <div className="app">
      <header className="masthead">
        <div className="eyebrow">{BRAND.name}</div>
        <h1>{factSet?.specTitle ?? 'Ledger'}</h1>
        <p className="sub">
          {ledger?.name} ·{' '}
          {factSet !== null &&
            formatPeriod(factSet.basis.period.from, factSet.basis.period.to)}{' '}
          · figures in {factSet?.basis.baseCurrency} at the{' '}
          {factSet?.basis.fxMode === 'transaction' ? 'rate actually paid' : 'reporting rate'}
        </p>

        <nav className="toolbar">
          {REPORT_TABS.map((tab) => (
            <button
              key={tab.id}
              aria-pressed={plan === null && reportId === tab.id}
              onClick={() => void switchReport(tab.id)}
            >
              {tab.label}
            </button>
          ))}
          <span style={{ flex: 1 }} />
          {ledger !== null && (
            <>
              <button
                disabled={plan !== null && savedReportId === null}
                title={
                  plan !== null && savedReportId === null
                    ? 'Save the planned report first — a Skill carries a spec, so the spec has to exist.'
                    : undefined
                }
                onClick={() => {
                  void client
                    .skillBundle(ledger.id, savedReportId ?? reportId)
                    .then((result) => setSkill(result.bundle));
                }}
              >
                Export as Skill
              </button>
              <button
                onClick={() => {
                  // The URL carries a token that may need refreshing first,
                  // so it is resolved on the click rather than rendered.
                  void client.exportUrl(ledger.id).then((url) => {
                    window.location.href = url;
                  });
                }}
              >
                Export CSV
              </button>
            </>
          )}
        </nav>
      </header>

      {ledger !== null && (
        <AskBar
          client={client}
          ledgerId={ledger.id}
          plan={plan}
          onPlanned={(result) => {
            setPlan(result.plan);
            setFactSet(result.factSet as FactSet);
            setSavedReportId(null);
          }}
          onCleared={() => {
            setPlan(null);
            setSavedReportId(null);
            void load(ledger.id, reportId);
          }}
          onSaved={(id) => setSavedReportId(id)}
        />
      )}

      {factSet?.blocks.map((block) => {
        const scalars = block.facts.filter(isScalar);
        const seriesFacts = block.facts.filter(isSeries);
        const comparison = block.comparisonFacts?.filter(isScalar);

        if (block.type === 'metric_row' && scalars.length > 0) {
          return (
            <section key={block.id}>
              <h2>{block.title ?? 'Headline'}</h2>
              <KpiRow
                facts={scalars as ScalarFact[]}
                comparison={comparison as ScalarFact[] | undefined}
                onDrill={(fact) => setDrill({ label: fact.label, ids: fact.sourceTxnIds })}
              />
            </section>
          );
        }

        if (block.type === 'chart' && seriesFacts[0] !== undefined) {
          return (
            <section key={block.id}>
              <h2>{block.title ?? seriesFacts[0].label}</h2>
              <BarSeries
                fact={seriesFacts[0] as SeriesFact}
                onDrill={(fact) => setDrill({ label: fact.label, ids: fact.sourceTxnIds })}
              />
            </section>
          );
        }

        if (block.type === 'table' && seriesFacts[0] !== undefined) {
          return (
            <section key={block.id}>
              <h2>{block.title ?? seriesFacts[0].label}</h2>
              <SeriesTable
                fact={seriesFacts[0] as SeriesFact}
                onDrill={(fact) => setDrill({ label: fact.label, ids: fact.sourceTxnIds })}
              />
            </section>
          );
        }

        if (block.type === 'narrative') {
          return (
            <section key={block.id}>
              <h2>Reading</h2>
              <p className="note warn">
                A written reading of these figures goes here. It is not generated yet: the narrator
                runs a model, and every number it writes is checked against this fact set before
                you see it.
              </p>
            </section>
          );
        }

        return null;
      })}

      {ledger !== null && accountId !== '' && (
        <CaptureBar
          client={client}
          ledgerId={ledger.id}
          accountId={accountId}
          onCommitted={() => void refresh()}
        />
      )}

      {pending.length > 0 && (
        <section>
          <h2>
            Waiting for you <span className="count">{pendingCount}</span>
          </h2>
          <p className="hint">
            These were read with low confidence, so they are held out of every figure above until
            you confirm them.
          </p>
          <TransactionRows
            transactions={pending}
            categories={categoryNames}
            onOpen={setOpenTxn}
          />
        </section>
      )}

      <section>
        <h2>
          What your AI has read <span className="count">{mcpAccess.length}</span>
        </h2>
        {mcpAccess.length === 0 ? (
          <p className="hint">
            Nothing yet. Connect {BRAND.shortName} to your own Claude or ChatGPT and every read it
            makes shows up here — read-only unless you turn writing on.
          </p>
        ) : (
          <div className="rows">
            {mcpAccess.map((entry) => (
              <div className="row" key={entry.id} style={{ cursor: 'default' }}>
                <span className="row-date">{entry.at.slice(5, 16).replace('T', ' ')}</span>
                <span className="row-main">
                  <span className="row-title">
                    {entry.client} {entry.summary}
                  </span>
                  <span className="row-meta">{entry.tool}</span>
                </span>
                <span className={`chip ${entry.scope === 'write' ? 'review' : 'foreign'}`}>
                  {entry.scope}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>

      <section>
        <h2>Recent</h2>
        <TransactionRows
          transactions={transactions}
          categories={categoryNames}
          onOpen={setOpenTxn}
        />
      </section>

      {account !== null && (
        <Referral
          client={client}
          account={account}
          // The claim changes the trial, which changes the plan line in the
          // section below it. Reloading is cheaper than threading the new
          // account status back up by hand.
          onClaimed={() => void refresh()}
        />
      )}

      <AccountSection
        client={client}
        account={account}
        onDeleted={() => {
          // The ledger is gone. The next load creates an empty one rather than
          // leaving the page pointing at something that no longer exists.
          setLedger(null);
          void refresh();
        }}
      />

      {drill !== null && (
        <SourceDrawer
          client={client}
          label={drill.label}
          ids={drill.ids}
          categories={categoryNames}
          onClose={() => setDrill(null)}
          onOpenTransaction={(id) => {
            setDrill(null);
            setOpenTxn(id);
          }}
        />
      )}

      {skill !== null && (
        <div className="drawer-backdrop" onClick={() => setSkill(null)}>
          <div className="drawer" onClick={(event) => event.stopPropagation()}>
            <button className="close" onClick={() => setSkill(null)}>
              Close
            </button>
            <h3>{skill.slug}</h3>
            <p className="sub">
              Drop this folder into your own agent’s skills directory. It carries the spec, not
              your figures.
            </p>
            {Object.entries(skill.files).map(([path, contents]) => (
              <div key={path}>
                <h2 style={{ marginTop: 20 }}>{path}</h2>
                <pre
                  style={{
                    background: 'var(--surface)',
                    border: '1px solid var(--rule)',
                    padding: 14,
                    overflowX: 'auto',
                    fontSize: 12,
                    whiteSpace: 'pre-wrap',
                  }}
                >
                  {contents}
                </pre>
              </div>
            ))}
          </div>
        </div>
      )}

      {openTxn !== null && (
        <TraceDrawer
          client={client}
          transactionId={openTxn}
          categories={categoryNames}
          onClose={() => setOpenTxn(null)}
          onChanged={() => void refresh()}
        />
      )}
    </div>
  );
}
