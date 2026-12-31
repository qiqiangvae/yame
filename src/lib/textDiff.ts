/**
 * Line-level side-by-side diff for two response bodies.
 *
 * Bodies that both parse as JSON are compared after `JSON.stringify` with
 * recursively sorted keys, so re-indentation and key reordering count as no
 * change. Anything over {@link DIFF_RAW_LIMIT}, or not JSON on both sides, is
 * compared as raw lines with no formatting.
 *
 * shortcut: numbers are normalised by JSON.parse (1.0 → 1, 1e2 → 100, and
 * integers past 2^53 lose precision). Fine for API bodies; switch to a
 * number-preserving JSON tokenizer if that ever matters.
 *
 * shortcut: alignment falls back to a whole-block delete + add when a block
 * has no unique shared line and is larger than {@link MAX_LCS_CELLS}; the
 * result is marked `coarse`. Upgrade to a linear-space Myers diff if exact
 * alignment of huge, fully rewritten bodies becomes a real case.
 */

export const DIFF_RAW_LIMIT = 1_048_576;
const MAX_LCS_CELLS = 250_000;

export interface DiffOptions {
  /** Ignore every whitespace character when matching lines (display is unchanged). */
  ignoreWhitespace?: boolean;
}

export interface DiffLine {
  /** 1-based line number in that side's source text. */
  no: number;
  text: string;
}

export interface DiffRow {
  kind: 'equal' | 'add' | 'del' | 'change';
  left: DiffLine | null;
  right: DiffLine | null;
}

export interface DiffResult {
  rows: DiffRow[];
  added: number;
  removed: number;
  equal: number;
  /** Both bodies were JSON and compared in stable, sorted-key form. */
  canonical: boolean;
  /** A side exceeded the limit; compared as raw text, unformatted. */
  raw: boolean;
  /** At least one block was too large to align line by line. */
  coarse: boolean;
}

interface Op {
  kind: 'equal' | 'add' | 'del';
  a?: number;
  b?: number;
}

export function diffText(
  left: string,
  right: string,
  options: DiffOptions = {},
): DiffResult {
  let leftText = left;
  let rightText = right;
  let canonical = false;
  const raw =
    left.length > DIFF_RAW_LIMIT || right.length > DIFF_RAW_LIMIT;
  if (!raw) {
    const a = canonicalJson(left);
    const b = canonicalJson(right);
    if (a !== null && b !== null) {
      leftText = a;
      rightText = b;
      canonical = true;
    }
  }

  const aLines = splitLines(leftText);
  const bLines = splitLines(rightText);
  const keys = new Array<string>(aLines.length + bLines.length);
  for (let i = 0; i < aLines.length; i += 1) keys[i] = matchKey(aLines[i], options);
  for (let j = 0; j < bLines.length; j += 1) {
    keys[aLines.length + j] = matchKey(bLines[j], options);
  }

  const ops: Op[] = [];
  const state = { coarse: false };
  align(0, aLines.length, 0, bLines.length, keys, aLines.length, ops, state);

  const rows: DiffRow[] = [];
  let added = 0;
  let removed = 0;
  let equal = 0;
  let pendingDel: number[] = [];
  let pendingAdd: number[] = [];

  const flush = () => {
    // Index walk instead of shift(): a fully rewritten 1 MB body leaves tens of
    // thousands of entries here.
    let da = 0;
    let db = 0;
    while (da < pendingDel.length || db < pendingAdd.length) {
      const a = da < pendingDel.length ? pendingDel[da] : undefined;
      const b = db < pendingAdd.length ? pendingAdd[db] : undefined;
      if (a !== undefined && b !== undefined) {
        rows.push({
          kind: 'change',
          left: { no: a + 1, text: aLines[a] },
          right: { no: b + 1, text: bLines[b] },
        });
        added += 1;
        removed += 1;
        da += 1;
        db += 1;
      } else if (a !== undefined) {
        rows.push({
          kind: 'del',
          left: { no: a + 1, text: aLines[a] },
          right: null,
        });
        removed += 1;
        da += 1;
      } else if (b !== undefined) {
        rows.push({
          kind: 'add',
          left: null,
          right: { no: b + 1, text: bLines[b] },
        });
        added += 1;
        db += 1;
      }
    }
    pendingDel = [];
    pendingAdd = [];
  };

  for (const op of ops) {
    if (op.kind !== 'equal') {
      if (op.kind === 'del') pendingDel.push(op.a as number);
      else pendingAdd.push(op.b as number);
      continue;
    }
    flush();
    rows.push({
      kind: 'equal',
      left: { no: (op.a as number) + 1, text: aLines[op.a as number] },
      right: { no: (op.b as number) + 1, text: bLines[op.b as number] },
    });
    equal += 1;
  }
  flush();

  return { rows, added, removed, equal, canonical, raw, coarse: state.coarse };
}

