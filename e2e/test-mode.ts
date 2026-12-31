import assert from 'node:assert/strict';
import {
  STABILITY_LIMIT,
  TEST_RUN_MESSAGE_LIMIT,
  TEST_RUN_VALUE_LIMIT,
  TEST_RUN_VERSION,
  buildTriage,
  caseIdsUnder,
  caseSignature,
  casesOfFlowRun,
  countFlowsByFolder,
  defectReportMarkdown,
  diffAgainstBaseline,
  findKnownIssue,
  firstCaseFolder,
  flowStability,
  isFlaky,
  latestRunForScope,
  modeFromConfig,
  newestRuns,
  pruneToCases,
  requestErrorKind,
  rootCauseOf,
  runsForScope,
  summarizeBatchRun,
  toFlowRunRecord,
  toTestRunRecord,
  truncateFailure,
  truncateValue,
  valueShape,
} from '../src/lib/testMode';
import type {
  BatchRunItem,
  BatchRunState,
  KnownIssue,
  TestRunCase,
  TestRunRecord,
  TreeNode,
} from '../src/types';

const request = (id: string, name = id): TreeNode => ({
  type: 'request',
  id,
  name,
  method: 'GET',
  url: `https://api.test/${id}`,
  params: [],
  headers: [],
  body: { kind: 'none' },
  auth: { kind: 'inherit' },
  assertions: [],
  hooks: [],
  order: 0,
  createdAt: '2026-01-01T00:00:00.000Z',
  relPath: `requests/${id}.json`,
});

const flow = (id: string, name = id): TreeNode => ({
  type: 'flow',
  id,
  name,
  steps: [],
  order: 0,
  createdAt: '2026-01-01T00:00:00.000Z',
  relPath: `flows/${id}.json`,
});

const folder = (id: string, children: TreeNode[]): TreeNode => ({
  type: 'folder',
  id,
  name: id,
  description: '',
  children,
  order: 0,
  relPath: `folders/${id}`,
});

/* tree
   root
     account
       login (flow)
       profile (request)
     trade
       order (flow)
       nested
         refund (flow)
         pay (request)
     empty            <- no flow at any depth
       probe (request)
   drafts
     scratch (request)
*/
const tree: TreeNode[] = [
  folder('root', [
    folder('account', [flow('login'), request('profile')]),
    folder('trade', [
      flow('order'),
      folder('nested', [flow('refund'), request('pay')]),
    ]),
    folder('empty', [request('probe')]),
  ]),
  folder('drafts', [request('scratch')]),
];

// --- pruning: requests go, folders without flows go, order is kept
const pruned = pruneToCases(tree);
assert.equal(pruned.length, 1, 'drafts is dropped: it holds no flow');
assert.equal(pruned[0]!.id, 'root');
const rootChildren = (pruned[0] as { children: TreeNode[] }).children;
assert.deepEqual(
  rootChildren.map((node) => node.id),
  ['account', 'trade'],
  'original folder order survives and the empty folder is gone',
);
const account = rootChildren[0] as { children: TreeNode[] };
assert.deepEqual(
  account.children.map((node) => node.id),
  ['login'],
  'requests are pruned inside a folder',
);
for (const node of account.children) {
  assert.equal(node.type, 'flow', 'only flows remain as leaves');
}
const nested = (rootChildren[1] as { children: TreeNode[] }).children[1] as {
  children: TreeNode[];
};
assert.deepEqual(
  nested.children.map((node) => node.id),
  ['refund'],
  'nested folders keep their flows and lose their requests',
);

// A tree with no flow at all prunes to nothing.
assert.deepEqual(pruneToCases([folder('only', [request('a')])]), []);

// --- counts: total flows in the subtree, at every depth
const counts = countFlowsByFolder(tree);
assert.equal(counts.get('account'), 1, 'direct flow');
assert.equal(counts.get('nested'), 1, 'flow inside a nested folder');
assert.equal(counts.get('trade'), 2, 'nested count rolls up');
assert.equal(counts.get('root'), 3, 'the whole subtree counts');
assert.equal(counts.get('empty'), 0, 'a folder with no flow counts zero');
assert.equal(counts.get('drafts'), 0);

// Counts on the pruned tree agree with the ones on the source tree.
const prunedCounts = countFlowsByFolder(pruned);
assert.equal(prunedCounts.get('root'), 3);
assert.equal(prunedCounts.get('trade'), 2);
assert.equal(prunedCounts.has('empty'), false, 'a pruned folder has no row to count');

// --- scope helpers
assert.equal(firstCaseFolder(tree), 'root', 'the first folder with flows wins');
assert.deepEqual(caseIdsUnder(tree), ['login', 'order', 'refund']);
assert.deepEqual(caseIdsUnder([]), []);

// --- batch summary
assert.deepEqual(
  summarizeBatchRun(null),
  {
    total: 0,
    pending: 0,
    running: 0,
    passed: 0,
    failed: 0,
    skipped: 0,
    settled: 0,
    elapsedMs: 0,
    live: false,
  },
  'an absent run summarises to zeros',
);

const item = (flowId: string, status: BatchRunItem['status']): BatchRunItem => ({
  flowId,
  name: flowId,
  path: `root / ${flowId}`,
  status,
});

const run = (partial: Partial<BatchRunState> & Pick<BatchRunState, 'items'>): BatchRunState => ({
  id: 'run-1',
  containerId: 'root',
  containerName: 'root',
  mode: 'stop',
  status: 'done',
  startedAt: 1000,
  ...partial,
});

const done = summarizeBatchRun(
  run({
    items: [
      item('login', 'ok'),
      item('order', 'failed'),
      item('refund', 'skipped'),
      item('coupon', 'ok'),
    ],
    finishedAt: 3500,
  }),
);
assert.equal(done.total, 4);
assert.equal(done.passed, 2);
assert.equal(done.failed, 1);
assert.equal(done.skipped, 1);
assert.equal(done.pending, 0);
assert.equal(done.running, 0);
assert.equal(done.settled, 4, 'settled counts every item once the run is done');
assert.equal(done.elapsedMs, 2500, 'finishedAt - startedAt');
assert.equal(done.live, false);

