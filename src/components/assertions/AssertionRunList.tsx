import { CheckCircle2, MinusCircle, XCircle } from 'lucide-react';
import type { Assertion, AssertionRun } from '../../types';
import { assertionStats, expectedFromActual } from '../../lib/assertions';
import { maskSecretText, type VariableRenderContext } from '../request/VarRender';
import { useT } from '../../i18n';

function StateIcon({ status }: { status: AssertionRun['status'] }) {
  if (status === 'ok') return <CheckCircle2 size={12} />;
  if (status === 'failed') return <XCircle size={12} />;
  return <MinusCircle size={12} />;
}

function hasText(value: string | null | undefined): value is string {
  return value !== null && value !== undefined;
}

/**
 * Character-level split of two values into `prefix / middle / suffix`, where
 * the middle is everything the two sides do not share. Enough to point at the
 * part that differs inside a single-line expected / actual pair.
 */
function splitDifference(expected: string, actual: string): [string, string, string][] {
  let prefix = 0;
  while (
    prefix < expected.length &&
    prefix < actual.length &&
    expected[prefix] === actual[prefix]
  ) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < expected.length - prefix &&
    suffix < actual.length - prefix &&
    expected[expected.length - 1 - suffix] === actual[actual.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  const cut = (value: string): [string, string, string] => [
    value.slice(0, prefix),
    value.slice(prefix, value.length - suffix),
    value.slice(value.length - suffix),
  ];
  return [cut(expected), cut(actual)];
}

/** The expected / actual pair under a failed row, with the difference marked. */
function AssertionDiff({
  expected,
  actual,
  expectedLabel,
  actualLabel,
}: {
  expected: string;
  actual: string;
  expectedLabel: string;
  actualLabel: string;
}) {
  const [exp, act] = splitDifference(expected, actual);
  const cell = (
    side: 'exp' | 'act',
    label: string,
    parts: [string, string, string],
  ) => (
    <div className={`assertion-diff-cell ${side}`}>
      <span className="lab">{label}</span>
      <span className="val" title={parts.join('')}>
        {parts[0]}
        {parts[1] ? (
          <span className={side === 'exp' ? 'hl-e' : 'hl-a'}>{parts[1]}</span>
        ) : null}
        {parts[2]}
      </span>
    </div>
  );
  return (
    <div className="assertion-diff">
      {cell('exp', expectedLabel, exp)}
      {cell('act', actualLabel, act)}
    </div>
  );
}

/**
 * The one rendering of a run's assertion results: a summary strip on top, then
 * one row per assertion with the actual / expected pills, and an expected /
 * actual diff under every failed row. The response panel's assertions tab and
 * the flow step's assertions tab both show this — a read-only caller simply
 * leaves `onUseActual` out.
 */
export function AssertionRunList({
  runs,
  ctx,
  assertions = [],
  onUseActual,
}: {
  runs: AssertionRun[];
  ctx?: VariableRenderContext;
  assertions?: Assertion[];
  onUseActual?: (assertion: Assertion, expected: string) => void;
}) {
  const t = useT();
  const mask = (value: string | null | undefined): string =>
    value ? (ctx ? maskSecretText(value, ctx) : value) : '';
  const summary = assertionStats(runs);

  // The fix target: the assertion behind a failed row, and the expected text
  // that would replace its current one with this run's actual value.
  const fixOf = (run: AssertionRun) => {
    if (!onUseActual || run.status !== 'failed') return null;
    const assertion = assertions.find((item) => item.id === run.assertionId);
    if (!assertion) return null;
    const expected = expectedFromActual(assertion, run.actual);
    return expected === null ? null : { assertion, expected };
  };
  const useActualButton = (run: AssertionRun) => {
    const fix = fixOf(run);
    if (!fix || !onUseActual) return null;
    return (
      <button
        type="button"
        className="assertion-use-actual"
        title={t('response.useActualTitle')}
        onClick={() => onUseActual(fix.assertion, fix.expected)}
      >
        {t('response.useActual')}
      </button>
    );
  };

  return (
    <div className="assertion-run-pane">
      <div className="assertion-summary-row">
        <b>{t('response.assertionsTitle')}</b>
        <span>
          {t('response.assertionsSummary', {
            enabled: summary.enabled,
            passed: summary.passed,
            failed: summary.failed,
          })}
        </span>
        {summary.skipped > 0 ? (
          <span className="assertion-skip-chip">
            {t('response.assertionsSkipped', { count: summary.skipped })}
          </span>
        ) : null}
        <span className="assertion-summary-spacer" />
        <span className="assertion-summary-note">{t('response.assertionsNote')}</span>
      </div>
      <div className="assertion-run-list">
        {runs.map((run) => (
          <div className="assertion-run-item" key={run.assertionId}>
            <div className={`assertion-run-row ${run.status}`}>
              <span className={`assertion-state ${run.status}`}>
                <StateIcon status={run.status} />
              </span>
              <div className="assertion-run-main">
                <div className="assertion-run-top">
                  <span className="assertion-run-name">{run.name}</span>
                  <span className="assertion-run-expr">{run.expression}</span>
                </div>
                {run.status === 'failed' && run.message ? (
                  <div className="assertion-run-msg">{mask(run.message)}</div>
                ) : null}
              </div>
              <div className="assertion-run-vals">
                {run.status === 'skipped' ? (
                  <span className="assertion-val">{t('response.assertionSkipped')}</span>
                ) : (
                  <>
                    {hasText(run.actual) ? (
                      <span className="assertion-val">
                        <b>{t('response.actual')}</b>
                        {mask(run.actual)}
                      </span>
                    ) : run.status === 'failed' ? (
                      <span className="assertion-val">
                        <b>{t('response.actual')}</b>
                        {t('response.assertionMissing')}
                      </span>
                    ) : null}
                    {hasText(run.actual) && hasText(run.expected) ? (
                      <span className="assertion-run-arrow">
                        {run.status === 'failed' ? '≠' : '='}
                      </span>
                    ) : null}
                    {hasText(run.expected) ? (
                      <span className="assertion-val">
                        <b>{t('response.expected')}</b>
                        {mask(run.expected)}
                      </span>
                    ) : null}
                  </>
                )}
              </div>
              {useActualButton(run)}
            </div>
            {run.status === 'failed' ? (
              <AssertionDiff
                expected={
                  hasText(run.expected) ? mask(run.expected) : t('response.assertionMissing')
                }
                actual={hasText(run.actual) ? mask(run.actual) : t('response.assertionMissing')}
                expectedLabel={t('response.expected')}
                actualLabel={t('response.actual')}
              />
            ) : null}
          </div>
        ))}
      </div>
    </div>
  );
}