/** Sorted-key JSON in 2-space form, or null when the text is not JSON. */
function canonicalJson(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  let value: unknown;
  try {
    value = JSON.parse(trimmed);
  } catch {
    return null;
  }
  return JSON.stringify(sortValue(value), null, 2);
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = sortValue((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

function splitLines(text: string): string[] {
  if (!text) return [];
  return text.replace(/\r\n?/g, '\n').split('\n');
}

function matchKey(line: string, options: DiffOptions): string {
  return options.ignoreWhitespace ? line.replace(/\s+/g, '') : line;
}

/**
 * Emits equal/add/del operations for one range pair. The key array holds both
 * sides: A keys at [0, aLen), B keys at [aLen, ...).
 */
function align(
  aStart: number,
  aEnd: number,
  bStart: number,
  bEnd: number,
  keys: string[],
  aLen: number,
  out: Op[],
  state: { coarse: boolean },
): void {
  while (
    aStart < aEnd &&
    bStart < bEnd &&
    keys[aStart] === keys[aLen + bStart]
  ) {
    out.push({ kind: 'equal', a: aStart, b: bStart });
    aStart += 1;
    bStart += 1;
  }

  let aTail = aEnd;
  let bTail = bEnd;
  const tail: Op[] = [];
  while (
    aTail > aStart &&
    bTail > bStart &&
    keys[aTail - 1] === keys[aLen + bTail - 1]
  ) {
    aTail -= 1;
    bTail -= 1;
    tail.push({ kind: 'equal', a: aTail, b: bTail });
  }

  // Only the middle between the prefix and the suffix still needs aligning;
  // aEnd/bEnd would re-diff the suffix and emit it twice.
  if (aStart >= aTail || bStart >= bTail) {
    for (let i = aStart; i < aTail; i += 1) out.push({ kind: 'del', a: i });
    for (let j = bStart; j < bTail; j += 1) out.push({ kind: 'add', b: j });
  } else {
    const anchors = findAnchors(aStart, aTail, bStart, bTail, keys, aLen);
    if (anchors.length) {
      let ai = aStart;
      let bi = bStart;
      for (const [anchorA, anchorB] of anchors) {
        align(ai, anchorA, bi, anchorB, keys, aLen, out, state);
        out.push({ kind: 'equal', a: anchorA, b: anchorB });
        ai = anchorA + 1;
        bi = anchorB + 1;
      }
      align(ai, aTail, bi, bTail, keys, aLen, out, state);
    } else if ((aTail - aStart) * (bTail - bStart) <= MAX_LCS_CELLS) {
      lcs(aStart, aTail, bStart, bTail, keys, aLen, out);
    } else {
      state.coarse = true;
      for (let i = aStart; i < aTail; i += 1) out.push({ kind: 'del', a: i });
      for (let j = bStart; j < bTail; j += 1) out.push({ kind: 'add', b: j });
    }
  }

  // `tail` was filled from the end, so replay it backwards.
  for (let i = tail.length - 1; i >= 0; i -= 1) out.push(tail[i]);
}

/**
 * Lines that occur exactly once on both sides, ordered as a longest increasing
 * subsequence of their B positions. These are stable anchors around which the
 * remaining ranges can be aligned; they keep JSON/pretty text near-linear.
 */
function findAnchors(
  aStart: number,
  aEnd: number,
  bStart: number,
  bEnd: number,
  keys: string[],
  aLen: number,
): Array<[number, number]> {
  const uniqueA = new Map<string, number>();
  for (let i = aStart; i < aEnd; i += 1) {
    const key = keys[i];
    uniqueA.set(key, uniqueA.has(key) ? -1 : i);
  }
  const uniqueB = new Map<string, number>();
  for (let j = bStart; j < bEnd; j += 1) {
    const key = keys[aLen + j];
    uniqueB.set(key, uniqueB.has(key) ? -1 : j);
  }
  const pairs: Array<[number, number]> = [];
  for (const [key, a] of uniqueA) {
    if (a < 0) continue;
    const b = uniqueB.get(key);
    if (b === undefined || b < 0) continue;
    pairs.push([a, b]);
  }
  if (!pairs.length) return [];
  pairs.sort((x, y) => x[0] - y[0]);
  return longestIncreasing(pairs);
}

/** Patience-style LIS over the B coordinate; returns the winning pairs. */
function longestIncreasing(pairs: Array<[number, number]>): Array<[number, number]> {
  const tails: number[] = [];
  const tailIndex: number[] = [];
  const previous = new Array<number>(pairs.length).fill(-1);
  for (let i = 0; i < pairs.length; i += 1) {
    const value = pairs[i][1];
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (tails[mid] < value) low = mid + 1;
      else high = mid;
    }
    if (low > 0) previous[i] = tailIndex[low - 1];
    tails[low] = value;
    tailIndex[low] = i;
  }
  const out: Array<[number, number]> = [];
  let cursor = tailIndex[tails.length - 1];
  while (cursor >= 0 && cursor !== undefined) {
    out.push(pairs[cursor]);
    cursor = previous[cursor];
  }
  return out.reverse();
}

function lcs(
  aStart: number,
  aEnd: number,
  bStart: number,
  bEnd: number,
  keys: string[],
  aLen: number,
  out: Op[],
): void {
  const n = aEnd - aStart;
  const m = bEnd - bStart;
  const width = m + 1;
  const table = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      const same = keys[aStart + i] === keys[aLen + bStart + j];
      table[i * width + j] = same
        ? 1 + table[(i + 1) * width + j + 1]
        : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
    }
  }
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (keys[aStart + i] === keys[aLen + bStart + j]) {
      out.push({ kind: 'equal', a: aStart + i, b: bStart + j });
      i += 1;
      j += 1;
    } else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) {
      out.push({ kind: 'del', a: aStart + i });
      i += 1;
    } else {
      out.push({ kind: 'add', b: bStart + j });
      j += 1;
    }
  }
  while (i < n) {
    out.push({ kind: 'del', a: aStart + i });
    i += 1;
  }
  while (j < m) {
    out.push({ kind: 'add', b: bStart + j });
    j += 1;
  }
}