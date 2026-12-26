import { X } from 'lucide-react';

interface WindowBarProps {
  title: string;
  closeLabel: string;
  onClose: () => void;
}

export function WindowBar({ title, closeLabel, onClose }: WindowBarProps) {
  return (
    <header className="window-bar">
      <button
        type="button"
        className="window-bar-light"
        aria-label={closeLabel}
        title={closeLabel}
        onClick={onClose}
      >
        <X size={8} strokeWidth={3} aria-hidden="true" />
      </button>
      <div className="window-bar-title">{title}</div>
    </header>
  );
}
