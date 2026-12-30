import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';
import { findMatches } from '../../lib/find';
import { findLinkAt, findLinks, type TextLink } from '../../lib/links';
import { copyToClipboard } from '../../lib/clipboard';
import { openExternal } from '../../lib/openExternal';
import { prefersReducedMotion } from '../../lib/motion';
import { useApp } from '../../store';
import { useT } from '../../i18n';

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
  /** Active find query; `null`/empty turns highlight marks off. */
  findQuery?: string | null;
  /** Zero-based hit the find bar has selected. */
  findCurrent?: number;
}

const MAX_HIGHLIGHT = 260_000;
const DRAG_EDGE = 32;
const DRAG_SCROLL_STEP = 8;
const DRAG_THRESHOLD = 4;

interface FindMark {
  left: number;
  top: number;
  width: number;
  height: number;
  current: boolean;
}

interface TextPoint {
  node: Text;
  start: number;
}

/** Text nodes of the rendered code with their absolute offsets, in one walk. */
function textPoints(pre: Node): { points: TextPoint[]; length: number } {
  const walker = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT);
  const points: TextPoint[] = [];
  let length = 0;
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    points.push({ node, start: length });
    length += node.data.length;
  }
  return { points, length };
}

function pointAtOffset(points: TextPoint[], offset: number): TextPoint & { local: number } | null {
  if (!points.length) return null;
  let low = 0;
  let high = points.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (points[middle].start <= offset) low = middle;
    else high = middle - 1;
  }
  const point = points[low];
  const local = offset - point.start;
  return local <= point.node.data.length ? { ...point, local } : null;
}

/** Range across the rendered text for one `[from, to)` match offset pair. */
function findRange(points: TextPoint[], length: number, from: number, to: number): Range | null {
  if (from < 0 || to > length || from >= to) return null;
  const start = pointAtOffset(points, from);
  const end = pointAtOffset(points, to);
  if (!start || !end) return null;
  const range = document.createRange();
  range.setStart(start.node, start.local);
  range.setEnd(end.node, end.local);
  return range;
}

interface DragState {
  anchor: number;
  x: number;
  y: number;
  originX: number;
  originY: number;
  frame: number;
  manual: boolean;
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

/** Tokenizes one line of JSON. A `:` never sits on another line, so the key lookahead stays local. */
function highlightJsonLine(line: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const regex = /("(?:\\.|[^"\\])*")|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false|null)\b|([{}[\],:])|(\s+)/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = regex.exec(line))) {
    if (match.index > last) nodes.push(line.slice(last, match.index));
    if (match[1] !== undefined) {
      let lookahead = regex.lastIndex;
      while (lookahead < line.length && /\s/.test(line[lookahead])) lookahead += 1;
      const isKey = line[lookahead] === ':';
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
  if (last < line.length) nodes.push(line.slice(last));
  return nodes;
}

/**
 * One line's tokens, cached by its own text. A keystroke rewrites one line, so
 * the other lines come back as the same node arrays: React finds identical
 * elements and skips their subtree, and their DOM never changes.
 */
const jsonLineCache = new Map<string, ReactNode[]>();
const JSON_LINE_CACHE_LIMIT = 4000;

function jsonLineNodes(line: string): ReactNode[] {
  const cached = jsonLineCache.get(line);
  if (cached) return cached;
  const nodes = highlightJsonLine(line);
  if (jsonLineCache.size >= JSON_LINE_CACHE_LIMIT) {
    const oldest = jsonLineCache.keys().next().value;
    if (oldest !== undefined) jsonLineCache.delete(oldest);
  }
  jsonLineCache.set(line, nodes);
  return nodes;
}

function rangeAcross(pre: Node, start: number, end: number): Range | null {
  const startPoint = pointAt(pre, start);
  const endPoint = pointAt(pre, end);
  if (!startPoint || !endPoint) return null;
  const range = document.createRange();
  range.setStart(startPoint[0], startPoint[1]);
  range.setEnd(endPoint[0], endPoint[1]);
  return range;
}

function selectedLineRanges(value: string, start: number, end: number): [number, number][] {
  const ranges: [number, number][] = [];
  let cursor = start > 0 ? value.lastIndexOf('\n', start - 1) + 1 : 0;
  while (cursor < end) {
    const lineBreak = value.indexOf('\n', cursor);
    const lineEnd = lineBreak === -1 ? value.length : lineBreak;
    const from = Math.max(start, cursor);
    const to = Math.min(end, lineEnd);
    if (from < to) ranges.push([from, to]);
    if (lineBreak === -1 || lineBreak >= end) break;
    cursor = lineBreak + 1;
  }
  return ranges;
}

function pointAt(pre: Node, offset: number): [Text, number] | null {
  const walker = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT);
  let consumed = 0;
  let boundary: [Text, number] | null = null;
  let last: Text | null = null;
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const length = node.textContent?.length ?? 0;
    // Prefer the next node at a boundary so a line start resolves to that line, not
    // to the end of the previous node (which may be its newline).
    if (offset < consumed + length) return [node, offset - consumed];
    if (offset === consumed + length) boundary = [node, length];
    consumed += length;
    last = node;
  }
  return boundary ?? (last ? [last, last.textContent?.length ?? 0] : null);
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

