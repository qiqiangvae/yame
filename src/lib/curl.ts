import type {
  AuthConfig,
  BodyType,
  FormField,
  KeyValue,
  RequestBody,
  SendRequestInput,
} from '../types';
import { normalizeAuthConfig } from './auth';

export type CurlErrorCode =
  | 'empty'
  | 'unterminated-quote'
  | 'unknown-flag'
  | 'missing-value'
  | 'missing-url'
  | 'multiple-urls';

export interface CurlParseError {
  code: CurlErrorCode;
  arg?: string;
}

export interface ParsedCurlRequest {
  method: string;
  url: string;
  headers: KeyValue[];
  body: RequestBody;
  auth: AuthConfig;
}

export type CurlParseResult =
  | { ok: true; request: ParsedCurlRequest }
  | { ok: false; error: CurlParseError };

const fail = (code: CurlErrorCode, arg?: string): CurlParseResult => ({
  ok: false,
  error: arg === undefined ? { code } : { code, arg },
});

function ansiEscape(text: string, index: number): { value: string; next: number } {
  const ch = text[index + 1];
  const simple: Record<string, string> = {
    a: '\x07',
    b: '\b',
    e: '\x1b',
    f: '\f',
    n: '\n',
    r: '\r',
    t: '\t',
    v: '\v',
    '\\': '\\',
    "'": "'",
    '"': '"',
    '?': '?',
  };
  if (ch in simple) return { value: simple[ch], next: index + 2 };
  if (ch === '\n') return { value: '', next: index + 2 };
  if (ch === 'x') {
    const hex = text.slice(index + 2, index + 4).match(/^[0-9a-fA-F]{1,2}/)?.[0];
    if (hex) {
      return { value: String.fromCharCode(parseInt(hex, 16)), next: index + 2 + hex.length };
    }
  }
  if (ch === 'u' || ch === 'U') {
    const length = ch === 'u' ? 4 : 8;
    const hex = text.slice(index + 2, index + 2 + length).match(
      ch === 'u' ? /^[0-9a-fA-F]{1,4}/ : /^[0-9a-fA-F]{1,8}/,
    )?.[0];
    if (hex) {
      return { value: String.fromCodePoint(parseInt(hex, 16)), next: index + 2 + hex.length };
    }
  }
  const octal = text.slice(index + 1, index + 4).match(/^[0-7]{1,3}/)?.[0];
  if (octal) {
    return { value: String.fromCharCode(parseInt(octal, 8)), next: index + 1 + octal.length };
  }
  return { value: ch ?? '', next: index + 2 };
}

/** Shell-ish tokenizer: quotes, backslash line continuations and `$'...'`. */
function tokenize(input: string): { tokens: string[] } | { error: CurlParseError } {
  const text = input.replace(/\r\n?/g, '\n');
  const tokens: string[] = [];
  let token = '';
  let started = false;
  let index = 0;

  const push = () => {
    if (!started) return;
    tokens.push(token);
    token = '';
    started = false;
  };

  while (index < text.length) {
    const ch = text[index];
    if (ch === ' ' || ch === '\t' || ch === '\n') {
      push();
      index += 1;
      continue;
    }
    if (ch === '\\') {
      if (text[index + 1] === '\n') {
        index += 2;
        continue;
      }
      if (index + 1 < text.length) {
        token += text[index + 1];
        started = true;
        index += 2;
        continue;
      }
      index += 1;
      continue;
    }
    if (ch === "'") {
      started = true;
      const end = text.indexOf("'", index + 1);
      if (end < 0) return { error: { code: 'unterminated-quote' } };
      token += text.slice(index + 1, end);
      index = end + 1;
      continue;
    }
    if (ch === '"') {
      started = true;
      index += 1;
      let closed = false;
      while (index < text.length) {
        if (text[index] === '"') {
          closed = true;
          index += 1;
          break;
        }
        if (text[index] === '\\' && index + 1 < text.length) {
          const next = text[index + 1];
          if (next === '\n') {
            index += 2;
            continue;
          }
          if (next === '"' || next === '\\' || next === '$' || next === '`') {
            token += next;
            index += 2;
            continue;
          }
          token += '\\';
          index += 1;
          continue;
        }
        token += text[index];
        index += 1;
      }
      if (!closed) return { error: { code: 'unterminated-quote' } };
      continue;
    }
    if (ch === '$' && text[index + 1] === "'") {
      started = true;
      index += 2;
      let closed = false;
      while (index < text.length) {
        if (text[index] === "'") {
          closed = true;
          index += 1;
          break;
        }
        if (text[index] === '\\') {
          const escape = ansiEscape(text, index);
          token += escape.value;
          index = escape.next;
          continue;
        }
        token += text[index];
        index += 1;
      }
      if (!closed) return { error: { code: 'unterminated-quote' } };
      continue;
    }
    token += ch;
    started = true;
    index += 1;
  }

  push();
  return { tokens };
}

