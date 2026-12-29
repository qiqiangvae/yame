import { Check, Download, Eye, EyeOff, X } from 'lucide-react';
import { MASK } from '../../lib/mask';
import { useApp } from '../../store';
import { useT } from '../../i18n';
import { Modal } from '../ui';

/**
 * Shared rows for the response temp-variables tab and the env-menu modal.
 * Save / remove / reveal stay hidden until the row is hovered or focused:
 * they are low-frequency actions and the keys themselves are what matters.
 */
function TempVariableRows() {
  const t = useT();
  const rows = useApp((state) => state.tempVariables);
  const revealed = useApp((state) => state.revealedSecrets);
  const toggleReveal = useApp((state) => state.toggleSecretVisibility);
  const saveTempVariable = useApp((state) => state.saveTempVariable);
  const removeTempVariable = useApp((state) => state.removeTempVariable);
  const envId = useApp((state) => state.data?.workspace.activeEnvironmentId ?? '');

  if (!rows.length) {
    return (
      <div className="temp-vars-empty">
        <span>{t('tempVars.empty')}</span>
        <span>{t('tempVars.emptyHint')}</span>
      </div>
    );
  }

  return (
    <div className="temp-vars-rows">
      {rows.map((row) => {
        const isRevealed = Boolean(revealed[`${envId}:${row.key}`]);
        const masked = row.secret && !isRevealed;
        return (
          <div className="temp-var-row" key={row.key} data-key={row.key}>
            <span className="k" title={row.key}>
              {row.key}
            </span>
            <span className={masked ? 'v masked' : 'v'}>{masked ? MASK : row.value}</span>
            {row.saved ? (
              <span className="saved-mark" title={t('tempVars.saved')}>
                <Check size={11} aria-hidden="true" />
                {t('tempVars.saved')}
              </span>
            ) : null}
            <span className="temp-var-actions">
              {row.secret ? (
                <button
                  type="button"
                  className="row-icon"
                  aria-label={isRevealed ? t('tempVars.hideValue') : t('tempVars.showValue')}
                  title={isRevealed ? t('tempVars.hideValue') : t('tempVars.showValue')}
                  onClick={() => toggleReveal(envId, row.key)}
                >
                  {isRevealed ? <EyeOff size={13} /> : <Eye size={13} />}
                </button>
              ) : null}
              {row.saved ? null : (
                <button
                  type="button"
                  className="row-icon"
                  aria-label={t('tempVars.saveToEnvironment')}
                  title={t('tempVars.saveToEnvironment')}
                  onClick={() => void saveTempVariable(row.key)}
                >
                  <Download size={13} />
                </button>
              )}
              <button
                type="button"
                className="row-icon danger"
                aria-label={`${t('tempVars.remove')} ${row.key}`}
                title={t('tempVars.remove')}
                onClick={() => removeTempVariable(row.key)}
              >
                <X size={12} />
              </button>
            </span>
          </div>
        );
      })}
    </div>
  );
}

/** Response panel tab: the temp variables written by single-request hooks. */
export function TempVariablesPane() {
  const t = useT();
  const count = useApp((state) => state.tempVariables.length);
  const clearTempVariables = useApp((state) => state.clearTempVariables);
  return (
    <div className="temp-vars-pane">
      <div className="temp-vars-head">
        <span className="temp-vars-note">{t('tempVars.note')}</span>
        <span className="spacer" />
        {count ? (
          <button type="button" className="temp-vars-clear" onClick={clearTempVariables}>
            {t('tempVars.clear')}
          </button>
        ) : null}
      </div>
      <TempVariableRows />
    </div>
  );
}

/** Env menu entry: the same rows in a modal, reachable at any time. */
export function TempVariablesModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const t = useT();
  const count = useApp((state) => state.tempVariables.length);
  const clearTempVariables = useApp((state) => state.clearTempVariables);
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('tempVars.title')}
      subtitle={t('tempVars.subtitle')}
      width={520}
      className="temp-vars-modal"
      footer={
        <>
          <span className="temp-vars-foot-hint">{t('tempVars.hoverHint')}</span>
          <button
            type="button"
            className="btn btn-subtle temp-vars-clear-btn"
            disabled={!count}
            onClick={clearTempVariables}
          >
            {t('tempVars.clear')}
          </button>
          <button type="button" className="btn btn-primary" onClick={onClose}>
            {t('common.done')}
          </button>
        </>
      }
    >
      <div className="temp-vars-cols" aria-hidden="true">
        <span className="col-k">{t('tempVars.colKey')}</span>
        <span className="col-v">{t('tempVars.colValue')}</span>
        <span className="col-a">{t('tempVars.colActions')}</span>
      </div>
      <TempVariableRows />
    </Modal>
  );
}
