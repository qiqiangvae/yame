/**
 * Floating scrollbars for every scroll container in the app.
 *
 * The native scrollbar is zeroed out globally (base.css) because a styled
 * `::-webkit-scrollbar` makes WebKit fall back to space-taking scrollbars: they
 * appear out of nowhere and shift the content next to them. This module draws
 * one floating thumb instead, driven by a single document-level scroll
 * listener, so no component has to know it exists.
 */

const THICKNESS = 6;
const INSET = 2;
const MIN_LENGTH = 28;
const GROW = 1.4;
const IDLE_HIDE = 700;

export interface BarMetrics {
  /** Thumb length along the axis, in px. */
  length: number;
  /** How far the thumb can travel, in px. */
  travel: number;
  /** Where the thumb sits inside that travel, in px. */
  offset: number;
}

/**
 * Thumb geometry for one axis, or null when the axis cannot scroll.
 *
 * Pure so the math can be tested without a DOM: `view` is the visible size
 * (clientHeight / clientWidth), `total` the content size, `scroll` the current
 * offset.
 */
export function barMetrics(
  view: number,
  total: number,
  scroll: number,
  min: number = MIN_LENGTH,
): BarMetrics | null {
  if (view <= 0 || total <= view + 0.5) return null;
  const length = Math.min(view, Math.max(min, Math.round((view * view) / total)));
  const travel = view - length;
  const max = total - view;
  const offset = max > 0 ? Math.min(travel, Math.max(0, (scroll / max) * travel)) : 0;
  return { length, travel, offset };
}

interface AxisBar {
  axis: 'y' | 'x';
  thumb: HTMLDivElement;
  shown: boolean;
  travel: number;
}

let teardown: (() => void) | null = null;

