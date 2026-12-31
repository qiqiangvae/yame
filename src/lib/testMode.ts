import type {
  BatchRunItem,
  BatchRunState,
  FlowRunState,
  KnownIssue,
  TestRunAssertion,
  TestRunCase,
  TestRunCaseFailureKind,
  TestRunCaseStatus,
  TestRunFailure,
  TestRunFailureKind,
  TestRunItem,
  TestRunScopeKind,
  TestRunRecord,
  TreeNode,
} from '../types';
import { isContainer } from './tree';

export type AppMode = 'debug' | 'test';

/** The stored mode may be absent, hand-edited or from a newer build. */
export function modeFromConfig(value: unknown): AppMode {
  return value === 'test' ? 'test' : 'debug';
}

/**
 * The test-mode tree: flows are the cases, so requests are pruned and a folder
 * that holds no flow at any depth is pruned too. Order is the user's — results
 * never re-sort the tree. Folders keep their own object (same `children`
 * reference), so memoized rows stay stable.
 */
export function pruneToCases(tree: TreeNode[]): TreeNode[] {
  const out: TreeNode[] = [];
  for (const node of tree) {
    if (node.type === 'flow') out.push(node);
    else if (isContainer(node)) {
      const children = pruneToCases(node.children);
      if (children.length) out.push({ ...node, children });
    }
  }
  return out;
}

/** Flow totals per folder at any depth; ids absent from the map hold no flow. */
export function countFlowsByFolder(tree: TreeNode[]): Map<string, number> {
  const counts = new Map<string, number>();
  const visit = (nodes: TreeNode[]): number => {
    let total = 0;
    for (const node of nodes) {
      if (node.type === 'flow') total += 1;
      else if (isContainer(node)) {
        const children = visit(node.children);
        counts.set(node.id, children);
        total += children;
      }
    }
    return total;
  };
  visit(tree);
  return counts;
}

/** Every flow id under `tree`, in order. */
export function caseIdsUnder(tree: TreeNode[]): string[] {
  const ids: string[] = [];
  for (const node of tree) {
    if (node.type === 'flow') ids.push(node.id);
    else if (isContainer(node)) ids.push(...caseIdsUnder(node.children));
  }
  return ids;
}

/** The first folder that holds at least one flow, depth-first. */
export function firstCaseFolder(tree: TreeNode[]): string | null {
  for (const node of tree) {
    if (!isContainer(node)) continue;
    if (caseIdsUnder(node.children).length) return node.id;
    const nested = firstCaseFolder(node.children);
    if (nested) return nested;
  }
  return null;
}

export interface BatchSummary {
  total: number;
  pending: number;
  running: number;
  passed: number;
  failed: number;
  skipped: number;
  settled: number;
  /** Milliseconds the run has taken so far (or took, once finished). */
  elapsedMs: number;
  /** True while the batch is still producing item states. */
  live: boolean;
}

/** Item counts for one batch run. An absent run is an all-zero summary. */
export function summarizeBatchRun(run: BatchRunState | null, now = Date.now()): BatchSummary {
  const summary: BatchSummary = {
    total: 0,
    pending: 0,
    running: 0,
    passed: 0,
    failed: 0,
    skipped: 0,
    settled: 0,
    elapsedMs: 0,
    live: false,
  };
  if (!run) return summary;
  for (const item of run.items) {
    summary.total += 1;
    if (item.status === 'ok') summary.passed += 1;
    else if (item.status === 'failed') summary.failed += 1;
    else if (item.status === 'skipped') summary.skipped += 1;
    else if (item.status === 'running') summary.running += 1;
    else summary.pending += 1;
  }
  summary.settled = summary.total - summary.pending - summary.running;
  summary.elapsedMs = Math.max(0, (run.finishedAt ?? now) - run.startedAt);
  summary.live = run.status === 'running';
  return summary;
}

/* ------------------------------------------------------------------ */
/* run records                                                         */
/* ------------------------------------------------------------------ */

/** Schema version written into every record. */
export const TEST_RUN_VERSION = 1;

