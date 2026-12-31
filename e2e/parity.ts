/**
 * TypeScript side of the shared parity suite.
 * `scripts/parity-e2e.mjs` bundles this file and the Rust `parity` test reads
 * the same `e2e/parity/cases.json`.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { queryJsonPath, stringifyJsonValue } from '../src/lib/jsonpath';
import { evaluateAssertions, expectedFromActual } from '../src/lib/assertions';
import { buildWireRequest } from '../src/lib/wire';
import { parseCurl } from '../src/lib/curl';
import { diffText } from '../src/lib/textDiff';
import { runFlow } from '../src/lib/flow';
import type {
  Assertion,
  Environment,
  FlowNode,
  HttpResponse,
  RequestDefaults,
  RequestNode,
  WorkspaceData,
} from '../src/types';

const casesPath = process.env.YAME_PARITY_CASES;
if (!casesPath) throw new Error('YAME_PARITY_CASES is not set');
const cases = JSON.parse(fs.readFileSync(casesPath, 'utf8'));

for (const item of cases.jsonpath) {
  const result = queryJsonPath(item.data, item.path);
  const actual = result.values.map(stringifyJsonValue);
  assert.deepEqual(actual, item.expected, `jsonpath ${item.path}`);
}

const assertionResponse = cases.assertions.response as HttpResponse;
const assertionVariables = new Map<string, string>(Object.entries(cases.assertions.variables));
for (const item of cases.assertions.cases) {
  const assertion: Assertion = {
    id: 'ast_1',
    name: 'test',
    enabled: true,
    expression: item.expression,
    operator: item.operator,
    expected: item.expected,
  };
  const [run] = evaluateAssertions([assertion], assertionResponse, assertionVariables);
  assert.equal(run.status, item.status, `assertion ${item.expression} ${item.operator}`);
}

// "Use actual value": strings lose the display quotes, numbers and booleans
// keep their literal form, and only operators with a comparable expected show it.
assert.equal(expectedFromActual({ operator: 'equals' }, '"PAID"'), 'PAID');
assert.equal(expectedFromActual({ operator: 'equals' }, '42'), '42');
assert.equal(expectedFromActual({ operator: 'equals' }, 'true'), 'true');
assert.equal(expectedFromActual({ operator: 'notEquals' }, '"a"'), 'a');
assert.equal(expectedFromActual({ operator: 'exists' }, '"a"'), null);
assert.equal(expectedFromActual({ operator: 'gt' }, '1'), null);

for (const [expression, wrong] of [
  ['json("$.code")', '7'],
  ['json("$.data.status")', 'PENDING'],
] as const) {
  const assertion: Assertion = {
    id: 'ast_fix',
    name: 'test',
    enabled: true,
    expression,
    operator: 'equals',
    expected: wrong,
  };
  const [failed] = evaluateAssertions([assertion], assertionResponse, assertionVariables);
  assert.equal(failed.status, 'failed', `fix target ${expression}`);
  const expected = expectedFromActual(assertion, failed.actual);
  assert.notEqual(expected, null, `fix target ${expression}: expected`);
  const [fixed] = evaluateAssertions(
    [{ ...assertion, expected: expected! }],
    assertionResponse,
    assertionVariables,
  );
  assert.equal(fixed.status, 'ok', `fix target ${expression}: resend`);
}

for (const item of cases.wire) {
  const built = buildWireRequest(
    item.request as RequestNode,
    item.env as Environment,
    item.defaults as RequestDefaults,
    { oauthToken: item.oauthToken ?? null },
  );
  assert.equal(built.input.method, item.expected.method, `${item.name}: method`);
  assert.equal(built.finalUrl, item.expected.url, `${item.name}: url`);
  assert.deepEqual(
    built.input.headers.filter((header) => header.enabled).map((header) => [header.key, header.value]),
    item.expected.headers,
    `${item.name}: headers`,
  );
  assert.equal(built.input.body.kind, item.expected.bodyKind, `${item.name}: body kind`);
  assert.equal(built.input.body.raw ?? '', item.expected.bodyRaw, `${item.name}: body raw`);
  assert.deepEqual(built.missing, item.expected.missing, `${item.name}: missing`);
}

for (const item of cases.curl) {
  const result = parseCurl(item.input);
  if (item.error) {
    assert.deepEqual(result, { ok: false, error: item.error }, `curl: ${item.name}`);
    continue;
  }
  assert.equal(
    result.ok,
    true,
    `curl: ${item.name} failed: ${JSON.stringify(result.ok ? '' : result.error)}`,
  );
  if (!result.ok) continue;
  const { method, url, headers, body, auth } = result.request;
  assert.deepEqual(
    {
      method,
      url,
      headers: headers.map((header) => [header.key, header.value, header.enabled]),
      body: {
        type: body.type,
        raw: body.raw,
        form: body.form.map((field) => [field.key, field.value, field.type]),
        filePath: body.filePath ?? null,
      },
      auth: {
        type: auth.type,
        addTo: auth.addTo,
        username: auth.username,
        password: auth.password,
      },
    },
    item.expected,
    `curl: ${item.name}`,
  );
}

const flowCase = cases.flow;
const flowRun = await runFlow({
  flow: flowCase.flow as FlowNode,
  data: flowCase.data as WorkspaceData,
  environment: flowCase.environment as Environment,
  defaults: { timeoutMs: 30000, followRedirects: true, maxRedirects: 10, verifyTls: true },
  workspaceId: flowCase.data.workspace.id,
  onUpdate: () => {},
});
assert.equal(flowRun.status, flowCase.expected.status, 'flow status');
assert.deepEqual(
  flowRun.steps.map((step) => step.status),
  flowCase.expected.stepStatuses,
  'flow step statuses',
);

// The diff normalisation is duplicated in `src-tauri/src/text_diff.rs`, which
// runs these same cases: the rule cannot be shared as code, so the verdicts
// are held together by the corpus.
for (const item of cases.diff) {
  const result = diffText(item.left, item.right);
  const label = `diff ${item.name}`;
  assert.equal(result.canonical, item.canonical, `${label}: canonical`);
  assert.equal(result.raw, item.raw, `${label}: raw`);
  assert.equal(result.added, item.added, `${label}: added`);
  assert.equal(result.removed, item.removed, `${label}: removed`);
  assert.equal(result.equal, item.equal, `${label}: equal`);
  assert.equal(result.added === 0 && result.removed === 0, item.same, `${label}: same`);
}

console.log(
  `parity ok · ${cases.jsonpath.length} jsonpath, ${cases.assertions.cases.length} assertions, ${cases.wire.length} wire, ${cases.curl.length} curl, ${cases.diff.length} diff, 1 flow`,
);
