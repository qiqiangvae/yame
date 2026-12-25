import { prettyJson } from './format';

/**
 * Pretty-printing is synchronous (parse + stringify), so keep the cap low
 * enough that it cannot freeze the UI for long.
 */
export const MAX_PRETTY_CHARS = 1_000_000;

export function prettyBody(text: string | null): { ok: boolean; text: string } | null {
  if (!text || text.length > MAX_PRETTY_CHARS) return null;
  return prettyJson(text);
}

export function normalizeBodyKind(kind: string | null | undefined): string {
  return (kind || 'none').trim().toLowerCase();
}

export function isCodeBodyKind(kind: string | null | undefined): boolean {
  const normalized = normalizeBodyKind(kind);
  return normalized === 'json' || normalized === 'text' || normalized === 'xml';
}

export function isFormBodyKind(kind: string | null | undefined): boolean {
  const normalized = normalizeBodyKind(kind);
  return normalized === 'form-data' || normalized === 'x-www-form-urlencoded';
}

export function bodyLanguage(kind: string | null | undefined): 'json' | 'xml' | 'text' {
  const normalized = normalizeBodyKind(kind);
  if (normalized === 'json') return 'json';
  if (normalized === 'xml') return 'xml';
  return 'text';
}

export interface RequestBodyDisplay {
  isCode: boolean;
  jsonEligible: boolean;
  prettyUsable: boolean;
  displayText: string;
}

/**
 * Resolves how a request body should be displayed. Text bodies that happen to
 * contain valid JSON are still eligible for pretty-printing and JSON
 * highlighting; pass `pretty: false` to keep the raw text.
 */
export function resolveRequestBodyDisplay(
  kind: string | null | undefined,
  raw: string,
  options: { pretty?: boolean } = {},
): RequestBodyDisplay {
  const normalized = normalizeBodyKind(kind);
  const isCode = isCodeBodyKind(normalized);
  const parsed = isCode ? prettyBody(raw) : null;
  const jsonEligible =
    isCode && raw.length > 0 && (normalized === 'json' || parsed?.ok === true);
  const prettyUsable = jsonEligible && parsed?.ok === true;
  const pretty = options.pretty ?? true;
  const displayText = isCode
    ? pretty && prettyUsable && parsed
      ? parsed.text
      : raw
    : '';
  return { isCode, jsonEligible, prettyUsable, displayText };
}