/** Idempotent: the first call installs the layer, later calls are no-ops. */
export function mountOverlayScrollbars(): () => void {
  if (teardown) return teardown;
  if (typeof document === 'undefined') return () => {};

  const layer = document.createElement('div');
  layer.className = 'overlay-scroll-layer';
  layer.setAttribute('aria-hidden', 'true');

  const bars: AxisBar[] = (['y', 'x'] as const).map((axis) => {
    const thumb = document.createElement('div');
    thumb.className = `overlay-scroll-thumb overlay-scroll-${axis}`;
    layer.append(thumb);
    return { axis, thumb, shown: false, travel: 0 };
  });
  document.body.append(layer);

  let target: HTMLElement | null = null;
  let visible = false;
  let hideTimer = 0;
  let hovering = false;
  let dragging: AxisBar | null = null;
  let dragStart = 0;
  let dragScroll = 0;

  const resizeObserver = new ResizeObserver(() => paint());

  const optOutCache = new WeakMap<HTMLElement, boolean>();

  function optOut(el: HTMLElement) {
    const cached = optOutCache.get(el);
    if (cached !== undefined) return cached;
    const value = computeOptOut(el);
    optOutCache.set(el, value);
    return value;
  }

  function computeOptOut(el: HTMLElement) {
    if (el.dataset.overlayScroll === 'off') return true;
    // The few containers that deliberately show no scrollbar at all (tab strip,
    // segmented control, preset chips) keep their `scrollbar-width: none` as the
    // opt-out marker; drawing a thumb there would be a new affordance, not a fix.
    return getComputedStyle(el).scrollbarWidth === 'none';
  }

  function scrollable(node: Element | null): HTMLElement | null {
    let el: Element | null = node;
    while (el && el !== document.body && el !== document.documentElement) {
      if (el instanceof HTMLElement) {
        const canY = el.scrollHeight > el.clientHeight + 1;
        const canX = el.scrollWidth > el.clientWidth + 1;
        if ((canY || canX) && !optOut(el)) return el;
      }
      el = el.parentElement;
    }
    return null;
  }

  function trackOf(el: HTMLElement) {
    const rect = el.getBoundingClientRect();
    return {
      x: rect.left + el.clientLeft,
      y: rect.top + el.clientTop,
      w: el.clientWidth,
      h: el.clientHeight,
    };
  }

  function scaleOf(bar: AxisBar) {
    const grown = dragging === bar || hovering;
    if (!grown) return '';
    return bar.axis === 'y' ? ` scaleX(${GROW})` : ` scaleY(${GROW})`;
  }

  function paint() {
    const el = target;
    if (!el || !el.isConnected) {
      hide();
      return;
    }
    const track = trackOf(el);
    const metrics = {
      y: barMetrics(track.h, el.scrollHeight, el.scrollTop),
      x: barMetrics(track.w, el.scrollWidth, el.scrollLeft),
    };

    for (const bar of bars) {
      const m = metrics[bar.axis];
      bar.travel = m ? m.travel : 0;
      if (!m) {
        setShown(bar, false);
        continue;
      }
      const x = bar.axis === 'y' ? track.x + track.w - INSET - THICKNESS : track.x + m.offset;
      const y = bar.axis === 'y' ? track.y + m.offset : track.y + track.h - INSET - THICKNESS;
      if (bar.axis === 'y') bar.thumb.style.height = `${m.length}px`;
      else bar.thumb.style.width = `${m.length}px`;
      bar.thumb.style.transform = `translate3d(${x}px, ${y}px, 0)${scaleOf(bar)}`;
      setShown(bar, visible);
    }
  }

  function setShown(bar: AxisBar, on: boolean) {
    if (bar.shown === on) return;
    bar.shown = on;
    bar.thumb.classList.toggle('is-visible', on);
  }

  function show(el: HTMLElement) {
    if (target !== el) {
      target = el;
      observe(el);
    }
    clearTimeout(hideTimer);
    visible = true;
    paint();
  }

  function hide() {
    clearTimeout(hideTimer);
    visible = false;
    for (const bar of bars) setShown(bar, false);
    hovering = false;
  }

  function fadeOut(delay = IDLE_HIDE) {
    if (dragging) return;
    clearTimeout(hideTimer);
    hideTimer = window.setTimeout(hide, delay);
  }

  function observe(el: HTMLElement | null) {
    resizeObserver.disconnect();
    if (el) resizeObserver.observe(el);
  }

  function onScroll(event: Event) {
    const el = event.target;
    if (!(el instanceof HTMLElement)) return;
    if (!el.isConnected || optOut(el)) return;
    // Scroll events fire for any nested scroller; the innermost one wins.
    show(el);
    fadeOut();
  }

  function onPointerOver(event: PointerEvent) {
    if (dragging) return;
    const el = scrollable(event.target as Element | null);
    if (!el) {
      if (!layer.contains(event.target as Node)) fadeOut(0);
      return;
    }
    if (el !== target) show(el);
    else clearTimeout(hideTimer);
  }

  function onPointerOut(event: PointerEvent) {
    if (dragging) return;
    const related = event.relatedTarget as Element | null;
    if (related && target?.contains(related)) return;
    fadeOut();
  }

  function startDrag(bar: AxisBar, event: PointerEvent) {
    if (!target || bar.travel <= 0) return;
    event.preventDefault();
    dragging = bar;
    hovering = true;
    bar.thumb.classList.add('is-dragging');
    bar.thumb.setPointerCapture(event.pointerId);
    dragStart = bar.axis === 'y' ? event.clientY : event.clientX;
    dragScroll = bar.axis === 'y' ? target.scrollTop : target.scrollLeft;
    clearTimeout(hideTimer);
    paint();
  }

  function moveDrag(bar: AxisBar, event: PointerEvent) {
    if (dragging !== bar || !target || bar.travel <= 0) return;
    const current = bar.axis === 'y' ? event.clientY : event.clientX;
    const view = bar.axis === 'y' ? target.clientHeight : target.clientWidth;
    const total = bar.axis === 'y' ? target.scrollHeight : target.scrollWidth;
    const delta = ((current - dragStart) / bar.travel) * (total - view);
    if (bar.axis === 'y') target.scrollTop = dragScroll + delta;
    else target.scrollLeft = dragScroll + delta;
  }

  function endDrag(bar: AxisBar) {
    if (dragging !== bar) return;
    dragging = null;
    hovering = false;
    bar.thumb.classList.remove('is-dragging');
    paint();
    fadeOut();
  }

  for (const bar of bars) {
    bar.thumb.addEventListener('pointerdown', (event) => startDrag(bar, event));
    bar.thumb.addEventListener('pointermove', (event) => moveDrag(bar, event));
    bar.thumb.addEventListener('pointerup', () => endDrag(bar));
    bar.thumb.addEventListener('pointercancel', () => endDrag(bar));
    bar.thumb.addEventListener('pointerenter', () => {
      hovering = true;
      clearTimeout(hideTimer);
      paint();
    });
    bar.thumb.addEventListener('pointerleave', () => {
      if (dragging) return;
      hovering = false;
      paint();
      fadeOut();
    });
  }

  const onResize = () => hide();

  document.addEventListener('scroll', onScroll, { capture: true, passive: true });
  document.addEventListener('pointerover', onPointerOver, { passive: true });
  document.addEventListener('pointerout', onPointerOut, { passive: true });
  window.addEventListener('resize', onResize);

  teardown = () => {
    document.removeEventListener('scroll', onScroll, { capture: true });
    document.removeEventListener('pointerover', onPointerOver);
    document.removeEventListener('pointerout', onPointerOut);
    window.removeEventListener('resize', onResize);
    resizeObserver.disconnect();
    clearTimeout(hideTimer);
    layer.remove();
    target = null;
    teardown = null;
  };
  return teardown;
}