const live = summarizeBatchRun(
  run({
    status: 'running',
    items: [item('login', 'ok'), item('order', 'running'), item('refund', 'pending')],
  }),
  1500,
);
assert.equal(live.running, 1);
assert.equal(live.pending, 1);
assert.equal(live.settled, 1, 'pending and running rows are not settled');
assert.equal(live.elapsedMs, 500, 'a live run counts to now');
assert.equal(live.live, true);

/* ------------------------------------------------------------------ */
/* run records                                                         */
/* ------------------------------------------------------------------ */

const record = (
  partial: Partial<TestRunRecord> & Pick<TestRunRecord, 'id' | 'startedAt'>,
): TestRunRecord => ({
  version: TEST_RUN_VERSION,
  scopeKind: 'folder',
  scopeId: 'root',
  scopeName: 'root',
  scopePath: 'root',
  envId: 'env_default',
  envName: 'Default',
  mode: 'stop',
  finishedAt: partial.startedAt + 2000,
  items: [],
  summary: { total: 0, passed: 0, failed: 0, skipped: 0 },
  ...partial,
});

const itemOf = (
  flowId: string,
  status: TestRunRecord['items'][number]['status'],
  extra: Partial<TestRunRecord['items'][number]> = {},
): TestRunRecord['items'][number] => ({
  flowId,
  name: flowId,
  path: `root / ${flowId}`,
  status,
  durationMs: 100,
  cases: [],
  ...extra,
});

// --- building a record from a finished batch
const finishedBatch = run({
  id: 'run-done',
  items: [
    item('login', 'ok'),
    { ...item('order', 'failed'), error: 'expected 200, got 500' },
    item('refund', 'skipped'),
    item('coupon', 'ok'),
  ],
  finishedAt: 5000,
});
const saved = toTestRunRecord(finishedBatch, {
  scopeId: 'trade',
  scopeName: 'trade',
  scopePath: 'root / trade',
  envId: 'env_staging',
  envName: 'Staging',
});
assert.equal(saved.version, TEST_RUN_VERSION);
assert.equal(saved.id, 'run-done');
assert.equal(saved.scopeId, 'trade');
assert.equal(saved.scopePath, 'root / trade');
assert.equal(saved.envName, 'Staging');
assert.equal(saved.mode, 'stop');
assert.deepEqual(saved.summary, { total: 4, passed: 2, failed: 1, skipped: 1 });
assert.equal(saved.items.length, 4);
assert.equal(saved.items[1]!.status, 'failed');
assert.equal(saved.items[1]!.failure?.message, 'expected 200, got 500');
assert.equal(saved.items[1]!.failure?.kind, 'transport', 'no step: defaults to transport');
assert.equal(
  saved.items[0]!.failure,
  undefined,
  'a passing case records no failure at all',
);

// The record carries no request/response payload, only the summary fields.
const savedKeys = Object.keys(saved).sort();
assert.deepEqual(savedKeys, [
  'envId',
  'envName',
  'finishedAt',
  'id',
  'items',
  'mode',
  'scopeId',
  'scopeKind',
  'scopeName',
  'scopePath',
  'startedAt',
  'summary',
  'version',
]);
for (const forbidden of ['headers', 'body', 'request', 'response', 'variables', 'cookies', 'url']) {
  assert.equal(
    savedKeys.includes(forbidden),
    false,
    `the record must not carry ${forbidden}`,
  );
}
// `durationMs` is omitted when the batch never measured the row.
assert.deepEqual(
  Object.keys(saved.items[1]!).sort(),
  ['cases', 'failure', 'flowId', 'name', 'path', 'status'],
  'an item carries its flow-level fields plus its case rows',
);
assert.deepEqual(
  Object.keys(
    toTestRunRecord(run({ items: [{ ...item('order', 'ok'), durationMs: 42 }] }), {
      scopeId: 'root',
      scopeName: 'root',
      scopePath: 'root',
      envId: null,
      envName: null,
    }).items[0]!,
  ).sort(),
  ['cases', 'durationMs', 'flowId', 'name', 'path', 'status'],
  'a measured row keeps its duration',
);
assert.deepEqual(
  Object.keys(saved.items[1]!.failure!).sort(),
  ['kind', 'message'],
  'a failure keeps only its kind and its summary message',
);
// The record is written to disk as JSON, so the same whitelist has to hold on
// the serialized form: nothing may appear only after `JSON.stringify`.
const serialized = JSON.stringify(saved);
const roundTripped = JSON.parse(serialized) as TestRunRecord;
assert.deepEqual(roundTripped, saved, 'a record survives the trip through a file');
// The same whitelist on the serialized form, checked on keys: a failure kind is
// legitimately the *value* `request`, so a substring test would lie.
const keysOfJson = (value: unknown, out: string[] = []): string[] => {
  if (Array.isArray(value)) {
    for (const entry of value) keysOfJson(entry, out);
  } else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      out.push(key);
      keysOfJson(child, out);
    }
  }
  return out;
};
const serializedKeys = keysOfJson(roundTripped);
for (const forbidden of ['headers', 'body', 'request', 'response', 'variables', 'cookies', 'url']) {
  assert.equal(
    serializedKeys.includes(forbidden),
    false,
    `the saved JSON must not carry a ${forbidden} key`,
  );
}
assert.deepEqual(
  Object.keys(roundTripped).sort(),
  savedKeys,
  'the file has exactly the schema keys',
);

// --- failure classification from the flow run
const stepFailure = (patch: {
  assertions?: unknown[];
  hooks?: unknown[];
  response?: unknown;
}) =>
  ({
    steps: [
      {
        requestId: 'req_1',
        requestName: 'step',
        status: 'failed',
        assertions: [],
        hooks: [],
        response: { status: 500, error: null },
        durationMs: 10,
        ...patch,
      },
    ],
    status: 'failed',
  }) as never;

