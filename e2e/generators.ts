/**
 * Unit coverage for the built-in `{{$name}}` generators in the app/CLI
 * TypeScript path. Random output differs per implementation on purpose, so
 * semantics (not exact values) are pinned here.
 */
import assert from 'node:assert/strict';
import { buildWireRequest, interpolate, missingVariables } from '../src/lib/wire';
import type { Environment, RequestNode } from '../src/types';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function resolve(text: string, variables = new Map<string, string>()): string {
  const missing = new Set<string>();
  const value = interpolate(text, variables, missing);
  assert.equal(missing.size, 0, `unexpected missing: ${[...missing].join(', ')}`);
  return value;
}

// Each occurrence generates anew: one request may carry two different uuids.
{
  const [first, second] = resolve('{{$uuid}} / {{$uuid}}').split(' / ');
  assert.match(first, UUID_RE);
  assert.match(second, UUID_RE);
  assert.notEqual(first, second);
}

// Timestamps have the documented widths and shapes.
assert.match(resolve('{{$timestamp}}'), /^\d{10}$/);
assert.match(resolve('{{$timestampMs}}'), /^\d{13}$/);
const iso = resolve('{{$isoTimestamp}}');
assert.match(iso, /^.+T.+\.\d{3}Z$/);
assert.ok(!Number.isNaN(Date.parse(iso)), `iso parses: ${iso}`);

// randomInt is inclusive on both ends.
{
  const seen = new Set<number>();
  for (let index = 0; index < 100; index += 1) {
    const value = Number(resolve('{{$randomInt:1:3}}'));
    assert.ok(value >= 1 && value <= 3, `in range: ${value}`);
    seen.add(value);
  }
  assert.deepEqual([...seen].sort(), [1, 2, 3]);
  const fallback = Number(resolve('{{$randomInt}}'));
  assert.ok(fallback >= 0 && fallback <= 1000, `default range: ${fallback}`);
}

// randomString honours the requested length and alphabet.
{
  const value = resolve('{{$randomString:12}}');
  assert.equal(value.length, 12);
  assert.match(value, /^[A-Za-z0-9]{12}$/);
  assert.equal(resolve('{{$randomString}}').length, 16);
}

// pick only ever returns one of its candidates, and values may contain ':' '/'.
for (let index = 0; index < 50; index += 1) {
  assert.ok(['a', 'b', 'https://x.y/z:1'].includes(resolve('{{$pick:a|b|https://x.y/z:1}}')));
}

// Bad parameters and unknown names keep the placeholder and name it as missing.
for (const name of [
  '$foo',
  '$randomInt:5',
  '$randomInt:a:b',
  '$randomInt:5:1',
  '$randomString:x',
  '$randomString:-2',
  '$randomString:',
  '$randomString:+2',
  '$randomInt:+1:3',
  '$randomInt:',
  '$pick:',
  '$uuid:1',
  '$uuid:',
]) {
  const missing = new Set<string>();
  assert.equal(interpolate(`x {{${name}}} y`, new Map(), missing), `x {{${name}}} y`);
  assert.deepEqual([...missing], [name]);
}

// The `$` namespace wins over a same-named variable.
{
  const variables = new Map([['$uuid', 'from-table']]);
  assert.match(resolve('{{$uuid}}', variables), UUID_RE);
  assert.deepEqual(missingVariables('{{$uuid}}', null), []);
  assert.deepEqual(missingVariables('{{$foo}}', null), ['$foo']);
}

// Valid generators are never reported as missing, even next to real variables.
{
  const env = {
    id: 'env',
    name: 'Env',
    order: 0,
    relPath: '',
    variables: [{ key: 'base', value: 'x', enabled: true, secret: false }],
  } as Environment;
  assert.deepEqual(missingVariables('{{base}}/{{$timestamp}}/{{gone}}', env), ['gone']);
}

// The app's single send resolves URL, header and body separately, so the same
// placeholder yields three different values in one wire request.
{
  const request: RequestNode = {
    type: 'request',
    id: 'req_gen',
    name: 'gen',
    method: 'POST',
    url: 'http://example.test/{{$uuid}}',
    params: [],
    headers: [{ key: 'X-Id', value: '{{$uuid}}', enabled: true, description: null }],
    body: {
      type: 'json',
      raw: '{"id":"{{$uuid}}","at":{{$timestampMs}}}',
      form: [],
      filePath: null,
      fileName: null,
    },
    auth: {
      type: 'none',
      token: '',
      username: '',
      password: '',
      key: '',
      value: '',
      addTo: 'header',
    },
    docs: '',
    hooks: [],
    assertions: [],
    disabledGlobalHookIds: [],
    order: 0,
    createdAt: '',
    relPath: 'gen.req.yaml',
  };
  const built = buildWireRequest(request, null, {
    timeoutMs: 30000,
    followRedirects: true,
    maxRedirects: 10,
    verifyTls: true,
  });
  const ids = [
    new URL(built.finalUrl).pathname.slice(1),
    built.input.headers[0].value,
    JSON.parse(built.input.body.raw ?? '{}').id,
  ];
  for (const id of ids) assert.match(id, UUID_RE, `app uuid: ${id}`);
  assert.equal(new Set(ids).size, 3);
  assert.match(String(JSON.parse(built.input.body.raw ?? '{}').at), /^\d{13}$/);
}

console.log('generators ok');