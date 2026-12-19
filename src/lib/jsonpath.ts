/**
 * Small, dependency-free JSON Path evaluator used by hook extractions.
 *
 * Supported: `$`, `.key`, `['key']`, `["key"]`, `[0]`, `[*]`.
 * Not supported: recursive descent (`..`), filters and slices.
 */

type Token =
  | { kind: 'key'; key: string }
  | { kind: 'index'; index: number }
  | { kind: 'wildcard' };

function parsePath(raw: string): Token[] | null {
  let path = raw.trim();
  if (!path) return null;
  if (!path.startsWith('$')) path = `$.${path}`;
  const tokens: Token[] = [];
  let index = 1;

  while (index < path.length) {
    const char = path[index];
    if (char === '.') {
      index += 1;
      let end = index;
      while (end < path.length && path[end] !== '.' && path[end] !== '[') end += 1;
      const key = path.slice(index, end).trim();
      if (!key) return null;
      tokens.push({ kind: 'key', key });
      index = end;
      continue;
    }
    if (char === '[') {
      index += 1;
      while (index < path.length && /\s/.test(path[index])) index += 1;
      if (path[index] === '*') {
        index += 1;
        while (index < path.length && /\s/.test(path[index])) index += 1;
        if (path[index] !== ']') return null;
        tokens.push({ kind: 'wildcard' });
        index += 1;
        continue;
      }
      if (path[index] === '"' || path[index] === "'") {
        const quote = path[index];
        index += 1;
        let key = '';
        while (index < path.length && path[index] !== quote) {
          if (path[index] === '\\' && index + 1 < path.length) {
            index += 1;
            key += path[index];
          } else {
            key += path[index];
          }
          index += 1;
        }
        if (path[index] !== quote) return null;
        index += 1;
        while (index < path.length && /\s/.test(path[index])) index += 1;
        if (path[index] !== ']') return null;
        tokens.push({ kind: 'key', key });
        index += 1;
        continue;
      }
      const start = index;
      if (path[index] === '-') index += 1;
      while (index < path.length && /\d/.test(path[index])) index += 1;
      const rawIndex = path.slice(start, index);
      if (!/^-?\d+$/.test(rawIndex)) return null;
      while (index < path.length && /\s/.test(path[index])) index += 1;
      if (path[index] !== ']') return null;
      tokens.push({ kind: 'index', index: Number(rawIndex) });
      index += 1;
      continue;
    }
    return null;
  }

  return tokens;
}

export interface JsonPathResult {
  found: boolean;
  values: unknown[];
}

export function queryJsonPath(root: unknown, path: string): JsonPathResult {
  const tokens = parsePath(path);
  if (!tokens) return { found: false, values: [] };

  let current: unknown[] = [root];
  for (const token of tokens) {
    const next: unknown[] = [];
    for (const value of current) {
      if (token.kind === 'key') {
        if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
          const record = value as Record<string, unknown>;
          if (Object.prototype.hasOwnProperty.call(record, token.key)) {
            next.push(record[token.key]);
          }
        }
      } else if (token.kind === 'index') {
        if (Array.isArray(value)) {
          const index = token.index < 0 ? value.length + token.index : token.index;
          if (index >= 0 && index < value.length) next.push(value[index]);
        }
      } else if (Array.isArray(value)) {
        next.push(...value);
      } else if (value !== null && typeof value === 'object') {
        next.push(...Object.values(value as Record<string, unknown>));
      }
    }
    current = next;
    if (!current.length) break;
  }

  return { found: current.length > 0, values: current };
}

/** Renders an extracted value as an environment variable string. */
export function stringifyJsonValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === null) return 'null';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}