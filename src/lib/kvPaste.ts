import type { KeyValue } from '../types';

export interface KvEntry {
  key: string;
  value: string;
}

export type KvPasteOutcome<T extends KeyValue> =
  | { status: 'ignored' }
  | { status: 'invalid'; line: number }
  | { status: 'appended'; before: T[]; rows: T[]; count: number };

const SEPARATORS = [':', '=', '\t'];

function parseKvLines(text: string) {
  const entries: KvEntry[] = [];
  const lines = text.split(/\r\n|\r|\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line || line.startsWith('#')) continue;
    let cut = -1;
    for (const separator of SEPARATORS) {
      const index = line.indexOf(separator);
      if (index >= 0 && (cut < 0 || index < cut)) cut = index;
    }
    if (cut <= 0) return { ok: false as const, line: i + 1 };
    entries.push({ key: line.slice(0, cut).trim(), value: line.slice(cut + 1).trim() });
  }
  return { ok: true as const, entries };
}

/**
 * Turns a multi-line clipboard payload into rows appended after `rows`.
 * All-or-nothing: a single unreadable line rejects the whole paste so no
 * pasted content is silently dropped.
 */
export function pasteKvRows<T extends KeyValue>(
  rows: T[],
  text: string,
  makeRow: () => T,
): KvPasteOutcome<T> {
  if (!/[\r\n]/.test(text)) return { status: 'ignored' };
  const parsed = parseKvLines(text);
  if (!parsed.ok) return { status: 'invalid', line: parsed.line };
  if (parsed.entries.length === 0) return { status: 'ignored' };
  const added = parsed.entries.map(({ key, value }) => ({ ...makeRow(), key, value }) as T);
  return {
    status: 'appended',
    before: rows,
    rows: [...rows, ...added],
    count: added.length,
  };
}
