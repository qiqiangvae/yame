import { useId, type ReactNode } from 'react';
import { motion } from 'motion/react';
import { motionAllowed, motionSec } from '../../lib/motion';

export interface TabGroupItem {
  id: string;
  label: ReactNode;
  /** Small number/ratio shown after the label, e.g. a count of rows or hits. */
  count?: number | string;
  /**
   * Status dot before the label: accent = "configured", success = "the active
   * one lives here", danger = "something in here failed".
   */
  dot?: 'accent' | 'success' | 'danger';
  /** aria-label for the dot, since a coloured dot carries no text. */
  dotLabel?: string;
  /** Dims the tab (nothing matches it) without disabling it. */
  muted?: boolean;
  /** DOM id of the tab button, for a panel's `aria-labelledby`. */
  domId?: string;
  /** Id of the panel this tab owns, for the button's `aria-controls`. */
  controls?: string;
}

interface TabGroupProps {
  items: TabGroupItem[];
  value: string;
  onChange: (id: string) => void;
  ariaLabel: string;
  /** Extra classes for layout differences between call sites (padding, top border…). */
  className?: string;
  /**
   * Content pinned after the tabs: a read-only hint, or a small action that
   * belongs to the open tab (copy cURL). Wrap it in `.tab-group-extra` to push
   * it to the right edge of the strip.
   */
  extra?: ReactNode;
}

/**
 * The underline tab strip. One implementation for every "pick a section"
 * row in the app — the request editor panels, the environment groups, the
 * response panel and the flow step detail.
 */
export function TabGroup({ items, value, onChange, ariaLabel, className, extra }: TabGroupProps) {
  const layoutId = `tab-group-underline-${useId()}`;
  return (
    <div className={className ? `tab-group ${className}` : 'tab-group'} role="tablist" aria-label={ariaLabel}>
      {items.map((item) => {
        const on = item.id === value;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            id={item.domId}
            aria-selected={on}
            aria-controls={item.controls}
            className={`tab-group-item ${on ? 'on' : ''} ${item.muted ? 'is-muted' : ''}`}
            onClick={() => onChange(item.id)}
          >
            {item.dot ? (
              <span
                className={`tab-group-dot ${
                  item.dot === 'success' ? 'is-success' : item.dot === 'danger' ? 'is-danger' : ''
                }`}
                aria-label={item.dotLabel}
              />
            ) : null}
            <span>{item.label}</span>
            {item.count !== undefined ? <span className="count-pill">{item.count}</span> : null}
            {on ? <Underline layoutId={layoutId} /> : null}
          </button>
        );
      })}
      {extra}
    </div>
  );
}

/**
 * The bar slides between tabs. With reduced motion it is a plain element, so it
 * lands on the new tab in the same frame instead of waiting out a projection.
 */
function Underline({ layoutId }: { layoutId: string }) {
  if (!motionAllowed()) return <span className="tab-group-underline" />;
  return (
    <motion.span
      layoutId={layoutId}
      className="tab-group-underline"
      transition={{ duration: motionSec(0.22), ease: [0.2, 0.8, 0.2, 1] }}
    />
  );
}
