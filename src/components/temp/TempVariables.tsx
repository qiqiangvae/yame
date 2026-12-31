import { type ReactNode } from 'react';
import { Check, Download, Eye, EyeOff, X } from 'lucide-react';
import { MASK } from '../../lib/mask';
import { useApp } from '../../store';
import { useT } from '../../i18n';
import { Modal, VariableList, type VariableRow } from '../ui';

/**
 * The store's temp variables as shared rows. Save / remove / reveal stay
 * hidden until the row is hovered or focused: they are low-frequency actions
 * and the keys themselves are what matters.
 */
function useTempVariableRows(): { rows: VariableRow[]; empty: ReactNode } {
  const t = useT();
  const rows = useApp((state) => state.tempVariables);
  const revealed = useApp((state) => state.revealedSecrets);
  const toggleReveal = useApp((state) => state.toggleSecretVisibility);
  const saveTempVariable = useApp((state) => state.saveTempVariable);
  const removeTempVariable = useApp((state) => state.removeTempVariable);
  const envId = useApp((state) => state.data?.workspace.activeEnvironmentId ?? '');

  return {
    rows: rows.map((row) => {
      const isRevealed = Boolean(revealed[`${envId}:${row.key}`]);
      const masked = row.secret && !isRevealed;
      return {
        key: row.key,
        value: masked ? MASK : row.value,
        masked,
        valueTitle: masked ? undefined : row.value,
        badge: row.saved ? (
          <span className="var-row-badge" title={t('tempVars.saved')}>
            <Check size={11} aria-hidden="true" />
            {t('tempVars.saved')}
          </span>
        ) : undefined,
        actions: (
          <>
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
          </>
        ),
      };
    }),
    empty: (
      <>
        <span>{t('tempVars.empty')}</span>
        <span>{t('tempVars.emptyHint')}</span>
      </>
    ),
  };
}

/** Response panel tab: the temp variables written by single-request hooks. */
export function TempVariablesPane() {
  const t = useT();
  const count = useApp((state) => state.tempVariables.length);
  const clearTempVariables = useApp((state) => state.clearTempVariables);
  const { rows, empty } = useTempVariableRows();
  return (
    <div className="temp-vars-pane">
      <VariableList
        note={t('tempVars.note')}
        actions={
          count ? (
            <button type="button" className="temp-vars-clear" onClick={clearTempVariables}>
              {t('tempVars.clear')}
            </button>
          ) : null
        }
        rows={rows}
        empty={empty}
      />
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
  const { rows, empty } = useTempVariableRows();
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
      <VariableList rows={rows} empty={empty} />
    </Modal>
  );
}
