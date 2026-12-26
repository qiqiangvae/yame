import type { ReactNode } from 'react';

export type PillTone = 'success' | 'warning' | 'danger' | 'accent' | 'cyan' | 'neutral';

interface PillProps {
  /** Palette. Each tone is a colour + its soft background + hairline. */
  tone?: PillTone;
  /** xs (18px, for dense list rows) or the default 23px. */
  size?: 'md' | 'xs';
  /** Small leading dot, coloured by the tone. */
  dot?: boolean;
  title?: string;
  className?: string;
  children: ReactNode;
}

/** Status badge. For interactive chips put the .pill classes on your own button. */
export function Pill({ tone = 'neutral', size = 'md', dot, title, className, children }: PillProps) {
  const classes = ['pill'];
  if (tone !== 'neutral') classes.push(tone);
  if (size === 'xs') classes.push('xs');
  if (className) classes.push(className);
  return (
    <span className={classes.join(' ')} title={title}>
      {dot ? <i className="pill-dot" aria-hidden="true" /> : null}
      {children}
    </span>
  );
}