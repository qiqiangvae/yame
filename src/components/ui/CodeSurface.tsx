import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Search, Wand2, WrapText, X } from 'lucide-react';
import { CodeArea } from './CodeArea';
import { IconButton } from './IconButton';
import { findMatches, stepFindIndex } from '../../lib/find';
import { useApp } from '../../store';
import { useT } from '../../i18n';

/**
 * Only one find bar is open at a time across the app: opening it in the
 * response body puts the request body's away, and the other way round.
 */
const openFindClosers = new Set<() => void>();

export type CodeSurfaceFormat =
  | { mode: 'action'; onFormat: () => void; disabled?: boolean }
  | { mode: 'toggle'; active: boolean; onToggle: () => void; disabled?: boolean };

interface CodeSurfaceProps {
  value: string;
  onChange?: (value: string) => void;
  language?: 'json' | 'text' | 'xml';
  readOnly?: boolean;
  lineNumbers?: boolean;
  /** Key under `ui.editorWrap` where this panel remembers its wrap toggle. */
  wrapKey: string;
  defaultWrap?: boolean;
  placeholder?: string;
  className?: string;
  codeClassName?: string;
  ariaLabel?: string;
  format?: CodeSurfaceFormat;
}

/**
 * Shared code body surface: owns the find bar and the standard format / wrap
 * actions, all in one floating pill over the code's top-right corner so none of
 * them costs a row of content. The wrap toggle is kept per `wrapKey` in
 * `config.yaml`'s `ui.editorWrap`, so each panel remembers its own choice.
 *
 * Find is scoped to the surrounding panel: ⌘F opens it only when focus sits
 * inside the nearest `[data-find-scope]` ancestor (or the surface itself), so
 * the request pane searches the request body and the response pane searches
 * the response body. Where there is no text surface, the shortcut does nothing.
 */
