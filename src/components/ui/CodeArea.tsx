import {
  memo,
  useEffect,
  useMemo,
  useRef,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from 'react';

interface CodeAreaProps {
  value: string;
  onChange?: (value: string) => void;
  language?: 'json' | 'text' | 'xml';
  readOnly?: boolean;
  lineNumbers?: boolean;
  wrap?: boolean;
  placeholder?: string;
  className?: string;
  style?: CSSProperties;
  onCursorChange?: (line: number, column: number) => void;
  ariaLabel?: string;
}

const MAX_HIGHLIGHT = 260_000;

/** Counts lines without materialising a potentially huge split array. */
function countLines(value: string): number {
  let lines = 1;
  for (let index = 0; index < value.length; index += 1) {
    if (value.charCodeAt(index) === 10) lines += 1;
  }
  return lines;
}

const LineNumbers = memo(function LineNumbers({ count }: { count: number }) {
  return (
    <>
      {Array.from({ length: count }, (_, index) => (
        <span className="ln" key={index}>
          {index + 1}
        </span>
      ))}
    </>
  );
});

function highlightJson(value: string): ReactNode {
  if (value.length > MAX_HIGHLIGHT) return value;
  const nodes: ReactNode[] = [];
  const regex = /("(?:\\.|[^"\\])*")|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false|null)\b|([{}[\],:])|(\s+)/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = regex.exec(value))) {
    if (match.index > last) nodes.push(value.slice(last, match.index));
    if (match[1] !== undefined) {
      let lookahead = regex.lastIndex;
      while (lookahead < value.length && /\s/.test(value[lookahead])) lookahead += 1;
      const isKey = value[lookahead] === ':';
      nodes.push(
        <span key={`t${key++}`} className={isKey ? 'tok-key' : 'tok-string'}>
          {match[1]}
        </span>,
      );
    } else if (match[2] !== undefined) {
      nodes.push(
        <span key={`t${key++}`} className="tok-number">
          {match[2]}
        </span>,
      );
    } else if (match[3] !== undefined) {
      nodes.push(
        <span key={`t${key++}`} className="tok-bool">
          {match[3]}
        </span>,
      );
    } else if (match[4] !== undefined) {
      nodes.push(
        <span key={`t${key++}`} className="tok-punc">
          {match[4]}
        </span>,
      );
    } else {
      nodes.push(match[5]);
    }
    last = regex.lastIndex;
  }
  if (last < value.length) nodes.push(value.slice(last));
  return nodes;
}

function cursorOf(value: string, position: number) {
  const before = value.slice(0, position);
  const line = before.split('\n').length;
  const lastBreak = before.lastIndexOf('\n');
  return { line, column: position - lastBreak };
}

export function CodeArea({
  value,
  onChange,
  language = 'text',
  readOnly = false,
  lineNumbers = true,
  wrap = false,
  placeholder,
  className = '',
  style,
  onCursorChange,
  ariaLabel = 'Code editor',
}: CodeAreaProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const preRef = useRef<HTMLPreElement>(null);
  const gutterRef = useRef<HTMLDivElement>(null);

  const highlighted = useMemo(
    () => (language === 'json' ? highlightJson(value) : value),
    [value, language],
  );
  const showGutter = lineNumbers && !wrap;
  const lineCount = useMemo(
    () => (showGutter ? countLines(value) : 0),
    [showGutter, value],
  );

  const syncScroll = () => {
    const textarea = textareaRef.current;
    const pre = preRef.current;
    const gutter = gutterRef.current;
    const top = textarea ? textarea.scrollTop : (pre?.scrollTop ?? 0);
    const left = textarea ? textarea.scrollLeft : (pre?.scrollLeft ?? 0);
    if (pre) {
      pre.scrollTop = top;
      pre.scrollLeft = left;
    }
    if (gutter) gutter.scrollTop = top;
  };

  useEffect(() => {
    syncScroll();
  }, [value, wrap]);

  const handleChange = (next: string) => {
    onChange?.(next);
    requestAnimationFrame(() => {
      const textarea = textareaRef.current;
      if (textarea) {
        const cursor = cursorOf(next, textarea.selectionStart);
        onCursorChange?.(cursor.line, cursor.column);
      }
    });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const textarea = event.currentTarget;
    if (event.key === 'Tab' && !readOnly) {
      event.preventDefault();
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      const next = `${value.slice(0, start)}  ${value.slice(end)}`;
      handleChange(next);
      requestAnimationFrame(() => {
        textarea.selectionStart = textarea.selectionEnd = start + 2;
      });
    }
  };

  const handleSelect = () => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    const cursor = cursorOf(value, textarea.selectionStart);
    onCursorChange?.(cursor.line, cursor.column);
  };

  return (
    <div
      className={`code-area ${wrap ? 'wrap' : ''} ${showGutter ? '' : 'no-gutter'} ${readOnly ? 'readonly' : ''} ${className}`}
      style={style}
    >
      {showGutter ? (
        <div className="code-gutter" ref={gutterRef} aria-hidden="true">
          <LineNumbers count={lineCount} />
        </div>
      ) : null}
      <div className="code-scroll">
        <pre
          ref={preRef}
          className={`code-pre ${readOnly ? 'is-readonly' : ''}`}
          aria-hidden="true"
          onScroll={readOnly ? syncScroll : undefined}
        >
          {highlighted}
          {value.endsWith('\n') ? '\n' : ''}
        </pre>
        {!readOnly ? (
          <textarea
            ref={textareaRef}
            className="code-input"
            value={value}
            onChange={(event) => handleChange(event.target.value)}
            onKeyDown={handleKeyDown}
            onSelect={handleSelect}
            onClick={handleSelect}
            onKeyUp={handleSelect}
            onScroll={syncScroll}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            aria-label={ariaLabel}
            placeholder={placeholder && !value ? placeholder : undefined}
          />
        ) : null}
        {!value && placeholder ? <div className="code-placeholder">{placeholder}</div> : null}
      </div>
    </div>
  );
}