import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Play, RotateCcw, Square, TriangleAlert } from 'lucide-react';
import { useApp } from '../../store';
import { useT } from '../../i18n';
import {
  findContainer,
  findFlow,
  findParentId,
  findRequest,
  isContainer,
} from '../../lib/tree';
import { formatDuration } from '../../lib/format';
import { copyToClipboard } from '../../lib/clipboard';
import {
  buildTriage,
  caseIdsUnder,
  casesOfFlowRun,
  defectReportMarkdown,
  firstCaseFolder,
  flowStability,
  runsForScope,
  summarizeBatchRun,
  type TriageCluster,
} from '../../lib/testMode';
import { FlowPanel } from '../flow/FlowPanel';
import { Spinner } from '../ui';
import { CaseLibrary, type LibraryRow } from './CaseLibrary';
import { TriageBoard } from './TriageBoard';
import type { MessageKey } from '../../i18n';
import type { TestRunCase, TreeNode } from '../../types';

/** The two pages the main area switches between. */
type TestPage = 'library' | 'triage';

/** Folder trail from `nodes` down to `id`, excluding `nodes`' own name. */
function folderTrail(nodes: TreeNode[], id: string, trail: string[] = []): string[] {
  for (const node of nodes) {
    if (node.id === id) return trail;
    if (!isContainer(node)) continue;
    if (node.children.some((child) => child.id === id)) return trail;
    const nested = folderTrail(node.children, id, [...trail, node.name]);
    if (nested.length > trail.length) return nested;
  }
  return trail;
}

/**
 * Test mode's main surface. A folder of flows is the suite; the page on screen
 * is either the case library (what the suite holds, how stable each flow is)
 * or the triage board of the last finished run. Drilling into one case opens
 * the evidence page: the read-only flow panel plus the assertion verdicts of
 * the selected case.
 *
 * Every number is read back from the store: a finished run is a record, a run
 * in flight is the existing folder batch, and neither is re-shaped here.
 */
