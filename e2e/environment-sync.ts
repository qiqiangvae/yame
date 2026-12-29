import assert from 'node:assert/strict';
import {
  environmentSyncEffect,
  environmentSyncTargets,
  mergeSyncedVariables,
} from '../src/lib/environmentSync';
import type { Environment, EnvironmentVariable } from '../src/types';

function variable(
  key: string,
  value: string,
  extra: Partial<EnvironmentVariable> = {},
): EnvironmentVariable {
  return { key, value, enabled: true, secret: false, ...extra };
}

function env(id: string, name: string, variables: EnvironmentVariable[]): Environment {
  return { id, name, order: 0, relPath: `environments/${id}.yaml`, variables };
}

const source = env('dev-cn', 'DEV-CN', [
  variable('baseUrl', 'https://dev-cn.example.com'),
  variable('apiKey', 'secret-cn', { secret: true }),
  variable('timeout', '15000'),
]);

const devUs = env('dev-us', 'DEV-US', [
  variable('baseUrl', 'https://dev-us.example.com'),
  variable('apiKey', 'secret-us', { secret: true }),
  variable('region', 'us-east'),
]);
const devHk = env('dev-hk', 'DEV-HK', [variable('baseUrl', 'https://dev-hk.example.com')]);
const proCn = env('pro-cn', 'PRO-CN', [variable('baseUrl', 'https://api.example.com')]);
const staging = env('staging', 'Staging', [variable('baseUrl', 'https://staging.example.com')]);

const environments = [source, devUs, devHk, proCn, staging];

// targets: never include the source itself
assert.deepEqual(
  environmentSyncTargets(environments, source, 'group', new Set()).map((item) => item.id),
  ['dev-us', 'dev-hk'],
  'group matches the shared prefix and excludes the source',
);
assert.deepEqual(
  environmentSyncTargets(environments, source, 'all', new Set()).map((item) => item.id),
  ['dev-us', 'dev-hk', 'pro-cn', 'staging'],
  'all returns every other environment in workspace order',
);
assert.deepEqual(
  environmentSyncTargets(environments, source, 'custom', new Set(['dev-hk', 'staging'])).map(
    (item) => item.id,
  ),
  ['dev-hk', 'staging'],
  'custom keeps only the picked environment ids',
);
assert.deepEqual(
  environmentSyncTargets(environments, staging, 'group', new Set()).map((item) => item.id),
  [],
  'environments without a dash prefix share the catch-all group',
);
assert.deepEqual(
  environmentSyncTargets(
    [...environments, env('sandbox', 'Sandbox', [])],
    staging,
    'group',
    new Set(),
  ).map((item) => item.id),
  ['sandbox'],
  'catch-all group targets other no-prefix environments',
);

// effect counts per target and key
const groupTargets = environmentSyncTargets(environments, source, 'group', new Set());
assert.deepEqual(
  environmentSyncEffect(source.variables, groupTargets, ['baseUrl', 'apiKey', 'timeout']),
  { added: 3, overwritten: 3 },
  'DEV-US overwrites baseUrl/apiKey and adds timeout; DEV-HK overwrites baseUrl and adds apiKey/timeout',
);
assert.deepEqual(
  environmentSyncEffect(source.variables, groupTargets, ['apiKey']),
  { added: 1, overwritten: 1 },
  'apiKey exists in DEV-US only, so DEV-HK gets it added',
);
assert.deepEqual(
  environmentSyncEffect(source.variables, groupTargets, ['missing']),
  { added: 0, overwritten: 0 },
  'keys that do not exist in the source are ignored',
);
assert.deepEqual(
  environmentSyncEffect(source.variables, [], ['apiKey']),
  { added: 0, overwritten: 0 },
);

// merge: overwrite in place, append missing in source order, keep target-only variables
const merged = mergeSyncedVariables(
  devUs.variables,
  source.variables,
  ['baseUrl', 'apiKey', 'timeout'],
);
assert.deepEqual(
  merged,
  [
    variable('baseUrl', 'https://dev-cn.example.com'),
    variable('apiKey', 'secret-cn', { secret: true }),
    variable('region', 'us-east'),
    variable('timeout', '15000'),
  ],
  'existing keys keep their position and target-only variables survive; missing key appends',
);
assert.equal(merged !== devUs.variables, true, 'returns a new array');
assert.deepEqual(devUs.variables.map((item) => item.value), [
  'https://dev-us.example.com',
  'secret-us',
  'us-east',
]);

// enabled and secret flags travel with the value
const disabled = mergeSyncedVariables(
  [variable('debug', 'false', { enabled: true })],
  [variable('debug', 'true', { enabled: false, secret: true })],
  ['debug'],
);
assert.deepEqual(disabled, [variable('debug', 'true', { enabled: false, secret: true })]);

// repeated sync is a no-op for the effect
const afterFirst = mergeSyncedVariables(devHk.variables, source.variables, [
  'baseUrl',
  'apiKey',
  'timeout',
]);
const afterTarget: Environment = { ...devHk, variables: afterFirst };
assert.deepEqual(
  environmentSyncEffect(source.variables, [afterTarget], ['baseUrl', 'apiKey', 'timeout']),
  { added: 0, overwritten: 3 },
  'a second sync only overwrites',
);

// variables the target does not have are added in the order they were requested
const ordered = mergeSyncedVariables(
  [],
  [variable('a', '1'), variable('b', '2'), variable('c', '3')],
  ['c', 'a'],
);
assert.deepEqual(ordered.map((item) => item.key), ['c', 'a']);

// missing source keys are ignored and the target array stays untouched
const untouched = [variable('keep', '1')];
assert.equal(mergeSyncedVariables(untouched, source.variables, ['nope']), untouched);
assert.equal(mergeSyncedVariables([], source.variables, []).length, 0);

console.log('environment sync tests passed');
