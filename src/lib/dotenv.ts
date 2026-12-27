export interface DotEnvEntry {
  key: string;
  value: string;
}

const LINE_RE = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*)$/;

/**
 * Reads pasted .env text: `KEY=value` per line, optional `export` prefix,
 * surrounding quotes stripped. Comments and blank lines are counted as ignored.
 * Later duplicates win when applied; the parser keeps both.
 */
export function parseDotEnv(text: string): { entries: DotEnvEntry[]; ignored: number } {
  const entries: DotEnvEntry[] = [];
  let ignored = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#')) {
      ignored += 1;
      continue;
    }
    const match = LINE_RE.exec(line);
    if (!match) {
      ignored += 1;
      continue;
    }
    entries.push({ key: match[1], value: unquote(match[2].trim()) });
  }
  return { entries, ignored };
}

function unquote(value: string): string {
  const quote = value[0];
  if (value.length >= 2 && (quote === '"' || quote === "'") && value.endsWith(quote)) {
    return value.slice(1, -1);
  }
  return value;
}