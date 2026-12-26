import { useState } from 'react';
import { ArrowUpRight, Info, Plus } from 'lucide-react';
import type { Assertion, RequestNode, RequestPatch } from '../../types';
import {
  assertionBadge,
  formatAssertionExpression,
} from '../../lib/assertions';
import { IconButton, Switch } from '../ui';
import { useT, type MessageKey } from '../../i18n';
import { AssertionEditor, newAssertion } from './AssertionEditor';
import { BUILTIN_EXPRESSIONS, badgeClass, badgeLabelKey } from './labels';

interface AssertionsPanelProps {
  request: RequestNode;
  onPatch: (patch: RequestPatch) => void;
}

type PresetKind =
  | 'status2xx'
  | 'jsonEquals'
  | 'arrayNonEmpty'
  | 'headerContains'
  | 'durationLt';

const PRESETS: { kind: PresetKind; labelKey: MessageKey }[] = [
  { kind: 'status2xx', labelKey: 'assertions.preset.status2xx' },
  { kind: 'jsonEquals', labelKey: 'assertions.preset.jsonEquals' },
  { kind: 'arrayNonEmpty', labelKey: 'assertions.preset.arrayNonEmpty' },
  { kind: 'headerContains', labelKey: 'assertions.preset.headerContains' },
  { kind: 'durationLt', labelKey: 'assertions.preset.durationLt' },
];

export function AssertionsPanel({ request, onPatch }: AssertionsPanelProps) {
  const t = useT();
  const [editor, setEditor] = useState<{ assertion: Assertion; isNew: boolean } | null>(
    null,
  );
  const assertions = request.assertions ?? [];
  const enabled = assertions.filter((item) => item.enabled).length;

  const saveAssertion = (assertion: Assertion) => {
    const exists = assertions.some((item) => item.id === assertion.id);
    const next = exists
      ? assertions.map((item) => (item.id === assertion.id ? assertion : item))
      : [...assertions, assertion];
    onPatch({ assertions: next });
    setEditor(null);
  };

  const removeAssertion = (assertion: Assertion) => {
    onPatch({ assertions: assertions.filter((item) => item.id !== assertion.id) });
    setEditor(null);
  };

  const toggleAssertion = (assertion: Assertion, nextEnabled: boolean) => {
    onPatch({
      assertions: assertions.map((item) =>
        item.id === assertion.id ? { ...item, enabled: nextEnabled } : item,
      ),
    });
  };

  const addPreset = (kind: PresetKind) => {
    if (kind === 'status2xx') {
      const first: Assertion = {
        ...newAssertion(),
        name: t('assertions.preset.statusGteName'),
        expression: 'status',
        operator: 'gte',
        expected: '200',
      };
      const second: Assertion = {
        ...newAssertion(),
        name: t('assertions.preset.statusLtName'),
        expression: 'status',
        operator: 'lt',
        expected: '300',
      };
      onPatch({ assertions: [...assertions, first, second] });
      return;
    }
    const base = newAssertion();
    let preset: Assertion;
    if (kind === 'jsonEquals') {
      preset = { ...base, expression: 'json("$.data")', operator: 'equals', expected: '' };
    } else if (kind === 'arrayNonEmpty') {
      preset = {
        ...base,
        expression: 'json("$.data.items")',
        operator: 'gt',
        expected: '0',
      };
    } else if (kind === 'headerContains') {
      preset = {
        ...base,
        expression: 'header("Content-Type")',
        operator: 'contains',
        expected: 'json',
      };
    } else {
      preset = { ...base, expression: 'duration', operator: 'lt', expected: '500' };
    }
    setEditor({ assertion: preset, isNew: true });
  };

  return (
    <div className="assertions-panel">
      <div className="assertions-main">
        <div className="assertions-head">
          <div className="assertions-head-title">
            <b>{t('assertions.title')}</b>
            <span>
              {t('assertions.count', {
                enabled,
                disabled: assertions.length - enabled,
              })}
            </span>
          </div>
          <div className="assertions-head-actions">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setEditor({ assertion: newAssertion(), isNew: true })}
            >
              <Plus size={12} />
              {t('assertions.add')}
            </button>
          </div>
        </div>

        <div className="assertions-presets">
          <span>{t('assertions.quickPresets')}</span>
          {PRESETS.map((preset) => (
            <button
              key={preset.kind}
              type="button"
              className="assertion-preset"
              onClick={() => addPreset(preset.kind)}
            >
              <Plus size={10} />
              {t(preset.labelKey)}
            </button>
          ))}
        </div>

        {assertions.length ? (
          <div className="assertions-list">
            {assertions.map((assertion) => {
              const badge = assertionBadge(assertion);
              return (
                <article
                  key={assertion.id}
                  className={`assertion-card ${assertion.enabled ? '' : 'off'}`}
                  role="button"
                  tabIndex={0}
                  onClick={() => setEditor({ assertion, isNew: false })}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      setEditor({ assertion, isNew: false });
                    }
                  }}
                >
                  <span className={`assertion-icon ${badgeClass(badge)}`}>
                    {badge}
                  </span>
                  <div className="assertion-body">
                    <div className="assertion-title">
                      <span className="assertion-name">
                        {assertion.name || formatAssertionExpression(assertion)}
                      </span>
                      <span className="assertion-tag">
                        {t(badgeLabelKey(badge))}
                      </span>
                      {assertion.enabled ? null : (
                        <span className="assertion-tag off">
                          {t('assertions.disabledTag')}
                        </span>
                      )}
                    </div>
                    <div className="assertion-summary">
                      {formatAssertionExpression(assertion)}
                    </div>
                  </div>
                  <div className="assertion-actions" onClick={(event) => event.stopPropagation()}>
                    <Switch
                      small
                      checked={assertion.enabled}
                      onChange={(value) => toggleAssertion(assertion, value)}
                      label={assertion.name || formatAssertionExpression(assertion)}
                    />
                    <IconButton
                      size="sm"
                      label={t('assertions.editTitle')}
                      icon={<ArrowUpRight size={13} />}
                      onClick={() => setEditor({ assertion, isNew: false })}
                    />
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          <div className="assertions-empty">
            <b>{t('assertions.empty')}</b>
            <span>{t('assertions.emptyDesc')}</span>
          </div>
        )}
      </div>

      <aside className="assertions-aside">
        <div className="assertions-aside-head">
          <span>{t('assertions.builtinTitle')}</span>
          <span className="assertions-aside-count count-pill">{BUILTIN_EXPRESSIONS.length}</span>
        </div>
        <p className="assertions-aside-hint">{t('assertions.builtinHint')}</p>
        <div className="assertions-builtin-list">
          {BUILTIN_EXPRESSIONS.map((item) => (
            <div className="assertion-builtin-item" key={item.code}>
              <code>{item.code}</code>
              <span>{t(item.labelKey)}</span>
            </div>
          ))}
        </div>
        <div className="assertions-aside-note">
          <Info size={12} />
          <span>{t('assertions.builtinNote')}</span>
        </div>
      </aside>

      <AssertionEditor
        open={Boolean(editor)}
        assertion={editor?.assertion ?? null}
        isNew={editor?.isNew ?? false}
        requestName={request.name}
        onClose={() => setEditor(null)}
        onSave={saveAssertion}
        onDelete={removeAssertion}
      />
    </div>
  );
}
