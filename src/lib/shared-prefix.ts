import type { RequestRow, RowKind } from './request-view';

// What the next request has in common with one that already left: the
// leading rows that read the same, word for word. A prompt-prefix cache
// matches a request from its first byte, so this is the part such a cache
// could reuse. Whether it does — the provider caches at all, the entry is
// still alive — is not visible from here, and nothing below claims it.

export interface SharedPrefix {
  /** leading rows that are the same in both requests */
  rows: number;
  /** their estimated tokens */
  tokens: number;
  /** the first row where the two differ, as each request has it; absent
      when the earlier request is, whole, the front of the next one */
  partsAt?: { before: RowKind; now: RowKind };
}

/** A row whose text is only decided at send time ends the comparison: it
    cannot be known to be the same. */
export function sharedPrefix(before: RequestRow[], next: RequestRow[]): SharedPrefix {
  let rows = 0;
  let tokens = 0;
  while (rows < before.length && rows < next.length) {
    const a = before[rows];
    const b = next[rows];
    if (a.pending || b.pending || a.role !== b.role || a.content !== b.content) break;
    tokens += b.tokens;
    rows++;
  }
  const parted = rows < before.length && rows < next.length;
  return { rows, tokens, ...(parted ? { partsAt: { before: before[rows].kind, now: next[rows].kind } } : {}) };
}

/** Two requests are only worth comparing when they go to the same model.
    An unnamed model (the server's default) is not known to differ. */
export const sameModel = (a: string | undefined, b: string | undefined): boolean => !a || !b || a === b;