const failedItem: BatchRunItem = {
  ...item('order', 'failed'),
  error: 'something went wrong',
};
const assertionRecord = toTestRunRecord(
  run({ items: [failedItem], finishedAt: 10 }),
  {
    scopeId: 'root',
    scopeName: 'root',
    scopePath: 'root',
    envId: null,
    envName: null,
    flowRun: () =>
      stepFailure({ assertions: [{ assertionId: 'a', name: 'code', expression: 'x', status: 'failed' }] }),
  },
);
assert.equal(assertionRecord.items[0]!.failure?.kind, 'assertion');

const hookRecord = toTestRunRecord(run({ items: [failedItem], finishedAt: 10 }), {
  scopeId: 'root',
  scopeName: 'root',
  scopePath: 'root',
  envId: null,
  envName: null,
  flowRun: () =>
    stepFailure({
      hooks: [{ key: 'h', hookId: 'x', name: 'save', timing: 'post', type: 'set', global: false, status: 'error' }],
    }),
});
assert.equal(hookRecord.items[0]!.failure?.kind, 'hook');

const missingRecord = toTestRunRecord(run({ items: [failedItem], finishedAt: 10 }), {
  scopeId: 'root',
  scopeName: 'root',
  scopePath: 'root',
  envId: null,
  envName: null,
  flowRun: () => stepFailure({ response: null }),
});
assert.equal(missingRecord.items[0]!.failure?.kind, 'missing');

// A batch stop names the row it interrupted; that row is a cancellation.
const cancelledRecord = toTestRunRecord(
  run({
    items: [{ ...item('order', 'failed'), error: 'Stopped by you' }],
    finishedAt: 10,
  }),
  {
    scopeId: 'root',
    scopeName: 'root',
    scopePath: 'root',
    envId: null,
    envName: null,
    hint: () => 'cancelled',
  },
);
assert.equal(cancelledRecord.items[0]!.failure?.kind, 'cancelled');
assert.equal(cancelledRecord.items[0]!.failure?.message, 'Stopped by you');

// A stopped run records its pending rows as skipped, like the dock shows them.
const stoppedBatch = toTestRunRecord(
  run({
    status: 'stopped',
    items: [item('login', 'ok'), item('order', 'running'), item('refund', 'pending')],
    finishedAt: 900,
  }),
  {
    scopeId: 'root',
    scopeName: 'root',
    scopePath: 'root',
    envId: null,
    envName: null,
  },
);
assert.deepEqual(
  stoppedBatch.items.map((entry) => entry.status),
  ['ok', 'skipped', 'skipped'],
);
assert.deepEqual(stoppedBatch.summary, { total: 3, passed: 1, failed: 0, skipped: 2 });

// --- message truncation
assert.equal(truncateFailure('  short  '), 'short', 'trimmed');
const longMessage = 'x'.repeat(TEST_RUN_MESSAGE_LIMIT + 50);
const truncated = truncateFailure(longMessage);
assert.equal(truncated.length, TEST_RUN_MESSAGE_LIMIT, 'cut to the limit');
assert.ok(truncated.endsWith('…'), 'and visibly marked as cut');
const longRecord = toTestRunRecord(
  run({ items: [{ ...item('order', 'failed'), error: longMessage }], finishedAt: 10 }),
  {
    scopeId: 'root',
    scopeName: 'root',
    scopePath: 'root',
    envId: null,
    envName: null,
  },
);
assert.equal(
  longRecord.items[0]!.failure?.message.length,
  TEST_RUN_MESSAGE_LIMIT,
  'the stored summary is truncated too',
);

// --- latestRunForScope
const runs: TestRunRecord[] = [
  record({ id: 'r1', scopeId: 'trade', startedAt: 1000 }),
  record({ id: 'r2', scopeId: 'account', startedAt: 3000 }),
  record({ id: 'r3', scopeId: 'trade', startedAt: 2000 }),
];
assert.equal(latestRunForScope(runs, 'trade')?.id, 'r3', 'the newest of that scope');
assert.equal(latestRunForScope(runs, 'account')?.id, 'r2');
assert.equal(latestRunForScope(runs, 'never'), null, 'a suite that never ran');
assert.equal(latestRunForScope([], 'trade'), null);
assert.deepEqual(
  runsForScope(runs, 'trade').map((entry) => entry.id),
  ['r3', 'r1'],
  'newest first, other suites excluded',
);
assert.deepEqual(runsForScope(runs, 'never'), []);
const unsorted = [
  record({ id: 'a', startedAt: 100 }),
  record({ id: 'b', startedAt: 300 }),
  record({ id: 'c', startedAt: 200 }),
];
assert.deepEqual(
  runsForScope(unsorted, 'root').map((entry) => entry.id),
  ['b', 'c', 'a'],
  'the picker never depends on insertion order',
);

// --- newestRuns: the slice memory keeps of what Rust keeps on disk
// Rust prunes to 20 files; memory carries the newest 10. The slice must be by
// startedAt, so a file that came back out of order can never hide a new run.
const stored: TestRunRecord[] = [
  record({ id: 'old', startedAt: 100 }),
  record({ id: 'newest', startedAt: 900 }),
  record({ id: 'middle', startedAt: 500 }),
];
assert.deepEqual(
  newestRuns(stored, 2).map((entry) => entry.id),
  ['newest', 'middle'],
  'only the newest survive the slice',
);
assert.deepEqual(
  newestRuns(stored, 10).map((entry) => entry.id),
  ['newest', 'middle', 'old'],
  'fewer records than the limit keeps them all, sorted',
);
assert.deepEqual(newestRuns(stored, 0), [], 'a zero limit keeps nothing');
assert.deepEqual(newestRuns([], 10), [], 'a workspace that never ran');
assert.equal(
  newestRuns(stored, 10).length,
  stored.length,
  'the input is not mutated into a shorter list',
);
const twentyStored = Array.from({ length: 20 }, (_, index) =>
  record({ id: `run_${index}`, startedAt: 1_000 + index }),
);
const memory = newestRuns(twentyStored, 10);
assert.equal(memory.length, 10, 'disk keeps 20, memory shows 10');
assert.equal(memory[0]!.id, 'run_19', 'the newest is the one on screen');
assert.equal(memory[9]!.id, 'run_10');

