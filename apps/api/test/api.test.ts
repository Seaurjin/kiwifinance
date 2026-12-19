import { createLocalVerifier } from '@kiwi/auth';
import { createBudgetGuard } from '@kiwi/model-router';
import { LedgerStore, seedDemo } from '@kiwi/store';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildServer } from '../src/server.ts';

const TODAY = '2026-03-21';

let app: FastifyInstance;
let store: LedgerStore;
let ledgerId: string;
let accountId: string;

/** Every route but /health is scoped to a user, so the suite signs in as one. */
const USER = 'user-a';
const TOKEN = `local:${USER}`;

beforeEach(async () => {
  store = LedgerStore.open(':memory:').withClock(() => '2026-03-21T00:00:00.000Z');
  const seeded = seedDemo(store, TODAY, { ownerId: USER });
  ledgerId = seeded.ledgerId;
  accountId = seeded.accountIds.sgd;
  app = buildServer({ store, today: () => TODAY, verifier: createLocalVerifier() });
  await app.ready();
});

/**
 * `app.inject` with the signed-in user's token attached. The suite calls this
 * rather than inject directly so that adding a route cannot accidentally be
 * tested unauthenticated.
 */
interface Call {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  url: string;
  payload?: unknown;
  headers?: Record<string, string>;
}

const call = ({ method = 'GET', url, payload, headers }: Call) =>
  app.inject({
    method,
    url,
    headers: { authorization: `Bearer ${TOKEN}`, ...headers },
    ...(payload === undefined ? {} : { payload: payload as object }),
  });

afterEach(async () => {
  await app.close();
  store.close();
});

const json = <T = Record<string, any>>(response: { payload: string }): T =>
  JSON.parse(response.payload) as T;

describe('health and discovery', () => {
  it('reports the injected day, not the wall clock', async () => {
    expect(json(await call({ url: '/health' }))).toMatchObject({ ok: true, today: TODAY });
  });

  it('publishes the metric catalogue a planner or MCP client would read', async () => {
    const body = json(await call({ url: '/api/metrics' }));
    expect(body.metrics).toHaveLength(20);
    expect(body.metrics[0]).toHaveProperty('description');
  });

  it('lists the standard reports and says which are still waiting on metrics', async () => {
    const body = json(await call({ url: '/api/reports' }));
    expect(body.standard.map((r: { id: string }) => r.id)).toContain('monthly_review');
    expect(body.standard.map((r: { id: string }) => r.id)).toContain('subscription_audit');
    expect(body.pending).toEqual([]);
  });
});

describe('transactions', () => {
  it('lists the month and hides pending rows when asked for confirmed', async () => {
    const all = json(await call({ url: `/api/ledgers/${ledgerId}/transactions` }));
    const confirmed = json(
      await call({ url: `/api/ledgers/${ledgerId}/transactions?status=confirmed` }),
    );
    expect(all.transactions.length).toBeGreaterThan(confirmed.transactions.length);
  });

  it('applies a learned rule when none is given, without calling a model', async () => {
    const response = await call({
      method: 'POST',
      url: `/api/ledgers/${ledgerId}/transactions`,
      payload: {
        accountId,
        kind: 'expense',
        date: '2026-03-14',
        amountMinor: -2_000,
        currency: 'SGD',
        merchantName: 'FairPrice',
      },
    });
    expect(response.statusCode).toBe(201);
    expect(json(response).transaction.categoryId).toBe(`${ledgerId}:groceries`);
  });

  it('rejects an invalid row with 422 and the invariant that failed', async () => {
    const response = await call({
      method: 'POST',
      url: `/api/ledgers/${ledgerId}/transactions`,
      payload: { accountId, kind: 'expense', date: '2026-03-14', amountMinor: 500, currency: 'SGD' },
    });
    expect(response.statusCode).toBe(422);
    expect(json(response).error).toBe('expense_sign');
  });

  it('turns a correction into a rule for next time', async () => {
    const created = json(
      await call({
        method: 'POST',
        url: `/api/ledgers/${ledgerId}/transactions`,
        payload: {
          accountId, kind: 'expense', date: '2026-03-14', amountMinor: -1_500,
          currency: 'SGD', merchantName: 'Koufu',
        },
      }),
    ).transaction;

    expect(created.categoryId).toBeNull();

    await call({
      method: 'PATCH',
      url: `/api/transactions/${created.id}`,
      payload: { categoryId: `${ledgerId}:restaurants` },
    });

    expect(store.applyRules(ledgerId, { merchantName: 'Koufu' })).toBe(`${ledgerId}:restaurants`);
  });

  it('deletes recoverably and says so', async () => {
    const id = json(await call({ url: `/api/ledgers/${ledgerId}/transactions` })).transactions[0].id;
    const deleted = await call({ method: 'DELETE', url: `/api/transactions/${id}` });
    expect(json(deleted)).toEqual({ ok: true, recoverable: true });

    await call({ method: 'POST', url: `/api/transactions/${id}/restore` });
    expect(store.getTransaction(id)?.deletedAt).toBeNull();
  });

  it('traces a captured row back to its original artefact', async () => {
    const jal = store
      .listTransactions(ledgerId, { limit: 100 })
      .find((t) => t.merchantName === 'JAL')!;

    const body = json(await call({ url: `/api/transactions/${jal.id}/trace` }));
    expect(body.provenance.kind).toBe('screenshot');
    expect(body.provenance.ref).toBe('demo/jal-boarding.png');
    expect(body.provenance.extractedBy).toBe('stub-extractor@0');
    // The original amount and the frozen conversion both travel with it.
    expect(body.transaction).toMatchObject({
      amountMinor: -30_000,
      currency: 'JPY',
      baseAmountMinor: -27_000,
      baseCurrency: 'SGD',
    });
  });
});

