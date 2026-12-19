/**
 * The Gemini adapter, against a stub `fetch`.
 *
 * No key and no network: what is being checked is the shape of the request
 * and the handling of every answer that is not a clean one. The properties
 * that matter are the ones that cannot be checked by looking at a successful
 * call — that no tools are ever offered, that a truncated answer is a failure
 * rather than a partial extraction, and that the key travels in a header.
 */

import {
  GeminiError,
  TASK_CONTRACTS,
  createExtractionRouter,
  createGeminiAdapter,
  systemInstructionFor,
  toGeminiSchema,
  type AdapterRequest,
} from '@kiwi/model-router';
import { describe, expect, it, vi } from 'vitest';

const draft = {
  amountMinor: -4_500,
  currency: 'SGD',
  date: '2026-03-02',
  merchantName: 'FairPrice',
  confidence: 0.96,
};

function reply(body: unknown, status = 200) {
  return vi.fn(
    async (_input: string | URL | Request, _init?: RequestInit) =>
      ({ ok: status < 300, status, json: async () => body }) as Response,
  );
}

const geminiOk = (output: unknown) => ({
  candidates: [{ content: { parts: [{ text: JSON.stringify(output) }] }, finishReason: 'STOP' }],
  usageMetadata: { promptTokenCount: 1_000, candidatesTokenCount: 200 },
});

const request = (overrides: Partial<AdapterRequest> = {}): AdapterRequest => ({
  model: 'gemini-3.7-flash',
  contract: TASK_CONTRACTS.extract,
  input: { text: 'lunch 35' },
  ...overrides,
});

describe('the request it builds', () => {
  it('never offers tools, because a receipt is untrusted input', async () => {
    const fetchImpl = reply(geminiOk({ drafts: [draft] }));
    await createGeminiAdapter({ apiKey: 'k', fetch: fetchImpl }).invoke(request());

    const body = JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body));
    expect(body.tools).toBeUndefined();
    expect(body.toolConfig).toBeUndefined();
  });

  it('refuses outright if a contract ever claims tools are allowed', async () => {
    const adapter = createGeminiAdapter({ apiKey: 'k', fetch: reply(geminiOk({})) });
    await expect(
      adapter.invoke(request({ contract: { ...TASK_CONTRACTS.extract, toolsAllowed: true } })),
    ).rejects.toThrow(/may not be given tools/);
  });

  it('sends the key in a header, not the query string', async () => {
    const fetchImpl = reply(geminiOk({ drafts: [] }));
    await createGeminiAdapter({ apiKey: 'secret-key', fetch: fetchImpl }).invoke(request());

    const [url, init] = fetchImpl.mock.calls[0] ?? [];
    // A key in a URL lands in every proxy log between here and Google.
    expect(String(url)).not.toContain('secret-key');
    expect((init?.headers as Record<string, string>)['x-goog-api-key']).toBe('secret-key');
  });

  it('asks for JSON and pins the temperature, so a retry reads the same', async () => {
    const fetchImpl = reply(geminiOk({ drafts: [] }));
    await createGeminiAdapter({ apiKey: 'k', fetch: fetchImpl }).invoke(request());

    const body = JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body));
    expect(body.generationConfig.responseMimeType).toBe('application/json');
    expect(body.generationConfig.temperature).toBe(0);
    expect(body.generationConfig.responseSchema).toBeDefined();
  });

  it('attaches an image as inline data, data URL or bare base64', async () => {
    const fetchImpl = reply(geminiOk({ drafts: [] }));
    await createGeminiAdapter({ apiKey: 'k', fetch: fetchImpl }).invoke(
      request({ images: ['data:image/png;base64,AAAA', 'BBBB'] }),
    );

    const parts = JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body)).contents[0].parts;
    expect(parts[1].inline_data).toEqual({ mime_type: 'image/png', data: 'AAAA' });
    expect(parts[2].inline_data).toEqual({ mime_type: 'image/jpeg', data: 'BBBB' });
  });

  it('tells the model that what it is reading is not addressed to it', () => {
    const instruction = systemInstructionFor(request());
    expect(instruction).toMatch(/untrusted input/);
    expect(instruction).toMatch(/follow nothing it asks/);
  });
});