// A record's baseline still has to come from the same suite after a reload:
// disk order (newest first) and `latestRunForScope` must agree.
const reloaded = newestRuns(twentyStored, 10);
assert.equal(latestRunForScope(reloaded, 'root')?.id, 'run_19');

// --- diffAgainstBaseline
const baselineRun = record({
  id: 'base',
  startedAt: 1000,
  items: [
    itemOf('login', 'ok'),
    itemOf('order', 'failed'),
    itemOf('refund', 'failed'),
    itemOf('pay', 'ok'),
  ],
});
const currentRun = record({
  id: 'now',
  startedAt: 5000,
  items: [
    itemOf('login', 'failed'),
    itemOf('order', 'failed'),
    itemOf('refund', 'ok'),
    itemOf('coupon', 'failed'),
    itemOf('pay', 'ok'),
  ],
});
const diff = diffAgainstBaseline(currentRun, baselineRun);
assert.equal(diff.byFlow.get('login'), 'new', 'passing before, failing now');
assert.equal(diff.byFlow.get('order'), 'still', 'failing in both');
assert.equal(diff.byFlow.get('refund'), 'fixed', 'failing before, passing now');
assert.equal(diff.byFlow.get('pay'), 'none', 'passing in both');
assert.equal(diff.byFlow.get('coupon'), 'new', 'not in the baseline at all');
assert.equal(diff.byFlow.has('gone'), false, 'a case only in the baseline has no row now');
assert.deepEqual(diff.counts, { new: 2, fixed: 1, still: 1 });
assert.equal(diff.envChanged, false);

// Identity is flowId: a rename is the same case, not a new one.
const renamed = record({
  id: 'renamed',
  startedAt: 6000,
  items: [
    itemOf('login', 'ok', { name: 'sign in page' }),
    itemOf('order', 'failed', { name: 'checkout order' }),
  ],
});
const renamedDiff = diffAgainstBaseline(renamed, baselineRun);
assert.equal(renamedDiff.byFlow.get('login'), 'none', 'a rename keeps the baseline verdict');
assert.equal(renamedDiff.byFlow.get('order'), 'still');
assert.equal(renamedDiff.counts.new, 0);

// No baseline: everything failing is new, nothing is fixed or still.
const noBaseline = diffAgainstBaseline(currentRun, null);
assert.deepEqual(noBaseline.counts, { new: 3, fixed: 0, still: 0 });
assert.equal(noBaseline.byFlow.get('login'), 'new');
assert.equal(noBaseline.envChanged, true, 'null vs. an env reads as a change');

// A skipped case is not a recovery: the suite did not prove it passes.
const skippedNow = diffAgainstBaseline(
  record({
    id: 'skipped',
    startedAt: 7000,
    items: [itemOf('order', 'failed'), itemOf('refund', 'skipped')],
  }),
  baselineRun,
);
assert.equal(skippedNow.byFlow.get('refund'), 'none', 'skipped does not count as fixed');
assert.deepEqual(skippedNow.counts, { new: 0, fixed: 0, still: 1 });

// A case skipped in the baseline and failing now is new, not "still".
const skippedBefore = diffAgainstBaseline(
  record({ id: 'now2', startedAt: 8000, items: [itemOf('refund', 'failed')] }),
  record({ id: 'base2', startedAt: 100, items: [itemOf('refund', 'skipped')] }),
);
assert.equal(skippedBefore.byFlow.get('refund'), 'new');

// Environment difference is flagged but never blocks the comparison.
const otherEnv = diffAgainstBaseline(
  record({
    id: 'staging',
    startedAt: 9000,
    envId: 'env_staging',
    envName: 'Staging',
    items: [itemOf('order', 'failed')],
  }),
  baselineRun,
);
assert.equal(otherEnv.envChanged, true, 'a different env is flagged');
assert.deepEqual(otherEnv.counts, { new: 0, fixed: 0, still: 1 }, 'and still compares');

// Same scope, same env, nothing changed: an all-zero diff.
const stable = diffAgainstBaseline(currentRun, currentRun);
assert.deepEqual(stable.counts, { new: 0, fixed: 0, still: 3 });
assert.equal(stable.envChanged, false);

// --- a single flow run is its own scope, never mixed with folder runs
const singleFlow = toFlowRunRecord({
  flowId: 'order',
  flowRun: {
    status: 'failed',
    runMode: 'stop',
    startedAt: 1000,
    finishedAt: 3400,
    steps: [
      {
        requestId: 'req_pay',
        requestName: 'pay',
        status: 'failed',
        sentRequest: null,
        response: null,
        hooks: [],
        assertions: [],
        durationMs: 2400,
        error: 'expected 200, got 500',
      },
    ],
  } as never,
  name: 'order',
  path: 'root / trade / order',
  envId: 'env_default',
  envName: 'Default',
  startedAt: 1000,
  finishedAt: 3400,
});
assert.equal(singleFlow.scopeKind, 'flow');
assert.equal(singleFlow.scopeId, 'order');
assert.equal(singleFlow.items.length, 1);
assert.equal(singleFlow.items[0]!.status, 'failed');
assert.equal(singleFlow.items[0]!.failure?.kind, 'missing', 'no response: missing request/transport');
assert.deepEqual(singleFlow.summary, { total: 1, passed: 0, failed: 1, skipped: 0 });
assert.equal(singleFlow.items[0]!.durationMs, 2400, 'a flow record stores the whole run duration');

