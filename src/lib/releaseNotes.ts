import { createElement, type ReactNode } from 'react';

/**
 * A deliberately small markdown reader for GitHub release bodies.
 *
 * It returns data, never HTML: the changelog renders real React nodes, so a
 * release body can never inject markup into the app. `createElement` instead
 * of JSX keeps this file a plain `.ts`, so the node test can import it.
 */

export interface NoteSection {
  title: string;
  items: string[];
}

export interface ReleaseNotes {
  intro: string;
  sections: NoteSection[];
}

/** The only sections the changelog shows, in the order releases use them. */
export const NOTE_SECTION_TITLES = ['新功能', '优化', '修复'] as const;

/** `## 标题` at the start of a line; deeper headings are body text. */
const HEADING_RE = /^##(?!#)\s+(.*)$/;
/** A bullet, at any indentation. */
const BULLET_RE = /^\s*[-*]\s+(.*)$/;

/**
 * Reads release markdown into an intro paragraph plus the 新功能 / 优化 / 修复
 * sections. Any other `##` section (安装, 发布说明, …) is dropped with its
 * body; an indented line under a bullet continues that bullet.
 */
export function parseReleaseNotes(markdown: string): ReleaseNotes {
  const introLines: string[] = [];
  const sections: NoteSection[] = [];
  let current: NoteSection | null = null;
  let visible = true;
  let pending = false;

  for (const raw of markdown.split(/\r?\n/)) {
    const heading = HEADING_RE.exec(raw);
    if (heading) {
      const title = (heading[1] ?? '').trim();
      current = null;
      pending = false;
      visible = (NOTE_SECTION_TITLES as readonly string[]).includes(title);
      if (visible) {
        current = { title, items: [] };
        sections.push(current);
      }
      continue;
    }

    if (!visible) continue;

    const bullet = BULLET_RE.exec(raw);
    if (bullet) {
      if (!current) {
        current = { title: '', items: [] };
        sections.push(current);
      }
      const text = (bullet[1] ?? '').trim();
      if (text) current.items.push(text);
      pending = true;
      continue;
    }

    if (!raw.trim()) {
      pending = false;
      continue;
    }

    // Continuation of the previous bullet, unless the list broke and this is
    // a new plain paragraph.
    if (pending && current && current.items.length) {
      const last = current.items.length - 1;
      current.items[last] = `${current.items[last]} ${raw.trim()}`;
      continue;
    }

    pending = false;
    if (current) current.items.push(raw.trim());
    else introLines.push(raw);
  }

  return {
    intro: introLines
      .map((line) => line.trim())
      .filter(Boolean)
      .join('\n'),
    sections: sections.filter(
      (section) => section.title === '' || section.items.length > 0,
    ),
  };
}

interface InlineSpan {
  type: 'bold' | 'code' | 'link';
  text: string;
  href?: string;
}

/** A literal run of text, or one matched span. */
type InlinePart = { literal: string } | { span: InlineSpan };

/** Scans `[label](href)` starting at the `[`; null when it is not a link. */
function readLink(text: string, start: number): { span: InlineSpan; end: number } | null {
  let index = start + 1;
  while (index < text.length && text[index] !== ']' && text[index] !== '[') index += 1;
  if (text[index] !== ']' || text[index + 1] !== '(') return null;
  const label = text.slice(start + 1, index);
  if (!label) return null;
  const hrefStart = index + 2;
  let hrefEnd = hrefStart;
  while (hrefEnd < text.length && text[hrefEnd] !== ')') hrefEnd += 1;
  if (hrefEnd >= text.length) return null;
  const href = text.slice(hrefStart, hrefEnd);
  if (!href) return null;
  return { span: { type: 'link', text: label, href }, end: hrefEnd + 1 };
}

/**
 * Splits one line into literal text and `**bold**` / `` `code` ``
 * / `[label](href)` spans. Spans never nest: the scan resumes after a match.
 */
function scanInline(text: string): InlinePart[] {
  const parts: InlinePart[] = [];
  let literal = '';
  let index = 0;

  const push = (span: InlineSpan) => {
    if (literal) parts.push({ literal });
    literal = '';
    parts.push({ span });
  };

  while (index < text.length) {
    const char = text[index];
    if (char === '*' && text[index + 1] === '*') {
      let close = index + 2;
      while (close < text.length && !(text[close] === '*' && text[close + 1] === '*')) {
        close += 1;
      }
      if (close + 1 < text.length && close > index + 2) {
        push({ type: 'bold', text: text.slice(index + 2, close) });
        index = close + 2;
        continue;
      }
    } else if (char === '`') {
      const close = text.indexOf('`', index + 1);
      if (close > index + 1) {
        push({ type: 'code', text: text.slice(index + 1, close) });
        index = close + 1;
        continue;
      }
    } else if (char === '[') {
      const link = readLink(text, index);
      if (link) {
        // Only http(s) targets become links; anything else stays literal.
        if (/^https?:\/\//i.test(link.span.href ?? '')) push(link.span);
        else literal += text.slice(index, link.end);
        index = link.end;
        continue;
      }
    }
    literal += char;
    index += 1;
  }

  if (literal) parts.push({ literal });
  return parts;
}

/**
 * Renders one line of release-notes markdown as React nodes: `**bold**`,
 * `` `code` `` and `[label](href)`.
 */
export function renderInline(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  for (const part of scanInline(text)) {
    const key = nodes.length;
    if ('literal' in part) {
      nodes.push(part.literal);
    } else if (part.span.type === 'bold') {
      nodes.push(createElement('strong', { key }, part.span.text));
    } else if (part.span.type === 'code') {
      nodes.push(createElement('code', { key }, part.span.text));
    } else {
      nodes.push(
        createElement(
          'a',
          { key, href: part.span.href, target: '_blank', rel: 'noreferrer' },
          part.span.text,
        ),
      );
    }
  }
  return nodes;
}