const LONG_FLAGS: Record<string, 'request' | 'header' | 'data' | 'dataUrlencode' | 'dataBinary' | 'user' | 'cookie'> = {
  '--request': 'request',
  '--header': 'header',
  '--data': 'data',
  '--data-raw': 'data',
  '--data-urlencode': 'dataUrlencode',
  '--data-binary': 'dataBinary',
  '--user': 'user',
  '--cookie': 'cookie',
};

const SHORT_FLAGS: Record<string, 'request' | 'header' | 'data' | 'user' | 'cookie'> = {
  '-X': 'request',
  '-H': 'header',
  '-d': 'data',
  '-u': 'user',
  '-b': 'cookie',
};

type DataPart = { value: string; urlencode: boolean; binary: boolean };

function parseHeader(raw: string): KeyValue {
  const colon = raw.indexOf(':');
  if (colon < 0) return { key: raw.trim(), value: '', enabled: true };
  return {
    key: raw.slice(0, colon).trim(),
    value: raw.slice(colon + 1).replace(/^\s+/, ''),
    enabled: true,
  };
}

function formFields(payload: string): FormField[] {
  return [...new URLSearchParams(payload).entries()].map(([key, value]) => ({
    key,
    value,
    enabled: true,
    type: 'text',
  }));
}

function looksLikeJson(payload: string): boolean {
  const trimmed = payload.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return false;
  try {
    JSON.parse(trimmed);
    return true;
  } catch {
    return false;
  }
}

function buildBody(
  data: DataPart[],
  contentType: string,
): RequestBody {
  const none: RequestBody = { type: 'none', raw: '', form: [] };
  if (data.length === 0) return none;

  const binary = data.length === 1 && data[0].binary ? data[0].value : null;
  if (binary !== null && binary.startsWith('@')) {
    return { type: 'binary', raw: '', form: [], filePath: binary.slice(1) };
  }

  const payload = data
    .map((part) => {
      if (!part.urlencode) return part.value;
      // `--data-urlencode name=value` encodes only the value; a bare value is
      // encoded whole. Re-encoding keeps `&` inside the value from splitting it.
      const equals = part.value.indexOf('=');
      return equals < 0
        ? encodeURIComponent(part.value)
        : `${part.value.slice(0, equals)}=${encodeURIComponent(part.value.slice(equals + 1))}`;
    })
    .join('&');
  const type = contentType.toLowerCase();
  let bodyType: BodyType;
  if (type.includes('json')) bodyType = 'json';
  else if (type.includes('xml')) bodyType = 'xml';
  else if (type.includes('x-www-form-urlencoded')) bodyType = 'x-www-form-urlencoded';
  else if (type.startsWith('text/')) bodyType = 'text';
  else if (data.some((part) => part.urlencode)) bodyType = 'x-www-form-urlencoded';
  else if (looksLikeJson(payload)) bodyType = 'json';
  else if (payload.includes('=')) bodyType = 'x-www-form-urlencoded';
  else bodyType = 'text';

  return bodyType === 'x-www-form-urlencoded'
    ? { type: bodyType, raw: '', form: formFields(payload) }
    : { type: bodyType, raw: payload, form: [] };
}

/**
 * Parses a cURL command as copied from DevTools or pasted from a terminal.
 * Unknown flags are reported instead of being dropped, because a silently
 * missing header or body is worse than refusing the paste.
 */
