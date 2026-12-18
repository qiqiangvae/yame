import { useEffect, useMemo, useRef, type ReactNode } from 'react';
import { Lock } from 'lucide-react';
import type { Environment } from '../../types';
import { enabledVariables } from '../../lib/wire';
import { useT } from '../../i18n';

const VAR_RE = /\{\{\s*([\w.-]+)\s*\}\}/g;

function highlightUrl(value: string, known: Set<string>): ReactNode {
  if (!value) return '\u200b';
  const nodes: ReactNode[] = [];
  let last = 0;
  let key = 0;
  const regex = new RegExp(VAR_RE.source, 'g');
  let match: RegExpExecArray | null;
  while ((match = regex.exec(value))) {
    if (match.index > last) nodes.push(value.slice(last, match.index));
    const knownVariable = known.has(match[1]);
    nodes.push(
      <span key={`v${key++}`} className={`url-var ${knownVariable ? '' : 'unknown'}`}>
        {match[0]}
      </span>,
    );
    last = regex.lastIndex;
  }
  nodes.push(value.slice(last) || '\u200b');
  return nodes;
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

  const known = useMemo(() => new Set(enabledVariables(env).keys()), [env]);
  const highlighted = useMemo(() => highlightUrl(value, known), [value, known]);

  const syncScroll = () => {
    if (trackRef.current && inputRef.current) {
      trackRef.current.style.transform = `translateX(${-inputRef.current.scrollLeft}px)`;
    }
  };

  useEffect(() => {
    syncScroll();
  }, [value]);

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
      <Lock size={13} className="url-lock" aria-hidden="true" />
      <div className="url-text">
        <div className="url-highlight" aria-hidden="true">
          <span ref={trackRef} className="url-highlight-inner">
            {highlighted}
          </span>
        </div>
        <input
          ref={inputRef}
          className="url-input"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onScroll={syncScroll}
          onFocus={syncScroll}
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