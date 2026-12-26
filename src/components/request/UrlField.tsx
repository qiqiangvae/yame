import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Environment } from '../../types';
import {
  SecretEyeButton,
  renderVariables,
  useVariableContext,
  type VariableRenderContext,
} from './VarRender';
import { useT } from '../../i18n';

const VAR_RE = /\{\{\s*([\w.-]+)\s*\}\}/g;

function templateIndex(
  raw: string,
  ctx: VariableRenderContext,
  resolvedIndex: number,
): number {
  const regex = new RegExp(VAR_RE.source, 'g');
  let rawPos = 0;
  let resolvedPos = 0;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(raw))) {
    const literalLength = match.index - last;
    if (resolvedIndex <= resolvedPos + literalLength) return rawPos + (resolvedIndex - resolvedPos);
    resolvedPos += literalLength;
    rawPos += literalLength;
    const name = match[1];
    const known = ctx.variables.has(name);
    const revealed = known && (!ctx.secretKeys.has(name) || Boolean(ctx.revealed[`${ctx.envId}:${name}`]));
    const piece = known ? (revealed ? (ctx.variables.get(name) ?? '') : '••••••') : match[0];
    if (resolvedIndex <= resolvedPos + piece.length) {
      if (!known) return match.index + (resolvedIndex - resolvedPos);
      return resolvedIndex - resolvedPos > piece.length / 2
        ? match.index + match[0].length
        : match.index;
    }
    resolvedPos += piece.length;
    last = regex.lastIndex;
    rawPos = last;
  }
  return Math.min(raw.length, rawPos + (resolvedIndex - resolvedPos));
}

interface UrlFieldProps {
  value: string;
  env: Environment | null;
  placeholder?: string;
  onChange: (value: string) => void;
  onEnter: () => void;
}

export function UrlField({ value, env, placeholder, onChange, onEnter }: UrlFieldProps) {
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
        <div className="url-highlight">
          <span ref={trackRef} className="url-highlight-inner">
            {shown.nodes}
          </span>
        </div>
        <input
          ref={inputRef}
          className="url-input"
          value={shown.plain}
          onChange={(event) => onChange(event.target.value)}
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