export function parseCurl(input: string): CurlParseResult {
  const tokenized = tokenize(input);
  if ('error' in tokenized) return { ok: false, error: tokenized.error };
  const tokens = tokenized.tokens;
  if (tokens.length === 0) return fail('empty');
  if (/^(.*\/)?curl(\.exe)?$/i.test(tokens[0])) tokens.shift();
  if (tokens.length === 0) return fail('missing-url');

  let methodFlag: string | null = null;
  const headers: KeyValue[] = [];
  const data: DataPart[] = [];
  let user: string | null = null;
  const cookies: string[] = [];
  const urls: string[] = [];

  const takeValue = (flag: string, attached: string | null, index: number): string | null => {
    if (attached !== null) return attached;
    const next = tokens[index + 1];
    return next === undefined ? null : next;
  };

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token === '--') {
      urls.push(...tokens.slice(index + 1));
      break;
    }
    if (token === '--compressed') continue;

    let flag: string | null = null;
    let attached: string | null = null;
    let kind: (typeof LONG_FLAGS)[string] | null = null;

    if (token.startsWith('--')) {
      const equals = token.indexOf('=');
      flag = equals >= 0 ? token.slice(0, equals) : token;
      attached = equals >= 0 ? token.slice(equals + 1) : null;
      kind = LONG_FLAGS[flag] ?? null;
      if (!kind) return fail('unknown-flag', flag);
    } else if (token.startsWith('-') && token.length > 1) {
      const short = token.slice(0, 2);
      const shortKind = SHORT_FLAGS[short];
      if (!shortKind) return fail('unknown-flag', token);
      flag = short;
      kind = shortKind;
      attached = token.length > 2 ? token.slice(2) : null;
    } else {
      urls.push(token);
      continue;
    }

    const value = takeValue(flag, attached, index);
    if (value === null) return fail('missing-value', flag);
    if (attached === null) index += 1;

    switch (kind) {
      case 'request':
        methodFlag = value;
        break;
      case 'header':
        headers.push(parseHeader(value));
        break;
      case 'data':
        data.push({ value, urlencode: false, binary: false });
        break;
      case 'dataUrlencode':
        data.push({ value, urlencode: true, binary: false });
        break;
      case 'dataBinary':
        data.push({ value, urlencode: false, binary: true });
        break;
      case 'user':
        user = value;
        break;
      case 'cookie':
        cookies.push(value);
        break;
    }
  }

  if (urls.length === 0 || urls[0].trim() === '') return fail('missing-url');
  if (urls.length > 1) return fail('multiple-urls', urls[1]);

  const contentType =
    headers.find((header) => header.key.toLowerCase() === 'content-type')?.value ?? '';
  if (cookies.length > 0) {
    const existing = headers.find((header) => header.key.toLowerCase() === 'cookie');
    if (existing) existing.value = [existing.value, ...cookies].join('; ');
    else headers.push({ key: 'Cookie', value: cookies.join('; '), enabled: true });
  }

  let auth = normalizeAuthConfig({ type: 'none' });
  if (user !== null) {
    const colon = user.indexOf(':');
    auth = normalizeAuthConfig({
      type: 'basic',
      username: colon < 0 ? user : user.slice(0, colon),
      password: colon < 0 ? '' : user.slice(colon + 1),
    });
  }

  return {
    ok: true,
    request: {
      method: (methodFlag ?? (data.length > 0 ? 'POST' : 'GET')).toUpperCase(),
      url: urls[0],
      headers,
      body: buildBody(data, contentType),
      auth,
    },
  };
}

const DEFAULT_CONTENT_TYPES: Record<string, string> = {
  json: 'application/json',
  text: 'text/plain',
  xml: 'application/xml',
  'x-www-form-urlencoded': 'application/x-www-form-urlencoded',
};

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/**
 * Renders a wire input (the resolved request actually going out) as a curl
 * command. `cookieHeader` is the jar's first-hop Cookie header, when it had one.
 */
export function buildCurlCommand(
  input: SendRequestInput,
  cookieHeader?: string | null,
): string {
  const lines = [`curl -X ${input.method.toUpperCase()} ${shellQuote(input.url)}`];
  const bodyKind = (input.body.kind || 'none').trim().toLowerCase();
  const isMultipart = bodyKind === 'form-data';
  const headers = input.headers.filter(
    (header) =>
      header.enabled &&
      header.key.trim() &&
      !(isMultipart && header.key.trim().toLowerCase() === 'content-type'),
  );
  for (const header of headers) {
    lines.push(`-H ${shellQuote(`${header.key.trim()}: ${header.value}`)}`);
  }
  if (cookieHeader) {
    lines.push(`-H ${shellQuote(`Cookie: ${cookieHeader}`)}`);
  }
  const defaultType = DEFAULT_CONTENT_TYPES[bodyKind];
  const hasContentType = headers.some(
    (header) => header.key.trim().toLowerCase() === 'content-type',
  );
  if (defaultType && !hasContentType) {
    lines.push(`-H ${shellQuote(`Content-Type: ${defaultType}`)}`);
  }
  if (bodyKind === 'json' || bodyKind === 'text' || bodyKind === 'xml') {
    lines.push(`--data-raw ${shellQuote(input.body.raw ?? '')}`);
  } else if (bodyKind === 'x-www-form-urlencoded') {
    const params = new URLSearchParams();
    for (const field of input.body.form) {
      if (!field.enabled || field.type === 'file' || !field.key.trim()) continue;
      params.append(field.key.trim(), field.value);
    }
    lines.push(`--data-raw ${shellQuote(params.toString())}`);
  } else if (isMultipart) {
    for (const field of input.body.form) {
      if (!field.enabled || !field.key.trim()) continue;
      if (field.type === 'file') {
        const path = field.filePath?.trim();
        if (!path) continue;
        const fileName = field.fileName?.trim();
        const spec = `@${path}${fileName ? `;filename=${fileName}` : ''}`;
        lines.push(`-F ${shellQuote(`${field.key.trim()}=${spec}`)}`);
      } else {
        lines.push(`--form-string ${shellQuote(`${field.key.trim()}=${field.value}`)}`);
      }
    }
  } else if (bodyKind === 'binary') {
    const path = input.body.filePath?.trim();
    if (path) lines.push(`--data-binary ${shellQuote(`@${path}`)}`);
  }
  return lines.join(' \\\n  ');
}
