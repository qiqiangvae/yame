import { useMemo, useState } from 'react';
import { Info, Pencil, Plus } from 'lucide-react';
import type { Hook, HookTiming, WorkspaceData } from '../../types';
import { useApp } from '../../store';
import { walkRequests } from '../../lib/tree';
import { reorderTimingHooks } from '../../lib/hooks';
import { Switch } from '../ui';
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

function summary(
  hook: Hook,
  nameOf: (id: string) => string,
  t: (key: MessageKey, params?: Record<string, string | number>) => string,
): string {
  if (hook.type === 'oauth') {
    return t('hooks.oauthWrite', {
      name: hook.variable?.trim() ? `{{${hook.variable}}}` : '—',
    });
  }
  if (hook.type === 'script') {
    return (
      hook.script
        .split('\n')
        .map((line) => line.trim())
        .find((line) => line && !line.startsWith('//')) ?? '—'
    );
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
    .map((item) => `${item.jsonPath || '$'} → ${item.variable}`);
  if (hook.type === 'request') {
    return [hook.requestId ? nameOf(hook.requestId) : '—', ...extractions].join('  ·  ');
  }
  return extractions.join('  ·  ') || '—';
}

export function WorkspaceHooksSection({ data }: { data: WorkspaceData }) {
  const t = useT();
  const saveWorkspaceHooks = useApp((state) => state.saveWorkspaceHooks);
  const askConfirm = useApp((state) => state.askConfirm);
  const [editor, setEditor] = useState<{ hook: Hook; isNew: boolean } | null>(null);
  const [dragHook, setDragHook] = useState<{ id: string; timing: HookTiming } | null>(null);
  const [dropAt, setDropAt] = useState<{ id: string; after: boolean } | null>(null);

  const hooks = data.hooks ?? [];
  const requests = useMemo(
    () => walkRequests(data.tree).map((item) => item.request),
    [data.tree],
  );
  const nameOf = useMemo(() => {
    const map = new Map(requests.map((request) => [request.id, request.name]));
    return (id: string) => map.get(id) ?? id;
  }, [requests]);

  const persist = async (next: Hook[]) => {
    await saveWorkspaceHooks(next);
  };

  const saveHook = (hook: Hook) => {
    const exists = hooks.some((item) => item.id === hook.id);
    const next = exists
      ? hooks.map((item) => (item.id === hook.id ? hook : item))
      : [...hooks, hook];
    setEditor(null);
    void persist(next);
  };

  const removeHook = async (hook: Hook) => {
    setEditor(null);
    const confirmed = await askConfirm({
      title: t('hooks.deleteTitle'),
      message: t('hooks.deleteMessage', { name: hook.name }),
      confirmLabel: t('hooks.deleteConfirm'),
      danger: true,
    });
    if (!confirmed) return;
    void persist(hooks.filter((item) => item.id !== hook.id));
  };

  const toggleHook = (hook: Hook, enabled: boolean) => {
    void persist(hooks.map((item) => (item.id === hook.id ? { ...item, enabled } : item)));
  };

  const endHookDrag = () => {
    setDragHook(null);
    setDropAt(null);
  };

  const dropHook = () => {
    const from = dragHook;
    const at = dropAt;
    endHookDrag();
    if (!from || !at || at.id === from.id) return;
    const group = hooks.filter((hook) => hook.timing === from.timing);
    const index = group.findIndex((hook) => hook.id === at.id);
    if (index === -1) return;
    const next = reorderTimingHooks(
      hooks,
      from.timing,
      from.id,
      at.after ? index + 1 : index,
    );
    if (next) void persist(next);
  };

  const moveHook = (hook: Hook, delta: number) => {
    const group = hooks.filter((item) => item.timing === hook.timing);
    const index = group.findIndex((item) => item.id === hook.id);
    const target = index + delta;
    if (index === -1 || target < 0 || target >= group.length) return;
    const next = reorderTimingHooks(
      hooks,
      hook.timing,
      hook.id,
      delta < 0 ? index - 1 : index + 2,
    );
    if (next) void persist(next);
  };

  const renderGroup = (timing: HookTiming) => {
    const group = hooks.filter((hook) => hook.timing === timing);
    return (
      <section className="whooks-group">
        <div className="whooks-group-head">
          <span className={`hooks-phase ${timing}`}>
            {timing === 'pre' ? t('hooks.pre') : t('hooks.post')}
          </span>
          <span className="whooks-group-count count-quiet">
            {t('wsettings.hooks.countHooks', { count: group.length })}
          </span>
        </div>
        {group.length ? (
          group.map((hook) => (
            <article
              key={hook.id}
              className={`hook-row whooks-row ${hook.enabled ? '' : 'off'} ${
                dragHook?.id === hook.id ? 'is-dragging' : ''
              } ${
                dropAt?.id === hook.id
                  ? dropAt.after
                    ? 'is-drop-after'
                    : 'is-drop-before'
                  : ''
              }`}
              draggable
              tabIndex={0}
              onDragStart={(event) => {
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('text/plain', hook.id);
                setDragHook({ id: hook.id, timing });
                setDropAt(null);
              }}
              onDragOver={(event) => {
                event.preventDefault();
                event.dataTransfer.dropEffect = 'move';
                if (!dragHook || dragHook.timing !== timing) return;
                if (dragHook.id === hook.id) {
                  setDropAt(null);
                  return;
                }
                const rect = event.currentTarget.getBoundingClientRect();
                const after = rect.height ? (event.clientY - rect.top) / rect.height > 0.5 : false;
                setDropAt((current) =>
                  current?.id === hook.id && current.after === after
                    ? current
                    : { id: hook.id, after },
                );
              }}
              onDrop={(event) => {
                event.preventDefault();
                event.stopPropagation();
                dropHook();
              }}
              onDragEnd={endHookDrag}
              onKeyDown={(event) => {
                if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
                event.preventDefault();
                moveHook(hook, event.key === 'ArrowUp' ? -1 : 1);
              }}
            >
              <span className={`hook-icon ${hook.type}`} aria-hidden="true">
                {TYPE_CODE[hook.type]}
              </span>
              <div className="hook-body">
                <div className="hook-title">
                  <span className="hook-name">{hook.name}</span>
                  <span className={`hook-tag ${hook.type}`}>{t(TYPE_LABEL[hook.type])}</span>
                </div>
                <div className="hook-summary" title={summary(hook, nameOf, t)}>
                  {summary(hook, nameOf, t)}
                </div>
              </div>
              <div className="hook-actions">
                <Switch
                  small
                  checked={hook.enabled}
                  onChange={(enabled) => toggleHook(hook, enabled)}
                  label={hook.name}
                />
                <button
                  type="button"
                  className="btn btn-ghost whooks-edit"
                  onClick={() => setEditor({ hook, isNew: false })}
                >
                  <Pencil size={12} />
                  {t('wsettings.hooks.edit')}
                </button>
              </div>
            </article>
          ))
        ) : (
          <div className="hooks-empty-row">
            <span>{t('wsettings.hooks.empty')}</span>
            <span>{t('wsettings.hooks.emptyDesc')}</span>
          </div>
        )}
      </section>
    );
  };

  return (
    <div className="project-section-view">
      <div className="whooks-head">
        <div>
          <h2>{t('wsettings.hooks.title')}</h2>
          <p className="project-desc">{t('wsettings.hooks.desc')}</p>
        </div>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => setEditor({ hook: newHook('pre'), isNew: true })}
        >
          <Plus size={13} />
          {t('wsettings.hooks.new')}
        </button>
      </div>

      <div className="whooks-note">
        <Info size={13} />
        <span>{t('wsettings.hooks.order')}</span>
      </div>

      {renderGroup('pre')}
      {renderGroup('post')}

      <HookEditor
        open={Boolean(editor)}
        hook={editor?.hook ?? null}
        isNew={editor?.isNew ?? false}
        tree={data.tree}
        onClose={() => setEditor(null)}
        onSave={saveHook}
        onDelete={removeHook}
      />
    </div>
  );
}