/** A failure summary is a summary: anything longer is cut here. */
export const TEST_RUN_MESSAGE_LIMIT = 300;

/** An assertion's expected/actual value is evidence, not a payload: cut here. */
export const TEST_RUN_VALUE_LIMIT = 200;

/**
 * The record carries ids, names, statuses, durations and one short failure
 * summary. Request headers, bodies, variables, cookies and URLs are never read
 * from the run, so they cannot leak into it.
 */
export function truncateFailure(message: string): string {
  const text = message.trim();
  if (text.length <= TEST_RUN_MESSAGE_LIMIT) return text;
  return `${text.slice(0, TEST_RUN_MESSAGE_LIMIT - 1)}…`;
}

/** Same cut, for an assertion's expected / actual value. */
export function truncateValue(value: string): string {
  const text = value.trim();
  if (text.length <= TEST_RUN_VALUE_LIMIT) return text;
  return `${text.slice(0, TEST_RUN_VALUE_LIMIT - 1)}…`;
}

/** One assertion verdict as the record keeps it. */
function toRunAssertion(run: {
  name: string;
  expression: string;
  status: TestRunAssertion['status'];
  expected?: string | null;
  actual?: string | null;
  message?: string | null;
}): TestRunAssertion {
  const row: TestRunAssertion = {
    name: run.name,
    expression: run.expression,
    status: run.status,
  };
  if (run.expected !== null && run.expected !== undefined) {
    row.expected = truncateValue(run.expected);
  }
  if (run.actual !== null && run.actual !== undefined) {
    row.actual = truncateValue(run.actual);
  }
  if (run.message !== null && run.message !== undefined) {
    row.message = truncateFailure(run.message);
  }
  return row;
}

/**
 * Case-level results of one flow run: one row per step, in the order the flow
 * runs them. A step that never sent its request (the flow halted earlier, the
 * user stopped it) is `notRun`, never a silent pass.
 *
 * Only verdicts travel: no request, no response, no header, no variable value.
 */
export function casesOfFlowRun(run?: FlowRunState | null): TestRunCase[] {
  return (run?.steps ?? []).map((step) => {
    const status: TestRunCaseStatus =
      step.status === 'ok' ? 'ok' : step.status === 'failed' ? 'failed' : 'notRun';
    const assertions = (step.assertions ?? []).map(toRunAssertion);
    const row: TestRunCase = {
      caseId: step.requestId,
      name: step.requestName,
      status,
      durationMs: Math.max(0, Math.round(step.durationMs ?? 0)),
      assertions,
    };
    if (step.error) row.error = truncateFailure(step.error);
    if (status === 'failed') {
      row.failureKind = assertions.some((entry) => entry.status === 'failed')
        ? 'assertion'
        : 'request';
    } else if (status === 'notRun') {
      row.failureKind = 'notRun';
    }
    return row;
  });
}

/**
 * Classifies one failed case from the step the flow stopped on. Hooks, missing
 * requests, cancellations and assertion failures each get their own kind;
 * everything else is a transport problem. `hints` carries what the batch knows
 * and the step does not (`cancelled` when the user stopped the run); without a
 * failed step every failure is attributed to the hint, then to transport.
 */
export function failureOfItem(
  item: BatchRunItem,
  flowRun?: FlowRunState | null,
  hint?: TestRunFailureKind,
): TestRunFailure {
  const message = truncateFailure(item.error ?? '');
  const step = [...(flowRun?.steps ?? [])]
    .reverse()
    .find((entry) => entry.status === 'failed');
  let kind: TestRunFailureKind = hint ?? 'transport';
  if (step) {
    if (step.assertions.some((run) => run.status === 'failed')) kind = 'assertion';
    else if (step.hooks.some((run) => run.status === 'error')) kind = 'hook';
    // A request deleted after the suite was built fails before any response.
    else if (step.response === null) kind = 'missing';
    else kind = hint ?? 'transport';
  }
  return { kind, message };
}

