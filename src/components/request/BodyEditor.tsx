import { useEffect, useState } from 'react';
import { AlertTriangle, File, FileCode2, FolderOpen, X } from 'lucide-react';
import type { Environment, FormField, RequestBody, RequestNode } from '../../types';
import { CodeSurface, EmptyState } from '../ui';
import { prettyJson } from '../../lib/format';
import { bodyLanguage } from '../../lib/body';
import { useApp } from '../../store';
import { KeyValueTable } from './KeyValueTable';
import { FormDataTable } from './FormDataTable';
import { pickFile } from './filePicker';
import { useT } from '../../i18n';

const CODE_PLACEHOLDER: Partial<Record<RequestBody['type'], string>> = {
  json: '{ "name": "Ada Lovelace" }',
  xml: '<note>Hello from Yame</note>',
};

interface BodyEditorProps {
  request: RequestNode;
  env: Environment | null;
  updateBody: (body: RequestBody) => void;
}

/**
 * Validates JSON after the user pauses; parsing a large body synchronously on
 * every keystroke stalls the editor.
 */
function useJsonError(type: RequestBody['type'], raw: string): string | null {
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (type !== 'json' || !raw.trim()) {
      setError(null);
      return;
    }
    const timer = window.setTimeout(() => {
      try {
        JSON.parse(raw);
        setError(null);
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : 'Invalid JSON');
      }
    }, 250);
    return () => window.clearTimeout(timer);
  }, [raw, type]);

  return error;
}

export function BodyEditor({ request, env, updateBody }: BodyEditorProps) {
  const t = useT();
  const toast = useApp((state) => state.toast);
  const body = request.body;
  const jsonError = useJsonError(body.type, body.raw);

  const formatJson = () => {
    const result = prettyJson(body.raw);
    if (!result.ok) {
      toast('error', t('request.formatError'));
      return;
    }
    updateBody({ ...body, raw: result.text });
  };

  if (body.type === 'none') {
    return (
      <div className="body-editor">
        <EmptyState
          compact
          icon={<FileCode2 size={20} />}
          title={t('body.noBody.title')}
          description={t('body.noBody.desc')}
        />
      </div>
    );
  }

  if (body.type === 'binary') {
    const choose = async () => {
      try {
        const picked = await pickFile(t('body.chooseBinary'));
        if (!picked) return;
        updateBody({ ...body, filePath: picked.path, fileName: picked.name });
      } catch (error) {
        toast('error', t('kv.chooseFailed', { error: String(error) }));
      }
    };

    return (
      <div className="body-editor">
        <div className="binary-panel">
          <div className="binary-orb">
            <File size={22} />
          </div>
          <h3 className="binary-title">
            {body.fileName ? t('body.binarySelected') : t('body.binaryEmpty')}
          </h3>
          <p className="binary-desc">{t('body.binaryDesc')}</p>
          <div className="binary-actions">
            <button type="button" className="btn btn-ghost" onClick={() => void choose()}>
              <FolderOpen size={13} />
              {body.fileName ? t('body.changeFile') : t('body.chooseFile')}
            </button>
            {body.fileName ? (
              <button
                type="button"
                className="btn btn-subtle"
                onClick={() => updateBody({ ...body, filePath: undefined, fileName: undefined })}
              >
                <X size={13} />
                {t('body.clear')}
              </button>
            ) : null}
          </div>
          {body.fileName ? (
            <div className="binary-file" title={body.filePath}>
              <File size={12} />
              <span>{body.fileName}</span>
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  if (body.type === 'x-www-form-urlencoded') {
    return (
      <div className="body-editor">
        <KeyValueTable<FormField>
          rows={body.form ?? []}
          onChange={(form) => updateBody({ ...body, form })}
          makeRow={() => ({ key: '', value: '', enabled: true, type: 'text' })}
          noun={t('kv.noun.field')}
          emptyLabel={t('kv.noFields')}
          env={env}
        />
      </div>
    );
  }

  if (body.type === 'form-data') {
    return (
      <div className="body-editor">
        <FormDataTable rows={body.form ?? []} onChange={(form) => updateBody({ ...body, form })} env={env} />
      </div>
    );
  }

  return (
    <div className={`body-editor ${jsonError ? 'has-json-warning' : ''}`}>
      <CodeSurface
        className="body-code"
        wrapKey="requestBody"
        value={body.raw}
        onChange={(raw) => updateBody({ ...body, raw })}
        language={bodyLanguage(body.type)}
        placeholder={
          body.type === 'text' ? t('body.placeholder.text') : CODE_PLACEHOLDER[body.type]
        }
        ariaLabel={t('body.aria')}
        format={
          body.type === 'json'
            ? { mode: 'action', onFormat: formatJson }
            : undefined
        }
      />
      {jsonError ? (
        <div className="body-json-warning" role="status">
          <AlertTriangle size={12} />
          <span>{t('body.jsonInvalid')}</span>
        </div>
      ) : null}
    </div>
  );
}