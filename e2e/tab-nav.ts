import assert from 'node:assert/strict';
import { nextTabIndex, rememberClosedTab, takeReopenableTab } from '../src/lib/tabNav';

assert.equal(nextTabIndex(0, 3, 1), 1, 'next');
assert.equal(nextTabIndex(2, 3, 1), 0, 'next wraps');
assert.equal(nextTabIndex(0, 3, -1), 2, 'previous wraps');
assert.equal(nextTabIndex(-1, 3, 1), 0, 'no active enters at the start');
assert.equal(nextTabIndex(-1, 3, -1), 2, 'no active enters at the end');
assert.equal(nextTabIndex(0, 0, 1), -1, 'no tabs');

const stack = rememberClosedTab([], { id: 'a', index: 0 });
assert.deepEqual(rememberClosedTab(stack, { id: 'b', index: 1 }), [
  { id: 'a', index: 0 },
  { id: 'b', index: 1 },
]);
assert.deepEqual(
  rememberClosedTab(stack, { id: 'a', index: 4 }),
  [{ id: 'a', index: 4 }],
  'a second close replaces the older entry',
);
let capped: { id: string; index: number }[] = [];
for (let i = 0; i < 25; i += 1) capped = rememberClosedTab(capped, { id: `t${i}`, index: 0 });
assert.equal(capped.length, 20, 'stack is capped');
assert.equal(capped.at(-1)?.id, 't24', 'newest last');

const open = new Set(['a', 'c']);
const taken = takeReopenableTab(
  [
    { id: 'a', index: 0 },
    { id: 'gone', index: 1 },
    { id: 'c', index: 2 },
  ],
  (id) => open.has(id),
);
assert.deepEqual(taken.entry, { id: 'c', index: 2 }, 'newest still-existing close wins');
assert.deepEqual(
  taken.stack,
  [
    { id: 'a', index: 0 },
    { id: 'gone', index: 1 },
  ],
  'only the popped entry leaves the stack',
);
assert.deepEqual(
  takeReopenableTab(
    [
      { id: 'a', index: 0 },
      { id: 'gone', index: 1 },
    ],
    (id) => id === 'a',
  ),
  { stack: [], entry: { id: 'a', index: 0 } },
  'unopenable entries above the target are dropped',
);
assert.deepEqual(takeReopenableTab([{ id: 'gone', index: 0 }], () => false), {
  stack: [],
  entry: null,
});

console.log('tab nav: all assertions passed');