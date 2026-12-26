/// <reference lib="webworker" />
/**
 * Isolated JavaScript runtime for hook scripts.
 *
 * The worker only exposes the `ym` object; scripts have no filesystem, DOM or
 * network access (network globals are removed before the script runs). The
 * host creates a fresh worker for every hook execution and terminates it after
 * the result or a timeout.
 */

import type {
  ScriptEnvWrite,
  ScriptHeader,
  ScriptInput,
  ScriptOutput,
} from './hookProtocol';

const scope = self as unknown as DedicatedWorkerGlobalScope;

/** Hook scripts are untrusted code: remove every network entry point first. */
function lockdownNetwork(): void {
  const global = globalThis as unknown as Record<string, unknown>;
  for (const name of [
    'fetch',
    'XMLHttpRequest',
    'WebSocket',
    'EventSource',
    'WebTransport',
    'importScripts',
    'Worker',
    'SharedWorker',
  ]) {
    try {
      Object.defineProperty(global, name, {
        value: undefined,
        writable: false,
        configurable: false,
      });
    } catch {
      global[name] = undefined;
    }
  }
  try {
    Object.defineProperty(Navigator.prototype, 'sendBeacon', {
      value: undefined,
      configurable: false,
    });
  } catch {
    // Best effort: CSP connect-src also blocks outbound requests.
  }
}

lockdownNetwork();

function formatLog(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

class HeaderBag {
  private values = new Map<string, { name: string; value: string }>();

  constructor(headers: ScriptHeader[]) {
    for (const header of headers) {
      if (!header.enabled || !header.key.trim()) continue;
      const lower = header.key.trim().toLowerCase();
      this.values.set(lower, { name: header.key.trim(), value: header.value });
    }
  }

  get(name: string): string | undefined {
    return this.values.get(name.toLowerCase())?.value;
  }

  has(name: string): boolean {
    return this.values.has(name.toLowerCase());
  }

  set(name: string, value: unknown): this {
    const key = String(name).trim();
    if (!key) return this;
    const lower = key.toLowerCase();
    const existing = this.values.get(lower);
    this.values.set(lower, { name: existing?.name ?? key, value: String(value ?? '') });
    return this;
  }

  delete(name: string): boolean {
    return this.values.delete(name.toLowerCase());
  }

  entries(): [string, string][] {
    return [...this.values.values()].map((entry) => [entry.name, entry.value]);
  }

  toJSON(): Record<string, string> {
    return Object.fromEntries(this.entries());
  }
}

function mergeHeaders(original: ScriptHeader[], bag: HeaderBag): ScriptHeader[] {
  const seen = new Set<string>();
  const output: ScriptHeader[] = [];

  for (const header of original) {
    const key = header.key.trim();
    if (!key) continue;
    if (!header.enabled) {
      output.push(header);
      continue;
    }
    const lower = key.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    const value = bag.get(key);
    if (value === undefined) continue;
    output.push({ ...header, key, value, enabled: true });
  }

  for (const [name, value] of bag.entries()) {
    const lower = name.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    output.push({ key: name, value, enabled: true });
  }

  return output;
}

scope.onmessage = async (event: MessageEvent<ScriptInput>) => {
  const input = event.data;
  const logs: string[] = [];
  const envSets = new Map<string, ScriptEnvWrite>();
  const envUnsets = new Set<string>();
  const variables: Record<string, string> = { ...input.variables };
  const secretKeys = new Set(input.secretKeys ?? []);

  const headers = new HeaderBag(input.request?.headers ?? []);
  const request = input.request
    ? {
        method: input.request.method,
        url: input.request.url,
        body: input.request.body,
        headers,
      }
    : null;

  const pushLog = (level: string, args: unknown[]) => {
    const prefix = level === 'log' ? '' : `[${level}] `;
    logs.push(prefix + args.map(formatLog).join(' '));
  };

  const ym = {
    env: {
      get(name: string): string | undefined {
        const key = String(name);
        return variables[key];
      },
      set(name: string, value: unknown, options?: { secret?: boolean }): void {
        const key = String(name).trim();
        if (!key) return;
        const text = value === undefined || value === null ? '' : String(value);
        const secret = options?.secret ?? secretKeys.has(key);
        if (secret) secretKeys.add(key);
        else secretKeys.delete(key);
        variables[key] = text;
        envUnsets.delete(key);
        envSets.set(key, { key, value: text, secret });
      },
      unset(name: string): void {
        const key = String(name).trim();
        if (!key) return;
        delete variables[key];
        envSets.delete(key);
        envUnsets.add(key);
      },
    },
    request: request
      ? {
          get method() {
            return request.method;
          },
          set method(value: string) {
            request.method = String(value ?? '').toUpperCase();
          },
          get url() {
            return request.url;
          },
          set url(value: string) {
            request.url = String(value ?? '');
          },
          get body() {
            return request.body;
          },
          set body(value: string) {
            request.body = String(value ?? '');
          },
          headers,
        }
      : undefined,
    response: input.response
      ? {
          status: input.response.status,
          statusText: input.response.statusText,
          headers: Object.fromEntries(input.response.headers),
          bodyText: input.response.bodyText,
          timeMs: input.response.timeMs,
          json(): unknown {
            return JSON.parse(input.response?.bodyText ?? 'null');
          },
        }
      : undefined,
    variables: { ...variables },
    console: {
      log: (...args: unknown[]) => pushLog('log', args),
      warn: (...args: unknown[]) => pushLog('warn', args),
      error: (...args: unknown[]) => pushLog('error', args),
    },
  };

  try {
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    const AsyncFunction = Object.getPrototypeOf(async function () {})
      .constructor as new (...args: string[]) => (...args: unknown[]) => Promise<unknown>;
    const run = new AsyncFunction('ym', input.code);
    await run(ym);
    const output: ScriptOutput = {
      ok: true,
      logs,
      envSets: [...envSets.values()],
      envUnsets: [...envUnsets],
      request: request
        ? {
            method: request.method,
            url: request.url,
            body: request.body,
            headers: mergeHeaders(input.request?.headers ?? [], headers),
          }
        : undefined,
    };
    scope.postMessage(output);
  } catch (error) {
    const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
    const output: ScriptOutput = {
      ok: false,
      error: message,
      logs,
      envSets: [],
      envUnsets: [],
    };
    scope.postMessage(output);
  }
};