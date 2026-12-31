import { useEffect, useMemo, useState } from 'react';
import { ChevronRight, Circle } from 'lucide-react';
import { useT } from '../../i18n';
import { formatDuration } from '../../lib/format';
import type {
  RootCause,
  TriageCase,
  TriageCluster,
  TriageReport,
  ValueShape,
} from '../../lib/testMode';
import type { MessageKey } from '../../i18n';

interface TriageBoardProps {
  report: TriageReport;
  /** The run on screen, for its environment, time and mode. */
  meta: {
    startedAt: number;
    envName: string | null;
    mode: 'stop' | 'continue';
    previousAt: number | null;
    durationMs: number;
    flows: number;
    passed: number;
    failed: number;
  };
  onRetry: (flowIds: string[]) => void;
  onMarkKnown: (cluster: TriageCluster) => void;
  onUnmarkKnown: (cluster: TriageCluster) => void;
  onCopyDefect: (cluster: TriageCluster) => void;
  onOpenCase: (flowId: string, caseId: string) => void;
}

/** Catalogue key of a root cause's title; the shape names live next to it. */
function causeTitleKey(cause: RootCause): MessageKey {
  switch (cause.kind) {
    case 'http':
      return 'testMode.causeHttp';
    case 'request':
      if (cause.error === 'timeout') return 'testMode.causeTimeout';
      if (cause.error === 'connection') return 'testMode.causeConnection';
      if (cause.error === 'dns') return 'testMode.causeDns';
      if (cause.error === 'tls') return 'testMode.causeTls';
      return 'testMode.causeRequestOther';
    case 'assertion':
      return 'testMode.causeAssertion';
    default:
      return 'testMode.causeUnknown';
  }
}

function shapeKey(shape: ValueShape): MessageKey {
  switch (shape) {
    case 'missing':
      return 'testMode.shapeMissing';
    case 'number':
      return 'testMode.shapeNumber';
    case 'string':
      return 'testMode.shapeString';
    case 'boolean':
      return 'testMode.shapeBoolean';
    case 'null':
      return 'testMode.shapeNull';
    case 'object':
      return 'testMode.shapeObject';
    case 'array':
      return 'testMode.shapeArray';
    default:
      return 'testMode.shapeText';
  }
}

/** The short mark on the left of a card: the status, or the kind of cause. */
function causeGlyph(cause: RootCause): string {
  switch (cause.kind) {
    case 'http':
      return String(cause.status);
    case 'request':
      return 'ERR';
    case 'assertion':
      return 'ASR';
    default:
      return '?';
  }
}

/** The first failed assertion of a case: the one a card shows as evidence. */
function failedAssertion(entry: TriageCase) {
  return entry.assertions.find((assertion) => assertion.status === 'failed') ?? null;
}

function caseLine(entry: TriageCase, t: ReturnType<typeof useT>) {
  const assertion = failedAssertion(entry);
  if (entry.failureKind === 'request') {
    return {
      expression: t('testMode.triageRequestFailed'),
      expected: null as string | null,
      actual: entry.error ?? null,
    };
  }
  return {
    expression: assertion?.expression ?? '',
    expected: assertion?.expected ?? null,
    actual: assertion?.actual ?? null,
  };
}