/** Index of the first caret that lies after the point (to its right or on a later line). */
function rawOffsetAtPoint(pre: Element, length: number, x: number, y: number): number {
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

/** Finds the text offset whose caret is closest to a viewport point. */
function offsetAtPoint(pre: Element, length: number, x: number, y: number): number {
  const lineHeight = Number.parseFloat(getComputedStyle(pre).lineHeight);
  const low = rawOffsetAtPoint(pre, length, x, y);
  if (low === 0) return 0;
  // The search stops at the first caret past x, which is the right edge of the
  // character under the pointer; land on whichever boundary is closer.
  const previous = caretRect(pre, low - 1);
  const current = caretRect(pre, low);
  if (!previous || !current) return low;
  const previousTop = previous.top - (lineHeight - previous.height) / 2;
  const currentTop = current.top - (lineHeight - current.height) / 2;
  // A caret on a later line means the pointer is past this line's end.
  if (currentTop > y) return low - 1;
  if (Math.abs(currentTop - previousTop) < 0.5 && x < (previous.left + current.left) / 2) {
    return low - 1;
  }
  return low;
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
  findQuery = null,
  findCurrent = 0,
}: CodeAreaProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const preRef = useRef<HTMLPreElement>(null);
  const gutterRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const caretRef = useRef<HTMLDivElement>(null);
  const linkLayerRef = useRef<HTMLDivElement>(null);
  const hoverLinkRef = useRef<TextLink | null>(null);
  const dragRef = useRef<DragState | null>(null);
  /** A left button went down on the textarea and has not come back up yet. */
  const pressingRef = useRef(false);
  const selectionFrameRef = useRef(0);
  const lastCaretRef = useRef('');
  const [findMarks, setFindMarks] = useState<FindMark[]>([]);
  const findScrollRef = useRef<{ top: number; left: number } | null>(null);
  const findAppliedRef = useRef<{ value: string; query: string; current: number } | null>(null);
  const [layoutTick, setLayoutTick] = useState(0);
  const toast = useApp((state) => state.toast);
  const t = useT();

  const lines = useMemo(() => value.split('\n'), [value]);
  const jsonLines = language === 'json' && value.length <= MAX_HIGHLIGHT;
  const links = useMemo(
    () => (value.length <= MAX_HIGHLIGHT ? findLinks(value) : []),
    [value],
  );
  const showGutter = lineNumbers && !wrap;
  const lineCount = showGutter ? lines.length : 0;

  const drawLinkHover = (link: TextLink | null) => {
    const layer = linkLayerRef.current;
    if (!layer) return;
    if (layer.childElementCount) layer.replaceChildren();
    const pre = preRef.current;
    if (!link || !pre) return;
    const range = rangeAcross(pre, link.from, link.to);
    if (!range) return;
    const box = pre.getBoundingClientRect();
    for (const rect of range.getClientRects()) {
      if (!rect.width || rect.bottom < box.top || rect.top > box.bottom) continue;
      const line = document.createElement('div');
      line.className = 'code-link-underline';
      line.style.left = `${rect.left - box.left}px`;
      line.style.top = `${rect.bottom - box.top - 1}px`;
      line.style.width = `${rect.width}px`;
      layer.append(line);
    }
  };

  const setHoveredLink = (link: TextLink | null) => {
    const current = hoverLinkRef.current;
    if (current?.from === link?.from && current?.to === link?.to) return;
    hoverLinkRef.current = link;
    const textarea = textareaRef.current;
    if (textarea) textarea.style.cursor = link ? 'pointer' : '';
    drawLinkHover(link);
  };

  // The character under the pointer is the one just before the first caret past it.
  const linkAt = (x: number, y: number): TextLink | null => {
    const pre = preRef.current;
    const textarea = textareaRef.current;
    if (!pre || !textarea || !links.length) return null;
    const offset = rawOffsetAtPoint(pre, textarea.value.length, x, y) - 1;
    return offset >= 0 ? findLinkAt(links, offset) : null;
  };

  const copyLink = async (href: string) => {
    try {
      await copyToClipboard(href);
      toast('success', t('code.linkCopied'));
    } catch (error) {
      toast('error', t('code.linkCopyFailed', { error: String(error) }));
    }
  };

  const openLink = async (href: string) => {
    if (!(await openExternal(href))) toast('error', t('code.linkOpenFailed'));
  };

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
    drawLinkHover(hoverLinkRef.current);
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
    const left = rect.left - box.left;
    const top = rect.top - box.top;
    caret.style.left = `${left}px`;
    caret.style.top = `${top}px`;
    caret.style.height = `${rect.height}px`;
    // Typing during the blink's off phase would otherwise leave the caret dark
    // until the next cycle; a moved caret starts a fresh blink.
    const key = `${left}:${top}:${rect.height}`;
    if (lastCaretRef.current !== key) {
      lastCaretRef.current = key;
      if (typeof caret.getAnimations === 'function') {
        for (const animation of caret.getAnimations()) animation.currentTime = 0;
      }
    }
  };

  // WebKit paints a textarea's own selection above the line box when line-height exceeds
  // the font's natural height, so mirror the selection on an overlay positioned from Range rects.
  const syncSelection = () => {
    syncCaret();
    const overlay = overlayRef.current;
    const pre = preRef.current;
    if (!overlay || !pre) return;
    const textarea = textareaRef.current;
    const selected =
      textarea && document.activeElement === textarea && textarea.selectionStart !== textarea.selectionEnd;
    if (!selected) {
      if (overlay.childElementCount) overlay.replaceChildren();
      return;
    }
    const box = pre.getBoundingClientRect();
    const originX = box.left;
    const originY = box.top;
    const lineHeight = Number.parseFloat(getComputedStyle(pre).lineHeight);
    // WebKit returns duplicate and overlapping rects for a single run of selected text,
    // so collapse each line into one band; painting them separately darkens the overlaps.
    const rows = new Map<number, [number, number, number, number]>();
    const addRects = (range: Range | null) => {
      if (!range) return;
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
    };
    // A whole Range can omit its trailing rects in WebKit, so query each selected line
    // separately and add its last character as well.
    for (const [from, to] of selectedLineRanges(textarea.value, textarea.selectionStart, textarea.selectionEnd)) {
      addRects(rangeAcross(pre, from, to));
      if (to - from > 1) addRects(rangeAcross(pre, to - 1, to));
    }
    const blocks = [...rows.values()];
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

  // Paints find highlights over the rendered text and keeps the current hit in
  // view. Opening captures the scroll position; closing puts it back.
  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    const pre = preRef.current;
    if (!textarea || !pre) return;

    if (!findQuery) {
      if (findMarks.length) setFindMarks([]);
      const saved = findScrollRef.current;
      findScrollRef.current = null;
      findAppliedRef.current = null;
      if (saved) {
        textarea.scrollTop = saved.top;
        textarea.scrollLeft = saved.left;
        syncScroll();
      }
      return;
    }

    if (!findScrollRef.current) {
      findScrollRef.current = { top: textarea.scrollTop, left: textarea.scrollLeft };
    }

    const { matches } = findMatches(value, findQuery);
    const current = Math.max(0, Math.min(findCurrent, matches.length - 1));
    const { points, length } = textPoints(pre);
    const box = pre.getBoundingClientRect();
    const scrollTop = textarea.scrollTop;
    const scrollLeft = textarea.scrollLeft;
    const marks: FindMark[] = [];

    matches.forEach(([from, to], index) => {
      const range = findRange(points, length, from, to);
      if (!range) return;
      for (const rect of range.getClientRects()) {
        if (!rect.width || !rect.height) continue;
        marks.push({
          left: rect.left - box.left + scrollLeft,
          top: rect.top - box.top + scrollTop,
          width: rect.width,
          height: rect.height,
          current: index === current,
        });
      }
    });
    setFindMarks(marks);

    const target = marks.find((mark) => mark.current) ?? null;

    const applied = findAppliedRef.current;
    findAppliedRef.current = { value, query: findQuery, current };
    if (!target) return;
    const movedToHit =
      applied !== null && applied.query === findQuery && applied.current !== current;
    if (applied && applied.value === value && applied.query === findQuery && !movedToHit) return;
    // Typing jumps to the first hit; stepping moves smoothly.
    const behavior = movedToHit && !prefersReducedMotion() ? 'smooth' : 'auto';
    textarea.scrollTo({
      top: Math.max(0, target.top - (textarea.clientHeight - target.height) / 2),
      left: Math.max(0, target.left - (textarea.clientWidth - target.width) / 2),
      behavior,
    });
  }, [value, wrap, findQuery, findCurrent, layoutTick]);

  // Panel resizes and wrap changes move glyphs under stale rects, so remeasure
  // while a query is active.
  useEffect(() => {
    if (!findQuery) return;
    const scroll = textareaRef.current?.parentElement;
    if (!scroll || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => setLayoutTick((tick) => tick + 1));
    observer.observe(scroll);
    return () => observer.disconnect();
  }, [findQuery]);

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
    setHoveredLink(null);
  };

  // Runs before paint: the caret and the mirrored selection are placed from the
  // text that was just committed, so they land in the same frame the glyphs do.
  useLayoutEffect(() => {
    setHoveredLink(null);
    syncScroll();
    const textarea = textareaRef.current;
    if (textarea && onCursorChange && document.activeElement === textarea) {
      const cursor = cursorOf(value, textarea.selectionStart);
      onCursorChange(cursor.line, cursor.column);
    }
  }, [value, wrap]);

  useEffect(() => {
    // WebKit holds back selectionchange/select events while the mouse is held down,
    // so drive the overlay from pointer movement during a drag. WebKit can stop a
    // readonly textarea's native selection inside the visible area, so take over
    // once the pointer has moved past the click threshold and scroll only near the
    // top and bottom edges.
    const extendDrag = (schedule = true) => {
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
      if (schedule) drag.frame = requestAnimationFrame(() => extendDrag());
    };
    const scheduleSync = () => {
      if (selectionFrameRef.current) return;
      selectionFrameRef.current = requestAnimationFrame(() => {
        selectionFrameRef.current = 0;
        syncSelection();
      });
    };
    const onMove = (event: MouseEvent) => {
      const drag = dragRef.current;
      if (!drag) {
        // Only a press that started on this textarea has a selection to paint;
        // dragging anywhere else in the app must not force a layout here.
        if (pressingRef.current && event.buttons === 1) scheduleSync();
        return;
      }
      drag.x = event.clientX;
      drag.y = event.clientY;
      if (!drag.manual) {
        // A press that stays within a few pixels is a click, which WebKit collapses by
        // itself; taking over here would turn every click into a drag.
        if (Math.hypot(drag.x - drag.originX, drag.y - drag.originY) < DRAG_THRESHOLD) return;
        drag.manual = true;
        extendDrag(false);
        drag.frame = requestAnimationFrame(() => extendDrag());
      } else {
        extendDrag(false);
      }
    };
    const onUp = () => {
      pressingRef.current = false;
      const drag = dragRef.current;
      if (!drag) {
        syncSelection();
        return;
      }
      if (!drag.manual) {
        stopDrag();
        syncSelection();
        return;
      }
      // WebKit applies its own mouse-up selection after this listener, so reapply the
      // drag result on the next frame before dropping the drag state.
      extendDrag(false);
      requestAnimationFrame(() => {
        if (dragRef.current !== drag) return;
        extendDrag(false);
        stopDrag();
        syncSelection();
      });
    };
    document.addEventListener('mousemove', onMove, { passive: true });
    document.addEventListener('mouseup', onUp, { passive: true });
    return () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      cancelAnimationFrame(selectionFrameRef.current);
      selectionFrameRef.current = 0;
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

  const handleMouseMove = (event: ReactMouseEvent<HTMLTextAreaElement>) => {
    if (event.buttons !== 0 || !links.length) {
      setHoveredLink(null);
      return;
    }
    setHoveredLink(linkAt(event.clientX, event.clientY));
  };

  const handleMouseLeave = () => setHoveredLink(null);

  const handleMouseDown = (event: ReactMouseEvent<HTMLTextAreaElement>) => {
    stopDrag();
    pressingRef.current = event.button === 0;
    const link = event.button === 0 ? linkAt(event.clientX, event.clientY) : null;
    if (link && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      if (event.shiftKey) void copyLink(link.href);
      else void openLink(link.href);
      return;
    }
    // Multi-click and shift-click keep WebKit's own word, line and extend selection.
    if (!event.currentTarget.readOnly || event.detail > 1 || event.shiftKey) return;
    const pre = preRef.current;
    if (!pre) return;
    dragRef.current = {
      // Anchoring on the press point makes a drag start there, not at the old selection.
      anchor: offsetAtPoint(pre, event.currentTarget.value.length, event.clientX, event.clientY),
      x: event.clientX,
      y: event.clientY,
      originX: event.clientX,
      originY: event.clientY,
      frame: 0,
      manual: false,
    };
  };

  const handleChange = (next: string) => {
    onChange?.(next);
    // The caret and selection are placed by the layout effect that runs when
    // the new value commits, so nothing is deferred to a later frame here.
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const textarea = event.currentTarget;
    if (event.key === 'Tab' && !readOnly) {
      event.preventDefault();
      // Going through the editing pipeline keeps the insert on the browser's
      // native undo stack; rewriting `value` would clear it. If the platform
      // refuses the command, fall back to the value rewrite below.
      let sawInput = false;
      const markInput = () => {
        sawInput = true;
      };
      textarea.addEventListener('input', markInput, { once: true });
      document.execCommand('insertText', false, '  ');
      textarea.removeEventListener('input', markInput);
      if (sawInput) return;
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
        <div className="code-links" ref={linkLayerRef} aria-hidden="true" />
        <pre
          ref={preRef}
          className="code-pre"
          aria-hidden="true"
        >
          {findMarks.length ? (
            <span className="code-find-layer">
              {findMarks.map((mark, index) => (
                <span
                  key={index}
                  className={`code-find-mark${mark.current ? ' is-current' : ''}`}
                  style={{
                    left: mark.left,
                    top: mark.top,
                    width: mark.width,
                    height: mark.height,
                  }}
                />
              ))}
            </span>
          ) : null}
          {/* One block per line: an edit reflows only the line it touched, and
              the newline stays in the DOM so text offsets still match value.
              Past the highlight limit a plain text node is cheaper than tens
              of thousands of line blocks. */}
          {value.length > MAX_HIGHLIGHT ? (
            <>
              {value}
              {value.endsWith('\n') ? '\n' : null}
            </>
          ) : (
            lines.map((line, index) => (
              <span className="code-line" key={index}>
                {jsonLines ? jsonLineNodes(line) : line}
                {index < lines.length - 1 ? '\n' : null}
                {!value && index === 0 ? '\u200b' : null}
              </span>
            ))
          )}
        </pre>
        {/* A readonly textarea carries the selection; the drag handler above replaces
            WebKit's missing edge auto-scroll. */}
        <textarea
          ref={textareaRef}
          className="code-input"
          value={value}
          readOnly={readOnly}
          onMouseDown={handleMouseDown}
          onMouseMove={handleMouseMove}
          onMouseLeave={handleMouseLeave}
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