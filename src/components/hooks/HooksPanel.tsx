import { useMemo, useState } from 'react';
import { ArrowUpRight, Link2, Plus } from 'lucide-react';
import type {
  Hook,
  HookTiming,
  RequestNode,
  RequestPatch,
  TreeNode,
} from '../../types';
import { orderedHooks } from '../../lib/hooks';
import { walkRequests } from '../../lib/tree';
import { IconButton, Switch } from '../ui';
import { useT, type MessageKey } from '../../i18n';
import { HookEditor, newHook } from './HookEditor';

const TYPE_CODE: Record<Hook['type'], string> = {
  script: 'JS',
  request: 'RUN',
  extract: 'PATH',
  oauth: 'OA',
  delay: 'WAIT',
  set: 'SET',
};

const TYPE_LABEL: Record<Hook['type'], MessageKey> = {
  script: 'hooks.type.script',
  request: 'hooks.type.request',
  extract: 'hooks.type.extract',
  oauth: 'hooks.type.oauth',
  delay: 'hooks.type.delay',
  set: 'hooks.type.set',
};

interface HooksPanelProps {
  request: RequestNode;
  globalHooks: Hook[];
  tree: TreeNode[];
  workspaceName: string;
  onPatch: (patch: RequestPatch) => void;
  onOpenWorkspaceHooks: () => void;
}

interface HookRowProps {
  hook: Hook;
  global: boolean;
  disabled?: boolean;
  targetName: string | null;
  onEdit?: () => void;
  onToggle?: (enabled: boolean) => void;
  onOpenWorkspace?: () => void;
}

function hookSummary(
  hook: Hook,
  targetName: string | null,
  t: (key: MessageKey, params?: Record<string, string | number>) => string,
): string {
  if (hook.type === 'oauth') {
    return t('hooks.oauthWrite', {
      name: hook.variable?.trim() ? `{{${hook.variable}}}` : '—',
    });
  }
  if (hook.type === 'script') {
    const first = hook.script
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line && !line.startsWith('//'));
    return first || '—';
  }
  if (hook.type === 'delay') {
    return t('hooks.delaySummary', { ms: hook.delayMs ?? 0 });
  }
  if (hook.type === 'set') {
    return (
      (hook.variables ?? [])
        .filter((item) => item.key.trim())
        .map((item) => (item.secret ? `${item.key} (secret)` : `${item.key} = ${item.value}`))
        .join('  ·  ') || '—'
    );
  }
  const extractions = hook.extractions
    .filter((item) => item.variable.trim())
    .map(
      (item) =>
        `${item.jsonPath || '$'} → ${item.variable}${item.secret ? ' (secret)' : ''}`,
    );
  if (hook.type === 'request') {
    return [targetName ?? '—', ...extractions].join('  ·  ');
  }
  return extractions.join('  ·  ') || '—';
}

function HookRow({
  hook,
  global,
  targetName,
  onEdit,
  onToggle,
  onOpenWorkspace,
}: HookRowProps) {
  const t = useT();
  return (
    <article
      className={`hook-row ${global ? 'global' : ''} ${hook.enabled ? '' : 'off'}`}
      onClick={onEdit}
      role={onEdit ? 'button' : undefined}
      tabIndex={onEdit ? 0 : undefined}
      onKeyDown={
        onEdit
          ? (event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                onEdit();
              }
            }
          : undefined
      }
    >
      <span className={`hook-icon ${hook.type}`} aria-hidden="true">
        {TYPE_CODE[hook.type]}
      </span>
      <div className="hook-body">
        <div className="hook-title">
          <span className="hook-name">{hook.name || t(TYPE_LABEL[hook.type])}</span>
          <span className={`hook-tag ${hook.type}`}>{t(TYPE_LABEL[hook.type])}</span>
          {global ? <span className="hook-tag global">{t('hooks.global')}</span> : null}
        </div>
        <div className="hook-summary" title={hookSummary(hook, targetName, t)}>
          {hookSummary(hook, targetName, t)}
        </div>
      </div>
      {global ? (
        <button
          type="button"
          className="hook-inherited-pill"
          onClick={(event) => {
            event.stopPropagation();
            onOpenWorkspace?.();
          }}
          title={t('hooks.manageIn')}
        >
          <Link2 size={11} />
          {t('hooks.inherited')}
        </button>
      ) : (
        <div className="hook-actions" onClick={(event) => event.stopPropagation()}>
          {onToggle ? (
            <Switch
              small
              checked={hook.enabled}
              onChange={onToggle}
              label={hook.name || t(TYPE_LABEL[hook.type])}
            />
          ) : null}
          {onEdit ? (
            <IconButton
              size="sm"
              label={t('hooks.edit')}
              icon={<ArrowUpRight size={13} />}
              onClick={onEdit}
            />
          ) : null}
        </div>
      )}
    </article>
  );
}