export function TestRunView() {
  const t = useT();
  const data = useApp((state) => state.data);
  const testScopeId = useApp((state) => state.testScopeId);
  const testCaseId = useApp((state) => state.testCaseId);
  const openTestCase = useApp((state) => state.openTestCase);
  const closeTestCase = useApp((state) => state.closeTestCase);
  const setMode = useApp((state) => state.setMode);
  const openRequest = useApp((state) => state.openRequest);
  const batchRun = useApp((state) => state.batchRun);
  const flowRuns = useApp((state) => state.flowRuns);
  const testRuns = useApp((state) => state.testRuns);
  const knownIssues = useApp((state) => state.knownIssues);
  const disabledFlowIds = useApp((state) => state.disabledFlowIds);
  const clearTestRuns = useApp((state) => state.clearTestRuns);
  const markKnownIssue = useApp((state) => state.markKnownIssue);
  const unmarkKnownIssue = useApp((state) => state.unmarkKnownIssue);
  const setFlowEnabled = useApp((state) => state.setFlowEnabled);
  const toast = useApp((state) => state.toast);
  const envName = useApp((state) => {
    const id = state.data?.workspace.activeEnvironmentId;
    return (state.data?.environments ?? []).find((env) => env.id === id)?.name ?? null;
  });
  const runFolderFlows = useApp((state) => state.runFolderFlows);
  const stopBatchRun = useApp((state) => state.stopBatchRun);
  const activeTabId = useApp((state) => state.activeTabId);
  const [page, setPage] = useState<TestPage>('library');
  const [now, setNow] = useState(() => Date.now());
  /** Case (request) selected on the evidence page. */
  const [evidenceCaseId, setEvidenceCaseId] = useState<string | null>(null);
  const autoTriaged = useRef<string | null>(null);

  const tree = data?.tree;
  const stored = tree && testScopeId ? findContainer(tree, testScopeId) : null;
  // An explicit scope wins; otherwise fall back to the active tab's folder and
  // then to the first folder that has flows. Derived, never written back.
  const scope =
    stored && caseIdsUnder(stored.children).length
      ? stored
      : (activeTabId && tree && findFlow(tree, activeTabId)
          ? findContainer(tree, findParentId(tree, activeTabId))
          : null) ??
        (tree ? findContainer(tree, firstCaseFolder(tree)) : null);
  const flowIds = useMemo(() => (scope ? caseIdsUnder(scope.children) : []), [scope]);

  const run = batchRun && scope && batchRun.containerId === scope.id ? batchRun : null;
  const summary = useMemo(() => summarizeBatchRun(run, now), [run, now]);
  const live = run?.status === 'running';

  // This suite's records, newest first. The newest one is what the triage board
  // reads; the one after it is the run it is compared against.
  const scopeRuns = useMemo(
    () => (scope ? runsForScope(testRuns, scope.id, 'folder') : []),
    [testRuns, scope],
  );
  const latest = scopeRuns[0] ?? null;
  const previous = scopeRuns[1] ?? null;
  /** A new run reuses the mode of the last one; the first run stops on failure. */
  const runMode = latest?.mode ?? 'stop';

  const triage = useMemo(
    () => (latest ? buildTriage(latest, previous, knownIssues) : null),
    [latest, previous, knownIssues],
  );

  useEffect(() => {
    if (!live) return;
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [live]);

  // A run that just finished lands on the triage board: that is where the
  // failures are read. Once per run, so a manual page switch sticks.
  const finishedRunId = run && run.status !== 'running' ? run.id : null;
  useEffect(() => {
    if (!finishedRunId || autoTriaged.current === finishedRunId) return;
    autoTriaged.current = finishedRunId;
    setPage('triage');
  }, [finishedRunId]);

  // ⌘R / ⌘. only while a page of the suite is in front: inside a case the
  // flow panel owns the keyboard.
  useEffect(() => {
    if (!scope || testCaseId) return;
    const scopeId = scope.id;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return;
      if (event.key.toLowerCase() === 'r') {
        event.preventDefault();
        if (live) stopBatchRun();
        else void runFolderFlows(scopeId, runMode);
      } else if (event.key === '.' && live) {
        event.preventDefault();
        stopBatchRun();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [scope, testCaseId, live, runMode, runFolderFlows, stopBatchRun]);

  const libraryRows = useMemo<LibraryRow[]>(() => {
    if (!tree) return [];
    return flowIds.map((flowId) => {
      const flow = findFlow(tree, flowId);
      const steps = flow?.steps ?? [];
      const assertionCount = steps.reduce(
        (sum, step) => sum + (findRequest(tree, step.requestId)?.assertions?.length ?? 0),
        0,
      );
      const item = latest?.items.find((entry) => entry.flowId === flowId) ?? null;
      const stability = flowStability(scopeRuns, flowId);
      return {
        flowId,
        name: flow?.name ?? flowId,
        caseCount: steps.length,
        assertionCount,
        last: item ? (item.status === 'failed' ? 'failed' : item.status === 'ok' ? 'ok' : null) : null,
        failedCases: (item?.cases ?? []).filter((entry) => entry.status === 'failed').length,
        durationMs: item?.durationMs,
        history: stability.history,
        passed: stability.passed,
        runs: stability.runs,
        flaky: stability.flaky,
        enabled: !disabledFlowIds.includes(flowId),
      };
    });
  }, [tree, flowIds, latest, scopeRuns, disabledFlowIds]);

  const failedFlowIds = useMemo(
    () => libraryRows.filter((row) => row.last === 'failed').map((row) => row.flowId),
    [libraryRows],
  );

  const librarySummary = useMemo(
    () => ({
      flows: libraryRows.length,
      cases: libraryRows.reduce((sum, row) => sum + row.caseCount, 0),
      assertions: libraryRows.reduce((sum, row) => sum + row.assertionCount, 0),
      lastRunAt: latest?.startedAt ?? null,
    }),
    [libraryRows, latest],
  );

  const openEvidence = (flowId: string, caseId: string | null) => {
    setEvidenceCaseId(caseId);
    openTestCase(flowId);
  };

  const rerun = (only?: string[]) => {
    if (!scope || live) return;
    void runFolderFlows(scope.id, runMode, only);
  };

  const markCluster = (cluster: TriageCluster) => {
    if (!scope) return;
    for (const entry of cluster.cases) {
      void markKnownIssue({
        scopeId: scope.id,
        flowId: entry.flowId,
        caseId: entry.caseId,
        signature: cluster.signature,
      });
    }
  };

  const unmarkCluster = (cluster: TriageCluster) => {
    if (!scope) return;
    for (const entry of cluster.cases) {
      void unmarkKnownIssue({
        scopeId: scope.id,
        flowId: entry.flowId,
        caseId: entry.caseId,
        signature: cluster.signature,
      });
    }
  };

  const copyDefect = async (cluster: TriageCluster) => {
    if (!scope || !latest) return;
    const entry = cluster.representative;
    const item = latest.items.find((row) => row.flowId === entry.flowId);
    const position = (item?.cases ?? []).findIndex((row) => row.caseId === entry.caseId) + 1;
    const assertion = entry.assertions.find((row) => row.status === 'failed') ?? null;
    const liveStep = flowRuns[entry.flowId]?.steps.find(
      (step) => step.requestId === entry.caseId,
    );
    const request = tree ? findRequest(tree, entry.caseId) : null;
    const requestLine = liveStep?.sentRequest
      ? `${liveStep.sentRequest.method} ${liveStep.sentRequest.url}`
      : request
        ? `${request.method} ${request.url}`
        : null;
    const markdown = defectReportMarkdown(
      {
        envName: latest.envName,
        scopeName: latest.scopeName,
        startedAt: latest.startedAt,
        flowName: entry.flowName,
        caseName: entry.name,
        casePosition: t('testMode.casePosition', { index: position || 1 }),
        request: requestLine,
        assertion,
        error: entry.error,
        isNew: entry.delta === 'new' && !entry.markedKnown,
      },
      {
        env: t('testMode.reportEnv'),
        suite: t('testMode.reportSuite'),
        flow: t('testMode.reportFlow'),
        request: t('testMode.reportRequest'),
        assertion: t('testMode.reportAssertion'),
        expected: t('testMode.reportExpected'),
        actual: t('testMode.reportActual'),
        error: t('testMode.reportError'),
        none: t('testMode.reportNone'),
        noRequest: t('testMode.reportNoRequest'),
        noAssertion: t('testMode.reportNoAssertion'),
        newLabel: t('testMode.reportNewLabel'),
        newYes: t('testMode.reportNewYes'),
        newNo: t('testMode.reportNewNo'),
      },
    );
    try {
      await copyToClipboard(markdown);
      toast('success', t('testMode.triageCopied'));
    } catch (error) {
      toast('error', t('testMode.triageCopyFailed', { error: String(error) }));
    }
  };

  /* ---------------------------------------------------------------- */
  /* evidence page                                                     */
  /* ---------------------------------------------------------------- */

  const flow = testCaseId && tree ? findFlow(tree, testCaseId) : null;
  const liveRun = flow ? flowRuns[flow.id] : undefined;
  const recordCases = useMemo<TestRunCase[]>(() => {
    if (!flow) return [];
    const fromLive = casesOfFlowRun(liveRun);
    if (fromLive.length) return fromLive;
    for (const record of scopeRuns) {
      const item = record.items.find((entry) => entry.flowId === flow.id);
      if (item?.cases?.length) return item.cases;
    }
    return [];
  }, [flow, liveRun, scopeRuns]);

  const selectedIndex = useMemo(() => {
    if (!flow) return 0;
    // Matched by request id, not by position: a flow edited since the run
    // keeps the same cases in a different order.
    const indexOf = (caseId: string) =>
      flow.steps.findIndex((step) => step.requestId === caseId);
    if (evidenceCaseId) {
      const index = indexOf(evidenceCaseId);
      if (index >= 0) return index;
    }
    const firstFailed = recordCases.find((entry) => entry.status === 'failed');
    const failedIndex = firstFailed ? indexOf(firstFailed.caseId) : -1;
    return failedIndex >= 0 ? failedIndex : 0;
  }, [flow, evidenceCaseId, recordCases]);

  if (flow) {
    const trail = scope ? [scope.name, ...folderTrail(scope.children, flow.id)] : [];
    return (
      <div className="test-case">
        <div className="test-case-bar">
          <button type="button" className="btn btn-ghost" onClick={closeTestCase}>
            <ArrowLeft size={13} aria-hidden="true" />
            <span>{t('testMode.backToTriage')}</span>
          </button>
          {trail.length ? (
            <span className="test-case-path" title={trail.join(' / ')}>
              {trail.join(' / ')}
            </span>
          ) : null}
          <span className="test-case-spacer" />
          <span className="test-case-tag">{t('testMode.caseResultView')}</span>
          <button
            type="button"
            className="btn"
            onClick={() => {
              setMode('debug');
              openRequest(flow.id);
            }}
          >
            {t('testMode.editInDebug')}
          </button>
        </div>
        <div className="test-case-body">
          {/* Read-only: a case in test mode is the result, not the editor. The
              editor is one click away, in debug mode. The step detail's own
              tabs carry the evidence, assertions included. */}
          <FlowPanel
            flow={flow}
            readOnly
            selectedIndex={selectedIndex}
            onSelectIndex={(index) =>
              setEvidenceCaseId(flow.steps[index]?.requestId ?? null)
            }
          />
        </div>
      </div>
    );
  }

  /* ---------------------------------------------------------------- */
  /* suite pages                                                       */
  /* ---------------------------------------------------------------- */

  const rangeSub = live
    ? t('testMode.rangeRun', {
        duration: formatDuration(summary.elapsedMs),
        time: clockOf(run?.startedAt ?? Date.now()),
      })
    : latest
      ? t('testMode.rangeRun', {
          duration: formatDuration(Math.max(0, latest.finishedAt - latest.startedAt)),
          time: clockOf(latest.startedAt),
        })
      : t('testMode.rangeIdle', { count: flowIds.length });

  // While a run is in flight the board would only show the previous run, so the
  // library (with the progress in the bar) is what stays in front.
  const shownPage: TestPage = live ? 'library' : page;
  const pageTab = (id: TestPage, label: MessageKey) => (
    <button
      type="button"
      className={shownPage === id ? 'on' : ''}
      aria-pressed={shownPage === id}
      onClick={() => setPage(id)}
    >
      {t(label)}
    </button>
  );

  return (
    <div className="test-run">
      <div className="test-run-bar">
        <div className="test-run-range">
          <b title={scope?.name}>{scope?.name ?? t('testMode.noScope')}</b>
          <span>{rangeSub}</span>
        </div>
        {envName ? (
          <span className="test-run-env" title={t('testMode.envTitle')}>
            <span className="test-run-env-dot" aria-hidden="true" />
            {envName}
          </span>
        ) : null}
        <span className="test-run-spacer" />
        {run && run.status !== 'running' ? (
          <span className="test-run-summary" aria-live="polite">
            <span className="ok">{t('testMode.summaryPassed', { count: summary.passed })}</span>
            <i aria-hidden="true" />
            <span className={summary.failed ? 'bad' : ''}>
              {t('testMode.summaryFailed', { count: summary.failed })}
            </span>
            {summary.skipped ? (
              <>
                <i aria-hidden="true" />
                <span className="warn">
                  {t('testMode.summarySkipped', { count: summary.skipped })}
                </span>
              </>
            ) : null}
          </span>
        ) : null}
        {live ? (
          <span className="test-run-summary" aria-live="polite">
            <Spinner size={12} />
            <span>
              {t('testMode.summaryPassed', { count: summary.passed })} ·{' '}
              {t('testMode.summaryFailed', { count: summary.failed })}
            </span>
          </span>
        ) : null}
        <div className="test-page-switch" role="group" aria-label={t('testMode.pageAria')}>
          {pageTab('library', 'testMode.pageLibrary')}
          {pageTab('triage', 'testMode.pageTriage')}
        </div>
        {scopeRuns.length ? (
          <button
            type="button"
            className="test-run-clear"
            title={t('testMode.clearRunsHint')}
            onClick={() => void clearTestRuns()}
          >
            <RotateCcw size={11} aria-hidden="true" />
            <span>{t('testMode.clearRuns')}</span>
          </button>
        ) : null}
        <button
          type="button"
          className={`btn test-run-btn ${live ? 'test-run-stop' : 'btn-primary'}`}
          disabled={!scope}
          title={live ? t('testMode.stop') : t('testMode.run')}
          onClick={() => {
            if (live) stopBatchRun();
            else rerun();
          }}
        >
          {live ? <Square size={10} /> : <Play size={10} />}
          <span>{live ? t('testMode.stop') : t('testMode.run')}</span>
          <kbd>{live ? '⌘.' : '⌘R'}</kbd>
        </button>
      </div>

      <div className={`test-run-progress ${live ? 'is-live' : ''}`} aria-hidden="true">
        <i
          style={{
            width: `${
              summary.total
                ? Math.round(
                    ((summary.passed + summary.failed + summary.skipped) / summary.total) * 100,
                  )
                : 0
            }%`,
          }}
        />
      </div>

      {!scope ? (
        <div className="test-run-empty">
          <span className="test-run-empty-icon" aria-hidden="true">
            <TriangleAlert size={18} />
          </span>
          <h3>{t('testMode.emptyTitle')}</h3>
          <p>{t('testMode.emptyBody')}</p>
        </div>
      ) : shownPage === 'triage' ? (
        triage && latest ? (
          <TriageBoard
            report={triage}
            meta={{
              startedAt: latest.startedAt,
              envName: latest.envName,
              mode: latest.mode,
              previousAt: previous?.startedAt ?? null,
              durationMs: Math.max(0, latest.finishedAt - latest.startedAt),
              flows: latest.items.length,
              passed: latest.summary.passed,
              failed: latest.summary.failed,
            }}
            onRetry={rerun}
            onMarkKnown={markCluster}
            onUnmarkKnown={unmarkCluster}
            onCopyDefect={(cluster) => void copyDefect(cluster)}
            onOpenCase={(flowId, caseId) => openEvidence(flowId, caseId)}
          />
        ) : (
          <div className="test-run-note quiet">
            <span>{t('testMode.triageNoRecord')}</span>
          </div>
        )
      ) : (
        <CaseLibrary
          rows={libraryRows}
          summary={librarySummary}
          failedFlowIds={failedFlowIds}
          busy={live}
          onOpenFlow={(flowId) => {
            const item = latest?.items.find((entry) => entry.flowId === flowId);
            const failed = (item?.cases ?? []).find((entry) => entry.status === 'failed');
            openEvidence(flowId, failed?.caseId ?? null);
          }}
          onToggle={(flowId, enabled) => setFlowEnabled(flowId, enabled)}
          onRerunFailed={() => rerun(failedFlowIds)}
        />
      )}
    </div>
  );
}

/** `MM-DD HH:mm`, the same shape every other test-mode surface uses. */
function clockOf(value: number): string {
  const date = new Date(value);
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(
    date.getMinutes(),
  )}`;
}