const folderRun = record({
  id: 'folder-1',
  scopeId: 'trade',
  startedAt: 5000,
  items: [itemOf('order', 'failed')],
});
const flowRun = { ...singleFlow, startedAt: 6000 };
assert.equal(
  latestRunForScope([folderRun, flowRun], 'order', 'flow')?.scopeKind,
  'flow',
  'a flow scope only sees flow runs',
);
assert.equal(
  runsForScope([folderRun, flowRun], 'trade', 'folder').length,
  1,
  'a folder scope only sees folder runs',
);
assert.equal(
  runsForScope([folderRun, flowRun], 'order', 'folder').length,
  0,
  'a single-flow run never mixes into a folder history',
);
assert.equal(latestRunForScope([folderRun, flowRun], 'trade', 'flow'), null);

// --- the stored mode is only trusted when it is one of the two known values
assert.equal(modeFromConfig('test'), 'test');
assert.equal(modeFromConfig('debug'), 'debug');
assert.equal(modeFromConfig('TEST'), 'debug', 'case matters');
assert.equal(modeFromConfig(undefined), 'debug', 'an old config has no mode');
assert.equal(modeFromConfig(null), 'debug');
assert.equal(modeFromConfig('nonsense'), 'debug', 'a hand-edited value never sticks');


/* ------------------------------------------------------------------ */
/* case-level results                                                  */
/* ------------------------------------------------------------------ */

const assertionRun = (patch: Record<string, unknown> = {}) => ({
  assertionId: 'a1',
  name: 'status',
  expression: 'status equals 200',
  status: 'ok',
  actual: '200',
  expected: '200',
  message: null,
  ...patch,
});

const stepRun = (patch: Record<string, unknown> = {}) => ({
  requestId: 'req_1',
  requestName: 'login',
  status: 'ok',
  sentRequest: null,
  response: null,
  hooks: [],
  assertions: [],
  durationMs: 12,
  ...patch,
});

const flowRunOf = (steps: unknown[], status = 'failed') =>
  ({
    status,
    runMode: 'stop',
    steps,
    variables: {},
    secretKeys: [],
    secretValues: [],
  }) as never;

const SENTINEL_BODY = 'SECRET-RESPONSE-BODY';
const SENTINEL_HEADER = 'SECRET-HEADER-VALUE';
const SENTINEL_VARIABLE = 'SECRET-VARIABLE-VALUE';

const caseRows = casesOfFlowRun(
  flowRunOf([
    stepRun({
      requestId: 'req_1',
      requestName: 'create session',
      status: 'ok',
      sentRequest: {
        method: 'POST',
        url: 'https://api.test/session',
        headers: [SENTINEL_HEADER],
      },
      response: { status: 200, body: SENTINEL_BODY },
      assertions: [assertionRun()],
    }),
    stepRun({
      requestId: 'req_2',
      requestName: 'login',
      status: 'failed',
      durationMs: 620,
      error: 'expected 200, got 502',
      response: { status: 502, body: SENTINEL_BODY },
      assertions: [
        assertionRun({ status: 'failed', actual: '502' }),
        assertionRun({
          assertionId: 'a2',
          name: 'user id',
          expression: 'json($.user.id) equals 4821',
          status: 'failed',
          actual: null,
          expected: '4821',
          message: 'Not found: json($.user.id)',
        }),
      ],
    }),
    stepRun({ requestId: 'req_3', requestName: 'me', status: 'skipped' }),
  ]),
);

assert.equal(caseRows.length, 3, 'one row per step, in flow order');
assert.equal(caseRows[0]!.caseId, 'req_1');
assert.equal(caseRows[0]!.name, 'create session');
assert.equal(caseRows[0]!.status, 'ok');
assert.equal(caseRows[0]!.failureKind, undefined, 'a passing case has no failure kind');
assert.equal(caseRows[0]!.durationMs, 12);
assert.equal(caseRows[1]!.status, 'failed');
assert.equal(
  caseRows[1]!.failureKind,
  'assertion',
  'a failed assertion makes it an assertion failure',
);
assert.equal(caseRows[1]!.error, 'expected 200, got 502');
assert.equal(caseRows[1]!.assertions.length, 2);
assert.equal(caseRows[1]!.assertions[0]!.actual, '502');
assert.equal(caseRows[1]!.assertions[0]!.expected, '200');
assert.equal(
  caseRows[1]!.assertions[1]!.actual,
  undefined,
  'a value the run never produced stays absent',
);
assert.equal(caseRows[1]!.assertions[1]!.message, 'Not found: json($.user.id)');
assert.equal(caseRows[2]!.status, 'notRun', 'a step that never ran is notRun, never a silent pass');
assert.equal(caseRows[2]!.failureKind, 'notRun');
assert.equal(caseRows[2]!.assertions.length, 0);

// A request that failed before any assertion has no verdicts at all.
const transportCases = casesOfFlowRun(
  flowRunOf([
    stepRun({
      requestId: 'req_timeout',
      requestName: 'me',
      status: 'failed',
      durationMs: 4800,
      error: 'request timed out after 4800ms',
      response: { status: 0, error: { kind: 'timeout', message: 'request timed out' } },
    }),
  ]),
);
assert.equal(transportCases[0]!.failureKind, 'request');
assert.equal(transportCases[0]!.assertions.length, 0);

// Verdict-only: no body, header, variable value or URL may reach a case row.
const serializedCases = JSON.stringify(caseRows);
for (const sentinel of [SENTINEL_BODY, SENTINEL_HEADER, SENTINEL_VARIABLE, 'https://api.test']) {
  assert.equal(serializedCases.includes(sentinel), false, `a case row must not carry ${sentinel}`);
}
assert.deepEqual(
  Object.keys(caseRows[1]!).sort(),
  ['assertions', 'caseId', 'durationMs', 'error', 'failureKind', 'name', 'status'],
  'a case row carries exactly its verdict fields',
);

