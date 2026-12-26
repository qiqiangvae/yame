import assert from 'node:assert/strict';
import {
  ENV_GROUP_ALL,
  ENV_GROUP_OTHER,
  environmentGroupKey,
  groupEnvironments,
  matchEnvironment,
} from '../src/lib/environmentGroups';
import type { Environment, EnvironmentVariable } from '../src/types';

function env(name: string, keys: string[]): Environment {
  return {
    id: name,
    name,
    order: 0,
    relPath: `.yame/environments/${name}.yaml`,
    variables: keys.map<EnvironmentVariable>((key) => ({
      key,
      value: 'x',
      enabled: true,
      secret: false,
    })),
  };
}

const environments = [
  env('TEST-CN', ['baseUrl', 'accessToken', 'smtpHost']),
  env('TEST-CN-LOCAL', ['baseUrl']),
  env('DEV-CN', ['baseUrl']),
  env('DEV-US', ['baseUrl']),
  env('PRO-CN', ['baseUrl', 'smtpHost']),
  env('Sandbox', ['baseUrl']),
  env('LOCAL-DEV-CN', ['baseUrl']),
];

// group name is the raw prefix, no renaming
assert.equal(environmentGroupKey('TEST-CN'), 'TEST');
assert.equal(environmentGroupKey('LOCAL-DEV-CN'), 'LOCAL');
assert.equal(environmentGroupKey('Sandbox'), ENV_GROUP_OTHER);
assert.equal(environmentGroupKey('-leading-dash'), ENV_GROUP_OTHER);
assert.equal(environmentGroupKey('dev-hk'), 'dev');

const groups = groupEnvironments(environments, { all: 'All', other: 'Other' });
assert.deepEqual(
  groups.map((group) => group.label),
  ['DEV', 'TEST', 'LOCAL', 'PRO', 'Other', 'All'],
  'biggest group first (alphabetical on ties), catch-all and all pinned last',
);
assert.deepEqual(
  groups.map((group) => group.items.length),
  [2, 2, 1, 1, 1, 7],
  'counts per group',
);
assert.equal(groups[groups.length - 1].key, ENV_GROUP_ALL);
assert.equal(groups[groups.length - 1].items.length, environments.length, 'all holds every env');

// group labels never get translated — only the catch-all and the pinned tab do
const zh = groupEnvironments(environments, { all: '全部', other: '其他' });
assert.deepEqual(
  zh.map((group) => group.label),
  ['DEV', 'TEST', 'LOCAL', 'PRO', '其他', '全部'],
);

// tie on size falls back to alphabetical
assert.deepEqual(
  groupEnvironments([env('B-1', []), env('A-1', [])], { all: 'All', other: 'Other' }).map(
    (group) => group.label,
  ),
  ['A', 'B', 'All'],
  'tie on size sorts alphabetically',
);

// no environments at all: just the pinned group
assert.deepEqual(
  groupEnvironments([], { all: 'All', other: 'Other' }).map((group) => group.key),
  [ENV_GROUP_ALL],
  'empty workspace keeps only the pinned group',
);

// matching: name first, then variable name
assert.deepEqual(matchEnvironment(environments[0], ''), { hit: true, variable: null });
assert.deepEqual(matchEnvironment(environments[0], 'test'), { hit: true, variable: null });
assert.deepEqual(matchEnvironment(environments[0], 'smtp'), { hit: true, variable: 'smtpHost' });
assert.deepEqual(matchEnvironment(environments[0], 'zzz'), { hit: false, variable: null });
assert.deepEqual(matchEnvironment(env('X', []), 'x'), { hit: true, variable: null });

// search hits are counted per group
const query = 'smtp';
const hits = groups.map((group) => group.items.filter((item) => matchEnvironment(item, query).hit).length);
assert.deepEqual(hits, [0, 1, 0, 1, 0, 2], 'smtp hits TEST-CN and PRO-CN');

console.log('environment groups ok');