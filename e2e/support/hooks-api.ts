/**
 * Node stand-in for `src/api.ts` used by the hook tests. `api.sendRequest`
 * performs a real fetch against the test's local mock server; the script
 * sandbox is Rust/QuickJS and cannot run under Node, so `api.runScriptHook`
 * answers from a preset `ScriptOutput` (see `scriptStub`).
 */
import type { ScriptInput, ScriptOutput } from '../../src/lib/hookProtocol';
import type {
  HttpResponse,
  OAuthRequestInput,
  OAuthToken,
  SendRequestInput,
} from '../../src/types';

export interface SentRequest {
  method: string;
  url: string;
  headers: [string, string][];
  body: string | null;
}

export const sent: SentRequest[] = [];

/** OAuth stub: records calls and can fail like the Rust token command. */
export const oauthStub = {
  token: 'e2e-oauth-token',
  error: null as string | null,
  calls: [] as OAuthRequestInput[],
};

/** Script stub: the test sets the ScriptOutput the sandbox would return. */
export const scriptStub = {
  output: null as ScriptOutput | null,
  calls: [] as ScriptInput[],
};

export function resetScript(): void {
  scriptStub.output = null;
  scriptStub.calls.length = 0;
}

export function resetOAuth(): void {
  oauthStub.error = null;
  oauthStub.calls.length = 0;
}

export function resetSent(): void {
  sent.length = 0;
}

function requestBody(input: SendRequestInput): string | undefined {
  return input.body.kind === 'none' ? undefined : (input.body.raw ?? '');
}

export const api = {
  async runScriptHook(input: ScriptInput): Promise<ScriptOutput> {
    scriptStub.calls.push(input);
    if (!scriptStub.output) {
      throw new Error('scriptStub has no preset ScriptOutput for this scenario');
    }
    return scriptStub.output;
  },

  async oauthEnsureToken(input: OAuthRequestInput): Promise<OAuthToken> {
    oauthStub.calls.push(input);
    if (oauthStub.error) throw new Error(oauthStub.error);
    return {
      accessToken: oauthStub.token,
      refreshToken: null,
      tokenType: 'Bearer',
      expiresAt: Date.now() + 3_600_000,
      scope: null,
    };
  },

  async sendRequest(
    _workspaceId: string | null,
    _requestName: string | null,
    _environmentName: string | null,
    input: SendRequestInput,
  ): Promise<{ response: HttpResponse; history: null }> {
    const started = Date.now();
    const headers = input.headers
      .filter((header) => header.enabled)
      .map((header) => [header.key, header.value] as [string, string]);
    const body = requestBody(input);
    sent.push({ method: input.method, url: input.url, headers, body: body ?? null });

    const response = await fetch(input.url, { method: input.method, headers, body });
    const text = await response.text();
    return {
      response: {
        requestId: input.requestId,
        ok: response.ok,
        status: response.status,
        statusText: response.statusText,
        httpVersion: 'HTTP/1.1',
        headers: [...response.headers],
        bodyText: text,
        bodyBase64: null,
        contentType: response.headers.get('content-type'),
        size: Buffer.byteLength(text),
        timeMs: Date.now() - started,
        headerTimeMs: 0,
        finalUrl: input.url,
        truncated: false,
        cookies: [],
        error: null,
      },
      history: null,
    };
  },
};