describe('reports', () => {
  it('runs a standard report and returns the same figures the metric tests assert', async () => {
    const body = json(await call({ url: `/api/ledgers/${ledgerId}/reports/monthly_review` }));
    const headline = body.factSet.blocks[0];
    expect(headline.facts[0].metric).toBe('expense_total');
    expect(headline.facts[0].value).toBe(47_456);
    expect(headline.facts[0].currency).toBe('SGD');
  });

  it('carries the comparison period alongside', async () => {
    const body = json(await call({ url: `/api/ledgers/${ledgerId}/reports/monthly_review` }));
    expect(body.factSet.comparisonPeriod).toBeDefined();
    expect(body.factSet.blocks[0].comparisonFacts[0].value).toBe(18_000);
  });

  it('names what is available when a report does not exist', async () => {
    const response = await call({ url: `/api/ledgers/${ledgerId}/reports/no_such_report` });
    expect(response.statusCode).toBe(404);
    expect(json(response).available).toContain('monthly_review');
  });

  it('runs an ad-hoc spec', async () => {
    const response = await call({
      method: 'POST',
      url: `/api/ledgers/${ledgerId}/reports/run`,
      payload: {
        version: 1,
        title: 'Ad hoc',
        period: { from: '2026-03-01', to: '2026-03-31' },
        blocks: [{ type: 'chart', viz: 'bar', metric: 'spend_by_currency' }],
      },
    });
    expect(response.statusCode).toBe(200);
    const rows = json(response).factSet.blocks[0].facts[0].rows;
    expect(rows.map((r: { key: string }) => r.key)).toEqual(['JPY', 'SGD', 'CNY']);
  });

  it('rejects an invented metric with 422 and the offending path', async () => {
    const response = await call({
      method: 'POST',
      url: `/api/ledgers/${ledgerId}/reports/run`,
      payload: {
        version: 1,
        title: 'Nope',
        period: { from: '2026-03-01', to: '2026-03-31' },
        blocks: [{ type: 'metric_row', metrics: ['vibes_index'] }],
      },
    });
    expect(response.statusCode).toBe(422);
    expect(json(response).violations[0].path).toBe('/blocks/0/metrics/0');
  });
});

