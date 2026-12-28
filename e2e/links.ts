import assert from 'node:assert/strict';
import { MAX_LINKS, findLinkAt, findLinks } from '../src/lib/links';

const hrefs = (text: string) => findLinks(text).map((link) => link.href);

assert.deepEqual(hrefs('{"url": "https://api.example.com/v1/users?page=2"}'), [
  'https://api.example.com/v1/users?page=2',
], 'url inside a JSON string');

const links = findLinks('a https://one.example.com b http://two.example.com/x');
assert.deepEqual(
  links.map((link) => [link.from, link.to]),
  [
    [2, 25],
    [28, 52],
  ],
  'offsets cover each link',
);
assert.equal('a https://one.example.com b http://two.example.com/x'.slice(2, 25), links[0].href);

assert.deepEqual(hrefs('see https://example.com/a. and more'), ['https://example.com/a'], 'trailing period');
assert.deepEqual(hrefs('see https://example.com/a, then'), ['https://example.com/a'], 'trailing comma');
assert.deepEqual(hrefs('"https://example.com/x"'), ['https://example.com/x'], 'stops at quotes');
assert.deepEqual(hrefs('<https://example.com/x>'), ['https://example.com/x'], 'stops at angle brackets');
assert.deepEqual(
  hrefs('(https://example.com/x)'),
  ['https://example.com/x'],
  'drops an unpaired closing bracket',
);
assert.deepEqual(
  hrefs('https://en.wikipedia.org/wiki/Foo_(bar)'),
  ['https://en.wikipedia.org/wiki/Foo_(bar)'],
  'keeps balanced brackets',
);
assert.deepEqual(hrefs('url: https://example.com/x).'), ['https://example.com/x'], 'bracket then period');

assert.deepEqual(hrefs('example.com and www.example.com'), [], 'bare domains');
assert.deepEqual(hrefs('ftp://example.com file:///tmp/x'), [], 'other schemes');
assert.deepEqual(hrefs('abchttps://example.com x.https://example.com'), [], 'glued to a word');
assert.deepEqual(hrefs('HTTP://example.com/x'), ['HTTP://example.com/x'], 'scheme is case-insensitive');
assert.deepEqual(hrefs('"https://example.com/a\\nnext"'), ['https://example.com/a'], 'escaped newline stops the link');
assert.deepEqual(hrefs('https:// and https://.'), [], 'scheme with no host');

const many = Array.from({ length: MAX_LINKS + 5 }, (_, index) => `https://e.com/${index}`).join(' ');
assert.equal(findLinks(many).length, MAX_LINKS, 'caps the number of links');

const at = findLinks('x https://a.com y');
assert.equal(findLinkAt(at, 1), null, 'before the link');
assert.equal(findLinkAt(at, 2)?.href, 'https://a.com', 'first character');
assert.equal(findLinkAt(at, 14)?.href, 'https://a.com', 'last character');
assert.equal(findLinkAt(at, 15), null, 'right after the link');

console.log('links: ok');
