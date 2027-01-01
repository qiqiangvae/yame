import { api } from '../api';
import { t } from '../i18n';
import type {
  Environment,
  EnvironmentVariableUpdate,
  Hook,
  HookExtraction,
  HookRun,
  HookTiming,
  HttpResponse,
  RequestDefaults,
  RequestNode,
} from '../types';
import {
  buildWireRequest,
  interpolate,
  resolveOAuthAuthInput,
  resolveOAuthConfigInput,
  secretVariableKeys,
} from './wire';
import { normalizeOAuth2Config } from './auth';
import { queryJsonPath, stringifyJsonValue } from './jsonpath';
import { MASK } from './mask';
import type { ScriptRequest, ScriptResponse } from './hookProtocol';

export interface HookRuntime {
  workspaceId: string;
  environment: Environment | null;
  defaults: RequestDefaults;
  allRequests: RequestNode[];
  variables: Map<string, string>;
  secretKeys: Set<string>;
  persist: (updates: EnvironmentVariableUpdate[]) => Promise<void>;
}

/** Upper bound for a `delay` hook, in milliseconds (10 minutes). */
export const MAX_DELAY_MS = 600_000;

export interface OrderedHook {
  hook: Hook;
  global: boolean;
}

/** Enabled variables from an environment, in declaration order. */
export function environmentVariables(
  environment: Environment | null | undefined,
): Map<string, string> {
  const map = new Map<string, string>();
  if (!environment) return map;
  for (const variable of environment.variables) {
    if (!variable.enabled || !variable.key) continue;
    map.set(variable.key, variable.value);
  }
  return map;
}

export { secretVariableKeys };

export function environmentForWire(runtime: HookRuntime): Environment | null {
  if (!runtime.environment) return null;
  return {
    ...runtime.environment,
    variables: [...runtime.variables].map(([key, value]) => ({
      key,
      value,
      enabled: true,
      secret: runtime.secretKeys.has(key),
    })),
  };
}

/**
 * Workspace hooks wrap request hooks: pre runs global first, post runs the
 * request's own hooks first. A request can opt out of individual global hooks.
 */
export function orderedHooks(
  globalHooks: Hook[],
  requestHooks: Hook[],
  timing: HookTiming,
  disabledGlobalHookIds: string[],
): OrderedHook[] {
  const disabled = new Set(disabledGlobalHookIds);
  const globals = globalHooks
    .filter((hook) => hook.timing === timing && !disabled.has(hook.id))
    .map((hook) => ({ hook, global: true }));
  const locals = requestHooks
    .filter((hook) => hook.timing === timing)
    .map((hook) => ({ hook, global: false }));
  return timing === 'pre' ? [...globals, ...locals] : [...locals, ...globals];
}

/**
 * Moves one hook inside its own timing group. `slot` is an insertion index in
 * the pre-drag order of the hooks sharing that timing; hooks of the other
 * timing keep their array positions, so only one phase's declaration order
 * changes. Returns null when the hook stays where it is.
 */
export function reorderTimingHooks(
  hooks: Hook[],
  timing: HookTiming,
  fromId: string,
  slot: number,
): Hook[] | null {
  const positions: number[] = [];
  hooks.forEach((hook, index) => {
    if (hook.timing === timing) positions.push(index);
  });
  const from = positions.findIndex((index) => hooks[index].id === fromId);
  if (from === -1) return null;
  const target = from < slot ? slot - 1 : slot;
  if (target === from || target < 0 || target >= positions.length) return null;
  const ordered = positions.map((index) => hooks[index]);
  const [moved] = ordered.splice(from, 1);
  ordered.splice(target, 0, moved);
  const next = [...hooks];
  positions.forEach((index, order) => {
    next[index] = ordered[order];
  });
  return next;
}