/** Item statuses that become a record row; pending rows never finish a run. */
function recordedStatus(status: BatchRunItem['status']): TestRunItem['status'] {
  if (status === 'ok') return 'ok';
  if (status === 'failed') return 'failed';
  return 'skipped';
}

/**
 * Turns a finished batch into the record that goes to disk. Pending/running
 * rows (only possible on a stopped run) land as `skipped`, matching what the
 * result list shows.
 */
export function toTestRunRecord(
  run: BatchRunState,
  input: {
    scopeId: string;
    scopeKind?: TestRunScopeKind;
    scopeName: string;
    scopePath: string;
    envId: string | null;
    envName: string | null;
    flowRun?: (flowId: string) => FlowRunState | null | undefined;
    /** Failure kind the batch knows and the step does not (a user stop). */
    hint?: (item: BatchRunItem) => TestRunFailureKind | undefined;
    finishedAt?: number;
  },
): TestRunRecord {
  const items: TestRunItem[] = run.items.map((item) => {
    const status = recordedStatus(item.status);
    const row: TestRunItem = {
      flowId: item.flowId,
      name: item.name,
      path: item.path,
      status,
      // Case-level results only exist for a flow this batch actually ran. A
      // skipped row may still have a stale run in memory from an earlier
      // batch, and that must never be written into this record.
      cases: status === 'skipped' ? [] : casesOfFlowRun(input.flowRun?.(item.flowId)),
    };
    if (item.durationMs !== undefined) row.durationMs = item.durationMs;
    if (status === 'failed') {
      row.failure = failureOfItem(
        item,
        input.flowRun?.(item.flowId),
        input.hint?.(item),
      );
    }
    return row;
  });
  const summary = { total: items.length, passed: 0, failed: 0, skipped: 0 };
  for (const item of items) {
    if (item.status === 'ok') summary.passed += 1;
    else if (item.status === 'failed') summary.failed += 1;
    else summary.skipped += 1;
  }
  return {
    version: TEST_RUN_VERSION,
    id: run.id,
    scopeKind: input.scopeKind ?? 'folder',
    scopeId: input.scopeId,
    scopeName: input.scopeName,
    scopePath: input.scopePath,
    envId: input.envId,
    envName: input.envName,
    mode: run.mode,
    startedAt: run.startedAt,
    finishedAt: input.finishedAt ?? run.finishedAt ?? Date.now(),
    items,
    summary,
  };
}

/**
 * A finished single-flow run as a one-row record. Same schema as a folder run,
 * only `scopeKind` differs, so the two never get compared against each other.
 */
