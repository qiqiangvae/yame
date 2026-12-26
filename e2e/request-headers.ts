import assert from 'node:assert/strict';
import { deriveRequestHeaders, maskCookieHeader } from '../src/lib/requestHeaders';
import type { CookieJarReport, KeyValue } from '../src/types';

const headers: KeyValue[] = [
  { key: 'Accept', value: 'application/json', enabled: true },
  { key: 'X-Off', value: '1', enabled: false },
];

const jar: CookieJarReport = {
  scope: 'ws_1',
  sent: 'sessionid=abc; theme=dark',
  secretNames: ['sessionid'],
  hops: [],
  writes: [],
  persisted: true,
  truncated: false,
  error: null,
};

assert.deepEqual(
  deriveRequestHeaders(headers, null).rows.map((row) => row.key),
  ['Accept'],
  'no jar: request headers only',
);

const derived = deriveRequestHeaders(headers, jar);
assert.deepEqual(
  derived.rows.map((row) => row.key),
  ['Accept', 'Cookie'],
  'jar header appended',
);
assert.equal(derived.rows[1].source, 'jar');
assert.equal(derived.manualCookie, false);

const manual = deriveRequestHeaders(
  [...headers, { key: 'Cookie', value: 'manual=1', enabled: true }],
  jar,
);
assert.equal(manual.manualCookie, true);
assert.deepEqual(
  manual.rows.map((row) => row.source),
  ['request', 'manual'],
  'manual Cookie replaces the derived row',
);

assert.equal(
  maskCookieHeader('sessionid=abc; theme=dark', ['sessionid'], false),
  'sessionid=••••••; theme=dark',
);
assert.equal(
  maskCookieHeader('sessionid=abc; theme=dark', ['sessionid'], true),
  'sessionid=abc; theme=dark',
);
assert.equal(maskCookieHeader('a=1', [], false), 'a=1');

console.log('request headers derivation ok');
