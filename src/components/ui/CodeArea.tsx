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

function rangeAcross(pre: Node, start: number, end: number): Range | null {
  const walker = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let offset = 0;
  let started = false;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const length = node.textContent?.length ?? 0;
    if (!started && start <= offset + length) {
      range.setStart(node, start - offset);
      started = true;
    }
    if (started && end <= offset + length) {
      range.setEnd(node, end - offset);
      return range;
    }
    offset += length;
  }
  return null;
}

function pointAt(pre: Node, offset: number): [Text, number] | null {
  const walker = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT);
  let consumed = 0;
  let last: Text | null = null;
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const length = node.textContent?.length ?? 0;
    if (offset <= consumed + length) return [node, offset - consumed];
    consumed += length;
    last = node;
  }
  return last ? [last, last.textContent?.length ?? 0] : null;
}

function textareaRange(textarea: HTMLTextAreaElement | null, pre: Node): Range | null {
  if (!textarea || document.activeElement !== textarea) return null;
  const { selectionStart: start, selectionEnd: end } = textarea;
  if (start === end) return null;
  return rangeAcross(pre, start, end);
}

function documentRange(pre: Node): Range | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  return pre.contains(range.commonAncestorContainer) ? range : null;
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
  const overlayRef = useRef<HTMLDivElement>(null);
  const caretRef = useRef<HTMLDivElement>(null);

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
    syncSelection();
  };

  // WebKit sizes the native caret to line-height, not the glyph box, so draw it from the
  // pre's collapsed Range rect to match the highlighted text height and vertical position.
  const syncCaret = () => {
    const textarea = textareaRef.current;
    const pre = preRef.current;
    const caret = caretRef.current;
    if (!textarea || !pre || !caret) return;
    if (document.activeElement !== textarea || textarea.selectionStart !== textarea.selectionEnd) {
      caret.hidden = true;
      return;
    }
    const point = pointAt(pre, textarea.selectionStart);
    if (!point) {
      caret.hidden = true;
      return;
    }
    const range = document.createRange();
    range.setStart(point[0], point[1]);
    range.collapse(true);
    let rect = range.getClientRects()[0];
    let left = rect ? rect.left : 0;
    if (!rect || rect.height === 0) {
      const previous = textarea.selectionStart > 0 ? pointAt(pre, textarea.selectionStart - 1) : null;
      const previousRange = document.createRange();
      if (previous) {
        previousRange.setStart(previous[0], previous[1]);
        previousRange.setEnd(point[0], point[1]);
        const rects = previousRange.getClientRects();
        rect = rects[rects.length - 1];
        left = rect ? rect.right : 0;
      }
      if (!rect || rect.height === 0) {
        caret.hidden = true;
        return;
      }
    }
    const box = pre.getBoundingClientRect();
    caret.hidden = false;
    caret.style.left = `${left - box.left}px`;
    caret.style.top = `${rect.top - box.top}px`;
    caret.style.height = `${rect.height}px`;
  };

  // WebKit paints a textarea's own selection above the line box when line-height exceeds
  // the font's natural height, so mirror the selection on an overlay positioned from Range rects.
  const syncSelection = () => {
    syncCaret();
    const overlay = overlayRef.current;
    const pre = preRef.current;
    if (!overlay || !pre) return;
    const transform = `translate(${-pre.scrollLeft}px, ${-pre.scrollTop}px)`;
    const range = readOnly ? documentRange(pre) : textareaRange(textareaRef.current, pre);
    if (!range) {
      if (overlay.childElementCount) overlay.replaceChildren();
      if (overlay.style.transform !== transform) overlay.style.transform = transform;
      return;
    }
    const box = pre.getBoundingClientRect();
    const originX = box.left - pre.scrollLeft;
    const originY = box.top - pre.scrollTop;
    const lineHeight = Number.parseFloat(getComputedStyle(pre).lineHeight);
    // WebKit returns duplicate and overlapping rects for a single run of selected text,
    // so collapse each line into one band; painting them separately darkens the overlaps.
    const rows = new Map<number, [number, number, number, number]>();
    for (const rect of range.getClientRects()) {
      if (rect.bottom < box.top || rect.top > box.bottom) continue;
      const height = Number.isFinite(lineHeight) ? lineHeight : rect.height;
      const left = rect.left - originX;
      const top = rect.top - (height - rect.height) / 2 - originY;
      const row = rows.get(Math.round(top));
      if (row) {
        const right = Math.max(row[0] + row[2], left + rect.width);
        row[0] = Math.min(row[0], left);
        row[2] = right - row[0];
      } else {
        rows.set(Math.round(top), [left, top, rect.width, height]);
      }
    }
    const blocks = [...rows.values()];
    overlay.style.transform = transform;
    const children = overlay.children;
    for (let index = 0; index < blocks.length; index += 1) {
      const [left, top, width, height] = blocks[index];
      let block = children[index] as HTMLDivElement | undefined;
      if (!block) {
        block = document.createElement('div');
        block.className = 'code-selection-rect';
        overlay.append(block);
      }
      block.style.left = `${left}px`;
      block.style.top = `${top}px`;
      block.style.width = `${width}px`;
      block.style.height = `${height}px`;
    }
    while (overlay.childElementCount > blocks.length) overlay.lastElementChild?.remove();
  };

  const clearSelection = () => {
    overlayRef.current?.replaceChildren();
    const caret = caretRef.current;
    if (caret) caret.hidden = true;
  };

  useEffect(() => {
    syncScroll();
  }, [value, wrap]);

  useEffect(() => {
    if (!readOnly) return;
    document.addEventListener('selectionchange', syncSelection);
    return () => document.removeEventListener('selectionchange', syncSelection);
  }, [readOnly]);

  useEffect(() => {
    // WebKit holds back selectionchange/select events while the mouse is held down,
    // so drive the overlay from pointer movement during a drag.
    const onMove = (event: MouseEvent) => {
      if (event.buttons === 1) syncSelection();
    };
    const onUp = () => syncSelection();
    document.addEventListener('mousemove', onMove, { passive: true });
    document.addEventListener('mouseup', onUp, { passive: true });
    return () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    };
  }, []);

  useEffect(() => {
    window.addEventListener('blur', clearSelection);
    window.addEventListener('focus', syncSelection);
    return () => {
      window.removeEventListener('blur', clearSelection);
      window.removeEventListener('focus', syncSelection);
      overlayRef.current?.replaceChildren();
    };
  }, []);

  const handleChange = (next: string) => {
    onChange?.(next);
    requestAnimationFrame(() => {
      const textarea = textareaRef.current;
      if (!textarea) return;
      if (onCursorChange) {
        const cursor = cursorOf(next, textarea.selectionStart);
        onCursorChange(cursor.line, cursor.column);
      }
      syncSelection();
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
    if (onCursorChange) {
      const cursor = cursorOf(value, textarea.selectionStart);
      onCursorChange(cursor.line, cursor.column);
    }
    syncSelection();
  };

  return (
    <div
      className={`code-area ${wrap ? 'wrap' : ''} ${showGutter ? '' : 'no-gutter'} ${readOnly ? 'readonly' : ''} custom-selection ${className}`}
      style={style}
    >
      {showGutter ? (
        <div className="code-gutter" ref={gutterRef} aria-hidden="true">
          <LineNumbers count={lineCount} />
        </div>
      ) : null}
      <div className="code-scroll">
        <div className="code-selection" ref={overlayRef} aria-hidden="true" />
        <pre
          ref={preRef}
          className={`code-pre ${readOnly ? 'is-readonly' : ''}`}
          aria-hidden="true"
          onScroll={readOnly ? syncScroll : undefined}
        >
          {highlighted}
          {value.endsWith('\n') ? '\n' : ''}
          {value ? null : '\u200b'}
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
            onFocus={syncSelection}
            onBlur={clearSelection}
            onScroll={syncScroll}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            aria-label={ariaLabel}
            placeholder={placeholder && !value ? placeholder : undefined}
          />
        ) : null}
        {!readOnly ? <div className="code-caret" ref={caretRef} hidden aria-hidden="true" /> : null}
        {!value && placeholder ? <div className="code-placeholder">{placeholder}</div> : null}
      </div>
    </div>
  );
}