import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { useExitPresence } from '../../hooks/useExitPresence';
import { useT } from '../../i18n';
import { WorkspaceMark } from '../sidebar/WorkspaceMark';
import { hexOfHue, hueOf, workspaceGradient } from '../sidebar/workspacePalette';

/** Hue ladder in the picker: eight warm-to-cool pairs, the same order the prototype settled on. */
const PRESET_HUES = [251, 213, 190, 165, 120, 78, 32, 8, 339, 300, 275, 240, 200, 150, 45, 0];

const VIEWPORT_PAD = 8;
/** Below this much room the panel flips above the anchor instead of hanging off-screen. */
const PANEL_HEIGHT = 232;
const PANEL_WIDTH = 268;

/**
 * Hue, light stop and dark stop are all derived from one number, so this is
 * the only thing the picker has to move.
 */
const HUE_RAMP =
  'linear-gradient(90deg, #f66 0%, #fd6 16%, #7f7 33%, #4dd 50%, #47f 66%, #b6f 83%, #f66 100%)';

const HEX_INPUT_RE = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

export interface WorkspaceColorPanelProps {
  /** Where the panel hangs from, in viewport coordinates. */
  anchor: DOMRect | null;
  color: string;
  mark: string;
  name: string;
  onClose: () => void;
  onCommit: (color: string) => void;
}

/**
 * Colour picker portaled to the body and positioned against the "+" button
 * that opened it. Same pattern as `ContextMenu`: fixed position, clamped to
 * the viewport, closed by an outside pointerdown or Escape.
 */
export function WorkspaceColorPanel({
  anchor,
  color,
  mark,
  name,
  onClose,
  onCommit,
}: WorkspaceColorPanelProps) {
  const { mounted, closing } = useExitPresence(Boolean(anchor));
  if (!mounted || !anchor) return null;
  return (
    <ColorPanelBody
      anchor={anchor}
      color={color}
      mark={mark}
      name={name}
      closing={closing}
      onClose={onClose}
      onCommit={onCommit}
    />
  );
}

