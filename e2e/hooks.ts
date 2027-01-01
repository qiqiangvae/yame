/**
 * Hook regression suite for the real hook pipeline.
 *
 * `scripts/hooks-e2e.mjs` bundles `src/lib/hooks.ts` with esbuild, stubs the
 * Tauri API/i18n modules and runs this file in Node. The `ym` script sandbox is
 * embedded QuickJS in Rust, so `api.runScriptHook` answers from a preset
 * `ScriptOutput` here and the script semantics themselves are covered by the
 * Rust unit tests; `request` hooks hit a local mock server through a
 * fetch-backed `api.sendRequest`.
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  environmentVariables,
  executeHook,
  orderedHooks,
  reorderTimingHooks,
  secretVariableKeys,
  type HookRuntime,
  type OrderedHook,
} from '../src/lib/hooks';
import { runFlow } from '../src/lib/flow';
import { evaluateAssertions, parseExpression } from '../src/lib/assertions';
import type {
  Environment,
  EnvironmentVariableUpdate,
  FlowRunState,
  Hook,
  HttpResponse,
  RequestNode,
  WorkspaceData,
} from '../src/types';
import {
  oauthStub,
  resetOAuth,
  resetScript,
  resetSent,
  scriptStub,
  sent,
} from './support/hooks-api';

const server = http.createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1');
  let raw = '';
  request.on('data', (chunk) => {
    raw += chunk;
  });
  request.on('end', () => {
    const send = (status: number, payload: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(payload));
    };
    if (url.pathname.endsWith('/token')) {
      send(200, { token: 'tok_123', user: { id: 7 } });
      return;
    }
    if (url.pathname === '/echo') {
      send(200, {
        trace: request.headers['x-trace'] ?? null,
        authorization: request.headers.authorization ?? null,
      });
      return;
    }
    if (url.pathname === '/upload') {
      response.writeHead(200, { 'content-type': 'application/json', ETag: '"etag_1"' });
      response.end('{}');
      return;
    }
    if (url.pathname === '/items' && request.method === 'POST') {
      let name: unknown = null;
      try {
        name = (JSON.parse(raw) as { name?: unknown }).name ?? null;
      } catch {
        name = null;
      }
      send(201, { id: 42, name });
      return;
    }
    send(404, { error: 'not found' });
  });
});

let base = '';
const results: { name: string; error: unknown }[] = [];

async function scenario(name: string, run: () => Promise<void>): Promise<void> {
  resetSent();
  resetOAuth();
  resetScript();
  try {
    await run();
    console.log(`  ok    ${name}`);
  } catch (error) {
    results.push({ name, error });
    console.log(`  FAIL  ${name}`);
  }
}

function makeHook(partial: Partial<Hook> & { id: string; name: string }): Hook {
  return {
    enabled: true,
    timing: 'pre',
    type: 'script',
    script: '',
    requestId: null,
    extractions: [],
    continueOnError: false,
    ...partial,
  };
}

function makeRequest(partial: Partial<RequestNode> & { id: string }): RequestNode {
  return {
    type: 'request',
    name: partial.id,
    method: 'GET',
    url: 'https://example.com',
    params: [],
    headers: [],
    body: { type: 'none', raw: '', form: [] },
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
    order: 1,
    createdAt: '',
    relPath: '',
    ...partial,
  };
}

function makeEnvironment(variables: Environment['variables']): Environment {
  return { id: 'env_test', name: 'Test', order: 1, relPath: '', variables };
}

interface Harness {
  runtime: HookRuntime;
  persisted: EnvironmentVariableUpdate[];
}

function harness(allRequests: RequestNode[] = [], baseUrl = base): Harness {
  const environment = makeEnvironment([
    { key: 'baseUrl', value: baseUrl, enabled: true, secret: false },
    { key: 'token', value: 'old-secret', enabled: true, secret: true },
  ]);
  const persisted: EnvironmentVariableUpdate[] = [];
  const runtime: HookRuntime = {
    workspaceId: 'ws_test',
    environment,
    defaults: {
      timeoutMs: 5_000,
      followRedirects: true,
      maxRedirects: 5,
      verifyTls: true,
    },
    allRequests,
    variables: environmentVariables(environment),
    secretKeys: secretVariableKeys(environment),
    persist: async (updates) => {
      persisted.push(...updates);
    },
  };
  return { runtime, persisted };
}

function run(
  hook: Hook,
  context: Harness,
  draft: RequestNode,
  response?: HttpResponse,
) {
  return executeHook({
    hook,
    global: false,
    timing: hook.timing,
    runtime: context.runtime,
    draft,
    mainResponse: response,
    lifecycleStart: performance.now(),
  });
}

function jsonResponse(body: unknown): HttpResponse {
  const text = JSON.stringify(body);
  return {
    requestId: 'resp',
    ok: true,
    status: 200,
    statusText: 'OK',
    httpVersion: 'HTTP/1.1',
    headers: [['content-type', 'application/json']],
    bodyText: text,
    bodyBase64: null,
    contentType: 'application/json',
    size: Buffer.byteLength(text),
    timeMs: 12,
    headerTimeMs: 5,
    finalUrl: 'https://example.com',
    truncated: false,
    cookies: [],
    error: null,
  };
}

function ids(entries: OrderedHook[]): string[] {
  return entries.map((entry) => `${entry.global ? 'g' : 'r'}:${entry.hook.id}`);
}

async function main(): Promise<void> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  console.log(`\nHook regression · pipeline · mock=${base}\n`);

  await scenario('ordering · pre globals first, post request hooks first', async () => {
    const globals = [
      makeHook({ id: 'g_pre', name: 'Global pre' }),
      makeHook({ id: 'g_post', name: 'Global post', timing: 'post' }),
    ];
    const locals = [
      makeHook({ id: 'r_pre', name: 'Request pre' }),
      makeHook({ id: 'r_post', name: 'Request post', timing: 'post' }),
    ];
    assert.deepEqual(ids(orderedHooks(globals, locals, 'pre', ['g_pre'])), ['r:r_pre']);
    assert.deepEqual(ids(orderedHooks(globals, locals, 'post', [])), [
      'r:r_post',
      'g:g_post',
    ]);
  });

  await scenario('reorder · only the moved timing changes, positions keep their slots', async () => {
    const hooks = [
      makeHook({ id: 'pre_a', name: 'Pre A' }),
      makeHook({ id: 'post_a', name: 'Post A', timing: 'post' }),
      makeHook({ id: 'pre_b', name: 'Pre B' }),
      makeHook({ id: 'pre_c', name: 'Pre C' }),
      makeHook({ id: 'post_b', name: 'Post B', timing: 'post' }),
    ];
    const allIds = (list: Hook[]) => list.map((hook) => hook.id);

    // Move pre_a below pre_c: `slot` is the insertion index among pre hooks.
    const down = reorderTimingHooks(hooks, 'pre', 'pre_a', 3);
    assert.deepEqual(allIds(down ?? []), ['pre_b', 'post_a', 'pre_c', 'pre_a', 'post_b']);
    // Moving a post hook leaves every pre slot untouched.
    const post = reorderTimingHooks(hooks, 'post', 'post_a', 2);
    assert.deepEqual(allIds(post ?? []), ['pre_a', 'post_b', 'pre_b', 'pre_c', 'post_a']);
    // Move back to the top.
    const up = reorderTimingHooks(hooks, 'pre', 'pre_c', 0);
    assert.deepEqual(allIds(up ?? []), ['pre_c', 'post_a', 'pre_a', 'pre_b', 'post_b']);

    // No-op slots and unknown hooks leave the list alone.
    assert.equal(reorderTimingHooks(hooks, 'pre', 'pre_a', 0), null);
    assert.equal(reorderTimingHooks(hooks, 'pre', 'pre_a', 1), null);
    assert.equal(reorderTimingHooks(hooks, 'pre', 'pre_c', 3), null);
    assert.equal(reorderTimingHooks(hooks, 'pre', 'pre_a', 9), null);
    assert.equal(reorderTimingHooks(hooks, 'pre', 'missing', 2), null);
    assert.equal(reorderTimingHooks(hooks, 'pre', 'post_a', 1), null);
  });

  await scenario('script pre · output mutates the draft and writes env', async () => {
    const context = harness();
    const draft = makeRequest({
      id: 'req_main',
      method: 'POST',
      url: `${base}/echo`,
      headers: [{ key: 'Accept', value: 'application/json', enabled: true }],
    });
    const hook = makeHook({
      id: 'hook_sign',
      name: 'Sign request',
      script: "ym.env.set('traceId', 'trace-abc');",
    });
    scriptStub.output = {
      ok: true,
      logs: ['prepared'],
      envSets: [{ key: 'traceId', value: 'trace-abc', secret: false }],
      envUnsets: [],
      request: {
        method: 'POST',
        url: `${base}/echo?from=hook`,
        body: JSON.stringify({ ok: true }),
        headers: [
          { key: 'Accept', value: 'application/json', enabled: true },
          { key: 'X-Trace', value: 'trace-abc', enabled: true },
        ],
      },
    };

    const result = await run(hook, context, draft);

    assert.equal(result.status, 'ok');
    assert.equal(result.mutated, true);
    assert.deepEqual(result.logs, ['prepared']);
    assert.equal(context.runtime.variables.get('traceId'), 'trace-abc');
    assert.deepEqual(context.persisted, [
      { key: 'traceId', value: 'trace-abc', enabled: true, secret: false },
    ]);
    assert.deepEqual(
      draft.headers.map((header) => [header.key, header.value]),
      [
        ['Accept', 'application/json'],
        ['X-Trace', 'trace-abc'],
      ],
    );
    assert.equal(draft.url, `${base}/echo?from=hook`);
    assert.equal(draft.body.type, 'text');
    assert.equal(draft.body.raw, JSON.stringify({ ok: true }));
    assert.deepEqual(result.writes, [
      { key: 'traceId', value: 'trace-abc', secret: false },
    ]);
    // The sandbox gets the code, the variables, the secret keys and the draft.
    assert.equal(scriptStub.calls.length, 1);
    assert.equal(scriptStub.calls[0].code, hook.script);
    assert.deepEqual(scriptStub.calls[0].secretKeys, ['token']);
    assert.equal(scriptStub.calls[0].variables.baseUrl, base);
    assert.equal(scriptStub.calls[0].response, null);
    assert.equal(scriptStub.calls[0].request?.url, `${base}/echo`);
  });

  await scenario('script pre · an unchanged request is not reported as mutated', async () => {
    const context = harness();
    const draft = makeRequest({ id: 'req_main', url: `${base}/echo` });
    scriptStub.output = {
      ok: true,
      logs: [],
      envSets: [],
      envUnsets: [],
      request: {
        method: draft.method,
        url: draft.url,
        body: '',
        headers: [],
      },
    };

    const result = await run(
      makeHook({ id: 'hook_noop', name: 'Noop' }),
      context,
      draft,
    );

    assert.equal(result.status, 'ok');
    assert.equal(result.mutated, false);
    assert.equal(result.message, undefined);
  });

  await scenario('script pre · secret writes stay masked in the run log', async () => {
    const context = harness();
    const hook = makeHook({
      id: 'hook_secret',
      name: 'Store secret',
    });
    scriptStub.output = {
      ok: true,
      logs: [],
      envSets: [{ key: 'apiKey', value: 's3cr3t', secret: true }],
      envUnsets: [],
    };

    const result = await run(hook, context, makeRequest({ id: 'req_main' }));

    assert.equal(result.status, 'ok');
    assert.deepEqual(result.writes, [
      { key: 'apiKey', value: '••••', secret: true },
    ]);
    assert.equal(context.runtime.variables.get('apiKey'), 's3cr3t');
    assert.equal(context.runtime.secretKeys.has('apiKey'), true);
    assert.deepEqual(context.persisted, [
      { key: 'apiKey', value: 's3cr3t', enabled: true, secret: true },
    ]);
  });

  await scenario('script pre · thrown error fails the hook', async () => {
    const context = harness();
    const hook = makeHook({
      id: 'hook_boom',
      name: 'Boom',
      script: "throw new Error('boom');",
    });
    scriptStub.output = {
      ok: false,
      error: 'Error: boom',
      logs: [],
      envSets: [],
      envUnsets: [],
    };

    const result = await run(hook, context, makeRequest({ id: 'req_main' }));

    assert.equal(result.status, 'error');
    assert.match(result.error ?? '', /boom/);
    assert.equal(context.persisted.length, 0);
  });

  await scenario('disabled hook · skipped without running the script', async () => {
    const context = harness();
    const hook = makeHook({
      id: 'hook_off',
      name: 'Disabled',
      enabled: false,
      script: "throw new Error('should not run');",
    });

    const result = await run(hook, context, makeRequest({ id: 'req_main' }));

    assert.equal(result.status, 'skipped');
    assert.equal(result.message, 'hooks.disabled');
    assert.equal(context.persisted.length, 0);
    assert.equal(context.runtime.variables.has('token'), true);
    assert.equal(scriptStub.calls.length, 0);
  });

  await scenario('script pre · env.unset removes a secret variable', async () => {
    const context = harness();
    const hook = makeHook({
      id: 'hook_unset',
      name: 'Drop token',
    });
    scriptStub.output = {
      ok: true,
      logs: [],
      envSets: [],
      envUnsets: ['token'],
    };

    const result = await run(hook, context, makeRequest({ id: 'req_main' }));

    assert.equal(result.status, 'ok');
    assert.equal(context.runtime.variables.has('token'), false);
    assert.equal(context.runtime.secretKeys.has('token'), false);
    assert.deepEqual(context.persisted, [
      { key: 'token', value: '', enabled: true, secret: false, remove: true },
    ]);
  });

  await scenario('extract post · JSON Path writes single and multiple values', async () => {
    const context = harness();
    const hook = makeHook({
      id: 'hook_extract',
      name: 'Save post',
      timing: 'post',
      type: 'extract',
      extractions: [
        { jsonPath: '$.id', variable: 'postId', secret: false },
        { jsonPath: '$.tags', variable: 'postTags', secret: false },
      ],
    });

    const result = await run(
      hook,
      context,
      makeRequest({ id: 'req_main' }),
      jsonResponse({ id: 42, tags: ['a', 'b'] }),
    );

    assert.equal(result.status, 'ok');
    assert.equal(context.runtime.variables.get('postId'), '42');
    assert.equal(context.runtime.variables.get('postTags'), '["a","b"]');
    assert.deepEqual(context.persisted, [
      { key: 'postId', value: '42', enabled: true, secret: false },
      { key: 'postTags', value: '["a","b"]', enabled: true, secret: false },
    ]);
  });

  await scenario('extract post · missing path warns without failing', async () => {
    const context = harness();
    const hook = makeHook({
      id: 'hook_missing',
      name: 'Missing path',
      timing: 'post',
      type: 'extract',
      extractions: [{ jsonPath: '$.nope', variable: 'nope', secret: false }],
    });

    const result = await run(
      hook,
      context,
      makeRequest({ id: 'req_main' }),
      jsonResponse({ id: 42 }),
    );

    assert.equal(result.status, 'warn');
    assert.match(result.message ?? '', /\$\.nope/);
    assert.equal(context.runtime.variables.has('nope'), false);
    assert.equal(context.persisted.length, 0);
  });

  await scenario('extract · pre timing and non-JSON bodies fail', async () => {
    const context = harness();
    const preHook = makeHook({
      id: 'hook_pre_extract',
      name: 'Pre extract',
      type: 'extract',
      extractions: [{ jsonPath: '$.id', variable: 'id', secret: false }],
    });
    const preResult = await run(preHook, context, makeRequest({ id: 'req_main' }));
    assert.equal(preResult.status, 'error');
    assert.equal(preResult.error, 'hooks.extractPostOnly');

    const postHook = makeHook({
      id: 'hook_bad_json',
      name: 'Bad JSON',
      timing: 'post',
      type: 'extract',
      extractions: [{ jsonPath: '$.id', variable: 'id', secret: false }],
    });
    const response = jsonResponse({ id: 1 });
    const badResult = await run(postHook, context, makeRequest({ id: 'req_main' }), {
      ...response,
      bodyText: 'not json',
    });
    assert.equal(badResult.status, 'error');
    assert.equal(badResult.error, 'hooks.invalidJson');

    const nullResult = await run(postHook, context, makeRequest({ id: 'req_main' }), {
      ...response,
      bodyText: null,
    });
    assert.equal(nullResult.status, 'error');
    assert.equal(nullResult.error, 'hooks.noJsonBody');
  });

  await scenario('request hook · runs the target and extracts into env', async () => {
    const target = makeRequest({
      id: 'req_token',
      method: 'GET',
      url: '{{baseUrl}}/token',
      headers: [{ key: 'Accept', value: 'application/json', enabled: true }],
    });
    const context = harness([target]);
    const hook = makeHook({
      id: 'hook_login',
      name: 'Login',
      type: 'request',
      requestId: target.id,
      extractions: [
        { jsonPath: '$.token', variable: 'authToken', secret: true },
        { jsonPath: '$.user.id', variable: 'userId', secret: false },
      ],
    });

    const result = await run(hook, context, makeRequest({ id: 'req_main' }));

    assert.equal(result.status, 'ok');
    assert.match(result.message ?? '', /200/);
    assert.deepEqual(sent, [
      {
        method: 'GET',
        url: `${base}/token`,
        headers: [['Accept', 'application/json']],
        body: null,
      },
    ]);
    assert.equal(context.runtime.variables.get('authToken'), 'tok_123');
    assert.equal(context.runtime.variables.get('userId'), '7');
    assert.equal(context.runtime.secretKeys.has('authToken'), true);
    assert.deepEqual(result.writes, [
      { key: 'authToken', value: '••••', secret: true },
      { key: 'userId', value: '7', secret: false },
    ]);
  });

  await scenario('request hook · sees variables written by an earlier hook', async () => {
    const target = makeRequest({ id: 'req_token', url: '{{baseUrl}}/token' });
    const context = harness([target]);
    const login = makeHook({
      id: 'hook_login',
      name: 'Login',
      type: 'request',
      requestId: target.id,
      extractions: [{ jsonPath: '$.token', variable: 'authToken', secret: false }],
    });

    // A hook earlier in the chain wrote this variable.
    context.runtime.variables.set('baseUrl', `${base}/alt`);
    const second = await run(login, context, makeRequest({ id: 'req_main' }));

    assert.equal(second.status, 'ok');
    assert.equal(sent.length, 1);
    assert.equal(sent[0].url, `${base}/alt/token`);
    assert.equal(context.runtime.variables.get('authToken'), 'tok_123');
  });

  await scenario('request hook · transport failure and missing target fail', async () => {
    const dead = makeRequest({ id: 'req_dead', url: 'http://127.0.0.1:1/nope' });
    const context = harness([dead]);

    const unreachable = makeHook({
      id: 'hook_dead',
      name: 'Dead target',
      type: 'request',
      requestId: dead.id,
      extractions: [],
    });
    const deadResult = await run(unreachable, context, makeRequest({ id: 'req_main' }));
    assert.equal(deadResult.status, 'error');
    assert.ok(deadResult.error);

    const missing = makeHook({
      id: 'hook_missing_target',
      name: 'No target',
      type: 'request',
      requestId: null,
      extractions: [],
    });
    const missingResult = await run(missing, context, makeRequest({ id: 'req_main' }));
    assert.equal(missingResult.status, 'error');
    assert.equal(missingResult.error, 'hooks.noRequestSelected');
  });

  await scenario('oauth hook · writes a masked secret variable', async () => {
    const h = harness();
    const hook = makeHook({
      id: 'h_oauth',
      name: 'Shop OAuth token',
      type: 'oauth',
      variable: 'accessToken',
      oauth2: {
        grantType: 'client_credentials',
        tokenUrl: 'https://id.example.com/oauth2/token',
        authorizationUrl: '',
        clientId: 'client',
        clientSecret: 'secret',
        scope: 'read',
        redirectUri: 'http://127.0.0.1:53682/callback',
        redirectPort: 53682,
        clientAuth: 'client_secret_post',
        accessTokenPath: '$.data.accessToken',
        refreshTokenPath: '',
        tokenTypePath: '',
        expiresInPath: '',
      },
    });
    const result = await run(hook, h, makeRequest({ id: 'oauth_req' }));
    assert.equal(result.status, 'ok');
    assert.equal(h.runtime.variables.get('accessToken'), oauthStub.token);
    assert.ok(h.runtime.secretKeys.has('accessToken'));
    assert.deepEqual(result.writes, [{ key: 'accessToken', value: '••••', secret: true }]);
    assert.ok(!JSON.stringify(result).includes(oauthStub.token));
    assert.equal(
      h.persisted.find((update) => update.key === 'accessToken')?.secret,
      true,
    );
    assert.equal(oauthStub.calls.length, 1);
    assert.equal(oauthStub.calls[0].config.accessTokenPath, '$.data.accessToken');
    assert.equal(oauthStub.calls[0].config.grantType, 'client_credentials');
  });

  await scenario('oauth hook · authorization_code failure names the app', async () => {
    oauthStub.error = 'OAuth token is missing or expired';
    const h = harness();
    const hook = makeHook({
      id: 'h_oauth_code',
      name: 'Code token',
      type: 'oauth',
      variable: 'accessToken',
      oauth2: {
        grantType: 'authorization_code',
        tokenUrl: 'https://id.example.com/oauth2/token',
        authorizationUrl: 'https://id.example.com/oauth2/authorize',
        clientId: 'client',
        clientSecret: 'secret',
        scope: 'read',
        redirectUri: 'http://127.0.0.1:53682/callback',
        redirectPort: 53682,
        clientAuth: 'client_secret_post',
        accessTokenPath: '',
        refreshTokenPath: '',
        tokenTypePath: '',
        expiresInPath: '',
      },
    });
    const result = await run(hook, h, makeRequest({ id: 'oauth_code' }));
    assert.equal(result.status, 'error');
    assert.match(result.error ?? '', /hooks\.oauthAuthCodeHint/);
    assert.equal(h.runtime.variables.has('accessToken'), false);
  });

  await scenario('oauth hook · post timing and missing variable fail', async () => {
    const h = harness();
    const late = makeHook({
      id: 'h_late',
      name: 'Late',
      type: 'oauth',
      timing: 'post',
      variable: 'accessToken',
    });
    const lateResult = await run(late, h, makeRequest({ id: 'oauth_late' }));
    assert.equal(lateResult.status, 'error');
    const missing = makeHook({ id: 'h_novar', name: 'No var', type: 'oauth' });
    const missingResult = await run(missing, h, makeRequest({ id: 'oauth_novar' }));
    assert.equal(missingResult.status, 'error');
    assert.equal(oauthStub.calls.length, 0);
  });

  await scenario('flow · chains steps, extracts body and header, keeps variables run-scoped', async () => {
    const login = makeRequest({
      id: 'flow_login',
      url: `${base}/token`,
      hooks: [
        makeHook({
          id: 'h_token',
          name: 'Save token',
          timing: 'post',
          type: 'extract',
          extractions: [{ jsonPath: '$.token', variable: 'token', secret: false }],
        }),
      ],
    });
    const upload = makeRequest({
      id: 'flow_upload',
      method: 'POST',
      url: `${base}/upload`,
      headers: [{ key: 'X-Token', value: '{{token}}', enabled: true }],
      hooks: [
        makeHook({
          id: 'h_etag',
          name: 'Save etag',
          timing: 'post',
          type: 'extract',
          extractions: [{ jsonPath: '', header: 'ETag', variable: 'etag', secret: false }],
        }),
      ],
    });
    const echo = makeRequest({
      id: 'flow_echo',
      url: `${base}/echo`,
      headers: [{ key: 'X-Etag', value: '{{etag}}', enabled: true }],
    });
    const environment = makeEnvironment([
      { key: 'baseUrl', value: base, enabled: true, secret: false },
    ]);
    const data = {
      workspace: { id: 'ws_flow' },
      tree: [{ type: 'folder', id: 'dir', name: 'Flows', children: [login, upload, echo] }],
      environments: [environment],
      history: [],
      hooks: [],
      dataDir: '',
    } as unknown as WorkspaceData;
    const updates: FlowRunState[] = [];
    const result = await runFlow({
      flow: {
        type: 'flow',
        id: 'flow_test',
        name: 'Chain',
        steps: [
          { requestId: 'flow_login' },
          { requestId: 'flow_upload' },
          { requestId: 'flow_echo' },
        ],
        order: 1,
        createdAt: '',
        relPath: '',
      },
      data,
      environment,
      defaults: harness().runtime.defaults,
      workspaceId: 'ws_flow',
      onUpdate: (state) => updates.push(state),
    });
    assert.equal(result.status, 'ok');
    assert.deepEqual(result.steps.map((step) => step.status), ['ok', 'ok', 'ok']);
    assert.equal(result.variables.token, 'tok_123');
    assert.equal(result.variables.etag, '"etag_1"');
    assert.equal(
      sent[2].headers.find(([key]) => key.toLowerCase() === 'x-etag')?.[1],
      '"etag_1"',
    );
    assert.equal(sent[1].headers.find(([key]) => key.toLowerCase() === 'x-token')?.[1], 'tok_123');
    assert.equal(
      result.steps[1].sentRequest?.headers.find(
        (header) => header.key.toLowerCase() === 'x-token',
      )?.value,
      'tok_123',
    );
    assert.ok(result.steps[1].sentRequest?.url.endsWith('/upload'));
    assert.ok(updates.length > 1, 'run reports live updates');
  });

  await scenario('assertions · pure evaluation, built-in expressions and operators', async () => {
    const response = jsonResponse({
      code: 0,
      data: { status: 'PAID', items: [{ id: 1 }, { id: 2 }] },
    });
    const variables = new Map([['expected', 'PAID']]);
    const make = (
      expression: string,
      operator: 'exists' | 'equals' | 'contains' | 'gt' | 'lt' | 'matches' | 'notExists',
      expected = '',
    ) => ({
      id: 'ast_1',
      name: 'check',
      enabled: true,
      expression,
      operator,
      expected,
    });
    const runs = evaluateAssertions(
      [
        make('status', 'equals', '200'),
        make('duration', 'lt', '100'),
        make('size', 'gt', '0'),
        make('contentType', 'contains', 'json'),
        make('text', 'contains', 'PAID'),
        make('header("content-type")', 'contains', 'json'),
        make('json("$.code")', 'equals', '0'),
        make('json("$.data.status")', 'equals', '{{expected}}'),
        make('json("$.data.status")', 'equals', 'PENDING'),
        make('json("$.data.items[*].id")', 'contains', '2'),
        make('length(json("$.data.items"))', 'equals', '2'),
        make('json("$.missing")', 'notExists'),
        { ...make('json("$.code")', 'equals', '0'), enabled: false },
      ],
      response,
      variables,
    );
    assert.deepEqual(
      runs.map((run) => run.status),
      ['ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'failed', 'ok', 'ok', 'ok', 'skipped'],
    );
    assert.equal(runs[7].expression, 'json("$.data.status") equals "PAID"');
    assert.deepEqual([...variables], [['expected', 'PAID']]);
    assert.throws(() => parseExpression('length(status)'), /length\(\)/);
    assert.throws(() => parseExpression('json("$.code"'), /expected|unterminated/);
  });

  await scenario('flow · assertion failure fails the step and skips the rest', async () => {
    const first = makeRequest({
      id: 'flow_assert',
      url: `${base}/token`,
      assertions: [
        {
          id: 'ast_ok',
          name: 'has token',
          enabled: true,
          expression: 'json("$.token")',
          operator: 'exists',
          expected: '',
        },
        {
          id: 'ast_fail',
          name: 'status is PAID',
          enabled: true,
          expression: 'json("$.status")',
          operator: 'equals',
          expected: 'PAID',
        },
        {
          id: 'ast_off',
          name: 'disabled',
          enabled: false,
          expression: 'status',
          operator: 'equals',
          expected: '200',
        },
      ],
    });
    const second = makeRequest({ id: 'flow_after_assert', url: `${base}/echo` });
    const environment = makeEnvironment([
      { key: 'baseUrl', value: base, enabled: true, secret: false },
    ]);
    const data = {
      workspace: { id: 'ws_flow' },
      tree: [{ type: 'folder', id: 'dir', name: 'Flows', children: [first, second] }],
      environments: [environment],
      history: [],
      hooks: [],
      dataDir: '',
    } as unknown as WorkspaceData;
    const result = await runFlow({
      flow: {
        type: 'flow',
        id: 'flow_assert_fail',
        name: 'Assertions',
        steps: [{ requestId: 'flow_assert' }, { requestId: 'flow_after_assert' }],
        order: 1,
        createdAt: '',
        relPath: '',
      },
      data,
      environment,
      defaults: harness().runtime.defaults,
      workspaceId: 'ws_flow',
      onUpdate: () => {},
    });
    assert.equal(result.status, 'failed');
    assert.deepEqual(result.steps.map((step) => step.status), ['failed', 'skipped']);
    assert.equal(sent.length, 1);
    assert.deepEqual(
      result.steps[0].assertions.map((run) => run.status),
      ['ok', 'failed', 'skipped'],
    );
    assert.match(result.steps[0].error ?? '', /status is PAID/);
  });

  await scenario('flow · continue mode keeps running after an assertion failure', async () => {
    const first = makeRequest({
      id: 'flow_assert_continue',
      url: `${base}/token`,
      assertions: [
        {
          id: 'ast_fail',
          name: 'status is PAID',
          enabled: true,
          expression: 'json("$.status")',
          operator: 'equals',
          expected: 'PAID',
        },
      ],
    });
    const second = makeRequest({ id: 'flow_after_continue', url: `${base}/echo` });
    const environment = makeEnvironment([
      { key: 'baseUrl', value: base, enabled: true, secret: false },
    ]);
    const data = {
      workspace: { id: 'ws_flow' },
      tree: [{ type: 'folder', id: 'dir', name: 'Flows', children: [first, second] }],
      environments: [environment],
      history: [],
      hooks: [],
      dataDir: '',
    } as unknown as WorkspaceData;
    const result = await runFlow({
      flow: {
        type: 'flow',
        id: 'flow_assert_continue_run',
        name: 'Assertions continue',
        steps: [{ requestId: 'flow_assert_continue' }, { requestId: 'flow_after_continue' }],
        order: 1,
        createdAt: '',
        relPath: '',
      },
      data,
      environment,
      defaults: harness().runtime.defaults,
      workspaceId: 'ws_flow',
      runMode: 'continue',
      onUpdate: () => {},
    });
    assert.equal(result.status, 'failed');
    assert.equal(result.runMode, 'continue');
    assert.deepEqual(result.steps.map((step) => step.status), ['failed', 'ok']);
    assert.equal(sent.length, 2);
    assert.deepEqual(
      result.steps[0].assertions.map((run) => run.status),
      ['failed'],
    );
    assert.match(result.steps[0].error ?? '', /status is PAID/);
  });

  await scenario('flow · a missing extraction fails its step and skips the rest', async () => {
    const first = makeRequest({
      id: 'flow_fail',
      url: `${base}/token`,
      hooks: [
        makeHook({
          id: 'h_missing',
          name: 'Expect missing',
          timing: 'post',
          type: 'extract',
          extractions: [{ jsonPath: '$.nope', variable: 'missing', secret: false }],
        }),
      ],
    });
    const second = makeRequest({ id: 'flow_next', url: `${base}/echo` });
    const environment = makeEnvironment([
      { key: 'baseUrl', value: base, enabled: true, secret: false },
    ]);
    const data = {
      workspace: { id: 'ws_flow' },
      tree: [{ type: 'folder', id: 'dir', name: 'Flows', children: [first, second] }],
      environments: [environment],
      history: [],
      hooks: [],
      dataDir: '',
    } as unknown as WorkspaceData;
    const result = await runFlow({
      flow: {
        type: 'flow',
        id: 'flow_fail',
        name: 'Broken',
        steps: [{ requestId: 'flow_fail' }, { requestId: 'flow_next' }],
        order: 1,
        createdAt: '',
        relPath: '',
      },
      data,
      environment,
      defaults: harness().runtime.defaults,
      workspaceId: 'ws_flow',
      onUpdate: () => {},
    });
    assert.equal(result.status, 'failed');
    assert.deepEqual(result.steps.map((step) => step.status), ['failed', 'skipped']);
    assert.equal(sent.length, 1);
  });

  await scenario('delay · waits and reports the duration', async () => {
    const context = harness();
    const draft = makeRequest({ id: 'req_delay', url: `${base}/echo` });
    const hook = makeHook({ id: 'hook_delay', name: 'Throttle', type: 'delay', delayMs: 30 });
    const started = performance.now();
    const result = await run(hook, context, draft);
    assert.equal(result.status, 'ok');
    assert.equal(result.message, 'hooks.log.waited ms=30');
    assert.ok(performance.now() - started >= 25);
    assert.ok(result.durationMs >= 25);
  });

  await scenario('delay · cancelling during the wait stops it early', async () => {
    const context = harness();
    const draft = makeRequest({ id: 'req_delay', url: `${base}/echo` });
    const hook = makeHook({ id: 'hook_delay', name: 'Throttle', type: 'delay', delayMs: 5000 });
    let cancelled = false;
    setTimeout(() => {
      cancelled = true;
    }, 30);
    const started = performance.now();
    const result = await executeHook({
      hook,
      global: false,
      timing: 'pre',
      runtime: context.runtime,
      draft,
      lifecycleStart: performance.now(),
      isCancelled: () => cancelled,
    });
    assert.equal(result.status, 'ok');
    assert.equal(result.message, 'hooks.delayCancelled');
    assert.ok(performance.now() - started < 2000);
  });

  await scenario('set pre · writes literals and interpolations in order', async () => {
    const context = harness();
    context.runtime.variables.set('ver', '2');
    const draft = makeRequest({ id: 'req_set', url: `${base}/echo` });
    const hook = makeHook({
      id: 'hook_set',
      name: 'Set vars',
      type: 'set',
      variables: [
        { key: 'debug', value: 'true', secret: false },
        { key: 'apiVersion', value: 'v{{ver}}', secret: false },
        { key: 'chain', value: '{{debug}}-x', secret: false },
        { key: 'signKey', value: '{{token}}', secret: true },
        { key: '   ', value: 'dropped', secret: false },
      ],
    });
    const result = await run(hook, context, draft);
    assert.equal(result.status, 'ok', result.error);
    assert.deepEqual(result.writes, [
      { key: 'debug', value: 'true', secret: false },
      { key: 'apiVersion', value: 'v2', secret: false },
      { key: 'chain', value: 'true-x', secret: false },
      { key: 'signKey', value: '••••', secret: true },
    ]);
    assert.equal(context.runtime.variables.get('apiVersion'), 'v2');
    assert.equal(context.runtime.variables.get('signKey'), 'old-secret');
    assert.ok(context.runtime.secretKeys.has('signKey'));
    assert.equal(draft.url, `${base}/echo`);
  });

  await scenario('set post · an unresolved variable fails without partial writes', async () => {
    const context = harness();
    const draft = makeRequest({ id: 'req_set', url: `${base}/echo` });
    const hook = makeHook({
      id: 'hook_set',
      name: 'Set vars',
      timing: 'post',
      type: 'set',
      variables: [
        { key: 'first', value: '1', secret: false },
        { key: 'second', value: '{{missing}}', secret: false },
      ],
    });
    const result = await run(hook, context, draft, jsonResponse({ ok: true }));
    assert.equal(result.status, 'error');
    assert.match(result.error ?? '', /hooks\.unresolvedVariables/);
    assert.ok((result.error ?? '').includes('names=missing'), result.error ?? '');
    assert.equal(context.runtime.variables.has('first'), false);
    assert.deepEqual(context.persisted, []);
  });

  server.close();

  const failed = results.length;
  console.log(`\n${failed === 0 ? 'All hook scenarios passed' : `${failed} hook scenario(s) failed`}\n`);
  if (failed > 0) {
    for (const result of results) {
      console.error(`\n${result.name}`);
      console.error(result.error);
    }
    process.exitCode = 1;
  }
}

await main();