export function HooksPanel({
  request,
  globalHooks,
  tree,
  workspaceName,
  onPatch,
  onOpenWorkspaceHooks,
}: HooksPanelProps) {
  const t = useT();
  const [editor, setEditor] = useState<{ hook: Hook; isNew: boolean } | null>(null);

  const requestHooks = request.hooks ?? [];
  const disabledIds = request.disabledGlobalHookIds ?? [];
  const disabled = useMemo(() => new Set(disabledIds), [disabledIds]);
  const preHooks = orderedHooks(globalHooks, requestHooks, 'pre', disabledIds);
  const postHooks = orderedHooks(globalHooks, requestHooks, 'post', disabledIds);
  const targets = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of walkRequests(tree)) map.set(item.request.id, item.request.name);
    return map;
  }, [tree]);

  const saveHook = (hook: Hook) => {
    const exists = requestHooks.some((item) => item.id === hook.id);
    const hooks = exists
      ? requestHooks.map((item) => (item.id === hook.id ? hook : item))
      : [...requestHooks, hook];
    onPatch({ hooks });
    setEditor(null);
  };

  const removeHook = (hook: Hook) => {
    onPatch({ hooks: requestHooks.filter((item) => item.id !== hook.id) });
    setEditor(null);
  };

  const toggleHook = (hook: Hook, enabled: boolean) => {
    onPatch({
      hooks: requestHooks.map((item) => (item.id === hook.id ? { ...item, enabled } : item)),
    });
  };

  const toggleGlobal = (hook: Hook, enabled: boolean) => {
    const next = enabled
      ? disabledIds.filter((id) => id !== hook.id)
      : [...disabledIds, hook.id];
    onPatch({ disabledGlobalHookIds: next });
  };

  const renderGroup = (timing: HookTiming, hooks: { hook: Hook; global: boolean }[]) => (
    <section className="hooks-group">
      <div className="hooks-group-head">
        <span className={`hooks-phase ${timing}`}>
          {timing === 'pre' ? t('hooks.pre') : t('hooks.post')}
        </span>
        <span className="hooks-group-hint">
          {timing === 'pre' ? t('hooks.preHint') : t('hooks.postHint')}
        </span>
        <button
          type="button"
          className="hooks-add-btn"
          onClick={() => setEditor({ hook: newHook(timing), isNew: true })}
        >
          <Plus size={11} />
          {t('hooks.add')}
        </button>
      </div>
      <div className="hooks-list">
        {hooks.length ? (
          hooks.map(({ hook, global }) => (
            <HookRow
              key={hook.id}
              hook={hook}
              global={global}
              disabled={disabled.has(hook.id)}
              targetName={hook.requestId ? targets.get(hook.requestId) ?? null : null}
              onToggle={
                global
                  ? undefined
                  : (enabled) => toggleHook(hook, enabled)
              }
              onEdit={
                global
                  ? undefined
                  : () => setEditor({ hook, isNew: false })
              }
              onOpenWorkspace={onOpenWorkspaceHooks}
            />
          ))
        ) : (
          <div className="hooks-empty-row">
            <span>{t('hooks.empty')}</span>
            <span>{t('hooks.emptyDesc')}</span>
          </div>
        )}
      </div>
    </section>
  );

  return (
    <div className="hooks-panel">
      <div className="hooks-main">
        {renderGroup('pre', preHooks)}
        {renderGroup('post', postHooks)}
      </div>

      <aside className="hooks-inherited">
        <div className="hooks-inherited-head">
          <span>{t('hooks.globalHooks')}</span>
          <span className="hooks-count count-pill">{globalHooks.length}</span>
          <span className="hooks-scope">{workspaceName}</span>
        </div>
        <p className="hooks-inherited-hint">{t('hooks.inheritedHint')}</p>
        {globalHooks.length ? (
          <div className="hooks-inherited-list">
            {globalHooks.map((hook) => {
              const enabled = !disabled.has(hook.id);
              return (
                <label
                  key={hook.id}
                  className={`hooks-inherit-row ${enabled ? '' : 'off'}`}
                >
                  <span
                    className={`hooks-check ${enabled ? 'on' : ''}`}
                    aria-hidden="true"
                  >
                    ✓
                  </span>
                  <input
                    type="checkbox"
                    className="hooks-check-input"
                    checked={enabled}
                    onChange={(event) => toggleGlobal(hook, event.target.checked)}
                  />
                  <span className="hooks-inherit-body">
                    <b>{hook.name || t(TYPE_LABEL[hook.type])}</b>
                    <small>
                      {t(TYPE_LABEL[hook.type])} ·{' '}
                      {hook.timing === 'pre' ? t('hooks.pre') : t('hooks.post')}
                    </small>
                  </span>
                </label>
              );
            })}
          </div>
        ) : (
          <p className="hooks-inherited-empty">{t('wsettings.hooks.emptyDesc')}</p>
        )}
        <div className="hooks-inherited-foot">
          {t('hooks.inheritedFoot')}{' '}
          <button type="button" onClick={onOpenWorkspaceHooks}>
            {t('hooks.manageIn')}
          </button>
        </div>
      </aside>

      <HookEditor
        open={Boolean(editor)}
        hook={editor?.hook ?? null}
        isNew={editor?.isNew ?? false}
        tree={tree}
        onClose={() => setEditor(null)}
        onSave={saveHook}
        onDelete={removeHook}
      />
    </div>
  );
}