function ColorPanelBody({
  anchor,
  color,
  mark,
  name,
  closing,
  onClose,
  onCommit,
}: WorkspaceColorPanelProps & { anchor: DOMRect; closing: boolean }) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  // Dragging the hue bar only moves the preview; the write happens on release.
  const [previewHue, setPreviewHue] = useState<number>(() => hueOf(color));
  const [hexDraft, setHexDraft] = useState<string | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const draggingRef = useRef(false);

  const hue = previewHue;
  const shownHex = hexDraft ?? hexOfHue(hue);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const width = el.offsetWidth || PANEL_WIDTH;
    const height = el.offsetHeight || PANEL_HEIGHT;
    const left = Math.min(
      Math.max(VIEWPORT_PAD, anchor.right - width),
      Math.max(VIEWPORT_PAD, window.innerWidth - width - VIEWPORT_PAD),
    );
    const below = anchor.bottom + 8;
    const above = anchor.top - height - 8;
    const top = below + height > window.innerHeight - VIEWPORT_PAD && above >= VIEWPORT_PAD
      ? above
      : Math.min(below, Math.max(VIEWPORT_PAD, window.innerHeight - height - VIEWPORT_PAD));
    setPos({ top, left });
  }, [anchor]);

  // The sheet behind holds focus; the panel takes it while it is open so Tab
  // order and Escape read as "inside the picker".
  useEffect(() => {
    ref.current
      ?.querySelector<HTMLElement>('[data-hue-bar], input')
      ?.focus();
  }, []);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (ref.current?.contains(event.target as Node)) return;
      // The "+" button toggles itself; letting it also close here would reopen.
      if ((event.target as HTMLElement | null)?.closest('[data-color-panel-trigger]')) return;
      closeRef.current();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      // Capture phase and stopped here: the settings sheet behind this panel
      // also listens for Escape and would otherwise close as well.
      event.stopPropagation();
      closeRef.current();
    };

    // The anchor moves with the sheet (window resize, scroll), so the panel
    // follows the old position only until it is closed.
    const onResize = () => closeRef.current();

    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onResize);
    };
  }, []);

  // A typed hex is the whole colour, not a hue to snap to the light stop, so
  // the preview hue is updated but the field keeps what the user typed.
  const commitTyped = (nextHue: number) => {
    setPreviewHue(nextHue);
    onCommit(hexOfHue(nextHue));
  };

  /** Hue bar and presets: they own the field, so the typed draft is dropped. */
  const commit = (nextHue: number) => {
    setPreviewHue(nextHue);
    setHexDraft(null);
    onCommit(hexOfHue(nextHue));
  };

  const hueFromPointer = (clientX: number): number | null => {
    const bar = ref.current?.querySelector<HTMLElement>('[data-hue-bar]');
    if (!bar) return null;
    const rect = bar.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    return Math.round(ratio * 359);
  };

  const pickFromBar = (clientX: number) => {
    const next = hueFromPointer(clientX);
    if (next === null) return;
    setPreviewHue(next);
    setHexDraft(null);
  };

  const startDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    draggingRef.current = true;
    event.currentTarget.setPointerCapture(event.pointerId);
    pickFromBar(event.clientX);
  };

  const moveDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    pickFromBar(event.clientX);
  };

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    // One write per drag, on release; the frames in between only moved the
    // preview.
    const next = hueFromPointer(event.clientX);
    if (next === null) return;
    commit(next);
  };

  return createPortal(
    <div
      ref={ref}
      className={`ws-color-panel ${closing ? 'is-closing' : ''}`}
      role="dialog"
      aria-label={t('appearance.colorPanel.title')}
      style={{
        top: pos?.top ?? 0,
        left: pos?.left ?? 0,
        // Keep the first paint invisible until the position is measured.
        visibility: pos ? 'visible' : 'hidden',
      }}
    >
      <div className="ws-color-panel-head">
        <span
          className="ws-color-panel-tile"
          style={{ background: workspaceGradient(hexOfHue(hue)) }}
          aria-hidden="true"
        >
          <WorkspaceMark mark={mark} name={name} />
        </span>
        <div className="ws-color-panel-text">
          <b>{t('appearance.colorPanel.title')}</b>
          <span>{t('appearance.colorPanel.subtitle')}</span>
        </div>
      </div>

      <div
        className="ws-color-hue"
        data-hue-bar=""
        role="slider"
        tabIndex={0}
        aria-label={t('appearance.colorPanel.hue')}
        aria-valuemin={0}
        aria-valuemax={359}
        aria-valuenow={hue}
        aria-valuetext={t('appearance.colorPanel.hueAria', { hue })}
        style={{ background: HUE_RAMP }}
        onPointerDown={startDrag}
        onPointerMove={moveDrag}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onKeyDown={(event) => {
          const step =
            event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
          if (!step) return;
          event.preventDefault();
          const next = (hue + step + 360) % 360;
          commit(event.shiftKey ? Math.round(next / 10) * 10 % 360 : next);
        }}
      >
        <div
          className="ws-color-hue-knob"
          style={{
            left: `${(hue / 359) * 100}%`,
            background: `hsl(${hue} 88% 70%)`,
          }}
        />
      </div>

      <div className="ws-color-presets">
        {PRESET_HUES.map((preset) => (
          <button
            key={preset}
            type="button"
            className="ws-color-preset"
            data-on={preset === hueOf(hexOfHue(hue)) ? '1' : undefined}
            style={{ background: workspaceGradient(hexOfHue(preset)) }}
            aria-label={t('appearance.colorPanel.preset', { hue: preset })}
            aria-pressed={preset === hueOf(hexOfHue(hue))}
            onClick={() => commit(preset)}
          />
        ))}
      </div>

      <div className="ws-color-hexrow">
        <span className="ws-color-hex-label">{t('appearance.colorPanel.hex')}</span>
        <input
          className="project-input ws-color-hex-input"
          value={shownHex}
          spellCheck={false}
          autoComplete="off"
          aria-label={t('appearance.colorPanel.hex')}
          onChange={(event) => {
            const next = event.target.value;
            // Half-typed values stay in the field; only a complete one is sent.
            setHexDraft(next);
            if (HEX_INPUT_RE.test(next.trim())) commitTyped(hueOf(next));
          }}
          onBlur={() => setHexDraft(null)}
        />
      </div>
    </div>,
    document.body,
  );
}