import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Environment, KeyValue } from '../../types';
import {
  SecretEyeButton,
  renderVariables,
  templateIndex,
  useVariableContext,
} from './VarRender';
import { useT } from '../../i18n';
import { splitUrlQuery } from '../../lib/urlQuery';

interface UrlFieldProps {
  value: string;
  env: Environment | null;
  placeholder?: string;
  onChange: (value: string) => void;
  onEnter: () => void;
  /** A paste that carried a query string: URL without it, plus the params to append. */
  onSplitPaste?: (url: string, params: KeyValue[]) => void;
}

export function UrlField({
  value,
  env,
  placeholder,
  onChange,
  onEnter,
  onSplitPaste,
}: UrlFieldProps) {
  const t = useT();
  const inputRef = useRef<HTMLInputElement>(null);
  const trackRef = useRef<HTMLSpanElement>(null);
  const pendingCaret = useRef<number | null>(null);
  const [focused, setFocused] = useState(false);

  const ctx = useVariableContext(env);
  const template = useMemo(
    () => renderVariables(value, { mode: 'template', ctx }),
    [value, ctx],
  );
  const resolved = useMemo(
    () => renderVariables(value, { mode: 'resolved', ctx }),
    [value, ctx],
  );
  const shown = focused ? template : resolved;

  const syncScroll = () => {
    if (trackRef.current && inputRef.current) {
      trackRef.current.style.transform = `translateX(${-inputRef.current.scrollLeft}px)`;
    }
  };

  useEffect(() => {
    syncScroll();
  }, [shown.plain]);

  useLayoutEffect(() => {
    const caret = pendingCaret.current;
    if (!focused || caret == null) return;
    pendingCaret.current = null;
    inputRef.current?.setSelectionRange(caret, caret);
  }, [focused]);

  const resolvedIndexAt = (x: number, y: number): number | null => {
    const input = inputRef.current;
    const inner = trackRef.current;
    if (!input || !inner) return null;
    const previous = input.style.pointerEvents;
    input.style.pointerEvents = 'none';
    const range = document.caretRangeFromPoint(x, y);
    input.style.pointerEvents = previous;
    if (!range || !inner.contains(range.startContainer)) return null;
    const upTo = document.createRange();
    upTo.selectNodeContents(inner);
    upTo.setEnd(range.startContainer, range.startOffset);
    return upTo.toString().length;
  };

  return (
    <div
      className="url-field"
      onClick={() => {
        const input = inputRef.current;
        if (!input || document.activeElement === input) return;
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      }}
    >
      <div className="url-text">
        <div className="url-highlight" aria-hidden="true">
          <span ref={trackRef} className="url-highlight-inner">
            {shown.nodes}
          </span>
        </div>
        <input
          ref={inputRef}
          className="url-input"
          value={shown.plain}
          onChange={(event) => onChange(event.target.value)}
          onPaste={(event) => {
            if (!onSplitPaste) return;
            const pasted = event.clipboardData.getData('text');
            if (!pasted.includes('?')) return;
            const start = event.currentTarget.selectionStart ?? 0;
            const end = event.currentTarget.selectionEnd ?? 0;
            const next = `${shown.plain.slice(0, start)}${pasted}${shown.plain.slice(end)}`;
            const split = splitUrlQuery(next);
            if (!split) return;
            event.preventDefault();
            onSplitPaste(split.url, split.params);
          }}
          onScroll={syncScroll}
          onMouseDown={(event) => {
            if (focused || event.button !== 0 || shown.plain === value) return;
            const resolvedIndex = resolvedIndexAt(event.clientX, event.clientY);
            if (resolvedIndex == null) return;
            event.preventDefault();
            pendingCaret.current = templateIndex(value, ctx, resolvedIndex);
            inputRef.current?.focus();
          }}
          onFocus={() => {
            setFocused(true);
            syncScroll();
          }}
          onBlur={() => setFocused(false)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return;
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
            event.preventDefault();
            onEnter();
          }}
          placeholder={placeholder ?? t('url.placeholder')}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          aria-label={t('url.aria')}
        />
      </div>
      {template.secretKeys.length ? (
        <SecretEyeButton ctx={ctx} keys={template.secretKeys} />
      ) : null}
    </div>
  );
}