import type { ButtonHTMLAttributes, ReactNode } from 'react';

interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  label: string;
  icon: ReactNode;
  active?: boolean;
  danger?: boolean;
  size?: 'sm' | 'md';
}

export function IconButton({
  label,
  icon,
  active = false,
  danger = false,
  size = 'md',
  className = '',
  title,
  type = 'button',
  ...rest
}: IconButtonProps) {
  return (
    <button
      {...rest}
      type={type}
      className={`icon-btn ${size} ${active ? 'is-active' : ''} ${danger ? 'is-danger' : ''} ${className}`}
      aria-label={label}
      title={title ?? label}
    >
      {icon}
    </button>
  );
}