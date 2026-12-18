import { ChevronDown } from 'lucide-react';
import type { HttpMethod } from '../../types';
import { getMethodClass } from '../../lib/tree';
import { Dropdown } from '../ui';
import { useT } from '../../i18n';

const METHODS: HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

interface MethodSelectProps {
  method: string;
  onChange: (method: HttpMethod) => void;
}

export function MethodSelect({ method, onChange }: MethodSelectProps) {
  const t = useT();
  const current = method.toUpperCase();
  const cls = getMethodClass(current);

  return (
    <Dropdown
      className="method-dropdown"
      width={150}
      items={METHODS.map((item) => ({
        id: item,
        label: item,
        selected: item === current,
        icon: <span className={`method-dot ${getMethodClass(item)}`} />,
        onSelect: () => onChange(item),
      }))}
      trigger={({ open, toggle }) => (
        <button
          type="button"
          className={`method-select ${cls}`}
          onClick={toggle}
          aria-label={t('method.aria', { method: current })}
          aria-haspopup="menu"
          aria-expanded={open}
          title={t('method.title')}
        >
          <span className="method-dot" />
          <span className="method-select-label">{current}</span>
          <ChevronDown size={12} className="method-chev" aria-hidden="true" />
        </button>
      )}
    />
  );
}