import { CheckCircle2, MinusCircle, XCircle } from 'lucide-react';
import type { Assertion, AssertionRun } from '../../types';
import { expectedFromActual } from '../../lib/assertions';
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

export function AssertionRunList({
  runs,
  compact = false,
  ctx,
  assertions = [],
  onUseActual,
}: {
  runs: AssertionRun[];
  compact?: boolean;
  ctx?: VariableRenderContext;
  assertions?: Assertion[];
  onUseActual?: (assertion: Assertion, expected: string) => void;
}) {
  const t = useT();
  const mask = (value: string | null | undefined): string =>
    value ? (ctx ? maskSecretText(value, ctx) : value) : '';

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

  if (compact) {
    return (
      <div className="assertion-compact-list">
        {runs.map((run) => {
          let values = '';
          if (run.status === 'skipped') {
            values = t('assertions.disabledTag');
          } else if (hasText(run.actual) && hasText(run.expected)) {
            values = `${mask(run.actual)} ${run.status === 'failed' ? '≠' : '='} ${mask(run.expected)}`;
          } else if (hasText(run.actual)) {
            values = mask(run.actual);
          } else {
            values = mask(run.message);
          }
          return (
            <div
              key={run.assertionId}
              className={`assertion-compact-row ${run.status}`}
            >
              <span className={`assertion-state ${run.status}`}>
                <StateIcon status={run.status} />
              </span>
              <span className="assertion-compact-name">{run.name}</span>
              <span className="assertion-compact-expr">{run.expression}</span>
              <span className="assertion-compact-vals">{values}</span>
              {useActualButton(run)}
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <div className="assertion-run-list">
      {runs.map((run) => (
        <div key={run.assertionId} className={`assertion-run-row ${run.status}`}>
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
      ))}
    </div>
  );
}