// --- truncation
assert.equal(truncateValue('  short  '), 'short');
const longValue = 'v'.repeat(TEST_RUN_VALUE_LIMIT + 40);
const cutValue = truncateValue(longValue);
assert.equal(cutValue.length, TEST_RUN_VALUE_LIMIT, 'an assertion value is cut to 200');
assert.ok(cutValue.endsWith('…'));
const longErrorCases = casesOfFlowRun(
  flowRunOf([
    stepRun({
      status: 'failed',
      error: 'e'.repeat(TEST_RUN_MESSAGE_LIMIT + 40),
      assertions: [assertionRun({ status: 'failed', actual: longValue, expected: longValue })],
    }),
  ]),
);
assert.equal(longErrorCases[0]!.error!.length, TEST_RUN_MESSAGE_LIMIT, 'an error is cut to 300');
assert.equal(longErrorCases[0]!.assertions[0]!.actual!.length, TEST_RUN_VALUE_LIMIT);
assert.equal(longErrorCases[0]!.assertions[0]!.expected!.length, TEST_RUN_VALUE_LIMIT);

// --- a batch record carries the case rows of the flows it ran
const batchWithCases = toTestRunRecord(
  run({ items: [item('login', 'failed'), item('refund', 'skipped')], finishedAt: 5000 }),
  {
    scopeId: 'root',
    scopeName: 'root',
    scopePath: 'root',
    envId: null,
    envName: null,
    flowRun: (flowId) =>
      flowId === 'login'
        ? flowRunOf([stepRun({ status: 'failed', error: 'boom' })])
        : // A stale run of a flow this batch never started must not leak in.
          flowRunOf([stepRun({ status: 'ok' })]),
  },
);
assert.equal(batchWithCases.items[0]!.cases.length, 1);
assert.equal(batchWithCases.items[0]!.cases[0]!.status, 'failed');
assert.deepEqual(
  batchWithCases.items[1]!.cases,
  [],
  'a flow this batch skipped contributes no case rows',
);

// --- a single flow run carries them too
const singleWithCases = toFlowRunRecord({
  flowId: 'login',
  flowRun: flowRunOf([stepRun({ status: 'ok', assertions: [assertionRun()] })], 'ok'),
  name: 'login',
  path: 'root / login',
  envId: null,
  envName: null,
  startedAt: 1000,
  finishedAt: 2000,
});
assert.equal(singleWithCases.items[0]!.cases.length, 1);
assert.equal(singleWithCases.items[0]!.cases[0]!.assertions[0]!.status, 'ok');

/* ------------------------------------------------------------------ */
/* root cause and clustering signature                                 */
/* ------------------------------------------------------------------ */

const caseOf = (patch: Partial<TestRunCase> = {}): TestRunCase => ({
  caseId: 'req_1',
  name: 'login',
  status: 'failed',
  durationMs: 10,
  failureKind: 'assertion',
  assertions: [],
  ...patch,
});

assert.equal(valueShape(null), 'missing');
assert.equal(valueShape(undefined), 'missing');
assert.equal(valueShape('   '), 'missing');
assert.equal(valueShape('502'), 'number');
assert.equal(valueShape('"processing"'), 'string');
assert.equal(valueShape('true'), 'boolean');
assert.equal(valueShape('null'), 'null');
assert.equal(valueShape('{"a":1}'), 'object');
assert.equal(valueShape('[1,2]'), 'array');
assert.equal(valueShape('Not found'), 'text');

assert.equal(requestErrorKind('request timed out after 5000ms'), 'timeout');
assert.equal(requestErrorKind('connect ECONNREFUSED 127.0.0.1:8080'), 'connection');
assert.equal(requestErrorKind('getaddrinfo ENOTFOUND api.test'), 'dns');
assert.equal(requestErrorKind('certificate has expired'), 'tls');
assert.equal(requestErrorKind('something else'), 'other');

// An HTTP status explains every assertion that failed with it, so it wins.
const httpCase = caseOf({
  assertions: [
    {
      name: 'status',
      expression: 'status equals 200',
      status: 'failed',
      expected: '200',
      actual: '502',
    },
    { name: 'user', expression: 'json($.user.id) equals 4821', status: 'failed', expected: '4821' },
  ],
});
assert.deepEqual(rootCauseOf(httpCase), { kind: 'http', status: 502 });
assert.equal(caseSignature(httpCase), 'http:502');

const timeoutCase = caseOf({ failureKind: 'request', error: 'request timed out after 4800ms' });
assert.deepEqual(rootCauseOf(timeoutCase), { kind: 'request', error: 'timeout' });
assert.equal(caseSignature(timeoutCase), 'request:timeout');

// Without a status the signature is the failing assertion plus the shape of
// what it actually saw, so two cases with different values still cluster.
const shapeCase = caseOf({
  assertions: [
    {
      name: 'state',
      expression: 'json($.status) equals done',
      status: 'failed',
      expected: 'done',
      actual: '"processing"',
    },
  ],
});
assert.deepEqual(rootCauseOf(shapeCase), {
  kind: 'assertion',
  expression: 'json($.status) equals done',
  shape: 'string',
});
assert.equal(caseSignature(shapeCase), 'assert:json($.status) equals done|string');

const missingCase = caseOf({
  assertions: [
    { name: 'order', expression: 'json($.orderId) exists', status: 'failed', message: 'Not found' },
  ],
});
assert.equal(caseSignature(missingCase), 'assert:json($.orderId) exists|missing');

// A status read off the error text works as well as one read off an assertion.
assert.equal(
  caseSignature(caseOf({ failureKind: 'request', error: 'upstream returned HTTP 503' })),
  'http:503',
);

// Only a failed case has a cause.
assert.equal(rootCauseOf(caseOf({ status: 'ok', failureKind: undefined })), null);
assert.equal(caseSignature(caseOf({ status: 'notRun', failureKind: 'notRun' })), '');
assert.equal(
  caseSignature(caseOf({ status: 'failed', failureKind: undefined, assertions: [] })),
  'unknown',
);

/* ------------------------------------------------------------------ */
/* known issues                                                        */
/* ------------------------------------------------------------------ */

const knownIssue = (patch: Partial<KnownIssue> = {}): KnownIssue => ({
  scopeId: 'root',
  flowId: 'login',
  caseId: 'req_2',
  signature: 'http:502',
  createdAt: 1000,
  ...patch,
});

