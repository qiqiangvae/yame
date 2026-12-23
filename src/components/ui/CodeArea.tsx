import {
  memo,
  useEffect,
  useMemo,
  useRef,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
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
const DRAG_EDGE = 8;
const DRAG_SCROLL_STEP = 8;

interface DragState {
  anchor: number;
  x: number;
  y: number;
  frame: number;
  manual: boolean;
}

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

function caretRect(pre: Node, offset: number): { left: number; top: number; height: number } | null {
  const point = pointAt(pre, offset);
  if (!point) return null;
  const range = document.createRange();
  range.setStart(point[0], point[1]);
  range.collapse(true);
  let rect = range.getClientRects()[0];
  let left = rect?.left ?? 0;
  if (!rect || rect.height === 0) {
    const previous = offset > 0 ? pointAt(pre, offset - 1) : null;
    if (previous) {
      const previousRange = document.createRange();
      previousRange.setStart(previous[0], previous[1]);
      previousRange.setEnd(point[0], point[1]);
      const rects = previousRange.getClientRects();
      rect = rects[rects.length - 1];
      left = rect?.right ?? 0;
    }
  }
  if (!rect || rect.height === 0) {
    const next = pointAt(pre, offset + 1);
    if (next) {
      const nextRange = document.createRange();
      nextRange.setStart(point[0], point[1]);
      nextRange.setEnd(next[0], next[1]);
      rect = nextRange.getClientRects()[0];
      left = rect?.left ?? 0;
    }
  }
  return rect && rect.height ? { left, top: rect.top, height: rect.height } : null;
}

/** Finds the text offset whose caret is closest to a viewport point. */
function offsetAtPoint(pre: Element, length: number, x: number, y: number): number {
  const lineHeight = Number.parseFloat(getComputedStyle(pre).lineHeight);
  let low = 0;
  let high = length;
  while (low < high) {
    const middle = (low + high) >> 1;
    const rect = caretRect(pre, middle);
    if (!rect) {
      high = middle;
      continue;
    }
    const top = rect.top - (lineHeight - rect.height) / 2;
    const before =
      top + lineHeight <= y || (top <= y && y < top + lineHeight && rect.left <= x);
    if (before) low = middle + 1;
    else high = middle;
  }
  return low;
}

function textareaRange(textarea: HTMLTextAreaElement | null, pre: Node): Range | null {
  if (!textarea || document.activeElement !== textarea) return null;
  const { selectionStart: start, selectionEnd: end } = textarea;
  if (start === end) return null;
  return rangeAcross(pre, start, end);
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
  const dragRef = useRef<DragState | null>(null);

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
    const rect = caretRect(pre, textarea.selectionStart);
    if (!rect) {
      caret.hidden = true;
      return;
    }
    const box = pre.getBoundingClientRect();
    caret.hidden = false;
    caret.style.left = `${rect.left - box.left}px`;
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
    const range = textareaRange(textareaRef.current, pre);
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

  const stopDrag = () => {
    const drag = dragRef.current;
    if (drag) cancelAnimationFrame(drag.frame);
    dragRef.current = null;
  };

  const clearSelection = () => {
    stopDrag();
    overlayRef.current?.replaceChildren();
    const caret = caretRef.current;
    if (caret) caret.hidden = true;
  };

  useEffect(() => {
    syncScroll();
  }, [value, wrap]);

  useEffect(() => {
    // WebKit holds back selectionchange/select events while the mouse is held down,
    // so drive the overlay from pointer movement during a drag. It also stops a
    // readonly textarea's native selection at the visible edge, so take over once
    // the pointer reaches that edge and scroll/extend the selection ourselves.
    const extendDrag = () => {
      const drag = dragRef.current;
      const textarea = textareaRef.current;
      const pre = preRef.current;
      if (!drag || !textarea || !pre || document.activeElement !== textarea) {
        stopDrag();
        return;
      }
      const box = textarea.getBoundingClientRect();
      if (drag.y >= box.bottom - DRAG_EDGE) textarea.scrollTop += DRAG_SCROLL_STEP;
      else if (drag.y <= box.top + DRAG_EDGE) textarea.scrollTop -= DRAG_SCROLL_STEP;
      syncScroll();
      const preBox = pre.getBoundingClientRect();
      const x = Math.min(Math.max(drag.x, preBox.left + 1), preBox.right - 1);
      const y = Math.min(Math.max(drag.y, preBox.top + 1), preBox.bottom - 1);
      const offset = offsetAtPoint(pre, textarea.value.length, x, y);
      textarea.setSelectionRange(
        Math.min(drag.anchor, offset),
        Math.max(drag.anchor, offset),
        offset < drag.anchor ? 'backward' : 'forward',
      );
      syncSelection();
      drag.frame = requestAnimationFrame(extendDrag);
    };
    const onMove = (event: MouseEvent) => {
      const drag = dragRef.current;
      if (event.buttons !== 1 && !drag) return;
      const textarea = textareaRef.current;
      if (textarea?.readOnly && document.activeElement === textarea) {
        const anchor =
          textarea.selectionDirection === 'backward'
            ? textarea.selectionEnd
            : textarea.selectionStart;
        const current = drag ?? { anchor, x: 0, y: 0, frame: 0, manual: false };
        if (Number.isNaN(current.anchor)) current.anchor = anchor;
        current.x = event.clientX;
        current.y = event.clientY;
        dragRef.current = current;
        const box = textarea.getBoundingClientRect();
        if (
          !current.manual &&
          (event.clientY <= box.top + DRAG_EDGE || event.clientY >= box.bottom - DRAG_EDGE)
        ) {
          current.manual = true;
          current.frame = requestAnimationFrame(extendDrag);
        }
      }
      syncSelection();
    };
    const onUp = () => {
      stopDrag();
      syncSelection();
    };
    document.addEventListener('mousemove', onMove, { passive: true });
    document.addEventListener('mouseup', onUp, { passive: true });
    return () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      stopDrag();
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

  const handleMouseDown = (event: ReactMouseEvent<HTMLTextAreaElement>) => {
    if (!event.currentTarget.readOnly) return;
    stopDrag();
    dragRef.current = {
      anchor: Number.NaN,
      x: event.clientX,
      y: event.clientY,
      frame: 0,
      manual: false,
    };
    requestAnimationFrame(() => {
      const drag = dragRef.current;
      const textarea = textareaRef.current;
      if (!drag || !textarea || !Number.isNaN(drag.anchor)) return;
      drag.anchor =
        textarea.selectionDirection === 'backward'
          ? textarea.selectionEnd
          : textarea.selectionStart;
    });
  };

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
          className="code-pre"
          aria-hidden="true"
        >
          {highlighted}
          {value.endsWith('\n') ? '\n' : ''}
          {value ? null : '\u200b'}
        </pre>
        {/* A readonly textarea carries the selection; the drag handler above replaces
            WebKit's missing edge auto-scroll. */}
        <textarea
          ref={textareaRef}
          className="code-input"
          value={value}
          readOnly={readOnly}
          onMouseDown={handleMouseDown}
          onChange={readOnly ? undefined : (event) => handleChange(event.target.value)}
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
          placeholder={readOnly ? undefined : placeholder && !value ? placeholder : undefined}
        />
        {!readOnly ? <div className="code-caret" ref={caretRef} hidden aria-hidden="true" /> : null}
        {!value && placeholder ? <div className="code-placeholder">{placeholder}</div> : null}
      </div>
    </div>
  );
}