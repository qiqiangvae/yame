import { useEffect, useState } from 'react';
import { api } from '../api';
import { t, getLanguageTag } from '../i18n';
import type { CookiePreview } from '../types';

/** Fixed width so the mask never leaks the real value's length. */
export const MASK = '••••••';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export interface ExpiryText {
  kind: 'session' | 'expired' | 'valid';
  text: string;
  title: string;
}

function relativeValue(milliseconds: number): string {
  const formatter = new Intl.RelativeTimeFormat(getLanguageTag(), { numeric: 'always' });
  const abs = Math.abs(milliseconds);
  const [amount, unit] =
    abs >= DAY
      ? [Math.round(milliseconds / DAY), 'day']
      : abs >= HOUR
        ? [Math.round(milliseconds / HOUR), 'hour']
        : [Math.max(1, Math.round(milliseconds / MINUTE)), 'minute'];
  return formatter.format(amount, unit as Intl.RelativeTimeFormatUnit);
}

export function relativeExpiry(expiresAt: string | null | undefined, now = Date.now()): ExpiryText {
  if (!expiresAt) {
    return { kind: 'session', text: t('cookieJar.expires.session'), title: t('cookieJar.expires.session') };
  }
  const time = Date.parse(expiresAt);
  if (Number.isNaN(time)) {
    return { kind: 'session', text: t('cookieJar.expires.session'), title: t('cookieJar.expires.session') };
  }
  const title = new Date(time)
    .toISOString()
    .replace('T', ' ')
    .replace(/\.\d{3}Z$/, ' UTC');
  if (time <= now) {
    return { kind: 'expired', text: t('cookieJar.expires.expired'), title };
  }
  return { kind: 'valid', text: t('cookieJar.expires.in', { value: relativeValue(time - now) }), title };
}

/** Re-renders once a minute so countdowns stay honest without ticking. */
export function useNowMinute(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), MINUTE);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

export function cookieHeaderText(
  preview: CookiePreview,
  revealed: boolean,
): string {
  if (!preview.header) return '';
  const secretNames = new Set(
    preview.items.filter((item) => item.secret).map((item) => item.name),
  );
  return preview.header
    .split('; ')
    .map((pair) => {
      const separator = pair.indexOf('=');
      const name = separator >= 0 ? pair.slice(0, separator) : pair;
      return secretNames.has(name) && !revealed ? `${name}=${MASK}` : pair;
    })
    .join('; ');
}

/** Debounced preview for the request panel's derived bar. */
export function useCookiePreview(
  workspaceId: string | null,
  url: string,
  enabled: boolean,
): CookiePreview | null {
  const [preview, setPreview] = useState<CookiePreview | null>(null);
  useEffect(() => {
    if (!workspaceId || !enabled || !url || url.includes('{{')) {
      setPreview(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      api
        .previewCookieHeader(workspaceId, url, false)
        .then((next) => {
          if (!cancelled) setPreview(next);
        })
        .catch(() => {
          if (!cancelled) setPreview(null);
        });
    }, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [workspaceId, url, enabled]);
  return preview;
}