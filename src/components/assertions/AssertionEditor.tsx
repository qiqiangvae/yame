import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Code2, Info, Trash2 } from 'lucide-react';
import type { Assertion, AssertionOperator } from '../../types';
import {
  ASSERTION_OPERATORS,
  formatAssertionExpression,
  parseExpression,
  type ParsedExpression,
} from '../../lib/assertions';
import { Modal, Switch } from '../ui';
import { useExitPresence } from '../../hooks/useExitPresence';
import { useApp } from '../../store';
import { useT } from '../../i18n';
import {
  BUILTIN_EXPRESSIONS,
  LENGTH_SOURCES,
  OPERATOR_LABEL,
  SOURCE_LABEL,
  describeParsed,
  type ExpressionSource,
} from './labels';

const NUMERIC_OPERATORS: AssertionOperator[] = ['gt', 'gte', 'lt', 'lte'];
const NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

function parseFiniteNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (!NUMBER_RE.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : null;
}

function buildExpression(
  source: ExpressionSource,
  arg: string,
  takeLength: boolean,
): string {
  let base: string;
  if (source === 'header') {
    base = `header(${JSON.stringify(arg.trim())})`;
  } else if (source === 'json') {
    base = `json(${JSON.stringify(arg.trim() || '$')})`;
  } else {
    base = source;
  }
  return takeLength && LENGTH_SOURCES.includes(source) ? `length(${base})` : base;
}

function toComponent(parsed: ParsedExpression): {
  source: ExpressionSource;
  arg: string;
  takeLength: boolean;
} {
  const value = parsed.kind === 'length' ? parsed.inner : parsed.value;
  const takeLength = parsed.kind === 'length';
  switch (value.kind) {
    case 'status':
      return { source: 'status', arg: '', takeLength };
    case 'duration':
      return { source: 'duration', arg: '', takeLength };
    case 'size':
      return { source: 'size', arg: '', takeLength };
    case 'contentType':
      return { source: 'contentType', arg: '', takeLength };
    case 'text':
      return { source: 'text', arg: '', takeLength };
    case 'header':
      return { source: 'header', arg: value.name, takeLength };
    case 'json':
      return { source: 'json', arg: value.path, takeLength };
  }
}

type ParsedState =
  | { ok: true; value: ParsedExpression }
  | { ok: false; error: string };

