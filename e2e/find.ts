import assert from 'node:assert/strict';
import { findMatches, MAX_FIND_MATCHES, stepFindIndex } from '../src/lib/find';

assert.deepEqual(findMatches('anything', ''), { matches: [], capped: false }, 'empty query');

assert.deepEqual(
  findMatches('{"Email":"A@B.C","email":"EMAIL"}', 'EMAIL').matches,
  [
    [2, 7],
    [18, 23],
    [26, 31],
  ],
  'case-insensitive substring, non-overlapping, offsets in original text',
);

assert.deepEqual(findMatches('aaaa', 'aa').matches, [
  [0, 2],
  [2, 4],
], 'matches do not overlap');

const many = 'x'.repeat(MAX_FIND_MATCHES + 1);
const capped = findMatches(many, 'x');
assert.equal(capped.matches.length, MAX_FIND_MATCHES, 'stops collecting at the cap');
assert.equal(capped.capped, true, 'reports the cap');
assert.equal(findMatches('x'.repeat(MAX_FIND_MATCHES), 'x').capped, false, 'exact cap is not capped');

assert.equal(stepFindIndex(0, 3, 1), 1, 'next');
assert.equal(stepFindIndex(2, 3, 1), 0, 'next wraps');
assert.equal(stepFindIndex(0, 3, -1), 2, 'previous wraps');
assert.equal(stepFindIndex(4, 0, 1), 0, 'no matches stays at 0');

console.log('find matches: ok');