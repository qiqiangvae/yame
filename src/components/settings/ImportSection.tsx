import { useEffect, useState } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import { AlertTriangle, Check, Download, FileCode2 } from 'lucide-react';
import { useApp } from '../../store';
import { Spinner } from '../ui';
import { useT } from '../../i18n';
import type { ImportSummary } from '../../types';

function fileName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

export function ImportSection() {
  const t = useT();
  const workspaceId = useApp((state) => state.data?.workspace.id);
  const importProject = useApp((state) => state.importProject);
  const [path, setPath] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ImportSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setPath(null);
    setResult(null);
    setError(null);
    setBusy(false);
  }, [workspaceId]);

  const chooseFile = async () => {
    const selected = await open({
      multiple: false,
      directory: false,
      title: t('wsettings.import.pickTitle'),
      filters: [{ name: t('wsettings.import.formats'), extensions: ['json', 'yaml', 'yml'] }],
    });
    if (typeof selected !== 'string' || !selected) return;
    setPath(selected);
    setResult(null);
    setError(null);
  };

  const run = async () => {
    if (!path || busy) return;
    setBusy(true);
    setError(null);
    setResult(null);
    const outcome = await importProject(path);
    setBusy(false);
    if (outcome.error) {
      setError(outcome.error);
    } else {
      setResult(outcome.summary);
    }
  };

  return (
    <div className="project-section-view">
      <h2>{t('wsettings.import.title')}</h2>
      <p className="project-desc">{t('wsettings.import.desc')}</p>

      {path ? (
        <div className="import-file">
          <span className="import-file-icon">
            <FileCode2 size={15} />
          </span>
          <span className="import-file-name" title={path}>
            {fileName(path)}
          </span>
          <button type="button" className="import-file-change" onClick={() => void chooseFile()}>
            {t('wsettings.import.change')}
          </button>
        </div>
      ) : (
        <button type="button" className="import-drop" onClick={() => void chooseFile()}>
          <span className="import-drop-icon">
            <Download size={16} />
          </span>
          <span>{t('wsettings.import.choose')}</span>
          <small>{t('wsettings.import.formats')}</small>
        </button>
      )}

      <div className="import-actions">
        <button
          type="button"
          className="btn btn-primary"
          disabled={!path || busy}
          onClick={() => void run()}
        >
          {busy ? <Spinner size={11} /> : <Download size={12} />}
          {busy ? t('wsettings.import.importing') : t('wsettings.import.action')}
        </button>
        <span className="import-hint">{t('wsettings.import.hint')}</span>
      </div>

      {result ? (
        <div className="import-result" role="status">
          <div className="import-result-title">
            <Check size={12} />
            {t('wsettings.import.done', { project: result.project, format: result.format })}
          </div>
          <div className="import-stats">
            <div>
              <b>{result.requests}</b>
              <span>{t('wsettings.import.requests')}</span>
            </div>
            <div>
              <b>{result.containers}</b>
              <span>{t('wsettings.import.folders')}</span>
            </div>
            <div>
              <b>{result.environments}</b>
              <span>{t('wsettings.import.environments')}</span>
            </div>
          </div>
        </div>
      ) : null}

      {error ? (
        <div className="import-error" role="alert">
          <AlertTriangle size={13} />
          <span>{t('wsettings.import.failed', { error })}</span>
        </div>
      ) : null}
    </div>
  );
}