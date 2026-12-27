import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Download,
  FileQuestion,
  FileText,
  ImageOff,
} from 'lucide-react';
import { contentTypeKind, formatBytes } from '../../lib/format';
import type { HttpResponse } from '../../types';
import { CodeSurface, EmptyState, type CodeSurfaceFormat } from '../ui';
import { ResponseFindBar, type ResponseFindState } from './ResponseFindBar';
import {
  contentTypeLabel,
  countLines,
  imageDataUrl,
  MAX_LINE_NUMBER_LINES,
} from './responseUtils';
import { useT } from '../../i18n';

interface ResponseBodyProps {
  response: HttpResponse;
  displayText: string | null;
  jsonLanguage: boolean;
  onSave: () => void;
  format?: CodeSurfaceFormat;
  /** Null when the find bar is closed. */
  find?: ResponseFindState | null;
}

export function ResponseBody({
  response,
  displayText,
  jsonLanguage,
  onSave,
  format,
  find,
}: ResponseBodyProps) {
  const t = useT();
  const showLineNumbers = useMemo(
    () => displayText !== null && countLines(displayText) <= MAX_LINE_NUMBER_LINES,
    [displayText],
  );

  return (
    <div className="response-main">
      {response.truncated ? (
        <div className="response-truncated" role="status">
          <AlertTriangle size={12} aria-hidden="true" />
          <span>{t('response.truncated')}</span>
        </div>
      ) : null}

      {find && displayText !== null ? <ResponseFindBar {...find} /> : null}

      {displayText !== null ? (
        <CodeSurface
          className="response-code-wrap"
          codeClassName="response-code"
          value={displayText}
          language={jsonLanguage ? 'json' : 'text'}
          readOnly
          lineNumbers={showLineNumbers}
          ariaLabel={t('body.aria')}
          format={format}
          findQuery={find?.query ?? null}
          findCurrent={find?.current ?? 0}
        />
      ) : response.bodyBase64 ? (
        <BinaryBody response={response} onSave={onSave} />
      ) : (
        <EmptyState
          compact
          icon={<FileText size={20} />}
          title={t('response.noBody.title')}
          description={
            response.status === 204
              ? t('response.noBody.204')
              : response.status === 304
                ? t('response.noBody.304')
                : t('response.noBody.generic')
          }
        />
      )}
    </div>
  );
}

function BinaryBody({
  response,
  onSave,
}: {
  response: HttpResponse;
  onSave: () => void;
}) {
  const t = useT();
  const kind = contentTypeKind(response.contentType);
  const body = response.bodyBase64 ?? '';
  const [imageBroken, setImageBroken] = useState(false);

  useEffect(() => {
    setImageBroken(false);
  }, [response]);

  if (kind === 'image' && !imageBroken) {
    return (
      <div className="response-binary">
        <div className="response-image-stage">
          <img
            className="response-image"
            src={imageDataUrl(response.contentType, body)}
            alt={t('response.imageAlt')}
            draggable={false}
            onError={() => setImageBroken(true)}
          />
        </div>
        <div className="response-image-caption">
          <span>{contentTypeLabel(response.contentType)}</span>
          <span>{formatBytes(response.size)}</span>
        </div>
      </div>
    );
  }

  const isPdf = kind === 'pdf';
  return (
    <div className="response-binary">
      <div className="response-binary-center">
        <div className="response-binary-icon">
          {imageBroken ? (
            <ImageOff size={23} aria-hidden="true" />
          ) : isPdf ? (
            <FileText size={23} aria-hidden="true" />
          ) : (
            <FileQuestion size={23} aria-hidden="true" />
          )}
        </div>
        <h3>
          {imageBroken
            ? t('response.imageUnavailable')
            : isPdf
              ? t('response.pdf')
              : t('response.binary')}
        </h3>
        <p>
          {contentTypeLabel(response.contentType)} · {formatBytes(response.size)}
        </p>
        <button type="button" className="btn btn-ghost" onClick={onSave}>
          <Download size={13} aria-hidden="true" />
          {t('response.save')}
        </button>
      </div>
    </div>
  );
}