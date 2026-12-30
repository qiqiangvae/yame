import assert from 'node:assert/strict';
import { pasteKvRows } from '../src/lib/kvPaste';
import type { KeyValue } from '../src/types';

const makeRow = (): KeyValue => ({ key: '', value: '', enabled: true });
const row = (key: string, value: string): KeyValue => ({ key, value, enabled: true });

function appended(rows: KeyValue[], text: string) {
  const outcome = pasteKvRows(rows, text, makeRow);
  assert.equal(outcome.status, 'appended', `expected appended for ${JSON.stringify(text)}`);
  if (outcome.status !== 'appended') throw new Error('unreachable');
  return outcome;
}

// 1. Multi-line paste appends after existing rows without overwriting them.
{
  const existing = row('X-Existing', '1');
  const outcome = appended([existing], 'A: 1\nB: 2');
  assert.equal(outcome.count, 2);
  assert.deepEqual(outcome.rows, [existing, row('A', '1'), row('B', '2')]);
  assert.deepEqual(outcome.before, [existing]);
}

// 2. Splits at the earliest separator; colons/equals inside values stay intact.
{
  const outcome = appended(
    [],
    [
      'Host: localhost:3000',
      'Authorization: Bearer a:b',
      'a=b=c',
      'TabKey\tTabValue',
      'Mixed\twith=equals:colon',
      '  Padded  :  value  ',
    ].join('\n'),
  );
  assert.deepEqual(
    outcome.rows.map(({ key, value }) => [key, value]),
    [
      ['Host', 'localhost:3000'],
      ['Authorization', 'Bearer a:b'],
      ['a', 'b=c'],
      ['TabKey', 'TabValue'],
      ['Mixed', 'with=equals:colon'],
      ['Padded', 'value'],
    ],
  );
}

// 2b. Blank lines, `#` comments and CRLF endings are handled.
{
  const outcome = appended([], '# comment\r\n\r\nA: 1\r\n  # indented comment\r\nB=2\r\n');
  assert.deepEqual(
    outcome.rows.map(({ key, value }) => [key, value]),
    [
      ['A', '1'],
      ['B', '2'],
    ],
  );
}

// 3. All-or-nothing: one unreadable line rejects the entire paste (no silent drops).
{
  const existing = [row('X-Existing', '1')];
  const outcome = pasteKvRows(existing, 'A: 1\n# note\n\nC\nB: 2', makeRow);
  assert.deepEqual(outcome, { status: 'invalid', line: 4 });

  assert.deepEqual(pasteKvRows([], 'A: 1\nC', makeRow), { status: 'invalid', line: 2 });
  assert.deepEqual(pasteKvRows([], 'A: 1\n: missing key', makeRow), {
    status: 'invalid',
    line: 2,
  });
}

// 4. Undo snapshot restores the whole pre-paste rows array in one step.
{
  const existing = [row('X-Existing', '1')];
  const original = [...existing];
  const outcome = appended(existing, 'A: 1\nB: 2');
  assert.equal(outcome.rows.length, 3);
  assert.deepEqual(outcome.before, original);
  const restored = outcome.before;
  assert.deepEqual(restored, [row('X-Existing', '1')]);
}

// 5. Single-line and comment-only pastes stay on the native path.
{
  assert.deepEqual(pasteKvRows([], 'A: 1', makeRow), { status: 'ignored' });
  assert.deepEqual(pasteKvRows([], '# only\n\n', makeRow), { status: 'ignored' });
}

console.log('kv-paste ok');
