import { api } from '../api';
import { t } from '../i18n';
import type {
  AssertionRun,
  Environment,
  FlowNode,
  FlowRunMode,
  FlowRunState,
  FlowStepRun,
  Hook,
  HookRun,
  HttpResponse,
  RequestDefaults,
  RequestNode,
  SendRequestInput,
  WorkspaceData,
} from '../types';
import { evaluateAssertions } from './assertions';
import {
  environmentForWire,
  environmentVariables,
  executeHook,
  orderedHooks,
  secretVariableKeys,
  type HookRuntime,
} from './hooks';
import { findRequest } from './tree';
import { buildWireRequest, resolveOAuthAuthInput } from './wire';

export function cloneRequestDraft(request: RequestNode): RequestNode {
  return {
    ...request,
    params: request.params.map((item) => ({ ...item })),
    headers: request.headers.map((item) => ({ ...item })),
    body: {
      ...request.body,
      form: (request.body.form ?? []).map((item) => ({ ...item })),
    },
    auth: { ...request.auth },
    hooks: (request.hooks ?? []).map((hook) => ({
      ...hook,
      extractions: (hook.extractions ?? []).map((item) => ({ ...item })),
    })),
    assertions: (request.assertions ?? []).map((assertion) => ({ ...assertion })),
    disabledGlobalHookIds: [...(request.disabledGlobalHookIds ?? [])],
  };
}

export function failureResponse(
  requestId: string,
  finalUrl: string,
  message: string,
): HttpResponse {
  return {
    requestId,
    ok: false,
    status: 0,
    statusText: '',
    httpVersion: '',
    headers: [],
    bodyText: null,
    bodyBase64: null,
    contentType: null,
    size: 0,
    timeMs: 0,
    headerTimeMs: 0,
    finalUrl,
    truncated: false,
    cookies: [],
    error: { kind: 'invalid', message },
  };
}

export interface RunRequestOptions {
  request: RequestNode;
  runtime: HookRuntime;
  globalHooks: Hook[];
  defaults: RequestDefaults;
  workspaceId: string | null;
  requestName: string | null;
  transportId: string;
  /** Offset used for `HookRun.offsetMs`; defaults to now. */
  lifecycleStart?: number;
  /** In flows a missing extraction (`warn`) fails the step too. */
  failOnWarn?: boolean;
  isCancelled?: () => boolean;
  onRuns?: (runs: HookRun[]) => void;
}

export interface RunRequestOutcome {
  draft: RequestNode;
  runs: HookRun[];
  assertions: AssertionRun[];
  response: HttpResponse | null;
  sentInput?: SendRequestInput;
  history?: import('../types').HistoryEntry | null;
  finalUrl: string;
  missing: string[];
  aborted?: { message: string; hook?: Hook; oauth?: boolean };
  postError?: { hook: Hook; message: string };
  cancelled?: boolean;
}

const HOOK_FAILS = (run: HookRun, failOnWarn: boolean) =>
  run.status === 'error' || (failOnWarn && run.status === 'warn');

/**
 * One request with its pre hooks, wire build, transport call and post hooks.
 * Shared by the app's send action and flow steps.
 */