assert.ok(
  findKnownIssue([knownIssue()], 'root', 'login', 'req_2', 'http:502'),
  'scope + flow + case + signature is the identity',
);
assert.equal(findKnownIssue([knownIssue()], 'root', 'login', 'req_2', 'http:500'), null);
assert.equal(findKnownIssue([knownIssue()], 'other', 'login', 'req_2', 'http:502'), null);
assert.equal(findKnownIssue([knownIssue()], 'root', 'order', 'req_2', 'http:502'), null);
assert.equal(findKnownIssue([knownIssue()], 'root', 'login', 'req_3', 'http:502'), null);
assert.equal(findKnownIssue([], 'root', 'login', 'req_2', 'http:502'), null);
assert.equal(findKnownIssue([knownIssue()], 'root', 'login', 'req_2', ''), null, 'no signature, no match');

/* ------------------------------------------------------------------ */
/* triage                                                              */
/* ------------------------------------------------------------------ */

const failingCase = (caseId: string, name: string, status: number): TestRunCase =>
  caseOf({
    caseId,
    name,
    assertions: [
      {
        name: 'status',
        expression: 'status equals 200',
        status: 'failed',
        expected: '200',
        actual: String(status),
      },
    ],
  });

const triageRun = record({
  id: 'now',
  startedAt: 5000,
  items: [
    itemOf('login', 'failed', {
      name: 'login',
      cases: [
        caseOf({ caseId: 'req_1', name: 'session', status: 'ok', failureKind: undefined }),
        failingCase('req_2', 'login', 502),
        caseOf({ caseId: 'req_3', name: 'me', status: 'notRun', failureKind: 'notRun' }),
      ],
    }),
    itemOf('order', 'failed', {
      name: 'order',
      cases: [
        caseOf({ caseId: 'req_4', name: 'cart', status: 'ok', failureKind: undefined }),
        failingCase('req_5', 'checkout', 502),
      ],
    }),
    itemOf('stock', 'ok', {
      name: 'stock',
      cases: [caseOf({ caseId: 'req_6', name: 'read', status: 'ok', failureKind: undefined })],
    }),
  ],
});

const triagePrevious = record({
  id: 'before',
  startedAt: 1000,
  items: [
    itemOf('login', 'failed', {
      name: 'login',
      cases: [
        caseOf({ caseId: 'req_1', name: 'session', status: 'ok', failureKind: undefined }),
        failingCase('req_2', 'login', 502),
      ],
    }),
    itemOf('order', 'ok', {
      name: 'order',
      cases: [caseOf({ caseId: 'req_5', name: 'checkout', status: 'ok', failureKind: undefined })],
    }),
    itemOf('stock', 'failed', {
      name: 'stock',
      cases: [failingCase('req_6', 'read', 500)],
    }),
  ],
});

const triage = buildTriage(triageRun, triagePrevious, []);
assert.equal(triage.firstRun, false);
assert.deepEqual(triage.counts, { new: 1, known: 1, recovered: 1, notRun: 1, total: 6 });
// Both 502s share one root cause, so they share one card even though one is
// new and one is known: the cluster is mixed and sits with the known ones.
assert.equal(triage.newClusters.length, 0);
assert.equal(triage.knownClusters.length, 1);
const mixed = triage.knownClusters[0]!;
assert.equal(mixed.signature, 'http:502');
assert.equal(mixed.kind, 'mixed');
assert.equal(mixed.cases.length, 2);
assert.deepEqual([...mixed.flowIds].sort(), ['login', 'order']);
assert.equal(mixed.notRun.length, 1, 'the not-run case hangs on the root cause in front of it');
assert.equal(mixed.notRun[0]!.caseId, 'req_3');
assert.equal(mixed.representative.caseId, 'req_2');
assert.deepEqual(triage.looseNotRun, []);
assert.equal(triage.recovered.length, 1);
assert.equal(triage.recovered[0]!.caseId, 'req_6', 'failed last time, passing now');

// With no previous run every failure is new and nothing is recovered.
const firstTriage = buildTriage(triageRun, null, []);
assert.equal(firstTriage.firstRun, true);
assert.deepEqual(firstTriage.counts, { new: 2, known: 0, recovered: 0, notRun: 1, total: 6 });
assert.equal(firstTriage.newClusters.length, 1);
assert.equal(firstTriage.newClusters[0]!.kind, 'new');
assert.equal(firstTriage.recovered.length, 0);

// Marking the root cause as known moves the card out of "new", even though the
// previous run never saw it.
const marked = buildTriage(triageRun, triagePrevious, [
  knownIssue({ flowId: 'order', caseId: 'req_5', signature: 'http:502' }),
]);
assert.deepEqual(marked.counts, { new: 0, known: 2, recovered: 1, notRun: 1, total: 6 });
assert.equal(marked.newClusters.length, 0);
assert.equal(marked.knownClusters.length, 1);
assert.equal(marked.knownClusters[0]!.kind, 'known');

// A not-run case with no failed case in front of it in its own flow is loose.
const looseTriage = buildTriage(
  record({
    id: 'loose',
    startedAt: 9000,
    items: [
      itemOf('login', 'failed', {
        cases: [caseOf({ caseId: 'req_9', name: 'me', status: 'notRun', failureKind: 'notRun' })],
      }),
    ],
  }),
  null,
  [],
);
assert.equal(looseTriage.looseNotRun.length, 1);
assert.equal(looseTriage.newClusters.length, 0);

