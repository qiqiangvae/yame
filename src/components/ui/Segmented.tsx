import { useId } from 'react';
import { motion } from 'motion/react';
import { motionAllowed, motionSec } from '../../lib/motion';

interface SegmentedOption<T extends string> {
  id: T;
  label: string;
}

interface SegmentedProps<T extends string> {
  value: T;
  options: SegmentedOption<T>[];
  onChange: (id: T) => void;
  ariaLabel: string;
  scroll?: boolean;
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  scroll = false,
}: SegmentedProps<T>) {
  const layoutId = useId();
  const group = (
    <div className="segmented" role="group" aria-label={ariaLabel}>
      {options.map((option) => {
        const on = option.id === value;
        return (
          <button
            key={option.id}
            type="button"
            className={on ? 'on' : ''}
            aria-pressed={on}
            onClick={() => onChange(option.id)}
          >
            {on ? <Pill layoutId={layoutId} /> : null}
            {option.label}
          </button>
        );
      })}
    </div>
  );

  return scroll ? <div className="segmented-scroll">{group}</div> : group;
}

/**
 * The selected pill travels between options. With reduced motion it is a plain
 * element, so it lands on the new option in the same frame.
 */
function Pill({ layoutId }: { layoutId: string }) {
  if (!motionAllowed()) return <span className="segmented-ind" aria-hidden="true" />;
  return (
    <motion.span
      layoutId={layoutId}
      className="segmented-ind"
      aria-hidden="true"
      transition={{ duration: motionSec(0.22), ease: [0.2, 0.8, 0.2, 1] }}
    />
  );
}