export async function runRequestWithHooks(
  options: RunRequestOptions,
): Promise<RunRequestOutcome> {
  const {
    request,
    runtime,
    globalHooks,
    defaults,
    workspaceId,
    requestName,
    transportId,
    failOnWarn = false,
    isCancelled = () => false,
    onRuns,
  } = options;
  const lifecycleStart = options.lifecycleStart ?? performance.now();
  const draft = cloneRequestDraft(request);
  const runs: HookRun[] = [];
  const emit = () => onRuns?.([...runs]);
  const outcome: RunRequestOutcome = {
    draft,
    runs,
    assertions: [],
    response: null,
    finalUrl: draft.url,
    missing: [],
  };

  const preHooks = orderedHooks(
    globalHooks,
    request.hooks ?? [],
    'pre',
    request.disabledGlobalHookIds ?? [],
  );
  for (const { hook, global } of preHooks) {
    if (isCancelled()) {
      outcome.cancelled = true;
      return outcome;
    }
    const run = await executeHook({
      hook,
      global,
      timing: 'pre',
      runtime,
      draft,
      lifecycleStart,
      isCancelled,
    });
    runs.push(run);
    emit();
    if (HOOK_FAILS(run, failOnWarn) && !hook.continueOnError) {
      outcome.aborted = {
        message: run.error ?? run.message ?? t('hooks.abortedShort', { name: hook.name }),
        hook,
      };
      return outcome;
    }
  }
  if (isCancelled()) {
    outcome.cancelled = true;
    return outcome;
  }

  let oauthToken: string | null = null;
  if (draft.auth.type === 'oauth2') {
    try {
      const token = await api.oauthEnsureToken(
        resolveOAuthAuthInput(draft.auth, environmentForWire(runtime), runtime.workspaceId),
      );
      oauthToken = token.accessToken;
    } catch (error) {
      outcome.aborted = {
        message: error instanceof Error ? error.message : String(error),
        oauth: true,
      };
      return outcome;
    }
    if (isCancelled()) {
      outcome.cancelled = true;
      return outcome;
    }
  }

  let built;
  try {
    built = buildWireRequest(draft, environmentForWire(runtime), defaults, { oauthToken });
  } catch (error) {
    outcome.aborted = { message: error instanceof Error ? error.message : String(error) };
    return outcome;
  }
  outcome.finalUrl = built.finalUrl;
  outcome.missing = built.missing;
  const input = { ...built.input, requestId: transportId };
  outcome.sentInput = input;

  let response: HttpResponse;
  try {
    const result = await api.sendRequest(
      workspaceId,
      requestName,
      runtime.environment?.name ?? null,
      input,
    );
    response = result.response;
    outcome.history = result.history;
  } catch (error) {
    response = {
      ...failureResponse(transportId, input.url, String(error)),
      error: { kind: 'network', message: String(error) },
    };
  }
  outcome.response = response;

  const cancelled = response.error?.kind === 'cancelled';
  if (cancelled) {
    outcome.cancelled = true;
    return outcome;
  }

  const postHooks = orderedHooks(
    globalHooks,
    request.hooks ?? [],
    'post',
    request.disabledGlobalHookIds ?? [],
  );
  for (const { hook, global } of postHooks) {
    if (isCancelled()) {
      outcome.cancelled = true;
      break;
    }
    const run = await executeHook({
      hook,
      global,
      timing: 'post',
      runtime,
      draft,
      mainResponse: response,
      lifecycleStart,
      isCancelled,
    });
    runs.push(run);
    emit();
    if (HOOK_FAILS(run, failOnWarn) && !hook.continueOnError) {
      outcome.postError = {
        hook,
        message: run.error ?? run.message ?? t('hooks.abortedShort', { name: hook.name }),
      };
      break;
    }
  }
  if (!response.error) {
    outcome.assertions = evaluateAssertions(
      request.assertions ?? [],
      response,
      runtime.variables,
    );
  }
  return outcome;
}

export interface RunFlowOptions {
  flow: FlowNode;
  data: WorkspaceData;
  environment: Environment | null;
  defaults: RequestDefaults;
  workspaceId: string;
  runMode?: FlowRunMode;
  /** Index of the first step to execute; earlier steps are marked skipped. */
  fromIndex?: number;
  onUpdate: (state: FlowRunState) => void;
  isCancelled?: () => boolean;
}

/**
 * Runs a flow's steps in order against one in-memory variable set. Writes are
 * never persisted: the runtime's `persist` is a no-op, so the active
 * environment stays untouched.
 */
