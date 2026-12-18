import { getMethodClass } from '../../lib/tree';

export function MethodBadge({
  method,
  size = 'sm',
  className = '',
}: {
  method: string;
  size?: 'xs' | 'sm' | 'md';
  className?: string;
}) {
  const cls = getMethodClass(method);
  return (
    <span className={`method-badge ${cls} ${size} ${className}`}>{method.toUpperCase()}</span>
  );
}