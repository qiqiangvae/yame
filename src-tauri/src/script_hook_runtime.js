/**
 * Hook script runtime, embedded into the app and the CLI through QuickJS.
 *
 * This is the single implementation of the `ym` surface: the Rust host builds
 * a fresh QuickJS runtime + context per execution, evaluates this file, then
 * hands it a JSON `ScriptInput` through `__yameStart` and drains the job queue
 * until `__yameDone` is set. Everything the script can touch is defined here;
 * QuickJS itself provides no timers, filesystem, DOM or network, so the only
 * globals a script can reach beyond the language are the ones below.
 *
 * The protocol objects are `src/lib/hookProtocol.ts` (mirrored by the serde
 * types in `script_hook.rs`): input `{code, variables, secretKeys, request,
 * response}`, output `{ok, error?, logs, envSets, envUnsets, request?}`.
 */

function formatLog(value) {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch (error) {
    return String(value);
  }
}

class HeaderBag {
  constructor(headers) {
    this.values = new Map();
    for (const header of headers) {
      if (!header.enabled || !header.key.trim()) continue;
      const lower = header.key.trim().toLowerCase();
      this.values.set(lower, { name: header.key.trim(), value: header.value });
    }
  }

  get(name) {
    const entry = this.values.get(String(name).toLowerCase());
    return entry === undefined ? undefined : entry.value;
  }

  has(name) {
    return this.values.has(String(name).toLowerCase());
  }

  set(name, value) {
    const key = String(name).trim();
    if (!key) return this;
    const lower = key.toLowerCase();
    const existing = this.values.get(lower);
    this.values.set(lower, {
      name: existing === undefined ? key : existing.name,
      value: String(value === undefined || value === null ? '' : value),
    });
    return this;
  }

  delete(name) {
    return this.values.delete(String(name).toLowerCase());
  }

  entries() {
    const output = [];
    for (const entry of this.values.values()) {
      output.push([entry.name, entry.value]);
    }
    return output;
  }

  toJSON() {
    const output = {};
    for (const [name, value] of this.entries()) output[name] = value;
    return output;
  }
}

/**
 * Rebuilds the outgoing header list from the original headers plus the bag:
 * original order and descriptions are kept, names are de-duplicated
 * case-insensitively, bag-only headers are appended, and disabled headers are
 * passed through untouched.
 */
function mergeHeaders(original, bag) {
  const seen = new Set();
  const output = [];

  for (const header of original) {
    const key = String(header.key).trim();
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
    const merged = { ...header, key, value, enabled: true };
    output.push(merged);
  }

  for (const [name, value] of bag.entries()) {
    const lower = name.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    output.push({ key: name, value, enabled: true });
  }

  return output;
}

/** `error.stack ?? error.message`, in the shape a V8 stack has. */
function errorText(error) {
  if (!(error instanceof Error)) return String(error);
  const head = error.message ? `${error.name}: ${error.message}` : String(error.name || 'Error');
  const stack = error.stack;
  if (typeof stack !== 'string' || !stack) return head;
  return stack.indexOf(head) >= 0 ? stack : `${head}\n${stack}`;
}

async function yameRun(input) {
  const logs = [];
  const envSets = new Map();
  const envUnsets = new Set();
  const variables = { ...input.variables };
  const secretKeys = new Set(input.secretKeys || []);
  // Variables read while unset; a failure message names them so a missing
  // pre-hook write is not mistaken for a bad signature.
  const missingReads = new Set();

  const headers = new HeaderBag(input.request ? input.request.headers : []);
  const request = input.request
    ? {
        method: input.request.method,
        url: input.request.url,
        body: input.request.body,
        headers,
      }
    : null;

  const pushLog = (level, args) => {
    const prefix = level === 'log' ? '' : `[${level}] `;
    logs.push(prefix + args.map(formatLog).join(' '));
  };

  const ym = {
    env: {
      get(name) {
        const key = String(name);
        if (!(key in variables)) missingReads.add(key);
        return variables[key];
      },
      set(name, value, options) {
        const key = String(name).trim();
        if (!key) return;
        const text = value === undefined || value === null ? '' : String(value);
        const explicit = options ? options.secret : undefined;
        const secret = explicit === undefined || explicit === null ? secretKeys.has(key) : explicit;
        if (secret) secretKeys.add(key);
        else secretKeys.delete(key);
        variables[key] = text;
        envUnsets.delete(key);
        envSets.set(key, { key, value: text, secret });
      },
      unset(name) {
        const key = String(name).trim();
        if (!key) return;
        delete variables[key];
        secretKeys.delete(key);
        envSets.delete(key);
        envUnsets.add(key);
      },
    },
    request: request
      ? {
          get method() {
            return request.method;
          },
          set method(value) {
            request.method = String(value === undefined || value === null ? '' : value).toUpperCase();
          },
          get url() {
            return request.url;
          },
          set url(value) {
            request.url = String(value === undefined || value === null ? '' : value);
          },
          get body() {
            return request.body;
          },
          set body(value) {
            request.body = String(value === undefined || value === null ? '' : value);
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
          json() {
            const body = input.response ? input.response.bodyText : null;
            return JSON.parse(body === undefined || body === null ? 'null' : body);
          },
        }
      : undefined,
    variables: { ...variables },
    console: {
      log(...args) {
        pushLog('log', args);
      },
      warn(...args) {
        pushLog('warn', args);
      },
      error(...args) {
        pushLog('error', args);
      },
    },
  };

  try {
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    const run = new AsyncFunction('ym', input.code);
    await run(ym);
    return {
      ok: true,
      logs,
      envSets: [...envSets.values()],
      envUnsets: [...envUnsets],
      request: request
        ? {
            method: request.method,
            url: request.url,
            body: request.body,
            headers: mergeHeaders(input.request ? input.request.headers : [], headers),
          }
        : undefined,
    };
  } catch (error) {
    const hint = missingReads.size
      ? `\nMissing variables: ${[...missingReads].join(', ')}`
      : '';
    return {
      ok: false,
      error: errorText(error) + hint,
      logs,
      envSets: [],
      envUnsets: [],
    };
  }
}

/**
 * Host entry point: starts the script and reports completion through the
 * `__yameDone` / `__yameResult` / `__yameError` globals, so the host only has
 * to pump the job queue and read one string back.
 */
globalThis.__yameStart = function (inputJson) {
  globalThis.__yameDone = false;
  globalThis.__yameResult = undefined;
  globalThis.__yameError = undefined;
  const finish = (value) => {
    globalThis.__yameResult = JSON.stringify(value);
    globalThis.__yameDone = true;
  };
  const fail = (error) => {
    globalThis.__yameError = errorText(error);
    globalThis.__yameDone = true;
  };
  try {
    yameRun(JSON.parse(inputJson)).then(finish, fail);
  } catch (error) {
    fail(error);
  }
};
