import { CheckCircle2, MinusCircle, XCircle } from 'lucide-react';
import type { AssertionRun } from '../../types';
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
}: {
  runs: AssertionRun[];
  compact?: boolean;
  ctx?: VariableRenderContext;
}) {
  const t = useT();
  const mask = (value: string | null | undefined): string =>
    value ? (ctx ? maskSecretText(value, ctx) : value) : '';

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
        </div>
      ))}
    </div>
  );
}