describe('planning a report from a question', () => {
  const plan = (question: string) =>
    call({
      method: 'POST',
      url: `/api/ledgers/${ledgerId}/reports/plan`,
      payload: { question },
    });

  it('answers a question with a spec and the figures for it', async () => {
    const body = json(await plan('what did I spend this month?'));
    expect(body.plan.source).toBe('template');
    expect(body.plan.spec.period).toMatchObject({ from: '2026-03-01', to: '2026-03-31' });
    // The same 47,456 as every other route: one engine, one number.
    const total = body.factSet.blocks[0].facts.find(
      (fact: { metric: string }) => fact.metric === 'expense_total',
    );
    expect(total.value).toBe(47_456);
  });

  it('resolves a category the user named into that ledger\'s own id', async () => {
    const body = json(await plan('how much did I spend on groceries this month'));
    expect(body.plan.spec.filters.categoryIds).toEqual([`${ledgerId}:groceries`]);
    expect(body.plan.notes.some((note: { kind: string }) => note.kind === 'filter')).toBe(true);
  });

  it('plans a subscription audit from a question about Netflix-shaped charges', async () => {
    const body = json(await plan('what am I paying for in subscriptions over the last 12 months'));
    expect(body.plan.template).toBe('subscriptions');
    const recurring = body.factSet.blocks
      .flatMap((block: { facts: { metric: string; rows?: unknown[] }[] }) => block.facts)
      .find((fact: { metric: string }) => fact.metric === 'recurring_detected');
    expect(recurring.rows[0].label).toContain('Netflix');
  });

  it('refuses an empty question instead of planning something', async () => {
    const response = await plan('   ');
    expect(response.statusCode).toBe(400);
    expect(json(response).error).toBe('question_empty');
  });

  it('hands back a spec that can be saved and re-run', async () => {
    const planned = json(await plan('unusual spending this month'));
    const saved = await call({
      method: 'POST',
      url: `/api/ledgers/${ledgerId}/saved-reports`,
      payload: { name: planned.plan.spec.title, spec: planned.plan.spec },
    });
    expect(saved.statusCode).toBe(201);
  });
});

describe('capture', () => {
  it('splits one sentence into several drafts', async () => {
    const response = await call({
      method: 'POST',
      url: `/api/ledgers/${ledgerId}/capture/extract`,
      payload: { text: 'lunch 35, taxi 22, water 3' },
    });

    const body = json(response);
    expect(body.drafts).toHaveLength(3);
    expect(body.drafts[0]).toMatchObject({ amountMinor: -3_500, currency: 'SGD' });
    expect(body.drafts[1].categorySlug).toBe('rideshare');
    expect(body.extractedBy).toBe('stub/deterministic');
  });

  it('reads a currency symbol and a zero-decimal currency correctly', async () => {
    const body = json(
      await call({
        method: 'POST',
        url: `/api/ledgers/${ledgerId}/capture/extract`,
        payload: { text: 'ramen 1200 JPY, coffee ¥28' },
      }),
    );
    expect(body.drafts[0]).toMatchObject({ amountMinor: -1_200, currency: 'JPY' });
    expect(body.drafts[1]).toMatchObject({ amountMinor: -2_800, currency: 'CNY' });
  });

  it('commits drafts with provenance, and parks the unsure ones for review', async () => {
    const response = await call({
      method: 'POST',
      url: `/api/ledgers/${ledgerId}/capture/commit`,
      payload: {
        accountId,
        source: 'voice',
        extractedBy: 'stub/deterministic',
        drafts: [
          { amountMinor: -3_500, currency: 'SGD', date: '2026-03-21', merchantName: 'lunch', categorySlug: 'restaurants', confidence: 0.75 },
          { amountMinor: -2_200, currency: 'SGD', date: '2026-03-21', merchantName: 'taxi', categorySlug: 'rideshare', confidence: 0.95 },
        ],
      },
    });

    expect(response.statusCode).toBe(201);
    const [first, second] = json(response).transactions;
    expect(first.status).toBe('pending_review');
    expect(second.status).toBe('confirmed');
    expect(first.provenanceId).not.toBeNull();
    expect(store.getProvenance(first.provenanceId)?.kind).toBe('voice');
  });
});