/** Field-level comparison; stringify would copy the whole body twice. */
function sameRequest(a: ScriptRequest, b: ScriptRequest): boolean {
  if (a.method !== b.method || a.url !== b.url || a.body !== b.body) return false;
  if (a.headers.length !== b.headers.length) return false;
  for (let index = 0; index < a.headers.length; index += 1) {
    const left = a.headers[index];
    const right = b.headers[index];
    if (
      left.key !== right.key ||
      left.value !== right.value ||
      left.enabled !== right.enabled ||
      left.description !== right.description
    ) {
      return false;
    }
  }
  return true;
}

function requestForScript(node: RequestNode): ScriptRequest {
  return {
    method: node.method,
    url: node.url,
    body: node.body.raw ?? '',
    headers: node.headers.map((header) => ({
      key: header.key,
      value: header.value,
      enabled: header.enabled,
      description: header.description,
    })),
  };
}

function applyScriptRequest(node: RequestNode, script: ScriptRequest): void {
  node.method = (script.method || 'GET').toUpperCase();
  node.url = script.url;
  node.headers = script.headers
    .map((header) => ({
      key: header.key,
      value: header.value,
      enabled: header.enabled,
      description: header.description,
    }))
    .filter((header) => header.key.trim());
  const body = script.body ?? '';
  if (body !== (node.body.raw ?? '')) {
    node.body = {
      ...node.body,
      type: node.body.type === 'none' && body ? 'text' : node.body.type,
      raw: body,
    };
  }
}

function responseForScript(response: HttpResponse): ScriptResponse {
  return {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
    bodyText: response.bodyText ?? '',
    timeMs: response.timeMs,
  };
}

function writesSummary(writes: { key: string; value: string; secret: boolean }[]): string {
  return writes
    .slice(0, 4)
    .map((write) => `${write.key}${write.secret ? '' : ` = ${write.value}`}`)
    .join(', ');
}

function extractValues(
  extractions: HookExtraction[],
  response: HttpResponse,
): {
  writes: { key: string; value: string; secret: boolean }[];
  missing: string[];
} {
  const writes: { key: string; value: string; secret: boolean }[] = [];
  const missing: string[] = [];
  if (!extractions.length) return { writes, missing };

  let json: unknown;
  let parsed = false;
  const parseBody = () => {
    if (parsed) return json;
    parsed = true;
    const body = response.bodyText;
    if (body === null) throw new Error(t('hooks.noJsonBody'));
    try {
      json = JSON.parse(body);
    } catch {
      throw new Error(t('hooks.invalidJson'));
    }
    return json;
  };

  for (const extraction of extractions) {
    const variable = extraction.variable.trim();
    if (!variable) continue;
    const header = extraction.header?.trim();
    if (header) {
      const lower = header.toLowerCase();
      const found = response.headers.find(([key]) => key.toLowerCase() === lower);
      if (!found) {
        missing.push(header);
        continue;
      }
      writes.push({ key: variable, value: found[1], secret: extraction.secret });
      continue;
    }
    const path = extraction.jsonPath.trim();
    const result = queryJsonPath(parseBody(), path);
    if (!result.found) {
      missing.push(path || variable);
      continue;
    }
    const value =
      result.values.length === 1
        ? stringifyJsonValue(result.values[0])
        : stringifyJsonValue(result.values);
    writes.push({
      key: variable,
      value,
      secret: extraction.secret,
    });
  }

  return { writes, missing };
}

async function applyWrites(
  runtime: HookRuntime,
  writes: { key: string; value: string; secret: boolean }[],
  unsets: string[] = [],
): Promise<void> {
  const updates: EnvironmentVariableUpdate[] = [];
  for (const write of writes) {
    runtime.variables.set(write.key, write.value);
    if (write.secret) runtime.secretKeys.add(write.key);
    else runtime.secretKeys.delete(write.key);
    updates.push({
      key: write.key,
      value: write.value,
      enabled: true,
      secret: write.secret,
    });
  }
  for (const key of unsets) {
    runtime.variables.delete(key);
    runtime.secretKeys.delete(key);
    updates.push({ key, value: '', enabled: true, secret: false, remove: true });
  }
  if (updates.length) await runtime.persist(updates);
}

