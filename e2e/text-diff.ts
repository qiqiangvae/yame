import assert from 'node:assert/strict';
import { diffText, DIFF_RAW_LIMIT } from '../src/lib/textDiff';

// Identical text is all equal.
const same = diffText('a\nb\nc', 'a\nb\nc');
assert.equal(same.added, 0);
assert.equal(same.removed, 0);
assert.equal(same.equal, 3);
assert.equal(same.rows.length, 3);
assert.ok(same.rows.every((row) => row.kind === 'equal'));

// Changed / added / removed lines and their counts.
const text = diffText('{\n  "a": 1,\n  "b": 2\n}', '{\n  "a": 1,\n  "b": 3,\n  "c": 4\n}');
assert.equal(text.removed, 1, 'one deleted line');
assert.equal(text.added, 2, 'one changed value + one added line');
const change = text.rows.find((row) => row.kind === 'change');
assert.ok(change, 'replacement is paired into a change row');
assert.equal(change.left?.text, '  "b": 2');
assert.equal(change.right?.text, '  "b": 3,');
const added = text.rows.find((row) => row.kind === 'add');
assert.equal(added?.right?.text, '  "c": 4');
assert.equal(added?.left, null);
assert.equal(added?.right?.no, 4, 'line numbers point at the source text');

// JSON: re-indentation and key order are not changes.
const leftJson = '{ "b": 2, "a": [1, 2], "nested": { "z": true, "y": null } }';
const rightJson = `{
  "nested": { "y": null, "z": true },
  "a": [1, 2],
  "b": 2
}`;
const canonical = diffText(leftJson, rightJson);
assert.equal(canonical.canonical, true);
assert.equal(canonical.added, 0);
assert.equal(canonical.removed, 0);
assert.ok(canonical.rows.every((row) => row.kind === 'equal'));
assert.ok(canonical.rows.length > 1, 'canonical form is pretty-printed, not one line');

// A real JSON value change still shows up after canonicalisation.
const changedJson = diffText(leftJson, '{ "a": [1, 2], "b": 3, "nested": { "z": true, "y": null } }');
assert.equal(changedJson.canonical, true);
assert.equal(changedJson.added, 1);
assert.equal(changedJson.removed, 1);

// Non-JSON (or JSON on only one side) stays literal.
const mixed = diffText(leftJson, 'not json');
assert.equal(mixed.canonical, false);
assert.equal(mixed.added, 1);
assert.equal(mixed.removed, 1, 'the raw single-line JSON is replaced, not reformatted');

// Ignoring whitespace collapses runs and line edges.
const spaced = diffText('x  =  1\ny = 2', 'x = 1\ny=2', { ignoreWhitespace: true });
assert.equal(spaced.added, 0);
assert.equal(spaced.removed, 0);
assert.equal(spaced.equal, 2);
const exact = diffText('x  =  1', 'x = 1');
assert.equal(exact.added, 1);
assert.equal(exact.removed, 1);

// Over the limit: raw path, no canonicalisation even for JSON.
const bigJson = JSON.stringify({ value: 'x'.repeat(DIFF_RAW_LIMIT + 1) });
const big = diffText(bigJson, bigJson);
assert.equal(big.raw, true);
assert.equal(big.canonical, false);
assert.equal(big.added + big.removed, 0);

// A huge fully-different block has no anchors and exceeds the LCS budget.
const leftBlock = Array.from({ length: 600 }, (_, i) => `left-${i}`).join('\n');
const rightBlock = Array.from({ length: 600 }, (_, i) => `right-${i}`).join('\n');
const coarse = diffText(leftBlock, rightBlock);
assert.equal(coarse.coarse, true, 'falls back to a block replace');
assert.equal(coarse.removed, 600);
assert.equal(coarse.added, 600);

// Large but anchorable input stays exact and fast.
const manyLeft = Array.from({ length: 4000 }, (_, i) => `line ${i}`);
const manyRight = manyLeft.filter((line) => line !== 'line 2000');
manyRight.splice(2100, 0, 'line inserted');
const anchored = diffText(manyLeft.join('\n'), manyRight.join('\n'));
assert.equal(anchored.coarse, false);
assert.equal(anchored.added, 1);
assert.equal(anchored.removed, 1);
assert.ok(anchored.equal > 3900);

// Empty sides.
const onlyAdded = diffText('', 'a\nb');
assert.equal(onlyAdded.added, 2);
assert.equal(onlyAdded.removed, 0);
const empty = diffText('', '');
assert.equal(empty.rows.length, 0, 'empty text has no lines');

console.log('text diff: ok');