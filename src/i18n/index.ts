import { useMemo, useSyncExternalStore } from 'react';
import type { LanguagePreference } from '../types';
import { en, type MessageKey } from './en';
import { zh } from './zh';

export type Locale = 'en' | 'zh';

export interface LanguageOption {
  id: Locale;
  /** Autonym — language names are never translated. */
  label: string;
  /** BCP 47 tag used for Intl formatting. */
  tag: string;
}

export const LANGUAGES: Record<Locale, LanguageOption> = {
  en: { id: 'en', label: 'English', tag: 'en-US' },
  zh: { id: 'zh', label: '简体中文', tag: 'zh-CN' },
};

const catalogs: Record<Locale, Record<MessageKey, string>> = {
  en,
  zh,
};

const listeners = new Set<() => void>();
let preference: LanguagePreference = 'system';
let locale: Locale = 'en';

const PLURAL_RE =
  /\{(\w+),\s*plural,\s*one\s*\{([^{}]*)\}\s*other\s*\{([^{}]*)\}\}/g;
const VAR_RE = /\{(\w+)\}/g;

function isLocale(value: unknown): value is Locale {
  return value === 'en' || value === 'zh';
}

/** Picks the best supported language from the browser/OS preference list. */
export function detectSystemLocale(): Locale {
  if (typeof navigator === 'undefined') return 'en';
  const candidates =
    navigator.languages && navigator.languages.length
      ? navigator.languages
      : [navigator.language];
  for (const tag of candidates) {
    if (!tag) continue;
    if (/^zh(-|$)/i.test(tag)) return 'zh';
    if (/^en(-|$)/i.test(tag)) return 'en';
  }
  return 'en';
}

/** Resolves a stored preference (possibly `system`) to a concrete locale. */
export function resolveLocale(pref: LanguagePreference | string | undefined): Locale {
  if (isLocale(pref)) return pref;
  return detectSystemLocale();
}

function notify() {
  listeners.forEach((listener) => listener());
}

/**
 * Applies the saved language preference. Called on boot and whenever the
 * config changes. Emits a change only when the effective locale changes.
 */
export function applyLanguage(pref: LanguagePreference | string | undefined): Locale {
  const nextPref: LanguagePreference = isLocale(pref) || pref === 'system' ? pref : 'system';
  preference = nextPref;
  const next = resolveLocale(nextPref);
  const changed = next !== locale;
  locale = next;
  if (typeof document !== 'undefined') {
    document.documentElement.lang = LANGUAGES[next].tag;
  }
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem('yame.language', pref ?? 'system');
    } catch {
      // Storage can be unavailable in restricted webviews; the config file is
      // still the source of truth.
    }
  }
  if (changed) notify();
  return next;
}

/** Initialise from localStorage before the first render (saved config wins on boot). */
if (typeof window !== 'undefined') {
  let stored: string | null = null;
  try {
    stored = window.localStorage.getItem('yame.language');
  } catch {
    stored = null;
  }
  applyLanguage(stored ?? 'system');
  window.addEventListener('languagechange', () => {
    if (preference !== 'system') return;
    const next = detectSystemLocale();
    if (next === locale) return;
    locale = next;
    document.documentElement.lang = LANGUAGES[next].tag;
    notify();
  });
}

function interpolate(template: string, params?: Record<string, string | number>): string {
  let output = template;
  if (params) {
    output = output.replace(PLURAL_RE, (_match, name: string, one: string, other: string) => {
      const value = Number(params[name] ?? 0);
      return (value === 1 ? one : other).replace(/#/g, String(value));
    });
    output = output.replace(VAR_RE, (_match, name: string) => {
      const value = params[name];
      return value === undefined ? `{${name}}` : String(value);
    });
  }
  return output;
}

/** Translates a key with optional `{name}` and plural parameters. */
export function t(
  key: MessageKey,
  params?: Record<string, string | number>,
): string {
  const template = catalogs[locale][key] ?? en[key] ?? key;
  return interpolate(template, params);
}

export function getLocale(): Locale {
  return locale;
}

/** React hook for the effective locale; re-renders when the language changes. */
export function useLocale(): Locale {
  return useSyncExternalStore(subscribe, getLocale, getLocale);
}

export function getLanguageTag(): string {
  return LANGUAGES[locale].tag;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * React hook returning a locale-aware `t`. Components re-render whenever the
 * effective language changes.
 */
export function useT(): typeof t {
  const active = useSyncExternalStore(subscribe, getLocale, getLocale);
  // Bound per locale so memo dependencies (`[t]`) correctly invalidate when
  // the language changes.
  return useMemo(
    () => (key: MessageKey, params?: Record<string, string | number>) =>
      t(key, params),
    [active],
  );
}

export type { MessageKey };