/**
 * Detects plain http(s) URLs in displayed code text so the code area can open
 * or copy them. Bare domains are left alone: API payloads are full of dotted
 * words that are not links.
 */
export interface TextLink {
  /** `[from, to)` offsets into the rendered text. */
  from: number;
  to: number;
  href: string;
}

export const MAX_LINKS = 500;

const URL_PATTERN = /https?:\/\/[^\s"'<>`\\]+/gi;
const TRAILING = new Set(['.', ',', ';', ':', '!', '?']);
const PAIRS: Record<string, string> = { ')': '(', ']': '[', '}': '{' };

/** Drops sentence punctuation and closing brackets the URL did not open. */
function trimTrailing(href: string): string {
  let end = href.length;
  while (end > 0) {
    const last = href[end - 1];
    if (TRAILING.has(last)) {
      end -= 1;
      continue;
    }
    const opener = PAIRS[last];
    if (opener) {
      let balance = 0;
      for (let index = 0; index < end; index += 1) {
        if (href[index] === opener) balance += 1;
        else if (href[index] === last) balance -= 1;
      }
      if (balance < 0) {
        end -= 1;
        continue;
      }
    }
    break;
  }
  return href.slice(0, end);
}

export function findLinks(value: string): TextLink[] {
  const links: TextLink[] = [];
  URL_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = URL_PATTERN.exec(value))) {
    const previous = match.index > 0 ? value[match.index - 1] : '';
    if (previous && /[A-Za-z0-9+.-]/.test(previous)) continue;
    const href = trimTrailing(match[0]);
    const schemeEnd = href.indexOf('://') + 3;
    if (href.length <= schemeEnd) continue;
    links.push({ from: match.index, to: match.index + href.length, href });
    if (links.length === MAX_LINKS) break;
  }
  return links;
}

export function findLinkAt(links: readonly TextLink[], offset: number): TextLink | null {
  let low = 0;
  let high = links.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const link = links[middle];
    if (offset < link.from) high = middle - 1;
    else if (offset >= link.to) low = middle + 1;
    else return link;
  }
  return null;
}
