import type { KeyValue } from '../types';

export interface SplitUrlQuery {
  url: string;
  params: KeyValue[];
}

function decode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/**
 * Splits the query string off a pasted URL into Params rows.
 * Returns null when splitting would lose information: a fragment, no `?`,
 * or any segment that is not `key=value` (a bare key would re-encode as `key=`).
 */
export function splitUrlQuery(raw: string): SplitUrlQuery | null {
  if (raw.includes('#')) return null;
  const queryStart = raw.indexOf('?');
  if (queryStart < 0) return null;
  const params: KeyValue[] = [];
  for (const segment of raw.slice(queryStart + 1).split('&')) {
    const eq = segment.indexOf('=');
    if (eq <= 0) return null;
    params.push({
      key: decode(segment.slice(0, eq)),
      value: decode(segment.slice(eq + 1)),
      enabled: true,
    });
  }
  return { url: raw.slice(0, queryStart), params };
}