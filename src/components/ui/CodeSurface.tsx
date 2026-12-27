import { useState } from 'react';
import { Wand2, WrapText } from 'lucide-react';
import { CodeArea } from './CodeArea';
import { useT } from '../../i18n';

export type CodeSurfaceFormat =
  | { mode: 'action'; onFormat: () => void; disabled?: boolean }
  | { mode: 'toggle'; active: boolean; onToggle: () => void; disabled?: boolean };

interface CodeSurfaceProps {
  value: string;
  onChange?: (value: string) => void;
  language?: 'json' | 'text' | 'xml';
  readOnly?: boolean;
  lineNumbers?: boolean;
  defaultWrap?: boolean;
  placeholder?: string;
  className?: string;
  codeClassName?: string;
  ariaLabel?: string;
  format?: CodeSurfaceFormat;
  findQuery?: string | null;
  findCurrent?: number;
}

/**
 * Shared code body surface: owns word-wrap state and renders the standard
 * format / wrap actions in its top-right corner.
 */
export function CodeSurface({
  value,
  onChange,
  language,
  readOnly,
  lineNumbers,
  defaultWrap = false,
  placeholder,
  className = '',
  codeClassName,
  ariaLabel,
  format,
  findQuery,
  findCurrent,
}: CodeSurfaceProps) {
  const t = useT();
  const [wrap, setWrap] = useState(defaultWrap);

  const formatButton =
    format === undefined ? null : format.mode === 'action' ? (
      <button
        type="button"
        className="surface-btn"
        onClick={format.onFormat}
        disabled={format.disabled}
        title={t('body.formatTitle')}
      >
        <Wand2 size={11} aria-hidden="true" />
        <span>{t('body.format')}</span>
      </button>
    ) : (
      <button
        type="button"
        className={`surface-btn ${format.active ? 'on' : ''}`}
        onClick={format.onToggle}
        disabled={format.disabled}
        aria-pressed={format.active}
        title={
          format.active ? t('body.formatRawTitle') : t('body.formatPrettyTitle')
        }
      >
        <Wand2 size={11} aria-hidden="true" />
        <span>{t('body.format')}</span>
      </button>
    );

  return (
    <div className={`code-surface ${className}`}>
      <div className="code-surface-actions">
        {formatButton}
        <button
          type="button"
          className={`surface-btn ${wrap ? 'on' : ''}`}
          onClick={() => setWrap((current) => !current)}
          aria-pressed={wrap}
          title={wrap ? t('body.wrapOn') : t('body.wrapOff')}
        >
          <WrapText size={12} aria-hidden="true" />
          <span>{t('body.wrap')}</span>
        </button>
      </div>
      <CodeArea
        value={value}
        onChange={onChange}
        language={language}
        readOnly={readOnly}
        lineNumbers={lineNumbers}
        wrap={wrap}
        placeholder={placeholder}
        className={codeClassName}
        ariaLabel={ariaLabel}
        findQuery={findQuery}
        findCurrent={findCurrent}
      />
    </div>
  );
}
