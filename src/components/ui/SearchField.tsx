import type { KeyboardEventHandler, ReactNode, Ref } from 'react';
import { Search, X } from 'lucide-react';

interface SearchFieldProps {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  ariaLabel?: string;
  /** Shows a clear button once there is something to clear. */
  onClear?: () => void;
  clearLabel?: string;
  inputRef?: Ref<HTMLInputElement>;
  onKeyDown?: KeyboardEventHandler<HTMLInputElement>;
  autoFocus?: boolean;
  /** Layout differences per call site (width, margins). */
  className?: string;
  /** Set on the input for screens that focus it on mount. */
  dataAutofocus?: boolean;
  /** Pinned after the input, e.g. a shortcut hint. */
  trailing?: ReactNode;
}

/** The search box. One look everywhere except the command palette, which is a combobox. */
export function SearchField({
  value,
  onChange,
  placeholder,
  ariaLabel,
  onClear,
  clearLabel,
  inputRef,
  onKeyDown,
  autoFocus,
  className,
  dataAutofocus,
  trailing,
}: SearchFieldProps) {
  return (
    <label className={className ? `search-field ${className}` : 'search-field'}>
      <Search size={13} aria-hidden="true" />
      <input
        ref={inputRef}
        type="text"
        value={value}
        placeholder={placeholder}
        aria-label={ariaLabel ?? placeholder}
        autoComplete="off"
        spellCheck={false}
        autoFocus={autoFocus}
        data-autofocus={dataAutofocus || undefined}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={onKeyDown}
      />
      {onClear && value ? (
        <button
          type="button"
          className="search-field-clear"
          aria-label={clearLabel}
          title={clearLabel}
          onClick={onClear}
        >
          <X size={12} />
        </button>
      ) : null}
      {trailing}
    </label>
  );
}