/**
 * Case-insensitive substring search for the response body.
 *
 * shortcut: at most {@link MAX_FIND_MATCHES} hits are collected; beyond that the
 * count reads `n/500+` and navigation stays inside the first 500. Upgrade to a
 * virtualised mark layer if searching huge responses needs exact totals.
 *
 * shortcut: the whole body is lower-cased per call (two copies: the panel counts,
 * CodeArea paints). Fine for the 10 MB truncation cap; cache a haystack if large
 * bodies start to lag while typing.
 */
export const MAX_FIND_MATCHES = 500;

export interface FindResult {
  /** `[start, end)` offsets into the searched text. */
  matches: Array<readonly [number, number]>;
  /** More hits exist beyond {@link MAX_FIND_MATCHES}. */
  capped: boolean;
}

export function findMatches(value: string, query: string): FindResult {
  if (!query) return { matches: [], capped: false };
  const haystack = value.toLowerCase();
  const needle = query.toLowerCase();
  const matches: Array<readonly [number, number]> = [];
  let at = haystack.indexOf(needle);
  while (at !== -1) {
    if (matches.length === MAX_FIND_MATCHES) return { matches, capped: true };
    matches.push([at, at + needle.length]);
    at = haystack.indexOf(needle, at + needle.length);
  }
  return { matches, capped: false };
}

/** Wraps around in both directions; stays at 0 when nothing matched. */
export function stepFindIndex(current: number, total: number, delta: number): number {
  if (total <= 0) return 0;
  return (((current + delta) % total) + total) % total;
}