import { useMemo, useState } from 'react';
import { Clock, Lock, RotateCw } from 'lucide-react';
import { useApp } from '../../store';
import type { HistoryEntry, KeyValue, SendRequestInput } from '../../types';
import { getMethodClass } from '../../lib/tree';
import { relativeTime } from '../../lib/format';
import { bodyLanguage, isFormBodyKind, resolveRequestBodyDisplay } from '../../lib/body';
import { CodeSurface, EmptyState, Pill, Spinner, TabGroup } from '../ui';
import { KeyValueTable } from './KeyValueTable';
import { useT } from '../../i18n';

type SnapshotTab = 'params' | 'headers' | 'body';

function queryRows(url: string): KeyValue[] {
  try {
    return [...new URL(url).searchParams].map(([key, value]) => ({
      key,
      value,
      enabled: true,
    }));
  } catch {
    return [];
  }
}

function countRows(rows: KeyValue[]): number {
  return rows.filter((row) => row.enabled && row.key.trim()).length;
}

interface Props {
  entry: HistoryEntry;
  request: SendRequestInput | undefined;
}

/** Read-only request half of a history snapshot tab. */
export function HistoryRequestPanel({ entry, request }: Props) {
  const t = useT();
  const [tab, setTab] = useState<SnapshotTab>('headers');
  const [pretty, setPretty] = useState(false);
  const sending = useApp((state) => Boolean(state.sending[entry.id]));
  const loading = useApp((state) => state.responses[entry.id]?.status === 'loading');
  const resendHistory = useApp((state) => state.resendHistory);
  const cancelRequest = useApp((state) => state.cancelRequest);

  const params = useMemo(() => queryRows(request?.url ?? ''), [request?.url]);
  const headers = request?.headers ?? [];
  const body = request?.body;
  const hasBody = Boolean(body && body.kind !== 'none');
  const bodyDisplay = useMemo(
    () => resolveRequestBodyDisplay(body?.kind, body?.raw ?? '', { pretty }),
    [body?.kind, body?.raw, pretty],
  );

  const bodyRows = useMemo<KeyValue[]>(() => {
    if (!body?.form?.length) return [];
    return body.form.map((field) => ({
      key: field.key,
      value: field.type === 'file' ? (field.fileName ?? '') : field.value,
      enabled: field.enabled,
    }));
  }, [body?.form]);

  return (
    <section className="request-panel content-card" aria-label={t('history.snapshot')}>
      <header className="request-head">
        <div className="request-title">
          <span className="request-name-static">
            {entry.requestName || entry.url}
          </span>
          <Pill tone="cyan" size="xs">
            <Clock size={10} aria-hidden="true" />
            {t('history.snapshot')}
          </Pill>
        </div>
        <div className="request-head-right">
          <span className="snapshot-time" title={entry.at}>
            {relativeTime(entry.at)}
          </span>
        </div>
      </header>

      {!request ? (
        <div className="snapshot-state">
          {loading ? (
            <Spinner size={18} />
          ) : (
            <EmptyState
              compact
              icon={<Clock size={18} />}
              title={t('history.snapshotMissing')}
              description={t('history.snapshotMissingDesc')}
            />
          )}
        </div>
      ) : (
        <>
          <div className="request-url-row">
            <div className={`method-select static ${getMethodClass(request.method)}`}>
              <span className="method-dot" />
              <span className="method-select-label">{request.method}</span>
              <Lock size={11} className="method-lock" aria-hidden="true" />
            </div>
            <div className="url-field readonly">
              <span className="url-readonly-text">{request.url}</span>
              <Lock size={11} className="url-lock" aria-hidden="true" />
            </div>
            <button
              type="button"
              className={`send-btn ${sending ? 'cancel' : ''}`}
              title={sending ? t('request.cancelTitle') : t('history.resendTitle')}
              onClick={() => {
                if (sending) cancelRequest(entry.id);
                else void resendHistory(entry.id);
              }}
            >
              {sending ? (
                <>
                  <Spinner size={13} />
                  <span>{t('request.cancel')}</span>
                </>
              ) : (
                <>
                  <RotateCw size={14} />
                  <span>{t('history.resend')}</span>
                </>
              )}
            </button>
          </div>

          <TabGroup
            className="request-subtabs"
            ariaLabel={t('history.snapshotSections')}
            value={tab}
            onChange={(id) => setTab(id as SnapshotTab)}
            items={[
              {
                id: 'params',
                label: t('request.tab.params'),
                count: params.length || undefined,
              },
              {
                id: 'headers',
                label: t('request.tab.headers'),
                count: headers.length ? countRows(headers) : undefined,
              },
              {
                id: 'body',
                label: t('request.tab.body'),
                dot: hasBody ? 'accent' : undefined,
                dotLabel: hasBody ? t('request.configured') : undefined,
              },
            ]}
            extra={
              <span className="snapshot-readonly">
                <Lock size={10} aria-hidden="true" />
                {t('history.readonly')}
              </span>
            }
          />

          <div className="request-content" role="tabpanel">
            {tab === 'params' ? (
              params.length ? (
                <KeyValueTable<KeyValue>
                  rows={params}
                  onChange={() => undefined}
                  makeRow={() => ({ key: '', value: '', enabled: true })}
                  noun={t('kv.noun.param')}
                  emptyLabel={t('request.paramsEmpty')}
                  readOnly
                />
              ) : (
                <EmptyState compact icon={<Lock size={17} />} title={t('request.paramsEmpty')} />
              )
            ) : tab === 'headers' ? (
              <KeyValueTable<KeyValue>
                rows={headers}
                onChange={() => undefined}
                makeRow={() => ({ key: '', value: '', enabled: true })}
                noun={t('kv.noun.header')}
                emptyLabel={t('request.headersEmpty')}
                readOnly
              />
            ) : !body || body.kind === 'none' ? (
              <EmptyState compact icon={<Lock size={17} />} title={t('body.noBody.title')} />
            ) : isFormBodyKind(body.kind) ? (
              <KeyValueTable<KeyValue>
                rows={bodyRows}
                onChange={() => undefined}
                makeRow={() => ({ key: '', value: '', enabled: true })}
                noun={t('kv.noun.field')}
                emptyLabel={t('body.noBody.title')}
                readOnly
              />
            ) : body.kind === 'binary' ? (
              <div className="snapshot-binary">
                {body.fileName || body.filePath || t('request.binaryMissing')}
              </div>
            ) : (
              <CodeSurface
                className="snapshot-body"
                wrapKey="historyBody"
                value={bodyDisplay.displayText}
                readOnly
                defaultWrap
                lineNumbers
                language={bodyLanguage(body.kind)}
                ariaLabel={t('request.tab.body')}
                format={
                  bodyDisplay.jsonEligible
                    ? {
                        mode: 'toggle',
                        active: pretty && bodyDisplay.prettyUsable,
                        onToggle: () => setPretty((value) => !value),
                        disabled: !bodyDisplay.prettyUsable,
                      }
                    : undefined
                }
              />
            )}
          </div>
        </>
      )}
    </section>
  );
}