export interface ExecuteHookInput {
  hook: Hook;
  global: boolean;
  timing: HookTiming;
  runtime: HookRuntime;
  draft: RequestNode;
  mainResponse?: HttpResponse;
  lifecycleStart: number;
  /** Polled while a `delay` hook waits so cancelling the send interrupts it. */
  isCancelled?: () => boolean;
}

export async function executeHook({
  hook,
  global,
  timing,
  runtime,
  draft,
  mainResponse,
  lifecycleStart,
  isCancelled = () => false,
}: ExecuteHookInput): Promise<HookRun> {
  const started = performance.now();
  const base: HookRun = {
    key: `${hook.id}-${started}`,
    hookId: hook.id,
    name: hook.name,
    timing,
    type: hook.type,
    global,
    status: 'ok',
    offsetMs: Math.max(0, Math.round(started - lifecycleStart)),
    durationMs: 0,
  };

  if (!hook.enabled) {
    return { ...base, status: 'skipped', message: t('hooks.disabled') };
  }

  const finish = (run: Omit<HookRun, 'durationMs'>): HookRun => ({
    ...run,
    durationMs: Math.max(0, Math.round(performance.now() - started)),
  });

  try {
    if (hook.type === 'oauth') {
      if (timing !== 'pre') throw new Error(t('hooks.oauthPreOnly'));
      const variable = (hook.variable ?? '').trim();
      if (!variable) throw new Error(t('hooks.oauthMissingVariable'));
      const config = normalizeOAuth2Config(hook.oauth2);
      const input = resolveOAuthConfigInput(config, runtime.workspaceId, runtime.variables);
      let token;
      try {
        token = await api.oauthEnsureToken(input);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(
          config.grantType === 'authorization_code'
            ? `${message} ${t('hooks.oauthAuthCodeHint')}`
            : message,
        );
      }
      await applyWrites(runtime, [
        { key: variable, value: token.accessToken, secret: true },
      ]);
      return finish({
        ...base,
        status: 'ok',
        writes: [{ key: variable, value: '••••', secret: true }],
        message: t('hooks.oauthToken', { name: `{{${variable}}}` }),
      });
    }

    if (hook.type === 'script') {
      const before = requestForScript(draft);
      const output = await api.runScriptHook({
        code: hook.script,
        variables: Object.fromEntries(runtime.variables),
        secretKeys: [...runtime.secretKeys],
        request: before,
        response: mainResponse ? responseForScript(mainResponse) : null,
      });
      if (!output.ok) throw new Error(output.error || t('hooks.scriptFailed'));
      const mutated =
        output.request !== undefined && !sameRequest(before, output.request);
      if (mutated && output.request) applyScriptRequest(draft, output.request);
      await applyWrites(runtime, output.envSets, output.envUnsets);
      const firstLog = output.logs[0];
      const message = firstLog
        ?? (output.envSets.length || output.envUnsets.length
          ? writesSummary(output.envSets)
          : mutated
            ? t('hooks.requestMutated')
            : undefined);
      return finish({
        ...base,
        status: 'ok',
        logs: output.logs,
        writes: output.envSets.map((write) => ({
          ...write,
          value: write.secret ? '••••' : write.value,
        })),
        mutated,
        message,
      });
    }

    if (hook.type === 'delay') {
      const ms = Math.min(Math.max(0, Math.round(hook.delayMs ?? 0)), MAX_DELAY_MS);
      const until = performance.now() + ms;
      while (performance.now() < until) {
        if (isCancelled()) {
          return finish({ ...base, status: 'ok', message: t('hooks.delayCancelled') });
        }
        const slice = Math.min(50, Math.max(1, until - performance.now()));
        await new Promise((resolve) => setTimeout(resolve, slice));
      }
      return finish({ ...base, status: 'ok', message: t('hooks.log.waited', { ms }) });
    }

    if (hook.type === 'set') {
      // Resolve every row against a working copy first so a missing variable
      // fails the hook without writing half of the rows.
      const working = new Map(runtime.variables);
      const missing = new Set<string>();
      const writes: { key: string; value: string; secret: boolean }[] = [];
      for (const row of hook.variables ?? []) {
        const key = row.key.trim();
        if (!key) continue;
        const value = interpolate(row.value, working, missing);
        working.set(key, value);
        writes.push({ key, value, secret: row.secret });
      }
      if (missing.size) {
        throw new Error(t('hooks.unresolvedVariables', { names: [...missing].join(', ') }));
      }
      await applyWrites(runtime, writes);
      const masked = writes.map((write) => ({
        ...write,
        value: write.secret ? '••••' : write.value,
      }));
      return finish({
        ...base,
        status: 'ok',
        writes: masked,
        message: writesSummary(masked) || undefined,
      });
    }

    if (hook.type === 'extract') {
      if (timing !== 'post') throw new Error(t('hooks.extractPostOnly'));
      if (!mainResponse) throw new Error(t('hooks.noResponse'));
      const { writes, missing } = extractValues(hook.extractions, mainResponse);
      await applyWrites(runtime, writes);
      const masked = writes.map((write) => ({
        ...write,
        value: write.secret ? '••••' : write.value,
      }));
      return finish({
        ...base,
        status: missing.length ? 'warn' : 'ok',
        writes: masked,
        message: missing.length
          ? t('hooks.pathMissing', { paths: missing.join(', ') })
          : writesSummary(masked),
      });
    }

    if (hook.type === 'request') {
      const targetId = hook.requestId;
      if (!targetId) throw new Error(t('hooks.noRequestSelected'));
      const target = runtime.allRequests.find((item) => item.id === targetId);
      if (!target) throw new Error(t('hooks.requestMissing'));
      const environment = environmentForWire(runtime);
      let oauthToken: string | null = null;
      if (target.auth.type === 'oauth2') {
        const token = await api.oauthEnsureToken(
          resolveOAuthAuthInput(target.auth, environment, runtime.workspaceId),
        );
        oauthToken = token.accessToken;
      }
      const built = buildWireRequest(target, environment, runtime.defaults, { oauthToken });
      const result = await api.sendRequest(null, null, null, {
        ...built.input,
        requestId: `hook_${hook.id}_${Date.now()}`,
      });
      const response = result.response;
      if (response.error) throw new Error(response.error.message);
      const { writes, missing } = extractValues(hook.extractions, response);
      await applyWrites(runtime, writes);
      const masked = writes.map((write) => ({
        ...write,
        value: write.secret ? '••••' : write.value,
      }));
      const statusText = response.statusText
        ? `${response.status} ${response.statusText}`
        : String(response.status);
      return finish({
        ...base,
        status: missing.length ? 'warn' : 'ok',
        writes: masked,
        message: missing.length
          ? `${statusText} · ${t('hooks.pathMissing', { paths: missing.join(', ') })}`
          : `${statusText}${masked.length ? ` · ${writesSummary(masked)}` : ''}`,
      });
    }

    throw new Error(t('hooks.unknownType'));
  } catch (error) {
    return finish({
      ...base,
      status: 'error',
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

export function hookTimingSummary(runs: HookRun[]): {
  preMs: number;
  postMs: number;
  hookMs: number;
} {
  const preMs = runs
    .filter((run) => run.timing === 'pre' && run.status !== 'skipped')
    .reduce((total, run) => total + run.durationMs, 0);
  const postMs = runs
    .filter((run) => run.timing === 'post' && run.status !== 'skipped')
    .reduce((total, run) => total + run.durationMs, 0);
  return { preMs, postMs, hookMs: preMs + postMs };
}