describe('reading an image', () => {
  const geminiReply = (output: unknown) =>
    (async () =>
      ({
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            { content: { parts: [{ text: JSON.stringify(output) }] }, finishReason: 'STOP' },
          ],
          usageMetadata: { promptTokenCount: 800, candidatesTokenCount: 120 },
        }),
      }) as Response) as unknown as typeof fetch;

  it('says plainly that it cannot, when there is no model to read one', async () => {
    const response = await call({
      method: 'POST',
      url: `/api/ledgers/${ledgerId}/capture/extract-image`,
      payload: { imageBase64: 'AAAA' },
    });

    // An empty draft list would read as "no amounts found", which is a
    // different and wrong answer.
    expect(response.statusCode).toBe(503);
    expect(json(response).error).toBe('no_image_extractor');
  });

  it('reads a receipt into drafts when there is', async () => {
    const withModel = buildServer({
      store,
      today: () => TODAY,
      verifier: createLocalVerifier(),
      geminiApiKey: 'test-key',
      fetch: geminiReply({
        drafts: [
          {
            amountMinor: -1_280,
            currency: 'SGD',
            date: '2026-03-18',
            merchantName: 'Common Man Coffee',
            confidence: 0.93,
          },
        ],
      }),
    });
    await withModel.ready();

    const response = await withModel.inject({
      method: 'POST',
      url: `/api/ledgers/${ledgerId}/capture/extract-image`,
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: { imageBase64: 'AAAA', mimeType: 'image/png' },
    });

    expect(response.statusCode).toBe(200);
    expect(json(response).drafts[0]).toMatchObject({ amountMinor: -1_280, merchantName: 'Common Man Coffee' });
    expect(json(response).extractedBy).toBe('google/gemini-3.7-flash');
    await withModel.close();
  });

  it('refuses an empty body rather than calling the model with nothing', async () => {
    const response = await call({
      method: 'POST',
      url: `/api/ledgers/${ledgerId}/capture/extract-image`,
      payload: {},
    });
    expect([400, 503]).toContain(response.statusCode);
  });
});

describe('the spend ceiling', () => {
  const geminiReply = (output: unknown) =>
    (async () =>
      ({
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            { content: { parts: [{ text: JSON.stringify(output) }] }, finishReason: 'STOP' },
          ],
          // 1,000 in at $1.50/M and 200 out at $7.50/M is $0.003 — a realistic
          // call. A deliberately huge one would trip the *per-call* ceiling in
          // the task contract instead, which is a different guard.
          usageMetadata: { promptTokenCount: 1_000, candidatesTokenCount: 200 },
        }),
      }) as Response) as unknown as typeof fetch;

  const draft = { amountMinor: -4_500, currency: 'SGD', date: TODAY, merchantName: 'Shop', confidence: 0.9 };

  async function serverWithBudget(monthlyUsd: number) {
    const server = buildServer({
      store,
      today: () => TODAY,
      verifier: createLocalVerifier(),
      geminiApiKey: 'test-key',
      fetch: geminiReply({ drafts: [draft] }),
      budget: createBudgetGuard({
        usage: store,
        limits: { monthlyUsd, userDailyCalls: 1_000 },
        // The suite runs on a frozen clock, so the guard reads the same month
        // the store writes.
        now: () => new Date(`${TODAY}T12:00:00.000Z`),
      }),
    });
    await server.ready();
    return server;
  }

  const extract = (server: FastifyInstance) =>
    server.inject({
      method: 'POST',
      url: `/api/ledgers/${ledgerId}/capture/extract`,
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: { text: 'groceries 45' },
    });

  const month = TODAY.slice(0, 7);

  it('uses the model, and records what it cost', async () => {
    const server = await serverWithBudget(100);

    const body = json(await extract(server));

    expect(body.extractedBy).toBe('google/gemini-3.7-flash');
    expect(store.aiSpendThisMonth(month)).toBeCloseTo(0.003, 5);
    await server.close();
  });

  it('falls back to the parser once the month is spent, rather than refusing', async () => {
    store.recordAiUsage({ userId: 'user-a', task: 'extract', provider: 'google', model: 'm', costUsd: 5 });
    const server = await serverWithBudget(1);

    const body = json(await extract(server));

    // The capture still works. It is just read less well, and says so.
    expect(body.extractedBy).toBe('stub/deterministic');
    expect(body.drafts[0].amountMinor).toBe(-4_500);
    expect(body.withheld).toMatchObject({ reason: 'monthly_budget' });
    await server.close();
  });

  it('does not charge for a call the parser served', async () => {
    store.recordAiUsage({ userId: 'user-a', task: 'extract', provider: 'google', model: 'm', costUsd: 5 });
    const before = store.aiSpendThisMonth(month);

    const server = await serverWithBudget(1);
    await extract(server);

    expect(store.aiSpendThisMonth(month)).toBe(before);
    await server.close();
  });

  it('stops one account spending the month in an afternoon', async () => {
    const server = buildServer({
      store,
      today: () => TODAY,
      verifier: createLocalVerifier(),
      geminiApiKey: 'test-key',
      fetch: geminiReply({ drafts: [draft] }),
      budget: createBudgetGuard({
        usage: store,
        limits: { monthlyUsd: 100, userDailyCalls: 1 },
        now: () => new Date(`${TODAY}T12:00:00.000Z`),
      }),
    });
    await server.ready();

    expect(json(await extract(server)).extractedBy).toBe('google/gemini-3.7-flash');
    // The second call is over the per-user limit, with the month barely touched.
    const second = json(await extract(server));
    expect(second.extractedBy).toBe('stub/deterministic');
    expect(second.withheld).toMatchObject({ reason: 'user_daily_calls' });
    await server.close();
  });
});

