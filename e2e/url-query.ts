import assert from 'node:assert/strict';
import { splitUrlQuery } from '../src/lib/urlQuery';

function split(raw: string) {
  const result = splitUrlQuery(raw);
  assert.ok(result, `expected ${raw} to split`);
  return result;
}

// 1. Plain query moves into params and leaves origin + path.
{
  const { url, params } = split('https://api.x.com/a?b=1&c=2');
  assert.equal(url, 'https://api.x.com/a');
  assert.deepEqual(params, [
    { key: 'b', value: '1', enabled: true },
    { key: 'c', value: '2', enabled: true },
  ]);
}

// 2. Percent-escapes are decoded once, so the wire builder re-encodes them verbatim.
{
  const raw = 'q=%E4%B8%AD%E6%96%87&x=a%26b%3Dc';
  const { params } = split(`https://a/b?${raw}`);
  assert.deepEqual(
    params.map((p) => p.value),
    ['中文', 'a&b=c'],
  );
  assert.equal(
    params.map((p) => `${encodeURIComponent(p.key)}=${encodeURIComponent(p.value)}`).join('&'),
    raw,
  );
}

// 3. Template variables and other unescaped characters stay as typed.
{
  const { params } = split('https://a/b?t={{token}}&path=/x/y');
  assert.deepEqual(
    params.map((p) => p.value),
    ['{{token}}', '/x/y'],
  );
}

// 4. A repeated key keeps one row each.
{
  const { params } = split('https://a/b?a=1&a=2');
  assert.equal(params.length, 2);
  assert.deepEqual(params.map((p) => p.value), ['1', '2']);
}

// 5. Anything splitting would misrepresent stays in the URL untouched.
for (const raw of [
  'https://a/b',
  'https://a/b?',
  'https://a/b?flag',
  'https://a/b?a=1&',
  'https://a/b?a=1#frag',
  'https://a/b#frag?',
]) {
  assert.equal(splitUrlQuery(raw), null, `expected ${raw} to stay as is`);
}

console.log('url-query ok');