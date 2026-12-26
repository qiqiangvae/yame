import type { CookieJarReport, KeyValue } from '../types';

export const COOKIE_MASK = '••••••';

export interface RequestHeaderRow {
  key: string;
  value: string;
  /** `jar` rows are derived and read-only; `manual` rows came from the request. */
  source: 'request' | 'manual' | 'jar';
  secretNames?: string[];
}

export interface RequestHeaderView {
  rows: RequestHeaderRow[];
  manualCookie: boolean;
}

/** Request model headers plus the Cookie header the jar actually sent. */
export function deriveRequestHeaders(
  headers: KeyValue[] | null,
  jar: CookieJarReport | null | undefined,
): RequestHeaderView {
  const rows: RequestHeaderRow[] = (headers ?? [])
    .filter((header) => header.enabled && header.key.trim())
    .map((header) => {
      const key = header.key.trim();
      return {
        key,
        value: header.value,
        source: key.toLowerCase() === 'cookie' ? 'manual' : 'request',
      };
    });
  const manualCookie = rows.some((row) => row.source === 'manual');
  // A manual Cookie header wins outright, and old snapshots have no report.
  if (!manualCookie && jar?.sent) {
    rows.push({
      key: 'Cookie',
      value: jar.sent,
      source: 'jar',
      secretNames: jar.secretNames ?? [],
    });
  }
  return { rows, manualCookie };
}

/** Masks the secret `name=value` pairs of a Cookie header in place. */
export function maskCookieHeader(
  value: string,
  secretNames: readonly string[],
  revealed: boolean,
): string {
  if (revealed || secretNames.length === 0) return value;
  const secrets = new Set(secretNames);
  return value
    .split('; ')
    .map((pair) => {
      const separator = pair.indexOf('=');
      const name = separator >= 0 ? pair.slice(0, separator) : pair;
      return secrets.has(name) ? `${name}=${COOKIE_MASK}` : pair;
    })
    .join('; ');
}
