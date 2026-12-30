/**
 * Built-in `{{$name}}` generators. They live in their own `$` namespace and
 * take priority over environment variables, so `{{$uuid}}` never reads a
 * variable literally named `$uuid`.
 */

const ALPHANUMERIC = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const MAX_STRING_LENGTH = 10_000;

function randomInt(min: number, max: number): number {
  return min + Math.floor(Math.random() * (max - min + 1));
}

function parseInteger(raw: string): number | null {
  if (!/^-?\d+$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : null;
}

function randomString(length: number): string {
  let out = '';
  for (let index = 0; index < length; index += 1) {
    out += ALPHANUMERIC[randomInt(0, ALPHANUMERIC.length - 1)];
  }
  return out;
}

/**
 * Resolves a `$`-prefixed interpolation name. Returns `null` for an unknown
 * generator or bad parameters; the caller then leaves the placeholder as-is
 * and reports it as unresolved.
 */
export function resolveGenerator(name: string): string | null {
  const body = name.slice(1);
  const colon = body.indexOf(':');
  const kind = colon < 0 ? body : body.slice(0, colon);
  const hasArgs = colon >= 0;
  const args = hasArgs ? body.slice(colon + 1) : '';

  switch (kind) {
    case 'uuid':
      return hasArgs ? null : crypto.randomUUID();
    case 'timestamp':
      return hasArgs ? null : String(Math.floor(Date.now() / 1000));
    case 'timestampMs':
      return hasArgs ? null : String(Date.now());
    case 'isoTimestamp':
      return hasArgs ? null : new Date().toISOString();
    case 'randomInt': {
      if (!hasArgs) return String(randomInt(0, 1000));
      const parts = args.split(':');
      if (parts.length !== 2) return null;
      const min = parseInteger(parts[0]);
      const max = parseInteger(parts[1]);
      if (min === null || max === null || min > max) return null;
      return String(randomInt(min, max));
    }
    case 'randomString': {
      const length = hasArgs ? parseInteger(args) : 16;
      if (length === null || length < 0 || length > MAX_STRING_LENGTH) return null;
      return randomString(length);
    }
    case 'pick': {
      if (!args) return null;
      const candidates = args.split('|');
      return candidates[randomInt(0, candidates.length - 1)];
    }
    default:
      return null;
  }
}