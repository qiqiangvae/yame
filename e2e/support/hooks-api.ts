/**
 * Node stand-in for `src/api.ts` used by the hook tests. hooks.ts only calls
 * `api.sendRequest`, so the stub keeps the same contract and performs a real
 * fetch against the test's local mock server.
 */
import type { HttpResponse, SendRequestInput } from '../../src/types';

export interface SentRequest {
  method: string;
  url: string;
  headers: [string, string][];
  body: string | null;
}

export const sent: SentRequest[] = [];

export function resetSent(): void {
  sent.length = 0;
}

function requestBody(input: SendRequestInput): string | undefined {
  return input.body.kind === 'none' ? undefined : (input.body.raw ?? '');
}

export const api = {
  async sendRequest(
    _workspaceId: string | null,
    _requestName: string | null,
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