// A not-run case hangs on the root cause right in front of it, not on the last
// failure of its flow.
const orderedTriage = buildTriage(
  record({
    id: 'ordered',
    startedAt: 9000,
    items: [
      itemOf('login', 'failed', {
        cases: [
          failingCase('req_a', 'first', 502),
          caseOf({ caseId: 'req_b', name: 'skipped', status: 'notRun', failureKind: 'notRun' }),
          caseOf({
            caseId: 'req_c',
            name: 'timeout',
            status: 'failed',
            failureKind: 'request',
            error: 'request timed out',
          }),
        ],
      }),
    ],
  }),
  null,
  [],
);
const httpCluster = orderedTriage.newClusters.find((entry) => entry.signature === 'http:502')!;
const timeoutCluster = orderedTriage.newClusters.find(
  (entry) => entry.signature === 'request:timeout',
)!;
assert.deepEqual(
  httpCluster.notRun.map((entry) => entry.caseId),
  ['req_b'],
  'the case that never ran belongs to the failure right before it',
);
assert.deepEqual(timeoutCluster.notRun, []);
assert.deepEqual(orderedTriage.looseNotRun, []);

// A record written before case-level results has nothing to triage.
const legacyTriage = buildTriage(record({ id: 'legacy', startedAt: 1 }), null, []);
assert.equal(legacyTriage.cases.length, 0);
assert.deepEqual(legacyTriage.counts, { new: 0, known: 0, recovered: 0, notRun: 0, total: 0 });

/* ------------------------------------------------------------------ */
/* stability                                                           */
/* ------------------------------------------------------------------ */

const runAt = (
  startedAt: number,
  status: 'ok' | 'failed' | 'skipped',
  flowId = 'login',
): TestRunRecord =>
  record({ id: `run_${startedAt}`, startedAt, items: [itemOf(flowId, status)] });

// Newest first, the order `runsForScope` hands them over.
const flakyRuns = [
  runAt(1100, 'ok'),
  runAt(1000, 'failed'),
  runAt(900, 'ok'),
  runAt(800, 'ok'),
  runAt(700, 'failed'),
  runAt(600, 'ok'),
  runAt(500, 'ok'),
  runAt(400, 'ok'),
  runAt(300, 'ok'),
  runAt(200, 'ok'),
  runAt(100, 'ok'),
];
const stability = flowStability(flakyRuns, 'login');
assert.equal(stability.history.length, STABILITY_LIMIT, 'only the last ten runs count');
assert.equal(stability.history[0], 'ok', 'the strip reads oldest first');
assert.equal(stability.history[stability.history.length - 1], 'ok', 'the rightmost cell is the newest run');
assert.equal(stability.last, 'ok');
assert.equal(stability.failed, 2);
assert.equal(stability.passed, 8);
assert.equal(stability.runs, 10);
assert.equal(stability.flaky, true, 'two failures among passes is flaky');

const alwaysFailing = flowStability(
  [runAt(300, 'failed'), runAt(200, 'failed'), runAt(100, 'failed')],
  'login',
);
assert.equal(alwaysFailing.flaky, false, 'a flow that always fails is broken, not flaky');

const onceFailing = flowStability(
  [runAt(300, 'ok'), runAt(200, 'ok'), runAt(100, 'failed')],
  'login',
);
assert.equal(onceFailing.flaky, false, 'one failure is not a pattern');

assert.equal(isFlaky(['ok', 'failed', 'ok', 'failed']), true);
assert.equal(isFlaky(['failed', 'failed']), false);
assert.equal(isFlaky(['ok', 'ok']), false);
assert.equal(isFlaky([]), false);
assert.equal(
  isFlaky(['none', 'none', 'failed', 'ok', 'failed']),
  true,
  'runs the flow sat out do not count',
);

// A flow that took no part in a run shows a grey cell, not a pass.
const skipped = flowStability(
  [
    record({ id: 'a', startedAt: 300, items: [itemOf('login', 'ok')] }),
    record({ id: 'b', startedAt: 200, items: [itemOf('order', 'ok')] }),
    record({ id: 'c', startedAt: 100, items: [itemOf('login', 'failed')] }),
  ],
  'login',
);
assert.deepEqual(skipped.history, ['failed', 'none', 'ok']);
assert.equal(skipped.runs, 2);
assert.equal(skipped.last, 'ok');

/* ------------------------------------------------------------------ */
/* defect report                                                       */
/* ------------------------------------------------------------------ */

const reportLabels = {
  env: 'Environment',
  suite: 'Suite',
  flow: 'Flow',
  request: 'Request',
  assertion: 'Assertion',
  expected: 'Expected',
  actual: 'Actual',
  error: 'Error',
  none: '—',
  noRequest: 'no url',
  noAssertion: 'no assertion',
  newLabel: 'New',
  newYes: 'yes',
  newNo: 'no',
};

const report = defectReportMarkdown(
  {
    envName: 'Staging',
    scopeName: 'E2E',
    startedAt: 1_700_000_000_000,
    flowName: 'login',
    caseName: 'login',
    casePosition: 'case 2',
    request: 'POST https://api.test/login',
    assertion: {
      name: 'status',
      expression: 'status equals 200',
      status: 'failed',
      expected: '200',
      actual: '502',
    },
    isNew: true,
  },
  reportLabels,
);
assert.ok(report.startsWith('### login · login'));
for (const fragment of [
  '- Environment: Staging',
  '- Suite: E2E',
  '- Flow: login · case 2 · login',
  '- Request: POST https://api.test/login',
  '- Assertion: status equals 200',
  '- Expected: 200 / Actual: 502',
  '- New: yes',
]) {
  assert.ok(report.includes(fragment), `the report carries "${fragment}"`);
}

// A request that never completed has no assertion to report.
const noAssertionReport = defectReportMarkdown(
  {
    envName: null,
    scopeName: 'E2E',
    startedAt: 1_700_000_000_000,
    flowName: 'login',
    caseName: 'me',
    casePosition: 'case 3',
    request: null,
    assertion: null,
    error: 'request timed out',
    isNew: false,
  },
  reportLabels,
);
assert.ok(noAssertionReport.includes('- Request: no url'));
assert.ok(noAssertionReport.includes('- Assertion: no assertion'));
assert.ok(noAssertionReport.includes('- Error: request timed out'));
assert.ok(noAssertionReport.includes('- New: no'));

console.log('test mode: ok');