export function CodeSurface({
  value,
  onChange,
  language,
  readOnly,
  lineNumbers,
  wrapKey,
  defaultWrap = false,
  placeholder,
  className = '',
  codeClassName,
  ariaLabel,
  format,
}: CodeSurfaceProps) {
  const t = useT();
  const wrap = useApp(
    (state) => state.config.ui.editorWrap?.[wrapKey] ?? defaultWrap,
  );
  const toggleWrap = () =>
    useApp.getState().patchConfig({
      ui: { editorWrap: { [wrapKey]: !wrap } },
    });
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [findCurrent, setFindCurrent] = useState(0);
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const findInputRef = useRef<HTMLInputElement | null>(null);

  // The query survives closing, so ⌘F reopens on the last search.
  const findResult = useMemo(
    () => (findOpen ? findMatches(value, findQuery) : null),
    [findOpen, value, findQuery],
  );
  const findTotal = findResult?.matches.length ?? 0;
  const findCapped = findResult?.capped ?? false;
  const findIndex = findTotal ? Math.min(findCurrent, findTotal - 1) : 0;

  useEffect(() => {
    if (!findOpen) return;
    findInputRef.current?.focus();
    findInputRef.current?.select();
  }, [findOpen]);

  useEffect(() => {
    const close = () => setFindOpen(false);
    openFindClosers.add(close);
    return () => {
      openFindClosers.delete(close);
    };
  }, []);

  const openFind = () => {
    openFindClosers.forEach((close) => close());
    setFindOpen(true);
  };

  // A new or reformatted body renumbers every hit from the top.
  useEffect(() => {
    setFindCurrent(0);
  }, [value]);

  // The window listener is bound once; re-binding it on every keystroke would
  // cost more than reading the current values out of this ref.
  const keyStateRef = useRef({ value, findOpen, findIndex, findTotal, openFind });
  keyStateRef.current = { value, findOpen, findIndex, findTotal, openFind };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      const surface = surfaceRef.current;
      if (!surface) return;
      // Keys belong to the pane that owns the focus: the request body, the
      // response body and the flow step share one surface component.
      const scope = surface.closest('[data-find-scope]') ?? surface;
      const active = document.activeElement;
      if (!active || !scope.contains(active)) return;
      const { value, findOpen, findIndex, findTotal, openFind } = keyStateRef.current;
      const mod = event.metaKey || event.ctrlKey;
      if (mod && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'f') {
        if (event.defaultPrevented || !value) return;
        event.preventDefault();
        if (findOpen) {
          findInputRef.current?.focus();
          findInputRef.current?.select();
        } else {
          openFind();
        }
        return;
      }
      if (!findOpen) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        setFindOpen(false);
        return;
      }
      if (event.key === 'Enter' && !mod) {
        // Editable fields own Enter; the read-only code area and the panel do not.
        const tag = (event.target as HTMLElement | null)?.tagName;
        if (tag === 'INPUT' || tag === 'SELECT' || tag === 'BUTTON') return;
        if (tag === 'TEXTAREA' && !(event.target as HTMLTextAreaElement).readOnly) return;
        event.preventDefault();
        setFindCurrent(stepFindIndex(findIndex, findTotal, event.shiftKey ? -1 : 1));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // The bar closes with the text it was searching.
  useEffect(() => {
    if (!value) setFindOpen(false);
  }, [value]);

  const changeFindQuery = (next: string) => {
    setFindQuery(next);
    setFindCurrent(0);
  };

  const formatButton =
    format === undefined ? null : format.mode === 'action' ? (
      <button
        type="button"
        className="surface-btn"
        onClick={format.onFormat}
        disabled={format.disabled}
        title={t('body.formatTitle')}
      >
        <Wand2 size={11} aria-hidden="true" />
        <span>{t('body.format')}</span>
      </button>
    ) : (
      <button
        type="button"
        className={`surface-btn ${format.active ? 'on' : ''}`}
        onClick={format.onToggle}
        disabled={format.disabled}
        aria-pressed={format.active}
        title={
          format.active ? t('body.formatRawTitle') : t('body.formatPrettyTitle')
        }
      >
        <Wand2 size={11} aria-hidden="true" />
        <span>{t('body.format')}</span>
      </button>
    );

  const noHit = findQuery.length > 0 && findTotal === 0;
  const count = findTotal > 0 ? findIndex + 1 : 0;

  return (
    <div className={`code-surface ${className}`} ref={surfaceRef}>
      <div className={`code-surface-tools ${findOpen ? 'is-searching' : ''}`}>
        {findOpen ? (
          <div className="code-find" role="search" aria-label={t('find.placeholder')}>
            <Search size={13} aria-hidden="true" />
            <input
              ref={findInputRef}
              className="code-find-input"
              type="text"
              value={findQuery}
              placeholder={t('find.placeholder')}
              aria-label={t('find.placeholder')}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => changeFindQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  setFindCurrent(
                    stepFindIndex(findIndex, findTotal, event.shiftKey ? -1 : 1),
                  );
                }
              }}
            />
            <span
              className={`code-find-count ${noHit ? 'no-hit' : ''}`}
              aria-live="polite"
              aria-label={
                findQuery
                  ? findTotal > 0
                    ? t('find.position', {
                        current: count,
                        total: `${findTotal}${findCapped ? '+' : ''}`,
                      })
                    : t('find.noMatches')
                  : undefined
              }
            >
              {count}/{findTotal}
              {findCapped ? '+' : ''}
            </span>
            <span className="code-find-divider" aria-hidden="true" />
            <IconButton
              size="sm"
              label={t('find.previous')}
              icon={<ChevronUp size={13} />}
              disabled={findTotal === 0}
              onClick={() => setFindCurrent(stepFindIndex(findIndex, findTotal, -1))}
            />
            <IconButton
              size="sm"
              label={t('find.next')}
              icon={<ChevronDown size={13} />}
              disabled={findTotal === 0}
              onClick={() => setFindCurrent(stepFindIndex(findIndex, findTotal, 1))}
            />
            <IconButton
              size="sm"
              label={t('find.close')}
              icon={<X size={13} />}
              onClick={() => setFindOpen(false)}
            />
            <span className="code-find-divider" aria-hidden="true" />
          </div>
        ) : null}
        {formatButton}
        <button
          type="button"
          className={`surface-btn ${wrap ? 'on' : ''}`}
          onClick={toggleWrap}
          aria-pressed={wrap}
          title={wrap ? t('body.wrapOn') : t('body.wrapOff')}
        >
          <WrapText size={12} aria-hidden="true" />
          <span>{t('body.wrap')}</span>
        </button>
      </div>
      <CodeArea
        value={value}
        onChange={onChange}
        language={language}
        readOnly={readOnly}
        lineNumbers={lineNumbers}
        wrap={wrap}
        placeholder={placeholder}
        className={codeClassName}
        ariaLabel={ariaLabel}
        findQuery={findOpen ? findQuery : null}
        findCurrent={findIndex}
      />
    </div>
  );
}