export async function runFlow(options: RunFlowOptions): Promise<FlowRunState> {
  const { flow, data, environment, defaults, workspaceId, onUpdate } = options;
  const isCancelled = options.isCancelled ?? (() => false);
  const continueOnAssertionFailure = options.runMode === 'continue';
  const runtime: HookRuntime = {
    workspaceId,
    environment,
    defaults,
    allRequests: walkRequestsOf(data),
    variables: environmentVariables(environment),
    secretKeys: secretVariableKeys(environment),
    persist: async () => {},
  };

  const fromIndex = Math.max(0, Math.min(options.fromIndex ?? 0, flow.steps.length));
  const steps: FlowStepRun[] = flow.steps.map((step, index) => ({
    requestId: step.requestId,
    requestName:
      findRequest(data.tree, step.requestId)?.name ?? step.requestId,
    status: index < fromIndex ? 'skipped' : 'idle',
    sentRequest: null,
    response: null,
    hooks: [],
    assertions: [],
    durationMs: 0,
    error:
      index < fromIndex
        ? t('flow.skippedBeforeStart', { index: fromIndex + 1 })
        : undefined,
  }));

  // Secret values are remembered across the whole run: a hook may replace a
  // token, and earlier steps still display the old value in resolved URLs.
  const secretValues = new Set<string>();
  const rememberSecrets = () => {
    for (const key of runtime.secretKeys) {
      const value = runtime.variables.get(key);
      if (value) secretValues.add(value);
    }
  };
  const snapshot = (status: FlowRunState['status']): FlowRunState => {
    rememberSecrets();
    return {
      status,
      runMode: options.runMode ?? 'stop',
      steps: steps.map((step) => ({ ...step })),
      variables: Object.fromEntries(runtime.variables),
      secretKeys: [...runtime.secretKeys],
      secretValues: [...secretValues],
    };
  };

  onUpdate(snapshot('running'));
  let failed = false;
  let halted = false;

  for (let index = fromIndex; index < flow.steps.length; index += 1) {
    const step = steps[index];
    if (halted || isCancelled()) {
      step.status = 'skipped';
      onUpdate(snapshot('running'));
      continue;
    }
    const request = findRequest(data.tree, step.requestId);
    if (!request) {
      step.status = 'failed';
      step.error = t('flow.requestMissing', { id: step.requestId });
      failed = true;
      halted = true;
      onUpdate(snapshot('running'));
      continue;
    }

    step.status = 'running';
    onUpdate(snapshot('running'));
    const started = performance.now();
    const outcome = await runRequestWithHooks({
      request,
      runtime,
      globalHooks: data.hooks ?? [],
      defaults,
      workspaceId: null,
      requestName: null,
      transportId: `flow_${flow.id}_${index}_${Date.now()}`,
      failOnWarn: true,
      isCancelled,
      onRuns: (runs) => {
        step.hooks = runs;
        onUpdate(snapshot('running'));
      },
    });
    step.durationMs = Math.max(0, Math.round(performance.now() - started));
    step.sentRequest = outcome.sentInput ?? null;
    step.response = outcome.response;
    step.hooks = outcome.runs;
    step.assertions = outcome.assertions;

    if (outcome.cancelled) {
      step.status = 'skipped';
      step.error = t('flow.cancelled');
      failed = true;
      halted = true;
    } else if (outcome.aborted) {
      step.status = 'failed';
      step.error = outcome.aborted.hook
        ? t('flow.hookFailed', {
            name: outcome.aborted.hook.name,
            error: outcome.aborted.message,
          })
        : outcome.aborted.message;
      failed = true;
      halted = true;
    } else if (outcome.postError) {
      step.status = 'failed';
      step.error = t('flow.hookFailed', {
        name: outcome.postError.hook.name,
        error: outcome.postError.message,
      });
      failed = true;
      halted = true;
    } else if (outcome.response?.error) {
      step.status = 'failed';
      step.error = outcome.response.error.message;
      failed = true;
      halted = true;
    } else {
      const failedAssertion = step.assertions.find((run) => run.status === 'failed');
      if (failedAssertion) {
        step.status = 'failed';
        step.error = t('flow.assertionFailed', {
          name: failedAssertion.name,
          error: failedAssertion.message ?? failedAssertion.expression,
        });
        failed = true;
        if (!continueOnAssertionFailure) halted = true;
      } else {
        step.status = 'ok';
      }
    }
    onUpdate(snapshot('running'));
  }

  return snapshot(failed ? 'failed' : 'ok');
}

function walkRequestsOf(data: WorkspaceData): RequestNode[] {
  const out: RequestNode[] = [];
  const visit = (nodes: typeof data.tree) => {
    for (const node of nodes) {
      if (node.type === 'request') out.push(node);
      else if (node.type !== 'flow') visit(node.children);
    }
  };
  visit(data.tree);
  return out;
}