export function toFlowRunRecord(input: {
  flowId: string;
  flowRun: FlowRunState;
  name: string;
  path: string;
  envId: string | null;
  envName: string | null;
  startedAt: number;
  finishedAt: number;
}): TestRunRecord {
  const status: TestRunItem['status'] =
    input.flowRun.status === 'ok' ? 'ok' : input.flowRun.status === 'failed' ? 'failed' : 'skipped';
  const item: TestRunItem = {
    flowId: input.flowId,
    name: input.name,
    path: input.path,
    status,
    durationMs: Math.max(0, input.finishedAt - input.startedAt),
    cases: casesOfFlowRun(input.flowRun),
  };
  if (status === 'failed') {
    item.failure = failureOfFlowRun(input.flowRun);
  }
  const failed = status === 'failed' ? 1 : 0;
  return {
    version: TEST_RUN_VERSION,
    id: `run_${input.startedAt.toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    scopeKind: 'flow',
    scopeId: input.flowId,
    scopeName: input.name,
    scopePath: input.path,
    envId: input.envId,
    envName: input.envName,
    mode: input.flowRun.runMode ?? 'stop',
    startedAt: input.startedAt,
    finishedAt: input.finishedAt,
    items: [item],
    summary: { total: 1, passed: 1 - failed, failed, skipped: status === 'skipped' ? 1 : 0 },
  };
}

/** Failure kind of a whole flow run, read off its first failed step. */
function failureOfFlowRun(run: FlowRunState): TestRunFailure {
  const step = [...run.steps].reverse().find((entry) => entry.status === 'failed');
  const message = truncateFailure(step?.error ?? '');
  if (!step) return { kind: 'transport', message };
  if (step.assertions.some((entry) => entry.status === 'failed')) return { kind: 'assertion', message };
  if (step.hooks.some((entry) => entry.status === 'error')) return { kind: 'hook', message };
  if (step.response === null) return { kind: 'missing', message };
  return { kind: 'transport', message };
}

/**
 * The runs the store keeps in memory: newest first, at most `limit`.
 *
 * Rust keeps the newest 20 records per workspace on disk; memory carries the
 * newest few of those. Slicing here (rather than trusting the disk order) means
 * a stale file, a clock skew or a hand-edited record cannot push the run the
 * user just finished out of the list.
 */
export function newestRuns(runs: TestRunRecord[], limit: number): TestRunRecord[] {
  return [...runs]
    .sort((a, b) => b.startedAt - a.startedAt)
    .slice(0, Math.max(0, limit));
}

/** The most recent stored run of one suite, or null when it never ran. */
export function latestRunForScope(
  runs: TestRunRecord[],
  scopeId: string,
  scopeKind: TestRunScopeKind = 'folder',
): TestRunRecord | null {
  let latest: TestRunRecord | null = null;
  for (const run of runs) {
    if (run.scopeId !== scopeId || run.scopeKind !== scopeKind) continue;
    if (!latest || run.startedAt > latest.startedAt) latest = run;
  }
  return latest;
}

/** Every stored run of one suite, newest first (for the baseline picker). */
export function runsForScope(
  runs: TestRunRecord[],
  scopeId: string,
  scopeKind: TestRunScopeKind = 'folder',
): TestRunRecord[] {
  return runs
    .filter((run) => run.scopeId === scopeId && run.scopeKind === scopeKind)
    .sort((a, b) => b.startedAt - a.startedAt);
}

/** How one case differs from a baseline run. */
export type BaselineDelta = 'new' | 'fixed' | 'still' | 'none';

export interface BaselineCounts {
  /** Failing now, absent (or not failing) in the baseline. */
  new: number;
  /** Failing in the baseline, passing now. */
  fixed: number;
  /** Failing in both. */
  still: number;
}

export interface BaselineDiff {
  /** Per-flow result, keyed by `flowId`. Identity is the id, so a rename is
   *  still the same case. */
  byFlow: Map<string, BaselineDelta>;
  counts: BaselineCounts;
  /** True when the two runs used a different environment; the comparison is
   *  still shown, only flagged. */
  envChanged: boolean;
}

/**
 * Compares a run against an earlier one. `new` / `fixed` / `still` describe
 * failures: a case that is not in the baseline (or did not fail there) and
 * fails now is new; failing there and passing now is fixed; failing in both is
 * still failing. Cases that never failed in either run are `none`.
 */
export function diffAgainstBaseline(
  run: TestRunRecord,
  baseline: TestRunRecord | null,
): BaselineDiff {
  const before = new Map<string, TestRunItem['status']>();
  for (const item of baseline?.items ?? []) before.set(item.flowId, item.status);
  const byFlow = new Map<string, BaselineDelta>();
  const counts: BaselineCounts = { new: 0, fixed: 0, still: 0 };
  for (const item of run.items) {
    const was = before.get(item.flowId);
    let delta: BaselineDelta = 'none';
    if (item.status === 'failed') {
      if (was === 'failed') {
        delta = 'still';
        counts.still += 1;
      } else {
        delta = 'new';
        counts.new += 1;
      }
    } else if (was === 'failed') {
      // Only a pass counts as recovery: a case skipped this time stays open.
      delta = item.status === 'ok' ? 'fixed' : 'none';
      if (delta === 'fixed') counts.fixed += 1;
    }
    byFlow.set(item.flowId, delta);
  }
  return {
    byFlow,
    counts,
    envChanged: (baseline?.envId ?? null) !== (run.envId ?? null),
  };
}

/* ------------------------------------------------------------------ */
/* root cause                                                          */
/* ------------------------------------------------------------------ */

/** What a failed case's actual value looks like, without the value itself. */
export type ValueShape =
  | 'missing'
  | 'number'
  | 'string'
  | 'boolean'
  | 'null'
  | 'object'
  | 'array'
  | 'text';

/** Shape of a displayed actual value; two cases cluster on the shape. */
export function valueShape(value: string | null | undefined): ValueShape {
  if (value === null || value === undefined) return 'missing';
  const text = value.trim();
  if (!text) return 'missing';
  if (text === 'null') return 'null';
  if (text === 'true' || text === 'false') return 'boolean';
  if (/^-?\d+(\.\d+)?$/.test(text)) return 'number';
  if (text.startsWith('"')) return 'string';
  if (text.startsWith('{')) return 'object';
  if (text.startsWith('[')) return 'array';
  return 'text';
}

/** Classes of a request that never produced a response. */
export type RequestErrorKind = 'timeout' | 'connection' | 'dns' | 'tls' | 'other';

/** Reads the class of a transport error out of its message. */
export function requestErrorKind(error: string): RequestErrorKind {
  const text = error.toLowerCase();
  if (/timeout|timed out|deadline|超时/.test(text)) return 'timeout';
  if (/dns|getaddrinfo|enotfound|resolve/.test(text)) return 'dns';
  if (/certificate|ssl|tls|handshake/.test(text)) return 'tls';
  if (/connect|econnrefused|econnreset|connection|socket|连接/.test(text)) return 'connection';
  return 'other';
}

/**
 * Why one case failed, in the three shapes a triage card is built from: the
 * HTTP status the response carried, the class of a request that never
 * answered, or the assertion that judged the response.
 */
export type RootCause =
  | { kind: 'http'; status: number }
  | { kind: 'request'; error: RequestErrorKind }
  | { kind: 'assertion'; expression: string; shape: ValueShape }
  | { kind: 'unknown' };

/** The HTTP status of a failed case, read off its own evidence. */
function httpStatusOfCase(item: TestRunCase): number | null {
  for (const assertion of item.assertions) {
    if (assertion.status !== 'failed') continue;
    const [left] = assertion.expression.trim().split(/\s+/);
    if (left !== 'status') continue;
    const actual = (assertion.actual ?? '').trim();
    if (/^\d{3}$/.test(actual)) return Number(actual);
  }
  const error = item.error ?? '';
  const match = /\bHTTP[\s/]*(\d{3})\b/i.exec(error) ?? /\bstatus(?: code)?[:\s]+(\d{3})\b/i.exec(error);
  return match ? Number(match[1]) : null;
}

/**
 * The root cause of one failed case. Priority is deliberate: an HTTP status
 * explains every assertion that failed alongside it (a 502 also breaks
 * `json $.user.id`), so it wins over the assertion that happened to notice
 * first; a request that never answered has no assertions at all.
 *
 * Only a failed case has a cause; everything else returns `null`.
 */
export function rootCauseOf(item: TestRunCase): RootCause | null {
  if (item.status !== 'failed') return null;
  const status = httpStatusOfCase(item);
  if (status !== null) return { kind: 'http', status };
  if (item.failureKind === 'request') {
    return { kind: 'request', error: requestErrorKind(item.error ?? '') };
  }
  const failed = item.assertions.find((entry) => entry.status === 'failed');
  if (failed) {
    return { kind: 'assertion', expression: failed.expression, shape: valueShape(failed.actual) };
  }
  return { kind: 'unknown' };
}

/**
 * The clustering key: two cases with the same signature share one triage card.
 * It is stable across runs (it never contains a duration, a name or an id), so
 * the same signature can be matched against the previous run and against the
 * persisted known issues.
 */
export function caseSignature(item: TestRunCase): string {
  const cause = rootCauseOf(item);
  if (!cause) return '';
  switch (cause.kind) {
    case 'http':
      return `http:${cause.status}`;
    case 'request':
      return `request:${cause.error}`;
    case 'assertion':
      return `assert:${cause.expression}|${cause.shape}`;
    default:
      return 'unknown';
  }
}

/* ------------------------------------------------------------------ */
/* known issues                                                        */
/* ------------------------------------------------------------------ */

/** Identity of a known issue: scope, flow, case and root cause together. */
export function knownIssueKey(
  issue: Pick<KnownIssue, 'scopeId' | 'flowId' | 'caseId' | 'signature'>,
): string {
  return [issue.scopeId, issue.flowId, issue.caseId, issue.signature].join('\u0000');
}

/** The known issue matching one failed case, or `null`. */
export function findKnownIssue(
  known: KnownIssue[],
  scopeId: string,
  flowId: string,
  caseId: string,
  signature: string,
): KnownIssue | null {
  if (!signature) return null;
  const key = knownIssueKey({ scopeId, flowId, caseId, signature });
  return known.find((entry) => knownIssueKey(entry) === key) ?? null;
}

/* ------------------------------------------------------------------ */
/* triage                                                              */
/* ------------------------------------------------------------------ */

/** How one case moved since the previous run of the same scope. */
export type TriageDelta = 'new' | 'known' | 'recovered' | 'none';

export interface TriageCase {
  flowId: string;
  flowName: string;
  flowPath: string;
  caseId: string;
  name: string;
  status: TestRunCaseStatus;
  durationMs: number;
  failureKind?: TestRunCaseFailureKind;
  error?: string;
  assertions: TestRunAssertion[];
  /** `null` for a case that did not fail. */
  cause: RootCause | null;
  /** `''` for a case that did not fail. */
  signature: string;
  delta: TriageDelta;
  /** A persisted known issue matches this case's root cause. */
  markedKnown: boolean;
}

export interface TriageCluster {
  signature: string;
  cause: RootCause;
  /** The failed cases sharing this root cause. */
  cases: TriageCase[];
  /** Distinct flows the cases belong to. */
  flowIds: string[];
  /** Cases that never ran because a case in this cluster failed first. */
  notRun: TriageCase[];
  /** `new` when no case was known, `known` when all were, `mixed` between. */
  kind: 'new' | 'known' | 'mixed';
  /** The case whose evidence the card shows. */
  representative: TriageCase;
}

export interface TriageCounts {
  /** Failed now, passing (or absent) in the previous run, not marked known. */
  new: number;
  /** Failed now and already known — last run, or a persisted known issue. */
  known: number;
  /** Failed last run, passing now. */
  recovered: number;
  /** Never sent a request in this run. */
  notRun: number;
  total: number;
}

export interface TriageReport {
  /** No previous run of this scope: every failure is new and nothing compares. */
  firstRun: boolean;
  cases: TriageCase[];
  newClusters: TriageCluster[];
  /** Known clusters, plus the mixed ones: they already have a known half. */
  knownClusters: TriageCluster[];
  recovered: TriageCase[];
  /** Not-run cases with no failed case of their own flow in front of them. */
  looseNotRun: TriageCase[];
  counts: TriageCounts;
}

function caseKey(flowId: string, caseId: string): string {
  return `${flowId}\u0000${caseId}`;
}

/**
 * The triage board of one finished run: every case compared with the previous
 * run of the same scope, failures grouped by root cause.
 *
 * `previous` is the run before this one in the same scope (`null` on a first
 * run, which makes every failure new). `known` is the persisted known-issue
 * list; a case matching one of them counts as known even when the previous run
 * passed, which is what moves its card out of "new".
 */
export function buildTriage(
  run: TestRunRecord,
  previous: TestRunRecord | null,
  known: KnownIssue[] = [],
): TriageReport {
  const before = new Map<string, TestRunCaseStatus>();
  for (const item of previous?.items ?? []) {
    for (const entry of item.cases ?? []) {
      before.set(caseKey(item.flowId, entry.caseId), entry.status);
    }
  }

  const cases: TriageCase[] = [];
  const bySignature = new Map<string, TriageCase[]>();
  /** Not-run cases, grouped by the root cause that stopped them. */
  const notRunBySignature = new Map<string, TriageCase[]>();
  const looseNotRun: TriageCase[] = [];
  /** Root cause of the nearest failed case before this one, per flow. */
  const upstream = new Map<string, string>();

  for (const item of run.items) {
    for (const entry of item.cases ?? []) {
      const cause = rootCauseOf(entry);
      const signature = caseSignature(entry);
      const was = before.get(caseKey(item.flowId, entry.caseId));
      let delta: TriageDelta = 'none';
      if (entry.status === 'failed') delta = was === 'failed' ? 'known' : 'new';
      else if (entry.status === 'ok' && was === 'failed') delta = 'recovered';
      const markedKnown =
        entry.status === 'failed' &&
        findKnownIssue(known, run.scopeId, item.flowId, entry.caseId, signature) !== null;
      const row: TriageCase = {
        flowId: item.flowId,
        flowName: item.name,
        flowPath: item.path,
        caseId: entry.caseId,
        name: entry.name,
        status: entry.status,
        durationMs: entry.durationMs,
        ...(entry.failureKind ? { failureKind: entry.failureKind } : {}),
        ...(entry.error ? { error: entry.error } : {}),
        assertions: entry.assertions,
        cause,
        signature,
        delta,
        markedKnown,
      };
      cases.push(row);
      if (entry.status === 'failed') {
        upstream.set(item.flowId, signature);
        if (signature) {
          const bucket = bySignature.get(signature);
          if (bucket) bucket.push(row);
          else bySignature.set(signature, [row]);
        }
      } else if (entry.status === 'notRun') {
        // A case that never ran belongs to whatever failed right before it in
        // its own flow; with nothing in front of it there is no card to hang
        // it on, so it goes to the summary line.
        const signature = upstream.get(item.flowId);
        if (signature && bySignature.has(signature)) {
          const bucket = notRunBySignature.get(signature);
          if (bucket) bucket.push(row);
          else notRunBySignature.set(signature, [row]);
        } else {
          looseNotRun.push(row);
        }
      }
    }
  }

  const isKnown = (entry: TriageCase) => entry.delta === 'known' || entry.markedKnown;
  const clusters: TriageCluster[] = [];
  for (const [signature, failed] of bySignature) {
    const notRun = notRunBySignature.get(signature) ?? [];
    const knownCount = failed.filter(isKnown).length;
    const kind: TriageCluster['kind'] =
      knownCount === 0 ? 'new' : knownCount === failed.length ? 'known' : 'mixed';
    clusters.push({
      signature,
      cause: failed[0]!.cause!,
      cases: failed,
      flowIds: [...new Set(failed.map((entry) => entry.flowId))],
      notRun,
      kind,
      representative: failed[0]!,
    });
  }
  // The biggest root cause first; ties keep the order the run produced.
  clusters.sort((a, b) => b.cases.length - a.cases.length);

  const failedCases = cases.filter((entry) => entry.status === 'failed');
  return {
    firstRun: previous === null,
    cases,
    newClusters: clusters.filter((cluster) => cluster.kind === 'new'),
    knownClusters: clusters.filter((cluster) => cluster.kind !== 'new'),
    recovered: cases.filter((entry) => entry.delta === 'recovered'),
    looseNotRun,
    counts: {
      new: failedCases.filter((entry) => !isKnown(entry)).length,
      known: failedCases.filter(isKnown).length,
      recovered: cases.filter((entry) => entry.delta === 'recovered').length,
      notRun: cases.filter((entry) => entry.status === 'notRun').length,
      total: cases.length,
    },
  };
}

/* ------------------------------------------------------------------ */
/* stability                                                           */
/* ------------------------------------------------------------------ */

/** One cell of the stability strip: what one run said about one flow. */
export type StabilityCell = 'ok' | 'failed' | 'none';

export interface FlowStability {
  flowId: string;
  /** Oldest first, newest last; `none` when the flow sat that run out. */
  history: StabilityCell[];
  /** Runs the flow actually took part in. */
  runs: number;
  passed: number;
  failed: number;
  last: StabilityCell | null;
  flaky: boolean;
}

/** How many runs one stability strip shows. */
export const STABILITY_LIMIT = 10;

/**
 * Flaky for now means: at least two failures among the last runs, and neither
 * all-passing nor all-failing. A flow that always fails is broken, not flaky;
 * one that failed once is a new failure or a recovery, not a pattern.
 */
export function isFlaky(history: StabilityCell[]): boolean {
  const settled = history.filter((cell) => cell !== 'none');
  const failed = settled.filter((cell) => cell === 'failed').length;
  return failed >= 2 && failed < settled.length;
}

/**
 * The last `limit` results of one flow, read off the runs of one scope.
 * `runs` must be the scope's runs, newest first (see `runsForScope`).
 */
export function flowStability(
  runs: TestRunRecord[],
  flowId: string,
  limit = STABILITY_LIMIT,
): FlowStability {
  const history: StabilityCell[] = [];
  for (const run of runs.slice(0, Math.max(0, limit))) {
    const item = run.items.find((entry) => entry.flowId === flowId);
    if (!item) history.push('none');
    else if (item.status === 'failed') history.push('failed');
    else if (item.status === 'ok') history.push('ok');
    else history.push('none');
  }
  history.reverse();
  const passed = history.filter((cell) => cell === 'ok').length;
  const failed = history.filter((cell) => cell === 'failed').length;
  return {
    flowId,
    history,
    runs: passed + failed,
    passed,
    failed,
    last: history.length ? history[history.length - 1]! : null,
    flaky: isFlaky(history),
  };
}

/* ------------------------------------------------------------------ */
/* defect report                                                       */
/* ------------------------------------------------------------------ */

export interface DefectReportInput {
  /** Environment name, when the run had one. */
  envName: string | null;
  scopeName: string;
  /** Milliseconds since the Unix epoch. */
  startedAt: number;
  flowName: string;
  caseName: string;
  /** Where the case sits in its flow, already worded, e.g. `第 2 条用例`. */
  casePosition: string;
  /** Request line, when a live run still holds it. Records never carry it. */
  request?: string | null;
  assertion?: TestRunAssertion | null;
  error?: string;
  /** True when the previous run of this scope did not fail on this case. */
  isNew: boolean;
}

/** Field labels of the report; the UI passes the active locale's wording. */
export interface DefectReportLabels {
  env: string;
  suite: string;
  flow: string;
  request: string;
  assertion: string;
  expected: string;
  actual: string;
  error: string;
  /** Stands in for a value the run does not have. */
  none: string;
  /** Shown instead of a request line: records never carry the URL. */
  noRequest: string;
  /** Shown instead of an assertion: the request never completed. */
  noAssertion: string;
  /** Label of the "is this new" line. */
  newLabel: string;
  newYes: string;
  newNo: string;
}

/** The Markdown snippet a triage card copies to the clipboard. */
export function defectReportMarkdown(
  input: DefectReportInput,
  labels: DefectReportLabels,
): string {
  const when = new Date(input.startedAt);
  const pad = (part: number) => String(part).padStart(2, '0');
  const clock = `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())} ${pad(
    when.getHours(),
  )}:${pad(when.getMinutes())}`;
  const assertion = input.assertion ?? null;
  const line = (label: string, value: string) => `- ${label}: ${value}`;
  const lines = [
    `### ${input.flowName} · ${input.caseName}`,
    line(labels.env, `${input.envName ?? labels.none} · ${clock}`),
    line(labels.suite, input.scopeName),
    line(labels.flow, `${input.flowName} · ${input.casePosition} · ${input.caseName}`),
    line(labels.request, input.request ?? labels.noRequest),
    line(labels.assertion, assertion ? assertion.expression : labels.noAssertion),
    assertion
      ? line(
          labels.expected,
          `${assertion.expected ?? labels.none} / ${labels.actual}: ${assertion.actual ?? labels.none}`,
        )
      : line(labels.error, input.error ?? labels.none),
    line(labels.newLabel, input.isNew ? labels.newYes : labels.newNo),
  ];
  return lines.join('\n');
}
