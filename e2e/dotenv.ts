import assert from 'node:assert/strict';
import { parseDotEnv } from '../src/lib/dotenv';

const sample = [
  '# local .env',
  'export A=1',
  'B="x y"',
  '',
  "C='single'",
  'URL=https://x.dev/p?a=1&b=2',
  'TOKEN=abc=def',
  'export   SPACED  =  spaced value  ',
  'not a pair',
  '9BAD=nope',
  'EMPTY=',
].join('\n');

assert.deepEqual(parseDotEnv(sample), {
  entries: [
    { key: 'A', value: '1' },
    { key: 'B', value: 'x y' },
    { key: 'C', value: 'single' },
    { key: 'URL', value: 'https://x.dev/p?a=1&b=2' },
    { key: 'TOKEN', value: 'abc=def' },
    { key: 'SPACED', value: 'spaced value' },
    { key: 'EMPTY', value: '' },
  ],
  ignored: 3,
});

// Quotes only strip when the whole value is quoted.
assert.deepEqual(parseDotEnv('K="a').entries, [{ key: 'K', value: '"a' }]);
assert.deepEqual(parseDotEnv('K=a"').entries, [{ key: 'K', value: 'a"' }]);
assert.deepEqual(parseDotEnv(''), { entries: [], ignored: 0 });
assert.deepEqual(parseDotEnv('# only comments\n\n'), { entries: [], ignored: 1 });

console.log('dotenv ok');