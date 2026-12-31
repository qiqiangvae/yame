import { useEffect, useMemo, useState } from 'react';
import { Code2, Plus, Trash2 } from 'lucide-react';
import type {
  Hook,
  HookExtraction,
  HookTiming,
  HookType,
  HookVariable,
  OAuth2Config,
  TreeNode,
} from '../../types';
import { activeEnvironmentOf, useApp } from '../../store';
import { defaultOAuth2Config } from '../../lib/auth';
import { MAX_DELAY_MS } from '../../lib/hooks';
import {
  OAuthCoreFields,
  OAuthFieldMapping,
  OAUTH_GRANT_TYPES,
} from '../oauth/OAuthFields';
import { walkRequests } from '../../lib/tree';
import { CodeArea, Modal, Switch } from '../ui';
import { useExitPresence } from '../../hooks/useExitPresence';
import { useT, type MessageKey } from '../../i18n';
import { RequestPicker } from './RequestPicker';

export const DEFAULT_SCRIPT = `// ym.env, ym.request and ym.response are available.
// Throwing an error fails this hook.

const id = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
  const r = (Math.random() * 16) | 0;
  return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
});

ym.env.set("traceId", id);
ym.request.headers.set("X-Request-Id", id);
`;

export function newHook(timing: HookTiming): Hook {
  return {
    id: crypto.randomUUID(),
    name: '',
    enabled: true,
    timing,
    type: 'script',
    script: DEFAULT_SCRIPT,
    requestId: null,
    extractions: [],
    continueOnError: timing === 'post',
    oauth2: defaultOAuth2Config(),
    variable: '',
    delayMs: 1000,
    variables: [],
  };
}

const HOOK_GRANTS = OAUTH_GRANT_TYPES.filter(
  (item) => item.id !== 'password',
);

const TYPE_LABEL: Record<HookType, MessageKey> = {
  script: 'hooks.type.script',
  request: 'hooks.type.request',
  extract: 'hooks.type.extract',
  oauth: 'hooks.type.oauth',
  delay: 'hooks.type.delay',
  set: 'hooks.type.set',
};

function defaultExtraction(): HookExtraction {
  return { jsonPath: '$.data', variable: '', secret: false };
}

function defaultVariable(): HookVariable {
  return { key: '', value: '', secret: false };
}

function clampDelay(raw: number): number {
  if (!Number.isFinite(raw)) return 0;
  return Math.min(Math.max(0, Math.round(raw)), MAX_DELAY_MS);
}

function typeForTiming(type: HookType, timing: HookTiming): HookType {
  if (type === 'extract' && timing !== 'post') return 'script';
  if (type === 'oauth' && timing === 'post') return 'script';
  return type;
}

interface HookEditorProps {
  open: boolean;
  hook: Hook | null;
  isNew: boolean;
  tree: TreeNode[];
  onClose: () => void;
  onSave: (hook: Hook) => void;
  onDelete?: (hook: Hook) => void;
}

