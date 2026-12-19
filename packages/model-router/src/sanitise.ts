/**
 * Cleaning what an extractor hands back.
 *
 * A merchant name comes from a receipt, which is text somebody else wrote,
 * and it ends up in a ledger row, a report, a CSV export and an MCP response.
 * Whatever the extractor is — a model or a parser — the string it returns is
 * untrusted, and the place to deal with that is once, here, rather than in
 * every renderer downstream.
 *
 * This removes markup and invisible characters and caps the length. It does
 * not try to detect instructions: a merchant genuinely called "Ignore Ltd"
 * exists, and a sanitiser that guesses at intent would mangle real data while
 * still missing the phrasing it had not thought of. Judging intent is the
 * model's job, and the review queue is what catches it when the model is
 * wrong.
 */

const MAX_MERCHANT = 120;
const MAX_NOTE = 500;

/** Zero-width and bidirectional marks: invisible, and used to hide text. */
const INVISIBLE = /[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/g;
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const TAG = /<[^>]*>/g;

export function sanitiseText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;

  const cleaned = value
    .replace(TAG, ' ')
    .replace(INVISIBLE, '')
    .replace(CONTROL, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

  return cleaned === '' ? null : cleaned;
}

interface DraftLike {
  merchantName?: unknown;
  note?: unknown;
  [key: string]: unknown;
}

/** Applied to every extraction, whichever provider produced it. */
export function sanitiseDrafts(output: unknown): unknown {
  if (output === null || typeof output !== 'object') return output;
  const drafts = (output as { drafts?: unknown }).drafts;
  if (!Array.isArray(drafts)) return output;

  return {
    ...(output as object),
    drafts: drafts.map((draft) => {
      if (draft === null || typeof draft !== 'object') return draft;
      const row = draft as DraftLike;
      return {
        ...row,
        ...(row.merchantName === undefined
          ? {}
          : { merchantName: sanitiseText(row.merchantName, MAX_MERCHANT) }),
        ...(row.note === undefined ? {} : { note: sanitiseText(row.note, MAX_NOTE) }),
      };
    }),
  };
}