export function TriageBoard({
  report,
  meta,
  onRetry,
  onMarkKnown,
  onUnmarkKnown,
  onCopyDefect,
  onOpenCase,
}: TriageBoardProps) {
  const t = useT();
  const clock = useMemo(() => clockOf(meta.startedAt), [meta.startedAt]);
  const previousClock = useMemo(
    () => (meta.previousAt === null ? null : clockOf(meta.previousAt)),
    [meta.previousAt],
  );
  // A new root cause opens by default, a known one stays a single line.
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  useEffect(() => {
    setExpanded((current) => {
      const next: Record<string, boolean> = {};
      for (const cluster of [...report.newClusters, ...report.knownClusters]) {
        next[cluster.signature] = current[cluster.signature] ?? cluster.kind === 'new';
      }
      return next;
    });
  }, [report]);

  const totalAssertions = useMemo(
    () => report.cases.reduce((sum, entry) => sum + entry.assertions.length, 0),
    [report.cases],
  );

  const clusterCard = (cluster: TriageCluster) => {
    const open = expanded[cluster.signature] ?? false;
    const representative = cluster.representative;
    const evidence = caseLine(representative, t);
    const newInCluster = cluster.cases.filter(
      (entry) => entry.delta === 'new' && !entry.markedKnown,
    ).length;
    const marked = cluster.cases.every((entry) => entry.markedKnown);
    const title = t(causeTitleKey(cluster.cause), {
      status: cluster.cause.kind === 'http' ? cluster.cause.status : 0,
      expression: cluster.cause.kind === 'assertion' ? cluster.cause.expression : '',
      shape: cluster.cause.kind === 'assertion' ? t(shapeKey(cluster.cause.shape)) : '',
    });
    return (
      <section
        key={cluster.signature}
        className={`test-cluster ${cluster.kind === 'new' ? 'new' : 'known'}`}
      >
        <div className="test-cluster-top">
          <span className="test-cluster-glyph" aria-hidden="true">
            {causeGlyph(cluster.cause)}
          </span>
          <b>{title}</b>
          {cluster.kind === 'new' ? (
            <span className="test-pill bad">{t('testMode.triageFirstSeen')}</span>
          ) : cluster.kind === 'mixed' ? (
            <span className="test-pill warn">
              {t('testMode.triageMixedPill', { count: newInCluster })}
            </span>
          ) : (
            <span className="test-pill warn">{t('testMode.triageKnownPill')}</span>
          )}
          {marked ? <span className="test-pill neutral">{t('testMode.triageMarkedPill')}</span> : null}
          <span className="test-cluster-count">
            {t('testMode.triageCounts', {
              cases: cluster.cases.length,
              flows: cluster.flowIds.length,
            })}
          </span>
          <span className="test-run-spacer" />
          <button
            type="button"
            className="btn btn-ghost test-cluster-toggle"
            aria-expanded={open}
            onClick={() =>
              setExpanded((current) => ({ ...current, [cluster.signature]: !open }))
            }
          >
            {open ? t('testMode.triageCollapse') : t('testMode.triageExpand')}
          </button>
        </div>

        <div className="test-cluster-evidence">
          <span className="test-cluster-evidence-key">{t('testMode.triageEvidence')}</span>
          <span>
            {representative.flowName} · {representative.name}
          </span>
          {evidence.expression ? <span className="test-mono">{evidence.expression}</span> : null}
          {evidence.expected !== null ? (
            <>
              <span className="test-cluster-evidence-key">{t('testMode.triageExpected')}</span>
              <span className="test-mono exp">{evidence.expected}</span>
            </>
          ) : null}
          {evidence.actual !== null ? (
            <>
              <span className="test-cluster-evidence-key">{t('testMode.triageActual')}</span>
              <span className="test-mono act">{evidence.actual}</span>
            </>
          ) : null}
        </div>

        {open ? (
          <div className="test-cluster-cases">
            {cluster.cases.map((entry) => {
              const line = caseLine(entry, t);
              return (
                <button
                  key={`${entry.flowId}:${entry.caseId}`}
                  type="button"
                  className="test-ccase"
                  title={t('testMode.triageOpenCase')}
                  onClick={() => onOpenCase(entry.flowId, entry.caseId)}
                >
                  <span className="test-ccase-who">
                    <span className="test-ccase-flow">{entry.flowName}</span>
                    <span className="test-ccase-sep" aria-hidden="true">
                      ·
                    </span>
                    <span className="test-ccase-name">{entry.name}</span>
                  </span>
                  <span className="test-ccase-expr">{line.expression}</span>
                  <span className="test-ccase-ea">
                    {line.expected !== null ? (
                      <>
                        {t('testMode.triageExpected')}{' '}
                        <span className="exp">{line.expected}</span> /{' '}
                      </>
                    ) : null}
                    {line.actual !== null ? (
                      <>
                        {t('testMode.triageActual')} <span className="act">{line.actual}</span>
                      </>
                    ) : null}
                  </span>
                  <span className="test-ccase-dur">{formatDuration(entry.durationMs)}</span>
                  <ChevronRight size={12} aria-hidden="true" />
                </button>
              );
            })}
            {cluster.notRun.length ? (
              <div className="test-cluster-notrun">
                <Circle size={11} aria-hidden="true" />
                <span>{t('testMode.triageNotRunAttached', { count: cluster.notRun.length })}</span>
              </div>
            ) : null}
          </div>
        ) : null}

        <div className="test-cluster-foot">
          {marked ? (
            <button type="button" className="btn btn-ghost" onClick={() => onUnmarkKnown(cluster)}>
              {t('testMode.triageUnmarkKnown')}
            </button>
          ) : (
            <button type="button" className="btn btn-ghost" onClick={() => onMarkKnown(cluster)}>
              {t('testMode.triageMarkKnown')}
            </button>
          )}
          <button type="button" className="btn btn-ghost" onClick={() => onCopyDefect(cluster)}>
            {t('testMode.triageCopyDefect')}
          </button>
          <span className="test-run-spacer" />
          <button
            type="button"
            className="btn"
            onClick={() => onRetry(cluster.flowIds)}
            title={t('testMode.triageRetry')}
          >
            {t('testMode.triageRetry')}
          </button>
        </div>
      </section>
    );
  };

  return (
    <div className="test-triage">
      <div className="test-triage-head">
        <div className="test-triage-title">
          <b>{t('testMode.triageTitle', { time: clock })}</b>
          <span>
            {previousClock
              ? t('testMode.triageMeta', {
                  env: meta.envName ?? t('common.none'),
                  mode: t(meta.mode === 'stop' ? 'testMode.modeStop' : 'testMode.modeContinue'),
                  time: previousClock,
                })
              : t('testMode.triageFirstRun')}
          </span>
        </div>
      </div>

      <div className="test-tiles">
        <div className="test-tile new">
          <span className="test-tile-n">{report.counts.new}</span>
          <span className="test-tile-tx">
            <span className="test-tile-label">{t('testMode.triageNew')}</span>
            <span className="test-tile-sub">
              {t('testMode.triageNewSub', { count: report.newClusters.length })}
            </span>
          </span>
        </div>
        <div className="test-tile fixed">
          <span className="test-tile-n">{report.counts.recovered}</span>
          <span className="test-tile-tx">
            <span className="test-tile-label">{t('testMode.triageRecovered')}</span>
            <span className="test-tile-sub">{t('testMode.triageRecoveredSub')}</span>
          </span>
        </div>
        <div className="test-tile known">
          <span className="test-tile-n">{report.counts.known}</span>
          <span className="test-tile-tx">
            <span className="test-tile-label">{t('testMode.triageKnown')}</span>
            <span className="test-tile-sub">{t('testMode.triageKnownSub')}</span>
          </span>
        </div>
      </div>

      <div className="test-triage-body">
        {report.firstRun ? (
          <div className="test-run-note quiet">
            <span>{t('testMode.triageFirstRun')}</span>
          </div>
        ) : null}

        <div className="test-sec-head">
          <span>{t('testMode.triageSectionNew')}</span>
          <span className="test-sec-n">
            {report.newClusters.length} / {report.counts.new}
          </span>
          <span className="test-sec-hint">{t('testMode.triageHintNew')}</span>
        </div>
        {report.newClusters.length ? (
          report.newClusters.map(clusterCard)
        ) : (
          <div className="test-cluster-empty">{t('testMode.triageNoFailures')}</div>
        )}

        {report.knownClusters.length ? (
          <>
            <div className="test-sec-head">
              <span>{t('testMode.triageSectionKnown')}</span>
              <span className="test-sec-n">{report.counts.known}</span>
              <span className="test-sec-hint">{t('testMode.triageHintKnown')}</span>
            </div>
            {report.knownClusters.map(clusterCard)}
          </>
        ) : null}

        <div className="test-sec-head">
          <span>{t('testMode.triageSectionRecovered')}</span>
          <span className="test-sec-n">{report.recovered.length}</span>
          <span className="test-sec-hint">{t('testMode.triageHintRecovered')}</span>
        </div>
        <div className="test-recovered">
          {report.recovered.length ? (
            report.recovered.map((entry) => (
              <button
                key={`${entry.flowId}:${entry.caseId}`}
                type="button"
                className="test-rrow"
                title={t('testMode.triageOpenCase')}
                onClick={() => onOpenCase(entry.flowId, entry.caseId)}
              >
                <span className="test-ccase-who">
                  <span className="test-ccase-flow">{entry.flowName}</span>
                  <span className="test-ccase-sep" aria-hidden="true">
                    ·
                  </span>
                  <span className="test-ccase-name">{entry.name}</span>
                </span>
                <span className="test-rrow-why">{t('testMode.triageLastFailure')}</span>
                <span className="test-rrow-delta">{t('testMode.triageRecoveredDelta')}</span>
              </button>
            ))
          ) : (
            <div className="test-cluster-empty">{t('testMode.triageNoRecovered')}</div>
          )}
        </div>

        {report.looseNotRun.length ? (
          <div className="test-run-note quiet">
            <span>{t('testMode.triageNotRunLoose', { count: report.looseNotRun.length })}</span>
          </div>
        ) : null}
      </div>

      <div className="test-triage-foot">
        <span>
          {t('testMode.triageFoot', {
            flows: meta.flows,
            passed: meta.passed,
            failed: meta.failed,
            duration: formatDuration(meta.durationMs),
          })}
        </span>
        <span className="test-run-spacer" />
        <span>
          {t('testMode.triageCasesTotal', {
            cases: report.counts.total,
            assertions: totalAssertions,
          })}
        </span>
        {report.counts.notRun ? (
          <span>{t('testMode.triageNotRunLoose', { count: report.counts.notRun })}</span>
        ) : null}
      </div>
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
