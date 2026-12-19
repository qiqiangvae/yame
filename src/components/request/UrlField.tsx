import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Environment } from '../../types';
import { enabledVariables } from '../../lib/wire';
import { useT } from '../../i18n';

const VAR_RE = /\{\{\s*([\w.-]+)\s*\}\}/g;

interface RenderedUrl {
  text: string;
  nodes: ReactNode;
}

function renderTemplate(value: string, variables: Map<string, string>): RenderedUrl {
  if (!value) return { text: '', nodes: '\u200b' };
  const nodes: ReactNode[] = [];
  let text = '';
  let last = 0;
  let key = 0;
  const regex = new RegExp(VAR_RE.source, 'g');
  let match: RegExpExecArray | null;
  while ((match = regex.exec(value))) {
    if (match.index > last) {
      const literal = value.slice(last, match.index);
      nodes.push(literal);
      text += literal;
    }
    nodes.push(
      <span key={`v${key++}`} className={`url-var ${variables.has(match[1]) ? '' : 'unknown'}`}>
        {match[0]}
      </span>,
    );
    text += match[0];
    last = regex.lastIndex;
  }
  const tail = value.slice(last);
  nodes.push(tail || '\u200b');
  text += tail;
  return { text, nodes };
}

function renderResolved(value: string, variables: Map<string, string>): RenderedUrl {
  if (!value) return { text: '', nodes: '\u200b' };
  const nodes: ReactNode[] = [];
  let text = '';
  let last = 0;
  let key = 0;
  const regex = new RegExp(VAR_RE.source, 'g');
  let match: RegExpExecArray | null;
  while ((match = regex.exec(value))) {
    if (match.index > last) {
      const literal = value.slice(last, match.index);
      nodes.push(literal);
      text += literal;
    }
    if (variables.has(match[1])) {
      const resolved = variables.get(match[1]) ?? '';
      nodes.push(
        <span key={`v${key++}`} className="url-var-resolved">
          {resolved}
        </span>,
      );
      text += resolved;
    } else {
      nodes.push(
        <span key={`v${key++}`} className="url-var unknown">
          {match[0]}
        </span>,
      );
      text += match[0];
    }
    last = regex.lastIndex;
  }
  const tail = value.slice(last);
  nodes.push(tail || '\u200b');
  text += tail;
  return { text, nodes };
}

/* Maps a caret index in the resolved text back to the template, so clicking the
   displayed URL puts the caret where the user pointed. A click inside a
   resolved value snaps to the nearer end of its `{{variable}}`. */
function templateIndex(raw: string, variables: Map<string, string>, resolvedIndex: number): number {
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
    const known = variables.has(match[1]);
    const piece = known ? (variables.get(match[1]) ?? '') : match[0];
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

  const variables = useMemo(() => enabledVariables(env), [env]);
  const template = useMemo(() => renderTemplate(value, variables), [value, variables]);
  const resolved = useMemo(() => renderResolved(value, variables), [value, variables]);
  const shown = focused ? template : resolved;

  const syncScroll = () => {
    if (trackRef.current && inputRef.current) {
      trackRef.current.style.transform = `translateX(${-inputRef.current.scrollLeft}px)`;
    }
  };

  useEffect(() => {
    syncScroll();
  }, [shown.text]);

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
          value={shown.text}
          onChange={(event) => onChange(event.target.value)}
          onScroll={syncScroll}
          onMouseDown={(event) => {
            if (focused || event.button !== 0 || shown.text === value) return;
            const resolvedIndex = resolvedIndexAt(event.clientX, event.clientY);
            if (resolvedIndex == null) return;
            event.preventDefault();
            pendingCaret.current = templateIndex(value, variables, resolvedIndex);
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
    </div>
  );
}