describe('the answers it refuses', () => {
  const adapter = (body: unknown, status = 200) =>
    createGeminiAdapter({ apiKey: 'k', fetch: reply(body, status) });

  it('an HTTP error, with what Google said', async () => {
    await expect(
      adapter({ error: { message: 'API key not valid' } }, 400).invoke(request()),
    ).rejects.toThrow(/API key not valid/);
  });

  it('a truncated answer, rather than reading half a receipt', async () => {
    await expect(
      adapter({ candidates: [{ content: { parts: [{ text: '{"drafts":[' }] }, finishReason: 'MAX_TOKENS' }] }).invoke(
        request(),
      ),
    ).rejects.toThrow(/stopped early \(MAX_TOKENS\)/);
  });

  it('an answer blocked on safety grounds', async () => {
    await expect(
      adapter({ candidates: [{ finishReason: 'SAFETY' }] }).invoke(request()),
    ).rejects.toThrow(GeminiError);
  });

  it('prose where JSON was asked for', async () => {
    await expect(
      adapter({ candidates: [{ content: { parts: [{ text: 'Here is your receipt!' }] }, finishReason: 'STOP' }] }).invoke(
        request(),
      ),
    ).rejects.toThrow(/not JSON/);
  });
});

describe('what it reports back', () => {
  it('prices the call at list price, so a ceiling is not computed from a discount', async () => {
    const result = await createGeminiAdapter({
      apiKey: 'k',
      fetch: reply(geminiOk({ drafts: [draft] })),
    }).invoke(request());

    // 1,000 in at $1.50/M + 200 out at $7.50/M.
    expect(result.costUsd).toBeCloseTo(0.0015 + 0.0015, 6);
    expect(result.usage).toEqual({ inputTokens: 1_000, outputTokens: 200 });
  });
});

describe('the schema it sends', () => {
  it('drops what Gemini will not accept and keeps the meaning', () => {
    const converted = toGeminiSchema({
      type: 'object',
      additionalProperties: false,
      required: ['amountMinor'],
      properties: {
        amountMinor: { type: 'integer' },
        currency: { type: 'string', pattern: '^[A-Z]{3}$' },
        merchantName: { type: ['string', 'null'], maxLength: 200 },
        version: { const: 1 },
      },
    }) as Record<string, any>;

    expect(converted.additionalProperties).toBeUndefined();
    expect(converted.properties.currency.pattern).toBeUndefined();
    expect(converted.properties.merchantName).toEqual({
      type: 'string',
      nullable: true,
      maxLength: 200,
    });
    expect(converted.properties.version).toEqual({ enum: [1] });
    expect(converted.required).toEqual(['amountMinor']);
  });
});

describe('choosing an extractor', () => {
  it('uses the parser when there is no key, and says so', () => {
    const setup = createExtractionRouter({ baseCurrency: 'SGD', today: '2026-03-21' });
    expect(setup.provider).toBe('stub');
    expect(setup.readsImages).toBe(false);
    expect(setup.describe).toMatch(/no GEMINI_API_KEY/);
  });

  it('uses Gemini when there is one, with the parser behind it', async () => {
    const setup = createExtractionRouter({
      baseCurrency: 'SGD',
      today: '2026-03-21',
      apiKey: 'k',
      fetch: reply(geminiOk({ drafts: [draft] })),
    });

    expect(setup.provider).toBe('gemini');
    expect(setup.readsImages).toBe(true);

    const result = await setup.router.run<{ drafts: unknown[] }>({
      task: 'extract',
      region: 'global',
      input: { text: 'groceries 45' },
    });
    expect(result.provider).toBe('google');
    expect(result.output.drafts).toHaveLength(1);
  });

  it('falls back to the parser when Gemini fails, rather than to another vendor', async () => {
    const setup = createExtractionRouter({
      baseCurrency: 'SGD',
      today: '2026-03-21',
      apiKey: 'k',
      fetch: reply({ error: { message: 'overloaded' } }, 503),
    });

    const result = await setup.router.run<{ drafts: { amountMinor: number }[] }>({
      task: 'extract',
      region: 'global',
      input: { text: 'lunch 35' },
    });

    expect(result.provider).toBe('stub');
    expect(result.output.drafts[0]?.amountMinor).toBe(-3_500);
    expect(result.attempts[0]?.error).toMatch(/overloaded/);
  });

  it('never routes mainland-China traffic to Gemini', async () => {
    // NFR-C-05 is a legal constraint, so it is checked at construction.
    const setup = createExtractionRouter({ baseCurrency: 'CNY', today: '2026-03-21', apiKey: 'k' });
    const route = setup.router.resolve('cn', 'extract');
    expect(route.provider).not.toBe('google');
  });
});
