import { useMemo } from 'react';
import { AlertTriangle, File, FileCode2, FolderOpen, X } from 'lucide-react';
import type { FormField, RequestBody, RequestNode } from '../../types';
import { CodeArea, EmptyState } from '../ui';
import { useApp } from '../../store';
import { KeyValueTable } from './KeyValueTable';
import { FormDataTable } from './FormDataTable';
import { pickFile } from './filePicker';

const CODE_LANGUAGE: Partial<Record<RequestBody['type'], 'json' | 'text' | 'xml'>> = {
  json: 'json',
  text: 'text',
  xml: 'xml',
};

const CODE_PLACEHOLDER: Partial<Record<RequestBody['type'], string>> = {
  json: '{ "name": "Ada Lovelace" }',
  text: 'Type the raw request body here…',
  xml: '<note>Hello from Yame</note>',
};

interface BodyEditorProps {
  request: RequestNode;
  updateBody: (body: RequestBody) => void;
  wrap: boolean;
}

export function BodyEditor({ request, updateBody, wrap }: BodyEditorProps) {
  const toast = useApp((state) => state.toast);
  const body = request.body;
  const language = CODE_LANGUAGE[body.type];

  const jsonError = useMemo(() => {
    if (body.type !== 'json' || !body.raw.trim()) return null;
    try {
      JSON.parse(body.raw);
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : 'Invalid JSON';
    }
  }, [body.type, body.raw]);

  if (body.type === 'none') {
    return (
      <div className="body-editor">
        <EmptyState
          compact
          icon={<FileCode2 size={20} />}
          title="No request body"
          description="Pick a body type above to send content with this request."
        />
      </div>
    );
  }

  if (body.type === 'binary') {
    const choose = async () => {
      try {
        const picked = await pickFile('Choose binary file');
        if (!picked) return;
        updateBody({ ...body, filePath: picked.path, fileName: picked.name });
      } catch (error) {
        toast('error', `Could not choose a file: ${String(error)}`);
      }
    };

    return (
      <div className="body-editor">
        <div className="binary-panel">
          <div className="binary-orb">
            <File size={22} />
          </div>
          <h3 className="binary-title">
            {body.fileName ? 'Binary file selected' : 'No binary file selected'}
          </h3>
          <p className="binary-desc">
            The selected file is sent as the raw request body. Choose a file to enable Send.
          </p>
          <div className="binary-actions">
            <button type="button" className="btn btn-ghost" onClick={() => void choose()}>
              <FolderOpen size={13} />
              {body.fileName ? 'Change file' : 'Choose File'}
            </button>
            {body.fileName ? (
              <button
                type="button"
                className="btn btn-subtle"
                onClick={() => updateBody({ ...body, filePath: undefined, fileName: undefined })}
              >
                <X size={13} />
                Clear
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
          noun="field"
          emptyLabel="No fields yet. Add one below."
        />
      </div>
    );
  }

  if (body.type === 'form-data') {
    return (
      <div className="body-editor">
        <FormDataTable rows={body.form ?? []} onChange={(form) => updateBody({ ...body, form })} />
      </div>
    );
  }

  return (
    <div className="body-editor">
      {jsonError ? (
        <div className="body-warning" role="status">
          <AlertTriangle size={12} />
          <span>Invalid JSON — the request will still be sent as typed.</span>
        </div>
      ) : null}
      <div className="body-code">
        <CodeArea
          value={body.raw}
          onChange={(raw) => updateBody({ ...body, raw })}
          language={language ?? 'text'}
          wrap={wrap}
          placeholder={CODE_PLACEHOLDER[body.type]}
          ariaLabel="Request body"
        />
      </div>
    </div>
  );
}