function parseState(expression: string): ParsedState {
  try {
    return { ok: true, value: parseExpression(expression) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export function newAssertion(): Assertion {
  return {
    id: `ast_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
    name: '',
    enabled: true,
    expression: 'json("$.data")',
    operator: 'equals',
    expected: '',
  };
}

interface AssertionEditorProps {
  open: boolean;
  assertion: Assertion | null;
  isNew: boolean;
  requestName?: string;
  onClose: () => void;
  onSave: (assertion: Assertion) => void;
  onDelete?: (assertion: Assertion) => void;
}

export function AssertionEditor({
  open,
  assertion,
  isNew,
  requestName,
  onClose,
  onSave,
  onDelete,
}: AssertionEditorProps) {
  const openHelp = useApp((state) => state.openHelp);
  const t = useT();
  const [draft, setDraft] = useState<Assertion | null>(assertion);
  const [mode, setMode] = useState<'component' | 'expression'>('component');
  const [source, setSource] = useState<ExpressionSource>('json');
  const [arg, setArg] = useState('$.data');
  const [takeLength, setTakeLength] = useState(false);
  // Keeps the editor mounted (with its draft) for the length of Modal's exit
  // animation instead of unmounting it in the same commit as `open`.
  const presence = useExitPresence(open && Boolean(draft));

  useEffect(() => {
    if (!open || !assertion) return;
    setDraft({ ...assertion });
    const parsed = parseState(assertion.expression);
    if (parsed.ok) {
      const component = toComponent(parsed.value);
      setSource(component.source);
      setArg(component.arg);
      setTakeLength(component.takeLength);
      setMode('component');
    } else {
      setSource('json');
      setArg('$.data');
      setTakeLength(false);
      setMode('expression');
    }
  }, [open, assertion]);

  const parsed = useMemo<ParsedState>(
    () => parseState(draft?.expression ?? ''),
    [draft?.expression],
  );

  const usesExpected =
    draft !== null && draft.operator !== 'exists' && draft.operator !== 'notExists';

  const expectedError = useMemo(() => {
    if (!draft || !usesExpected) return null;
    // Variables are interpolated at evaluation time; let the runtime validate
    // the resulting value instead of rejecting the literal template here.
    if (draft.expected.includes('{{')) return null;
    if (NUMERIC_OPERATORS.includes(draft.operator)) {
      return parseFiniteNumber(draft.expected) === null
        ? t('assertions.expectedNumber')
        : null;
    }
    if (draft.operator === 'matches') {
      try {
        new RegExp(draft.expected);
      } catch {
        return t('assertions.invalidRegex');
      }
    }
    return null;
  }, [draft, usesExpected, t]);

  if (!presence.mounted || !draft) return null;

  const canSave = parsed.ok && expectedError === null;

  const updateComponent = (
    next: Partial<{
      source: ExpressionSource;
      arg: string;
      takeLength: boolean;
    }>,
  ) => {
    const nextSource = next.source ?? source;
    const nextArg = next.arg ?? arg;
    const nextLength =
      next.takeLength !== undefined
        ? next.takeLength
        : next.source !== undefined && !LENGTH_SOURCES.includes(nextSource)
          ? false
          : takeLength;
    setSource(nextSource);
    setArg(nextArg);
    setTakeLength(nextLength);
    setDraft((current) =>
      current
        ? {
            ...current,
            expression: buildExpression(nextSource, nextArg, nextLength),
          }
        : current,
    );
  };

  const changeSource = (nextSource: ExpressionSource) => {
    let nextArg = arg;
    if (nextSource === 'header' && (!arg.trim() || arg.trim().startsWith('$'))) {
      nextArg = 'Content-Type';
    } else if (
      nextSource === 'json' &&
      (!arg.trim() || arg.trim() === 'Content-Type')
    ) {
      nextArg = '$.data';
    }
    updateComponent({ source: nextSource, arg: nextArg });
  };

  const switchMode = (next: 'component' | 'expression') => {
    if (next === mode) return;
    if (next === 'component') {
      const state = parseState(draft.expression);
      if (!state.ok) return;
      const component = toComponent(state.value);
      setSource(component.source);
      setArg(component.arg);
      setTakeLength(component.takeLength);
      setDraft((current) =>
        current
          ? {
              ...current,
              expression: buildExpression(
                component.source,
                component.arg,
                component.takeLength,
              ),
            }
          : current,
      );
    }
    setMode(next);
  };

  const insertExpression = (template: string) => {
    setDraft((current) => (current ? { ...current, expression: template } : current));
  };

  const submit = () => {
    if (!canSave) return;
    const name = draft.name.trim() || formatAssertionExpression(draft);
    onSave({
      ...draft,
      name,
      expression: draft.expression.trim(),
    });
  };

  const sources: ExpressionSource[] = [
    'json',
    'header',
    'status',
    'duration',
    'size',
    'contentType',
    'text',
  ];

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={isNew ? t('assertions.newTitle') : t('assertions.editTitle')}
      subtitle={
        requestName ? `${requestName} · ${t('assertions.enabledHint')}` : undefined
      }
      width={760}
      className="assertion-editor-modal"
      footer={
        <>
          {!isNew && onDelete ? (
            <button
              type="button"
              className="btn btn-ghost assertion-editor-delete"
              onClick={() => onDelete(draft)}
            >
              <Trash2 size={13} />
              {t('assertions.delete')}
            </button>
          ) : null}
          <span className="assertion-editor-foot-spacer" />
          <button type="button" className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!canSave}
            onClick={submit}
          >
            {t('assertions.save')}
          </button>
        </>
      }
    >
      <div className="assertion-editor">
        <div className="assertion-editor-row assertion-editor-row-top">
          <label className="assertion-field assertion-field-name">
            <span>{t('assertions.name')}</span>
            <input
              className="project-input"
              value={draft.name}
              onChange={(event) =>
                setDraft((current) =>
                  current ? { ...current, name: event.target.value } : current,
                )
              }
              placeholder={t('assertions.namePlaceholder')}
              spellCheck={false}
            />
          </label>
          <div className="assertion-field assertion-field-enabled">
            <span>{t('assertions.enabled')}</span>
            <div className="assertion-enable-row">
              <Switch
                checked={draft.enabled}
                onChange={(enabled) =>
                  setDraft((current) =>
                    current ? { ...current, enabled } : current,
                  )
                }
                label={t('assertions.enabled')}
              />
              <small>{t('assertions.enabledHint')}</small>
            </div>
          </div>
        </div>

        <div className="assertion-editor-section">
          <span>{t('assertions.valueSection')}</span>
          <div className="assertion-mode-switch">
            <div
              className="segmented assertion-segmented"
              role="group"
              aria-label={t('assertions.valueSection')}
            >
              <button
                type="button"
                className={mode === 'component' ? 'on' : ''}
                aria-pressed={mode === 'component'}
                title={!parsed.ok ? t('assertions.invalid', { error: parsed.error }) : undefined}
                onClick={() => switchMode('component')}
              >
                {t('assertions.componentMode')}
              </button>
              <button
                type="button"
                className={mode === 'expression' ? 'on' : ''}
                aria-pressed={mode === 'expression'}
                onClick={() => switchMode('expression')}
              >
                {t('assertions.expressionMode')}
              </button>
            </div>
          </div>
        </div>

        {mode === 'component' ? (
          <>
            <div className="assertion-editor-row">
              <label className="assertion-field">
                <span>{t('assertions.valueType')}</span>
                <select
                  className="project-select"
                  value={source}
                  onChange={(event) =>
                    changeSource(event.target.value as ExpressionSource)
                  }
                >
                  {sources.map((item) => (
                    <option key={item} value={item}>
                      {t(SOURCE_LABEL[item])}
                    </option>
                  ))}
                </select>
              </label>
              {source === 'header' ? (
                <label className="assertion-field">
                  <span>{t('assertions.headerName')}</span>
                  <input
                    className="project-input"
                    value={arg}
                    onChange={(event) =>
                      updateComponent({ arg: event.target.value })
                    }
                    placeholder="Content-Type"
                    spellCheck={false}
                  />
                </label>
              ) : source === 'json' ? (
                <label className="assertion-field">
                  <span>{t('assertions.jsonPath')}</span>
                  <input
                    className="project-input"
                    value={arg}
                    onChange={(event) =>
                      updateComponent({ arg: event.target.value })
                    }
                    placeholder="$.data.code"
                    spellCheck={false}
                  />
                </label>
              ) : (
                <div className="assertion-field" />
              )}
            </div>

            {LENGTH_SOURCES.includes(source) ? (
              <div className="assertion-length-row">
                <Switch
                  small
                  checked={takeLength}
                  onChange={(value) => updateComponent({ takeLength: value })}
                  label={t('assertions.takeLength')}
                />
                <div>
                  <b>{t('assertions.takeLength')}</b>
                  <small>{t('assertions.takeLengthHint')}</small>
                </div>
              </div>
            ) : null}

            <div className="assertion-expr-preview">
              <span className="assertion-preview-label">
                {t('assertions.expression')}
              </span>
              <code>{draft.expression}</code>
              <span className={`assertion-chip ${parsed.ok ? 'ok' : 'bad'}`}>
                {parsed.ok ? (
                  <>
                    <CheckCircle2 size={10} />
                    {t('assertions.validSummary')}
                  </>
                ) : (
                  <>
                    <AlertTriangle size={10} />
                    {t('assertions.invalidChip')}
                  </>
                )}
              </span>
            </div>
            {!parsed.ok ? (
              <div className="assertion-expr-status error">
                <AlertTriangle size={12} />
                <span>{t('assertions.invalid', { error: parsed.error })}</span>
              </div>
            ) : null}
          </>
        ) : (
          <div className="assertion-expr-row">
            <div className="assertion-expr-main">
              <input
                className={`project-input assertion-expression-input ${
                  parsed.ok ? '' : 'invalid'
                }`}
                value={draft.expression}
                onChange={(event) =>
                  setDraft((current) =>
                    current
                      ? { ...current, expression: event.target.value }
                      : current,
                  )
                }
                placeholder='json("$.code")'
                spellCheck={false}
                aria-label={t('assertions.expression')}
              />
              {parsed.ok ? (
                <div className="assertion-expr-status valid">
                  <CheckCircle2 size={12} />
                  <span>
                    {t('assertions.parsedAs', {
                      summary: describeParsed(parsed.value),
                    })}
                  </span>
                </div>
              ) : (
                <div className="assertion-expr-status error">
                  <AlertTriangle size={12} />
                  <span>{t('assertions.invalid', { error: parsed.error })}</span>
                </div>
              )}
              <div className="assertion-syntax-card">
                <h5>{t('assertions.syntaxTitle')}</h5>
                <code>expr := value | length(value)</code>
                <code>value := status | duration | size | contentType</code>
                <code>       | text | header("Name") | json("$.path")</code>
              </div>
            </div>
            <div className="assertion-insert-panel">
              <div className="assertion-insert-head">
                <Code2 size={12} />
                {t('assertions.insertBuiltin')}
              </div>
              {BUILTIN_EXPRESSIONS.map((item) => (
                <button
                  key={item.code}
                  type="button"
                  className="assertion-insert-item"
                  onClick={() => insertExpression(item.template)}
                >
                  <code>{item.code}</code>
                  <span>{t(item.labelKey)}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="assertion-editor-section">
          <span>{t('assertions.conditionSection')}</span>
        </div>

        <div className="assertion-editor-row">
          <label className="assertion-field">
            <span>{t('assertions.operator')}</span>
            <select
              className="project-select"
              value={draft.operator}
              onChange={(event) =>
                setDraft((current) =>
                  current
                    ? {
                        ...current,
                        operator: event.target.value as AssertionOperator,
                      }
                    : current,
                )
              }
            >
              {ASSERTION_OPERATORS.map((operator) => (
                <option key={operator} value={operator}>
                  {t(OPERATOR_LABEL[operator])}
                </option>
              ))}
            </select>
          </label>
          {usesExpected ? (
            <label className="assertion-field">
              <span>{t('assertions.expected')}</span>
              <input
                className={`project-input ${expectedError ? 'invalid' : ''}`}
                value={draft.expected}
                onChange={(event) =>
                  setDraft((current) =>
                    current ? { ...current, expected: event.target.value } : current,
                  )
                }
                placeholder="0"
                spellCheck={false}
              />
              <small className="assertion-field-hint">
                {expectedError ?? t('assertions.expectedHint')}
              </small>
            </label>
          ) : (
            <div className="assertion-field" />
          )}
        </div>

        <div className="assertion-full-preview">
          <span className="assertion-preview-label">
            {t('assertions.fullAssertion')}
          </span>
          <code>{formatAssertionExpression(draft)}</code>
          <span className={`assertion-chip ${canSave ? 'ok' : 'bad'}`}>
            {canSave ? (
              <>
                <CheckCircle2 size={10} />
                {t('assertions.judgeOnly')}
              </>
            ) : (
              <>
                <AlertTriangle size={10} />
                {parsed.ok
                  ? t('assertions.invalidCondition')
                  : t('assertions.invalidChip')}
              </>
            )}
          </span>
        </div>

        <div className="assertion-purity-note">
          <Info size={13} />
          <span>{t('assertions.purityNote')}</span>
          <button
            type="button"
            className="assertion-docs-link"
            onClick={() => openHelp('assertions')}
          >
            {t('help.entry.assertions')}
          </button>
        </div>
      </div>
    </Modal>
  );
}
