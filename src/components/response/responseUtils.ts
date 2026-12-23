import {
  contentTypeKind,
  formatDuration,
  parseSetCookie,
  prettyJson,
  type ParsedCookie,
} from '../../lib/format';
import type { HookRun, HttpResponse, SendRequestInput } from '../../types';
import { hookTimingSummary } from '../../lib/hooks';
import { t } from '../../i18n';

/**
 * Pretty-printing is synchronous (parse + stringify), so keep the cap low
 * enough that it cannot freeze the UI for long.
 */
export const MAX_PRETTY_CHARS = 1_000_000;
export const MAX_LINE_NUMBER_LINES = 5000;

export type SaveExtension = 'json' | 'txt' | 'bin';

export interface ResponseTimingValues {
  waiting: number;
  download: number;
  total: number;
}

/** Cookies come from every Set-Cookie header; duplicates are preserved. */
export function collectResponseCookies(
  response: HttpResponse | null | undefined,
): ParsedCookie[] {
  if (!response) return [];
  const fromHeaders = response.headers
    .filter(([key]) => key.toLowerCase() === 'set-cookie')
    .map(([, value]) => value);
  const raw = fromHeaders.length > 0 ? fromHeaders : (response.cookies ?? []);
  return raw.map(parseSetCookie);
}

/**
 * The transport only exposes time-to-first-byte and total time. Everything
 * else (DNS, TLS, connection) is deliberately not invented.
 */
export function timingValues(
  response: HttpResponse | null | undefined,
): ResponseTimingValues {
  const total = Math.max(0, response?.timeMs ?? 0);
  const waiting = Math.min(total, Math.max(0, response?.headerTimeMs ?? 0));
  return { waiting, download: Math.max(0, total - waiting), total };
}

export function timingSummary(response: HttpResponse, hookRuns: HookRun[] = []): string {
  const { waiting, download, total } = timingValues(response);
  const { preMs, postMs, hookMs } = hookTimingSummary(hookRuns);
  return [
    ...(preMs > 0
      ? [t('response.summary.preHooks', { value: formatDuration(preMs) })]
      : []),
    t('response.summary.waiting', { value: formatDuration(waiting) }),
    t('response.summary.download', { value: formatDuration(download) }),
    ...(postMs > 0
      ? [t('response.summary.postHooks', { value: formatDuration(postMs) })]
      : []),
    t('response.summary.total', { value: formatDuration(total + hookMs) }),
  ].join('\n');
}

export function percentOf(part: number, total: number): number {
  if (!Number.isFinite(part) || !Number.isFinite(total) || total <= 0) return 0;
  return Math.min(100, Math.max(0, (part / total) * 100));
}

/** Counts lines, stopping early once `cap` is exceeded. */
export function countLines(text: string, cap = MAX_LINE_NUMBER_LINES + 1): number {
  let lines = 1;
  for (let index = 0; index < text.length && lines <= cap; index += 1) {
    if (text.charCodeAt(index) === 10) lines += 1;
  }
  return lines;
}

export function prettyBody(text: string | null): { ok: boolean; text: string } | null {
  if (!text || text.length > MAX_PRETTY_CHARS) return null;
  return prettyJson(text);
}

export function responseKind(
  response: HttpResponse | null | undefined,
): ReturnType<typeof contentTypeKind> {
  return contentTypeKind(response?.contentType ?? null);
}

export function saveExtensionFor(
  response: HttpResponse | null | undefined,
  jsonBody: boolean,
): SaveExtension {
  if (jsonBody) return 'json';
  if (response?.bodyText !== null && response?.bodyText !== undefined) return 'txt';
  return 'bin';
}

export function makeSaveFileName(status: number, extension: SaveExtension): string {
  const stamp = new Date()
    .toISOString()
    .replace(/[:.]/g, '-')
    .replace('T', '_')
    .slice(0, 19);
  const statusPart = status > 0 ? String(status) : 'error';
  return `response-${statusPart}-${stamp}.${extension}`;
}

export function imageDataUrl(
  contentType: string | null,
  bodyBase64: string,
): string {
  if (bodyBase64.startsWith('data:')) return bodyBase64;
  const mime = (contentType ?? 'image/png').split(';')[0].trim() || 'image/png';
  return `data:${mime};base64,${bodyBase64}`;
}

export function contentTypeLabel(contentType: string | null): string {
  if (!contentType) return t('response.unknownType');
  return contentType.split(';')[0].trim() || t('response.unknownType');
}

export async function copyToClipboard(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // Fall through to the legacy path (permissions, insecure context, …).
    }
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.left = '-9999px';
  area.style.top = '0';
  document.body.appendChild(area);
  area.select();
  const copied = document.execCommand('copy');
  area.remove();
  if (!copied) throw new Error(t('shared.clipboardUnavailable'));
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

/** Renders the actual wire input that produced a response as a curl command. */
export function buildCurlCommand(input: SendRequestInput): string {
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
