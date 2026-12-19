/**
 * Translation stand-in for `src/i18n`. The real module touches React and
 * `window`; hook tests only need stable message keys.
 */
export type MessageKey = string;

export function t(key: string, params?: Record<string, string | number>): string {
  if (!params) return key;
  const values = Object.entries(params)
    .map(([name, value]) => `${name}=${value}`)
    .join(' ');
  return `${key} ${values}`;
}