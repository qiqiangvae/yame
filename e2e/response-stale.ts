import assert from 'node:assert/strict';
import {
  isResponseStale,
  requestSignatureOf,
  signatureOfWireInput,
  type SentRequestSignature,
} from '../src/lib/responseStaleness';
import type { RequestNode, SendRequestInput } from '../src/types';

const BASE_AUTH = {
  type: 'none',
  token: '',
  username: '',
  password: '',
  key: '',
  value: '',
  addTo: 'header',
  oauth2: {
    grantType: 'client_credentials',
    tokenUrl: '',
    authorizationUrl: '',
    clientId: '',
    clientSecret: '',
    scope: '',
    redirectUri: '',
  },
} satisfies RequestNode['auth'];

function makeRequest(patch: Partial<RequestNode> = {}): RequestNode {
  return {
    type: 'request',
    id: 'req_1',
    name: 'List orders',
    method: 'GET',
    url: 'https://api.example.com/orders',
    params: [{ key: 'page', value: '1', enabled: true }],
    headers: [{ key: 'Accept', value: 'application/json', enabled: true }],
    body: { type: 'json', raw: '{"a":1}', form: [] },
    auth: BASE_AUTH,
    docs: 'internal notes',
    hooks: [],
    assertions: [],
    disabledGlobalHookIds: [],
    useCookieJar: true,
    order: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    relPath: 'requests/list-orders.yaml',
    ...patch,
  };
}

/** What `sendRequest` stores when it arms a send. */
function signatureOf(request: RequestNode): string {
  return requestSignatureOf(request);
}

// ---- the marker stays off while nothing changed -----------------------------

{
  const sent = makeRequest();
  const signature = signatureOf(sent);
  assert.equal(
    isResponseStale(signature, signatureOf({ ...sent })),
    false,
    'an untouched request is not stale',
  );
}

{
  // Renaming and editing docs change no byte of what goes on the wire; the
  // visible response is still exactly what this request would send.
  const sent = makeRequest();
  const signature = signatureOf(sent);
  assert.equal(
    isResponseStale(signature, signatureOf({ ...sent, name: 'Orders (v2)', docs: 'rewritten' })),
    false,
    'rename and docs edits do not make a response stale',
  );
}

{
  // Dragging a header re-save, or an untouched empty row, must not flap the
  // marker: blank rows are filtered out of the comparison.
  const sent = makeRequest();
  const signature = signatureOf(sent);
  assert.equal(
    isResponseStale(
      signature,
      signatureOf({
        ...sent,
        headers: [...sent.headers, { key: '', value: '', enabled: true }],
      }),
    ),
    false,
    'a blank row is not a change',
  );
}

{
  // Saving is a disk concern, not a staleness one: the same request that was
  // later saved (or that is still unsaved) has identical content.
  const sent = makeRequest();
  const signature = signatureOf(sent);
  assert.equal(
    isResponseStale(signature, signatureOf(structuredClone(sent))),
    false,
    'a save round-trip is not a change',
  );
}

// ---- the marker turns on for anything the send would do differently ---------

const stale = (patch: Partial<RequestNode>, message: string) => {
  const sent = makeRequest();
  const signature = signatureOf(sent);
  assert.equal(isResponseStale(signature, signatureOf({ ...sent, ...patch })), true, message);
};

stale({ method: 'POST' }, 'method change');
stale({ url: 'https://api.example.com/orders/2' }, 'url change');
stale(
  { params: [{ key: 'page', value: '2', enabled: true }] },
  'query param value change',
);
stale(
  {
    params: [
      { key: 'page', value: '1', enabled: true },
      { key: 'sort', value: 'asc', enabled: true },
    ],
  },
  'added query param',
);
stale(
  { headers: [{ key: 'Accept', value: 'application/json', enabled: false }] },
  'header disabled',
);
stale({ body: { type: 'json', raw: '{"a":2}', form: [] } }, 'body change');
stale({ body: { type: 'none', raw: '{"a":1}', form: [] } }, 'body type change');
stale({ useCookieJar: false }, 'cookie jar switched off');
stale({ auth: { ...BASE_AUTH, type: 'bearer', token: 'abc' } }, 'auth added');
stale(
  {
    assertions: [
      { id: 'as_1', name: 'code', enabled: true, expression: 'status', operator: 'equals', expected: '200' },
    ],
  },
  'assertion added',
);
stale({ disabledGlobalHookIds: ['hook_1'] }, 'global hook disabled');
stale(
  {
    hooks: [
      {
        id: 'hook_1',
        name: 'pre',
        enabled: true,
        timing: 'pre',
        type: 'script',
        script: 'return 1;',
        requestId: null,
        extractions: [],
        continueOnError: false,
      },
    ],
  },
  'hook added',
);

{
  // Disabling a global hook is order-independent; the list is compared sorted.
  const sent = makeRequest({ disabledGlobalHookIds: ['b', 'a'] });
  const signature = signatureOf(sent);
  assert.equal(
    isResponseStale(signature, signatureOf({ ...sent, disabledGlobalHookIds: ['a', 'b'] })),
    false,
    'disabled hook order is not a change',
  );
}

// ---- absent evidence never claims staleness ---------------------------------

assert.equal(isResponseStale(undefined, signatureOf(makeRequest())), false);
assert.equal(isResponseStale(null, signatureOf(makeRequest())), false);
assert.equal(isResponseStale(signatureOf(makeRequest()), null), false);
assert.equal(isResponseStale(signatureOf(makeRequest()), undefined), false);

// ---- the wire fallback (snapshot replays, flow steps) -----------------------

{
  const sent = makeRequest();
  const input: SendRequestInput = {
    requestId: 'req_1',
    method: 'GET',
    url: 'https://api.example.com/orders?page=1',
    headers: [{ key: 'Accept', value: 'application/json', enabled: true }],
    body: { kind: 'json', raw: '{"a":1}', form: [] },
    timeoutMs: 30000,
    followRedirects: true,
    maxRedirects: 5,
    verifyTls: true,
    useCookieJar: true,
  };
  const wire = signatureOfWireInput(input);
  // The wire input already merged params into the URL and dropped auth, so it
  // has to be compared against the same shape, never against the editor's.
  assert.equal(isResponseStale(wire, wire), false, 'wire signature is self-consistent');
  assert.equal(
    isResponseStale(wire, signatureOf(sent)),
    true,
    'a wire signature never silently equals a template signature',
  );
  assert.equal(
    isResponseStale(
      wire,
      signatureOfWireInput({ ...input, headers: [{ key: 'Accept', value: 'text/html', enabled: true }] }),
    ),
    true,
    'a resolved header change is caught on the wire path too',
  );
}

{
  // `SentRequestSignature` is structural: storing the live request node is the
  // price-free way to capture it, and it must satisfy the type as written.
  const captured: SentRequestSignature = makeRequest();
  assert.equal(typeof serialize(captured), 'string');
}

function serialize(value: SentRequestSignature): string {
  return JSON.stringify(value);
}

console.log('response staleness ok');