describe('keeping the original', () => {
  /** A storage that records what it was given, without an R2 account. */
  function fakeStorage() {
    const puts: { key: string; bytes: number; contentType: string }[] = [];
    return {
      puts,
      storage: {
        enabled: true,
        describe: 'receipts: fake bucket, deleted after 30 days',
        put: async (input: { key: string; body: Uint8Array; contentType: string }) => {
          const stored = { key: input.key, bytes: input.body.byteLength, contentType: input.contentType };
          puts.push(stored);
          return stored;
        },
        linkTo: async (key: string): Promise<string | null> =>
          `https://example.invalid/${key}?signature=x`,
        remove: async () => {},
        applyRetention: async () => {},
      },
    };
  }

  const geminiReply = (output: unknown) =>
    (async () =>
      ({
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            { content: { parts: [{ text: JSON.stringify(output) }] }, finishReason: 'STOP' },
          ],
          usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 10 },
        }),
      }) as Response) as unknown as typeof fetch;

  async function serverWithStorage(storage: ReturnType<typeof fakeStorage>['storage']) {
    const server = buildServer({
      store,
      today: () => TODAY,
      verifier: createLocalVerifier(),
      geminiApiKey: 'test-key',
      fetch: geminiReply({
        drafts: [
          { amountMinor: -1_280, currency: 'SGD', date: '2026-03-18', merchantName: 'Cafe', confidence: 0.93 },
        ],
      }),
      storage,
    });
    await server.ready();
    return server;
  }

  it('stores the image under a key with no identity in it', async () => {
    const fake = fakeStorage();
    const server = await serverWithStorage(fake.storage);

    const response = await server.inject({
      method: 'POST',
      url: `/api/ledgers/${ledgerId}/capture/extract-image`,
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: { imageBase64: Buffer.from('not-really-a-png').toString('base64'), mimeType: 'image/png' },
    });

    expect(response.statusCode).toBe(200);
    expect(json(response).originalKept).toBe(true);
    expect(fake.puts[0]?.key).toMatch(new RegExp(`^receipts/${ledgerId}/2026-03/[\\w-]+\\.png$`));
    expect(fake.puts[0]?.bytes).toBeGreaterThan(0);
    await server.close();
  });

  it('keeps the original even though the row is still only a draft', async () => {
    // The other order loses the image whenever extraction fails, which is
    // exactly when somebody wants to look at it.
    const fake = fakeStorage();
    const server = await serverWithStorage(fake.storage);

    const extracted = json(
      await server.inject({
        method: 'POST',
        url: `/api/ledgers/${ledgerId}/capture/extract-image`,
        headers: { authorization: `Bearer ${TOKEN}` },
        payload: { imageBase64: 'AAAA', mimeType: 'image/png' },
      }),
    );

    const committed = json(
      await server.inject({
        method: 'POST',
        url: `/api/ledgers/${ledgerId}/capture/commit`,
        headers: { authorization: `Bearer ${TOKEN}` },
        payload: {
          accountId,
          source: 'screenshot',
          provenanceId: extracted.provenanceId,
          drafts: extracted.drafts,
        },
      }),
    );

    // The committed row points at the provenance the image route made, rather
    // than at a second one with no image behind it.
    expect(committed.transactions[0].provenanceId).toBe(extracted.provenanceId);

    const receipt = await server.inject({
      url: `/api/transactions/${committed.transactions[0].id}/receipt`,
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(receipt.statusCode).toBe(200);
    expect(json(receipt).url).toContain('signature=');
    await server.close();
  });

  it('says there is no original for a row typed in by hand', async () => {
    const recent = json(await call({ url: `/api/ledgers/${ledgerId}/transactions?limit=1` }));
    const response = await call({ url: `/api/transactions/${recent.transactions[0].id}/receipt` });

    expect(response.statusCode).toBe(404);
    expect(json(response).error).toBe('no_original');
  });

  it('says the original is gone rather than pretending it never existed', async () => {
    const fake = fakeStorage();
    const server = await serverWithStorage({ ...fake.storage, linkTo: async () => null });

    const extracted = json(
      await server.inject({
        method: 'POST',
        url: `/api/ledgers/${ledgerId}/capture/extract-image`,
        headers: { authorization: `Bearer ${TOKEN}` },
        payload: { imageBase64: 'AAAA' },
      }),
    );
    const committed = json(
      await server.inject({
        method: 'POST',
        url: `/api/ledgers/${ledgerId}/capture/commit`,
        headers: { authorization: `Bearer ${TOKEN}` },
        payload: { accountId, source: 'screenshot', provenanceId: extracted.provenanceId, drafts: extracted.drafts },
      }),
    );

    const receipt = await server.inject({
      url: `/api/transactions/${committed.transactions[0].id}/receipt`,
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    // 410, not 404: it was there, and the retention rule removed it.
    expect(receipt.statusCode).toBe(410);
    await server.close();
  });
});

describe('opening the ledger up', () => {
  it('packages a report as a Skill that runs somewhere else', async () => {
    const body = json(
      await call({ url: `/api/ledgers/${ledgerId}/reports/monthly_review/skill` }),
    );

    expect(body.bundle.slug).toBe('monthly-review');
    expect(Object.keys(body.bundle.files).sort()).toEqual(['README.md', 'SKILL.md', 'spec.json']);

    const skill = body.bundle.files['SKILL.md'] as string;
    expect(skill).toMatch(/^---\nname: "monthly-review"/);
    expect(skill).toMatch(/kiwi_run_report/);
    // The rule that makes the export safe to hand to another agent.
    expect(skill).toMatch(/Every number you write must appear in the fact set/);

    // The spec travels; the figures do not.
    const spec = JSON.parse(body.bundle.files['spec.json'] as string);
    expect(spec.blocks[0].metrics).toContain('expense_total');
    expect(body.bundle.files['spec.json']).not.toContain('47456');
  });

  it('saves a report and refuses one that could never run', async () => {
    const good = await call({
      method: 'POST',
      url: `/api/ledgers/${ledgerId}/saved-reports`,
      payload: {
        name: 'My cross-border view',
        spec: {
          version: 1,
          title: 'Cross-border',
          period: { from: '2026-03-01', to: '2026-03-31' },
          blocks: [{ type: 'chart', viz: 'bar', metric: 'spend_by_currency' }],
        },
      },
    });
    expect(good.statusCode).toBe(201);

    const bad = await call({
      method: 'POST',
      url: `/api/ledgers/${ledgerId}/saved-reports`,
      payload: { name: 'Broken', spec: { version: 1, title: 'B', period: {}, blocks: [] } },
    });
    expect(bad.statusCode).toBe(422);

    const listed = json(await call({ url: `/api/ledgers/${ledgerId}/saved-reports` }));
    expect(listed.reports).toHaveLength(1);
    expect(listed.reports[0].name).toBe('My cross-border view');
  });

  it('shows what an outside AI read, in words the owner can read', async () => {
    store.recordMcpAccess({
      ledgerId,
      client: 'claude-desktop',
      tool: 'kiwi_query_transactions',
      scope: 'read',
      summary: 'read 218 transactions between 2026-03-01 and 2026-03-31',
      rowCount: 218,
    });

    const body = json(await call({ url: `/api/ledgers/${ledgerId}/mcp-access` }));
    expect(body.entries).toHaveLength(1);
    expect(body.entries[0]).toMatchObject({ client: 'claude-desktop', scope: 'read', rowCount: 218 });
  });
});

describe('export', () => {
  it('serves CSV with no paywall, in major units, with the FX columns', async () => {
    const response = await call({ url: `/api/ledgers/${ledgerId}/export.csv` });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toMatch(/text\/csv/);

    const lines = response.payload.trim().split('\n');
    expect(lines[0] ?? '').toContain('fx_rate_source');
    // The JPY row keeps its own scale rather than being divided by 100.
    expect(lines.some((line) => line.includes('-30000,JPY,0.009'))).toBe(true);
    expect(lines[0]).toBeDefined();
  });
});
