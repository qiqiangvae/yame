/**
 * Built-in help: markdown parsing and search over the `help/<locale>/*.md`
 * files. The files are the single source; `helpContent.ts` maps them to the
 * app, and `e2e/help.ts` checks that both locales cover every section.
 */

export type HelpSectionId =
  | 'quickstart'
  | 'variables'
  | 'script'
  | 'assertions'
  | 'flows'
  | 'cli'
  | 'shortcuts';

/** TOC order; every id needs a file in both locales. */
export const HELP_SECTIONS: HelpSectionId[] = [
  'quickstart',
  'variables',
  'script',
  'assertions',
  'flows',
  'cli',
  'shortcuts',
];

export type HelpInline =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'strong'; text: string };

export type HelpBlock =
  | { type: 'heading'; level: 1 | 2 | 3; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'list'; ordered: boolean; items: string[] }
  | { type: 'code'; lang: string; text: string }
  | { type: 'table'; head: string[]; rows: string[][] }
  | { type: 'callout'; text: string };

export interface HelpDoc {
  id: HelpSectionId;
  title: string;
  blocks: HelpBlock[];
}

export type HelpDocs = Partial<Record<HelpSectionId, HelpDoc>>;

const FENCE_RE = /^```/;
const HEADING_RE = /^(#{1,3})\s+(.*)$/;
const LIST_RE = /^[-*]\s+(.*)$/;
const ORDERED_RE = /^\d+\.\s+(.*)$/;
const TABLE_RE = /^\|.*\|$/;
const TABLE_RULE_RE = /^\|\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|$/;
const CALLOUT_RE = /^>\s?(.*)$/;

function splitCells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

export function parseHelpMarkdown(id: HelpSectionId, source: string): HelpDoc {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const blocks: HelpBlock[] = [];
  let title = '';

  let index = 0;
  while (index < lines.length) {
    const line = lines[index]!;

    if (!line.trim()) {
      index += 1;
      continue;
    }

    if (FENCE_RE.test(line)) {
      const lang = line.slice(3).trim();
      const body: string[] = [];
      index += 1;
      while (index < lines.length && !FENCE_RE.test(lines[index]!)) {
        body.push(lines[index]!);
        index += 1;
      }
      index += 1; // closing fence
      blocks.push({ type: 'code', lang, text: body.join('\n') });
      continue;
    }

    const heading = HEADING_RE.exec(line);
    if (heading) {
      const level = heading[1]!.length as 1 | 2 | 3;
      const text = heading[2]!.trim();
      if (level === 1 && !title) title = text;
      blocks.push({ type: 'heading', level, text });
      index += 1;
      continue;
    }

    if (CALLOUT_RE.test(line)) {
      const body: string[] = [];
      while (index < lines.length && CALLOUT_RE.test(lines[index]!)) {
        body.push(CALLOUT_RE.exec(lines[index]!)![1]!.trim());
        index += 1;
      }
      blocks.push({ type: 'callout', text: body.join(' ') });
      continue;
    }

    if (TABLE_RE.test(line)) {
      const head = splitCells(line);
      index += 1;
      const rows: string[][] = [];
      if (index < lines.length && TABLE_RULE_RE.test(lines[index]!)) index += 1;
      while (index < lines.length && TABLE_RE.test(lines[index]!)) {
        rows.push(splitCells(lines[index]!));
        index += 1;
      }
      blocks.push({ type: 'table', head, rows });
      continue;
    }

    const listItem = LIST_RE.exec(line) ?? ORDERED_RE.exec(line);
    if (listItem) {
      const ordered = ORDERED_RE.test(line);
      const items: string[] = [];
      while (index < lines.length) {
        const current = lines[index]!;
        const item = ordered ? ORDERED_RE.exec(current) : LIST_RE.exec(current);
        if (!item) break;
        items.push(item[1]!.trim());
        index += 1;
      }
      blocks.push({ type: 'list', ordered, items });
      continue;
    }

    const paragraph: string[] = [];
    while (index < lines.length) {
      const current = lines[index]!;
      if (
        !current.trim() ||
        FENCE_RE.test(current) ||
        HEADING_RE.test(current) ||
        CALLOUT_RE.test(current) ||
        TABLE_RE.test(current) ||
        LIST_RE.test(current) ||
        ORDERED_RE.test(current)
      ) {
        break;
      }
      paragraph.push(current.trim());
      index += 1;
    }
    blocks.push({ type: 'paragraph', text: paragraph.join(' ') });
  }

  return { id, title: title || id, blocks };
}

/** Splits markdown inline text into plain, `code` and **strong** runs. */
export function parseInline(text: string): HelpInline[] {
  const parts: HelpInline[] = [];
  const re = /`([^`]+)`|\*\*([^*]+)\*\*/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    if (match.index > last) parts.push({ type: 'text', text: text.slice(last, match.index) });
    if (match[1] !== undefined) parts.push({ type: 'code', text: match[1] });
    else parts.push({ type: 'strong', text: match[2]! });
    last = match.index + match[0].length;
  }
  if (last < text.length) parts.push({ type: 'text', text: text.slice(last) });
  return parts;
}

/** Plain text of a block, for search and snippets. */
function blockText(block: HelpBlock): string {
  switch (block.type) {
    case 'heading':
      return block.text;
    case 'paragraph':
    case 'callout':
      return block.text;
    case 'list':
      return block.items.join(' ');
    case 'code':
      return block.text;
    case 'table':
      return [block.head, ...block.rows].map((row) => row.join(' ')).join(' ');
  }
}

export function docText(doc: HelpDoc): string {
  return doc.blocks.map(blockText).join('\n');
}

export function sectionMatches(doc: HelpDoc, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return `${doc.title}\n${docText(doc)}`.toLowerCase().includes(q);
}

export interface HelpHit {
  section: HelpSectionId;
  /** Row title: the section title or the matching heading. */
  title: string;
  /** Reading path, e.g. "钩子脚本 › ym 接口"; empty for a section-title hit. */
  sub: string;
}

/**
 * Search across parsed docs. A section whose title matches comes first, then
 * headings that match, then sections whose body matches somewhere.
 */
export function searchHelp(query: string, docs: HelpDocs, limit = 5): HelpHit[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const heads: HelpHit[] = [];
  const sections: HelpHit[] = [];
  const body: HelpHit[] = [];

  for (const id of HELP_SECTIONS) {
    const doc = docs[id];
    if (!doc) continue;
    if (doc.title.toLowerCase().includes(q)) {
      heads.push({ section: id, title: doc.title, sub: '' });
      continue;
    }
    let matchedHeading = false;
    for (const block of doc.blocks) {
      if (block.type !== 'heading' || block.level === 1) continue;
      if (!block.text.toLowerCase().includes(q)) continue;
      matchedHeading = true;
      sections.push({ section: id, title: block.text, sub: doc.title });
    }
    if (!matchedHeading && docText(doc).toLowerCase().includes(q)) {
      body.push({ section: id, title: doc.title, sub: '' });
    }
  }

  return [...heads, ...sections, ...body].slice(0, limit);
}
