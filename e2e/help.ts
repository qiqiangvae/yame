/**
 * Built-in help: the markdown in `help/<locale>/` parses into the blocks the
 * panel renders, both locales cover every section, and search finds topics.
 * Reads the files from disk because the app's `?raw` imports only exist in the
 * Vite build.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  HELP_SECTIONS,
  parseHelpMarkdown,
  parseInline,
  searchHelp,
  sectionMatches,
  docText,
  type HelpDocs,
  type HelpSectionId,
} from '../src/lib/helpDocs';

const LOCALES = ['zh', 'en'] as const;

function loadDocs(locale: (typeof LOCALES)[number]): HelpDocs {
  const docs: HelpDocs = {};
  for (const id of HELP_SECTIONS) {
    const file = path.resolve('help', locale, `${id}.md`);
    assert.ok(fs.existsSync(file), `missing help file: ${file}`);
    docs[id] = parseHelpMarkdown(id, fs.readFileSync(file, 'utf8'));
  }
  return docs;
}

const docs = { zh: loadDocs('zh'), en: loadDocs('en') };

for (const locale of LOCALES) {
  for (const id of HELP_SECTIONS) {
    const doc = docs[locale][id]!;
    assert.ok(doc.title, `${locale}/${id} has no # title`);
    assert.notEqual(doc.title, id, `${locale}/${id} kept the id as title`);
    assert.equal(doc.blocks[0]?.type, 'heading', `${locale}/${id} should open with its title`);
  }
  const titles = HELP_SECTIONS.map((id) => docs[locale][id]!.title);
  assert.equal(new Set(titles).size, titles.length, `${locale} topic titles must be unique`);
}

// Parsing covers the block kinds the articles use.
{
  const doc = parseHelpMarkdown(
    'script',
    [
      '# Title',
      '',
      'Intro with `code` and **bold**.',
      '',
      '## Section',
      '',
      '- one',
      '- two',
      '',
      '1. first',
      '2. second',
      '',
      '```javascript',
      'ym.env.set("a", "b");',
      '```',
      '',
      '| Call | Does |',
      '| --- | --- |',
      '| `ym.env.get` | read |',
      '',
      '> Careful: no `crypto`.',
    ].join('\n'),
  );
  assert.equal(doc.title, 'Title');
  const types = doc.blocks.map((block) => block.type);
  assert.deepEqual(types, [
    'heading',
    'paragraph',
    'heading',
    'list',
    'list',
    'code',
    'table',
    'callout',
  ]);
  const code = doc.blocks.find((block) => block.type === 'code');
  assert.equal(code?.type === 'code' && code.lang, 'javascript');
  assert.equal(code?.type === 'code' && code.text, 'ym.env.set("a", "b");');
  const table = doc.blocks.find((block) => block.type === 'table');
  assert.equal(table?.type === 'table' && table.head.length, 2);
  assert.deepEqual(table?.type === 'table' && table.rows[0], ['`ym.env.get`', 'read']);
  const ordered = doc.blocks.filter((block) => block.type === 'list');
  assert.equal(ordered[0]?.type === 'list' && ordered[0].ordered, false);
  assert.equal(ordered[1]?.type === 'list' && ordered[1].ordered, true);
}

// Inline runs: code, bold and plain text.
{
  const parts = parseInline('a `b` **c** d');
  assert.deepEqual(parts, [
    { type: 'text', text: 'a ' },
    { type: 'code', text: 'b' },
    { type: 'text', text: ' ' },
    { type: 'strong', text: 'c' },
    { type: 'text', text: ' d' },
  ]);
}

// Search: section titles, headings and body matches; empty queries find nothing.
{
  const zh = docs.zh;
  assert.deepEqual(searchHelp('   ', zh), []);
  const uuid = searchHelp('uuid', zh);
  assert.ok(uuid.length > 0, 'uuid should match something');
  assert.equal(uuid[0]?.section, 'script');
  assert.ok(searchHelp('crypto', zh).some((hit) => hit.section === 'script'));
  const titleHit = searchHelp('断言', zh)[0];
  assert.equal(titleHit?.section, 'assertions');
  assert.equal(titleHit?.sub, '');
  const headingHit = searchHelp('操作符', zh)[0];
  assert.equal(headingHit?.section, 'assertions');
  assert.equal(headingHit?.sub, '断言');
  assert.ok(searchHelp('uuid', docs.en)[0]?.section === 'script');
  assert.ok(searchHelp('x'.repeat(80), zh).length === 0);
  assert.ok(searchHelp('a', zh, 2).length <= 2);
}

// The script section documents the sandbox globals that are missing (the
// crypto bug that started this page) and both locales say so.
for (const locale of LOCALES) {
  const script = docText(docs[locale].script!);
  assert.ok(script.includes('crypto'), `${locale} script topic should mention crypto`);
  assert.ok(/ym\.env\.set/.test(script));
  assert.ok(script.includes('{{$uuid}}'));
}

// Sidebar filter matches title and body; every section is reachable when empty.
{
  for (const locale of LOCALES) {
    const set = docs[locale];
    const all = HELP_SECTIONS.filter((id) => sectionMatches(set[id]!, ''));
    assert.deepEqual(all, HELP_SECTIONS);
    const filtered = HELP_SECTIONS.filter((id) => sectionMatches(set[id]!, 'uuid'));
    assert.ok(filtered.includes('script' as HelpSectionId));
  }
}

console.log('help ok');