export function HookEditor({
  open,
  hook,
  isNew,
  tree,
  onClose,
  onSave,
  onDelete,
}: HookEditorProps) {
  const t = useT();
  const env = useApp((state) => activeEnvironmentOf(state));
  const openHelp = useApp((state) => state.openHelp);
  const [draft, setDraft] = useState<Hook | null>(hook);
  // Keeps the editor mounted (with its draft) for the length of Modal's exit
  // animation instead of unmounting it in the same commit as `open`.
  const presence = useExitPresence(open && Boolean(draft));
  const requests = useMemo(
    () => walkRequests(tree).map((item) => item.request),
    [tree],
  );

  useEffect(() => {
    if (open)
      setDraft(
        hook
          ? {
              ...hook,
              extractions: hook.extractions.map((item) => ({ ...item })),
              variables: (hook.variables ?? []).map((item) => ({ ...item })),
            }
          : null,
      );
  }, [open, hook]);

  const types = useMemo<HookType[]>(
    () =>
      draft?.timing === 'post'
        ? (['script', 'request', 'extract', 'set', 'delay'] as HookType[])
        : (['script', 'request', 'set', 'delay', 'oauth'] as HookType[]),
    [draft?.timing],
  );

  if (!presence.mounted || !draft) return null;

  // Shortcut: a blank-name hook is a fresh one, so its pristine default script is dropped on type switch. Give new hooks a real submit handler if blank names ever become allowed.
  const pristineScript = isNew && !hook?.name.trim();
  const oauth = draft.oauth2 ?? defaultOAuth2Config();
  const patchOAuth = (patch: Partial<OAuth2Config>) =>
    update({ oauth2: { ...oauth, ...patch } });

  const update = (patch: Partial<Hook>) => {
    setDraft((current) => {
      if (!current) return current;
      const next = { ...current, ...patch };
      if (patch.timing) {
        next.type = typeForTiming(next.type, patch.timing);
        next.continueOnError = patch.timing === 'post';
      }
      if (patch.type === 'extract') next.timing = 'post';
      if (patch.type === 'oauth') next.timing = 'pre';
      if (patch.type === 'request' && !next.requestId) {
        next.requestId = requests[0]?.id ?? null;
      }
      return next;
    });
  };

  const updateExtraction = (index: number, patch: Partial<HookExtraction>) => {
    setDraft((current) =>
      current
        ? {
            ...current,
            extractions: current.extractions.map((item, itemIndex) =>
              itemIndex === index ? { ...item, ...patch } : item,
            ),
          }
        : current,
    );
  };

  const updateVariable = (index: number, patch: Partial<HookVariable>) => {
    setDraft((current) =>
      current
        ? {
            ...current,
            variables: (current.variables ?? []).map((item, itemIndex) =>
              itemIndex === index ? { ...item, ...patch } : item,
            ),
          }
        : current,
    );
  };

  const setMissingVariable =
    draft.type === 'set' && !(draft.variables ?? []).some((item) => item.key.trim());

  const canSave =
    draft.name.trim().length > 0 &&
    (draft.type !== 'request' || Boolean(draft.requestId)) &&
    (draft.type !== 'oauth' || Boolean(draft.variable?.trim())) &&
    !setMissingVariable;

  const delayValue = clampDelay(draft.delayMs ?? 0);
  const delayEquivalent =
    delayValue < 1000
      ? `${delayValue} ms`
      : delayValue < 60_000
        ? t('hooks.delayUnitSeconds', { n: Number((delayValue / 1000).toFixed(2)) })
        : (() => {
            const minutes = Math.floor(delayValue / 60_000);
            const seconds = Number(((delayValue % 60_000) / 1000).toFixed(2));
            return seconds
              ? t('hooks.delayUnitMinuteSeconds', { m: minutes, s: seconds })
              : t('hooks.delayUnitMinutes', { m: minutes });
          })();

  const submit = () => {
    if (!canSave) return;
    onSave({
      ...draft,
      script: pristineScript && draft.type !== 'script' ? '' : draft.script,
      name: draft.name.trim(),
      variable: (draft.variable ?? '').trim(),
      oauth2: draft.type === 'oauth' ? oauth : draft.oauth2,
      extractions: draft.extractions.filter((item) => item.variable.trim()),
      delayMs: clampDelay(draft.delayMs ?? 0),
      variables: (draft.variables ?? [])
        .map((item) => ({ ...item, key: item.key.trim() }))
        .filter((item) => item.key),
    });
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={isNew ? t('hooks.newTitle') : t('hooks.editTitle')}
      subtitle={isNew ? undefined : draft.name}
      width={760}
      className="hook-editor-modal"
      footer={
        <>
          {!isNew && onDelete ? (
            <button
              type="button"
              className="btn btn-ghost hook-editor-delete"
              onClick={() => onDelete(draft)}
            >
              <Trash2 size={13} />
              {t('hooks.delete')}
            </button>
          ) : null}
          <span className="hook-editor-foot-spacer" />
          <button type="button" className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!canSave}
            title={
              !canSave
                ? setMissingVariable
                  ? t('hooks.setMissingVariable')
                  : draft.type === 'oauth' && !draft.variable?.trim()
                    ? t('hooks.oauthMissingVariable')
                    : t('hooks.noRequestSelected')
                : undefined
            }
            onClick={submit}
          >
            {t('hooks.save')}
          </button>
        </>
      }
    >
      <div className="hook-editor">
        <div className="hook-editor-row">
          <label className="hook-field hook-field-name">
            <span>{t('hooks.name')}</span>
            <input
              className="project-input"
              value={draft.name}
              onChange={(event) => update({ name: event.target.value })}
              placeholder={t('hooks.namePlaceholder')}
              spellCheck={false}
            />
          </label>

          <div className="hook-field">
            <span>{t('hooks.run')}</span>
            <div className="segmented hook-segmented" role="group" aria-label={t('hooks.run')}>
              <button
                type="button"
                className={draft.timing === 'pre' ? 'on' : ''}
                onClick={() => update({ timing: 'pre' })}
              >
                {t('hooks.pre')}
              </button>
              <button
                type="button"
                className={draft.timing === 'post' ? 'on' : ''}
                disabled={draft.type === 'oauth'}
                onClick={() => update({ timing: 'post' })}
              >
                {t('hooks.post')}
              </button>
            </div>
          </div>
        </div>

        <div className="hook-editor-row">
          <label className="hook-field">
            <span>{t('hooks.type')}</span>
            <select
              className="project-select"
              value={draft.type}
              onChange={(event) => update({ type: event.target.value as HookType })}
            >
              {types.map((type) => (
                <option key={type} value={type}>
                  {t(TYPE_LABEL[type])}
                </option>
              ))}
            </select>
            <small className="hook-field-hint">
              {draft.timing === 'post' ? t('hooks.typesAfter') : t('hooks.typesBefore')}
            </small>
          </label>

          {draft.type === 'request' ? (
            <div className="hook-field">
              <span>{t('hooks.request')}</span>
              <RequestPicker
                tree={tree}
                value={draft.requestId}
                onChange={(requestId) => update({ requestId })}
              />
            </div>
          ) : null}

          <label className="hook-field">
            <span>{t('hooks.ifHookFails')}</span>
            <select
              className="project-select"
              value={draft.continueOnError ? 'continue' : 'stop'}
              onChange={(event) => update({ continueOnError: event.target.value === 'continue' })}
            >
              <option value="stop">{t('hooks.stopRequest')}</option>
              <option value="continue">{t('hooks.continueAnyway')}</option>
            </select>
          </label>
        </div>

        {draft.type === 'oauth' ? (
          <div className="hook-oauth-fields">
            <OAuthCoreFields
              config={oauth}
              onChange={patchOAuth}
              idPrefix="hook-oauth"
              env={env}
              grants={HOOK_GRANTS}
            />
            <label className="hook-field">
              <span>{t('hooks.writeVariable')}</span>
              <div className="hook-var-row">
                <input
                  className="project-input"
                  value={draft.variable ?? ''}
                  placeholder={t('hooks.variablePlaceholder')}
                  onChange={(event) => update({ variable: event.target.value })}
                  spellCheck={false}
                  autoCapitalize="off"
                  autoCorrect="off"
                />
                <span className="hook-var-chip">{`{{${draft.variable?.trim() || '…'}}}`}</span>
              </div>
              <small className="hook-field-hint">
                {t('hooks.variableHint', {
                  name: `{{${draft.variable?.trim() || '…'}}}`,
                })}
              </small>
            </label>
            <OAuthFieldMapping config={oauth} onChange={patchOAuth} />
          </div>
        ) : null}

        {draft.type === 'delay' ? (
          <div className="hook-field hook-delay-field">
            <span>{t('hooks.delayDuration')}</span>
            <div className="hook-delay-row">
              <span className="hook-delay-input">
                <input
                  className="project-input"
                  value={String(delayValue)}
                  inputMode="numeric"
                  aria-label={t('hooks.delayDuration')}
                  onChange={(event) =>
                    update({ delayMs: clampDelay(Number(event.target.value)) })
                  }
                />
                <i>ms</i>
              </span>
              <span className="hook-delay-convert">= {delayEquivalent}</span>
              <span className="hook-delay-max">{t('hooks.delayMax')}</span>
            </div>
          </div>
        ) : null}

        {draft.type === 'set' ? (
          <div className="hook-field hook-set-field">
            <span className="hook-extract-head">
              {t('hooks.setVariables')}
              <button
                type="button"
                className="hook-add-row"
                onClick={() =>
                  setDraft((current) =>
                    current
                      ? {
                          ...current,
                          variables: [...(current.variables ?? []), defaultVariable()],
                        }
                      : current,
                  )
                }
              >
                <Plus size={11} />
                {t('hooks.addRow')}
              </button>
            </span>
            {(draft.variables ?? []).length ? (
              <div className="hook-extract-table hook-set-table">
                <div className="hook-set-row hook-set-header">
                  <span>{t('hooks.variable')}</span>
                  <span>{t('hooks.value')}</span>
                  <span className="hook-set-secret-head">{t('hooks.secret')}</span>
                  <span />
                </div>
                {(draft.variables ?? []).map((variable, index) => (
                  <div className="hook-set-row" key={index}>
                    <input
                      className="project-input"
                      value={variable.key}
                      onChange={(event) => updateVariable(index, { key: event.target.value })}
                      placeholder="debug"
                      spellCheck={false}
                    />
                    <input
                      className="project-input"
                      value={variable.value}
                      onChange={(event) => updateVariable(index, { value: event.target.value })}
                      placeholder="true"
                      spellCheck={false}
                    />
                    <span className="hook-set-secret">
                      <Switch
                        small
                        checked={variable.secret}
                        onChange={(secret) => updateVariable(index, { secret })}
                        label={t('hooks.secret')}
                      />
                    </span>
                    <button
                      type="button"
                      className="hook-row-action"
                      aria-label={t('common.delete')}
                      onClick={() =>
                        setDraft((current) =>
                          current
                            ? {
                                ...current,
                                variables: (current.variables ?? []).filter(
                                  (_, itemIndex) => itemIndex !== index,
                                ),
                              }
                            : current,
                        )
                      }
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <button
                type="button"
                className="hook-empty-extract"
                onClick={() =>
                  setDraft((current) =>
                    current ? { ...current, variables: [defaultVariable()] } : current,
                  )
                }
              >
                <Plus size={12} />
                {t('hooks.addRow')}
              </button>
            )}
            <small className="hook-field-hint">{t('hooks.setHint')}</small>
          </div>
        ) : null}

        {draft.type === 'script' ? (
          <div className="hook-field hook-script-field">
            <span>
              <Code2 size={12} />
              {t('hooks.script')}
              <em>{t('hooks.scriptHint')}</em>
            </span>
            <CodeArea
              value={draft.script}
              onChange={(script) => update({ script })}
              language="text"
              wrap
              style={{ height: 210 }}
              ariaLabel={t('hooks.script')}
            />
            <div className="hook-api-row">
              <small className="hook-field-hint hook-api-hint">
                ym.env.get / set / unset · ym.request.method / url / headers / body · ym.response.status / bodyText / json() · ym.console.log
              </small>
              <button
                type="button"
                className="hook-api-link"
                onClick={() => openHelp('script')}
              >
                {t('help.entry.api')}
              </button>
            </div>
          </div>
        ) : null}

        {draft.type === 'request' || draft.type === 'extract' ? (
          <div className="hook-field hook-extract-field">
            <span className="hook-extract-head">
              {t('hooks.extract')}
              <button
                type="button"
                className="hook-add-row"
                onClick={() =>
                  setDraft((current) =>
                    current
                      ? { ...current, extractions: [...current.extractions, defaultExtraction()] }
                      : current,
                  )
                }
              >
                <Plus size={11} />
                {t('hooks.addRow')}
              </button>
            </span>

            {draft.extractions.length ? (
              <div className="hook-extract-table">
                <div className="hook-extract-row hook-extract-header">
                  <span>{t('hooks.jsonPath')}</span>
                  <span>{t('hooks.variable')}</span>
                  <span>{t('hooks.secret')}</span>
                  <span />
                </div>
                {draft.extractions.map((extraction, index) => (
                  <div className="hook-extract-row" key={index}>
                    <span className="hook-extract-source">
                      <button
                        type="button"
                        className="hook-extract-toggle"
                        title={t('hooks.sourceHint')}
                        onClick={() =>
                          updateExtraction(
                            index,
                            extraction.header
                              ? { header: null }
                              : { header: 'ETag' },
                          )
                        }
                      >
                        {extraction.header ? 'Header' : 'JSON'}
                      </button>
                      {extraction.header ? (
                        <input
                          className="project-input"
                          value={extraction.header}
                          onChange={(event) =>
                            updateExtraction(index, { header: event.target.value })
                          }
                          placeholder="ETag"
                          spellCheck={false}
                        />
                      ) : (
                        <input
                          className="project-input"
                          value={extraction.jsonPath}
                          onChange={(event) =>
                            updateExtraction(index, { jsonPath: event.target.value })
                          }
                          placeholder="$.data.token"
                          spellCheck={false}
                        />
                      )}
                    </span>
                    <input
                      className="project-input"
                      value={extraction.variable}
                      onChange={(event) =>
                        updateExtraction(index, { variable: event.target.value })
                      }
                      placeholder="token"
                      spellCheck={false}
                    />
                    <span className="hook-extract-secret">
                      <Switch
                        small
                        checked={extraction.secret}
                        onChange={(secret) => updateExtraction(index, { secret })}
                        label={t('hooks.secret')}
                      />
                    </span>
                    <button
                      type="button"
                      className="hook-row-action"
                      aria-label={t('common.delete')}
                      onClick={() =>
                        setDraft((current) =>
                          current
                            ? {
                                ...current,
                                extractions: current.extractions.filter(
                                  (_, itemIndex) => itemIndex !== index,
                                ),
                              }
                            : current,
                        )
                      }
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <button
                type="button"
                className="hook-empty-extract"
                onClick={() =>
                  setDraft((current) =>
                    current
                      ? { ...current, extractions: [defaultExtraction()] }
                      : current,
                  )
                }
              >
                <Plus size={12} />
                {t('hooks.addRow')}
              </button>
            )}

            <small className="hook-field-hint">{t('hooks.writesTo')}</small>
          </div>
        ) : null}
      </div>
    </Modal>
  );
}