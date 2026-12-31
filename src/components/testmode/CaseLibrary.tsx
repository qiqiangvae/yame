import { useT } from '../../i18n';
import { formatDuration } from '../../lib/format';
import type { StabilityCell } from '../../lib/testMode';

export interface LibraryRow {
  flowId: string;
  name: string;
  /** Cases (requests) in the flow, read off the workspace tree. */
  caseCount: number;
  /** Assertions configured on those cases. */
  assertionCount: number;
  /** Result of the most recent run of this suite; `null` when it never ran. */
  last: 'ok' | 'failed' | null;
  /** Failed cases in that run, for the "failed N" pill. */
  failedCases: number;
  /** Duration of that run's flow, when it was measured. */
  durationMs?: number;
  /** Last runs, oldest first, newest last. */
  history: StabilityCell[];
  passed: number;
  runs: number;
  flaky: boolean;
  enabled: boolean;
}

interface CaseLibraryProps {
  rows: LibraryRow[];
  /** Summary line: flows, cases, assertions and when the suite last ran. */
  summary: { flows: number; cases: number; assertions: number; lastRunAt: number | null };
  /** Flows that failed in the last run; the header button reruns exactly these. */
  failedFlowIds: string[];
  busy: boolean;
  onOpenFlow: (flowId: string) => void;
  onToggle: (flowId: string, enabled: boolean) => void;
  onRerunFailed: () => void;
}

/** The last-10 strip: one cell per run, the rightmost one is the newest. */
function StabilityStrip({ history }: { history: StabilityCell[] }) {
  return (
    <span className="test-strip" aria-hidden="true">
      {history.map((cell, index) => (
        <i key={index} className={cell === 'none' ? '' : cell} />
      ))}
    </span>
  );
}

export function CaseLibrary({
  rows,
  summary,
  failedFlowIds,
  busy,
  onOpenFlow,
  onToggle,
  onRerunFailed,
}: CaseLibraryProps) {
  const t = useT();
  return (
    <div className="test-lib">
      <div className="test-lib-summary">
        <span>
          {t('testMode.libSummary', {
            flows: summary.flows,
            cases: summary.cases,
            assertions: summary.assertions,
            time:
              summary.lastRunAt === null
                ? t('testMode.libNeverRan')
                : clockOf(summary.lastRunAt),
          })}
        </span>
        <span className="test-run-spacer" />
        {failedFlowIds.length ? (
          <button type="button" className="btn" disabled={busy} onClick={onRerunFailed}>
            {t('testMode.libRerunFailed')}
          </button>
        ) : null}
      </div>

      <div className="test-lib-head">
        <span>{t('testMode.libColFlow')}</span>
        <span>{t('testMode.libColResult')}</span>
        <span>{t('testMode.libColScale')}</span>
        <span>{t('testMode.libColStability')}</span>
        <span>{t('testMode.libColEnabled')}</span>
      </div>

      <div className="test-lib-body">
        {rows.length ? (
          rows.map((row) => (
            <div
              key={row.flowId}
              className={`test-lib-row ${row.enabled ? '' : 'off'}`}
              role="button"
              tabIndex={0}
              onClick={() => onOpenFlow(row.flowId)}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' && event.key !== ' ') return;
                event.preventDefault();
                onOpenFlow(row.flowId);
              }}
            >
              <span className="test-lib-name">
                <span className="test-lib-name-line">
                  <span className="test-lib-name-text">{row.name}</span>
                  {row.flaky ? (
                    <span className="test-pill warn">{t('testMode.libFlaky')}</span>
                  ) : null}
                </span>
                <span className="test-lib-sub">
                  {row.durationMs === undefined ? '' : formatDuration(row.durationMs)}
                </span>
              </span>
              <span className="test-lib-result">
                {row.last === 'failed' ? (
                  <span className="test-pill bad">
                    {t('testMode.libResultFailed', { count: row.failedCases })}
                  </span>
                ) : row.last === 'ok' ? (
                  <span className="test-pill ok">{t('testMode.libResultPassed')}</span>
                ) : (
                  <span className="test-pill neutral">{t('testMode.libResultNone')}</span>
                )}
              </span>
              <span className="test-lib-scale">
                {t('testMode.libScale', {
                  cases: row.caseCount,
                  assertions: row.assertionCount,
                })}
              </span>
              <span className="test-lib-stability">
                <StabilityStrip history={row.history} />
                <span className="test-lib-rate">
                  {t('testMode.libPassRate', { passed: row.passed, runs: row.runs })}
                </span>
              </span>
              <span className="test-lib-enabled">
                <button
                  type="button"
                  role="switch"
                  aria-checked={row.enabled}
                  aria-label={t('testMode.libToggleAria', { name: row.name })}
                  className={`test-switch ${row.enabled ? 'on' : ''}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    onToggle(row.flowId, !row.enabled);
                  }}
                >
                  <i aria-hidden="true" />
                </button>
              </span>
            </div>
          ))
        ) : (
          <div className="test-run-note quiet">
            <span>{t('testMode.libNoFlows')}</span>
          </div>
        )}
      </div>

      <div className="test-lib-foot">
        <span>{t('testMode.libFoot')}</span>
        <span className="test-run-spacer" />
        <span>{t('testMode.libOpenHint')}</span>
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
