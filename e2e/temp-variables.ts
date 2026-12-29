import assert from 'node:assert/strict';
import {
  enabledSecretKeys,
  enabledVariables,
  missingVariables,
  withTempVariables,
} from '../src/lib/wire';
import type { Environment, TempVariable } from '../src/types';

const env: Environment = {
  id: 'env_1',
  name: 'Test',
  order: 1,
  relPath: '',
  variables: [
    { key: 'baseUrl', value: 'https://a', enabled: true, secret: false },
    { key: 'token', value: 'env-token', enabled: true, secret: true },
    { key: 'disabled', value: 'x', enabled: false, secret: false },
    { key: 'stale', value: 'old', enabled: true, secret: false },
  ],
};

const temp: TempVariable[] = [
  { key: 'baseUrl', value: 'https://b', secret: false, saved: false },
  { key: 'stale', value: 'new', secret: false, saved: false },
  { key: 'orderId', value: 'ord-1', secret: false, saved: false },
  { key: 'token', value: 'temp-token', secret: false, saved: false },
];

const merged = withTempVariables(env, temp);
assert.ok(merged);
const vars = enabledVariables(merged);
assert.equal(vars.get('baseUrl'), 'https://b');
assert.equal(vars.get('orderId'), 'ord-1');
assert.equal(vars.get('token'), 'temp-token');
assert.equal(vars.get('stale'), 'new');
assert.equal(vars.has('disabled'), false);
assert.equal(vars.size, 4);

// A temp row overrides the environment's secret flag in both directions.
assert.equal(enabledSecretKeys(merged).has('token'), false);
const secretTemp: TempVariable[] = [
  { key: 'orderId', value: 'x', secret: true, saved: true },
];
assert.equal(enabledSecretKeys(withTempVariables(env, secretTemp)).has('orderId'), true);

// A temp row makes a disabled environment key usable again.
const disabledTemp: TempVariable[] = [
  { key: 'disabled', value: 'on', secret: false, saved: false },
];
assert.equal(enabledVariables(withTempVariables(env, disabledTemp)).get('disabled'), 'on');

// Untouched without temp rows; works with no active environment.
assert.equal(withTempVariables(env, []), env);
assert.equal(withTempVariables(null, []), null);
assert.equal(enabledVariables(withTempVariables(null, temp)).get('orderId'), 'ord-1');

// Missing-variable checks see temp variables too.
assert.deepEqual(missingVariables('{{orderId}}/{{nope}}', merged), ['nope']);

console.log('temp variables ok');
