import type {
  Assertion,
  AuthConfig,
  Hook,
  KeyValue,
  RequestBody,
  RequestNode,
} from '../types';

/**
 * The request as it stood at the instant a send was armed.
 *
 * Captured before any hook runs, so it isolates the one thing the staleness
 * marker is about: did the *user* change the request after sending it. Resolved
 * values are deliberately absent — they are the wire's view of the request, and
 * an environment switch or a hook rewriting headers must not read as an edit.
 */
export interface SentRequestSignature {
  method: string;
  url: string;
  params: KeyValue[];
  headers: KeyValue[];
  body: RequestBody;
  auth: AuthConfig | null;
  useCookieJar?: boolean;
  hooks: Hook[];
  assertions: Assertion[];
  disabledGlobalHookIds: string[];
}

/**
 * Rows blank in every field are invisible in the editor too, so a stray empty
 * row left behind by a Backspace is not a change worth flagging.
 */
function keyValues(list: KeyValue[] | undefined): string {
  return JSON.stringify(
    (list ?? [])
      .filter((item) => `${item.key ?? ''}${item.value ?? ''}`.trim().length > 0)
      .map((item) => [item.enabled !== false, item.key ?? '', item.value ?? '']),
  );
}

function formFields(list: RequestBody['form'] | undefined): string {
  return JSON.stringify(
    (list ?? [])
      .filter(
        (item) =>
          `${item.key ?? ''}${item.value ?? ''}${item.filePath ?? ''}`.trim().length > 0,
      )
      .map((item) => [
        item.enabled !== false,
        item.key ?? '',
        item.value ?? '',
        item.type ?? 'text',
        item.filePath ?? '',
        item.fileName ?? '',
      ]),
  );
}

/**
 * Everything a user can edit on a request, in a stable string form.
 *
 * Order matters for params/headers (it is the sent order) but not for the
 * disabled-global-hook list, which is compared sorted. Names, docs and hook
 * scripts are not behaviour-bearing for the response, so a rename does not make
 * a visible response stale.
 */
export function serializeRequestSignature(
  request: SentRequestSignature,
): string {
  const body = request.body;
  return JSON.stringify([
    request.method,
    request.url,
    keyValues(request.params),
    keyValues(request.headers),
    JSON.stringify(
      (request.hooks ?? []).map((hook) => [
        hook.id,
        hook.enabled !== false,
        hook.timing,
        hook.script ?? '',
      ]),
    ),
    JSON.stringify(
      (request.assertions ?? []).map((item) => [
        item.id,
        item.enabled !== false,
        item.expression,
        item.expected ?? '',
      ]),
    ),
    JSON.stringify([...(request.disabledGlobalHookIds ?? [])].sort()),
    JSON.stringify([
      body.type,
      body.type === 'none' ? '' : (body.raw ?? ''),
      formFields(body.form),
      body.filePath ?? '',
      body.fileName ?? '',
    ]),
    // The jar switch decides whether cookies ride along, so flipping it makes a
    // visible response out of date even though no field was typed into.
    request.useCookieJar !== false,
    // Auth keeps its secrets: the value never leaves this module and is never
    // rendered, so masking here would only weaken the check.
    JSON.stringify(request.auth ?? null),
  ]);
}

export function requestSignatureOf(request: RequestNode): string {
  return serializeRequestSignature(request);
}

/**
 * The wire's resolved request expressed in the same shape, for sends that never
 * captured a signature (a snapshot replay before this change, or a flow step).
 */
export function signatureOfWireInput(
  input: import('../types').SendRequestInput,
): string {
  return serializeRequestSignature({
    method: input.method,
    url: input.url,
    // The wire has already merged params into `url`, so the remaining header
    // list is the whole editable surface it still exposes.
    params: [],
    headers: input.headers,
    body: {
      type: input.body.kind,
      raw: input.body.raw ?? '',
      form: input.body.form,
      filePath: input.body.filePath,
      fileName: input.body.fileName,
    },
    auth: null,
    useCookieJar: input.useCookieJar !== false,
    hooks: [],
    assertions: [],
    disabledGlobalHookIds: [],
  });
}

/**
 * True when the request was edited after its response arrived — the condition
 * behind the muted "out of date" marker (F6).
 *
 * Deliberately *not* `dirty[tabId]`: that flag means "not saved yet", and stays
 * true for a request that was only renamed or that is still being written to
 * disk, and goes false on a save that changed nothing about the response.
 * Staleness is a different question, so it gets its own comparison against the
 * snapshot taken at send time.
 *
 * A missing snapshot (a tab whose response predates the signature, or one sent
 * outside this tab) answers `false`: never claim a response is out of date
 * without evidence.
 */
export function isResponseStale(
  sentSignature: string | undefined | null,
  currentSignature: string | null | undefined,
): boolean {
  if (!sentSignature || !currentSignature) return false;
  return sentSignature !== currentSignature;
}