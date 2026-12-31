import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle } from 'lucide-react';
import { useApp } from '../../store';
import { useExitPresence } from '../../hooks/useExitPresence';
import { useLocale, useT } from '../../i18n';
import { helpDocsFor } from '../../lib/helpContent';
import {
  HELP_SECTIONS,
  parseInline,
  sectionMatches,
  type HelpBlock,
} from '../../lib/helpDocs';
import { SearchField } from '../ui/SearchField';
import { WindowBar } from '../ui/WindowBar';

function Inline({ text }: { text: string }) {
  return (
    <>
      {parseInline(text).map((part, index) => {
        if (part.type === 'code') return <code key={index}>{part.text}</code>;
        if (part.type === 'strong') return <strong key={index}>{part.text}</strong>;
        return <Fragment key={index}>{part.text}</Fragment>;
      })}
    </>
  );
}

function Block({ block }: { block: HelpBlock }) {
  switch (block.type) {
    case 'heading': {
      const content = <Inline text={block.text} />;
      if (block.level === 1) return <h1 className="help-doc-title">{content}</h1>;
      if (block.level === 2) return <h2>{content}</h2>;
      return <h3>{content}</h3>;
    }
    case 'paragraph':
      return (
        <p>
          <Inline text={block.text} />
        </p>
      );
    case 'list': {
      const items = block.items.map((item, index) => (
        <li key={index}>
          <Inline text={item} />
        </li>
      ));
      return block.ordered ? <ol>{items}</ol> : <ul>{items}</ul>;
    }
    case 'code':
      return (
        <pre className="help-code">
          <code>{block.text}</code>
        </pre>
      );
    case 'table':
      return (
        <div className="help-table-wrap">
          <table>
            <thead>
              <tr>
                {block.head.map((cell, index) => (
                  <th key={index}>
                    <Inline text={cell} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {row.map((cell, cellIndex) => (
                    <td key={cellIndex}>
                      <Inline text={cell} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case 'callout':
      return (
        <div className="help-callout">
          <AlertTriangle size={14} aria-hidden="true" />
          <span>
            <Inline text={block.text} />
          </span>
        </div>
      );
  }
}

/** The built-in help sheet: topic list on the left, the article on the right. */
export function HelpPanel() {
  const t = useT();
  const locale = useLocale();
  const open = useApp((state) => state.overlays.help);
  const section = useApp((state) => state.overlays.helpSection);
  const closeHelp = useApp((state) => state.closeHelp);
  const setSection = useApp((state) => state.setHelpSection);
  const [query, setQuery] = useState('');
  const { mounted, closing } = useExitPresence(open);
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(closeHelp);
  closeRef.current = closeHelp;

  const docs = useMemo(() => helpDocsFor(locale), [locale]);
  const topics = HELP_SECTIONS.map((id) => docs[id]).filter((doc) => doc !== undefined);

  const navigation = useMemo(() => {
    const q = query.trim();
    return q ? topics.filter((doc) => sectionMatches(doc, q)) : topics;
  }, [query, topics]);

  const doc = docs[section] ?? topics[0];

  // Focus, focus trap and Escape while the sheet is open. Escape is captured
  // before the global shortcut handler; an open modal ignores Escape unless it
  // owns focus, so the help sheet always closes first.
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const timer = window.setTimeout(() => {
      const panel = panelRef.current;
      if (!panel) return;
      const target = panel.querySelector<HTMLElement>('[data-autofocus]');
      (target ?? panel).focus();
    }, 30);

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const panel = panelRef.current;
      if (!panel) return;
      const nodes = Array.from(
        panel.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((node) => node.offsetWidth > 0 || node.offsetHeight > 0);
      if (!nodes.length) return;
      const first = nodes[0]!;
      const last = nodes[nodes.length - 1]!;
      if (!panel.contains(document.activeElement)) {
        event.preventDefault();
        first.focus();
        return;
      }
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('keydown', onKeyDown, true);
      if (previous && document.contains(previous)) previous.focus();
    };
  }, [open]);

  // Start each opening at the top of the topic list and the article.
  useEffect(() => {
    if (open) setQuery('');
  }, [open]);

  if (!mounted || !doc) return null;

  const onSearch = (value: string) => {
    setQuery(value);
    const q = value.trim();
    if (!q) return;
    if (sectionMatches(doc, q)) return;
    const first = topics.find((item) => sectionMatches(item, q));
    if (first) setSection(first.id);
  };

  return createPortal(
    <div
      className={`help-overlay ${closing ? 'is-closing' : ''}`}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) closeHelp();
      }}
    >
      <div
        ref={panelRef}
        className={`help-window ${closing ? 'is-closing' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={t('help.title')}
        tabIndex={-1}
      >
        <WindowBar title={t('help.title')} closeLabel={t('help.close')} onClose={closeHelp} />

        <aside className="help-sidebar">
          <SearchField
            className="help-search"
            value={query}
            onChange={onSearch}
            onClear={() => setQuery('')}
            clearLabel={t('common.clear')}
            placeholder={t('help.search')}
            dataAutofocus
          />
          <nav className="help-nav" aria-label={t('help.topics')}>
            {navigation.map((item) => (
              <button
                key={item.id}
                type="button"
                className={item.id === doc.id ? 'on' : ''}
                aria-current={item.id === doc.id ? 'page' : undefined}
                onClick={() => setSection(item.id)}
              >
                {item.title}
              </button>
            ))}
            {!navigation.length ? <p className="help-nav-empty">{t('help.noMatch')}</p> : null}
          </nav>
          <div className="help-version">Yame {__APP_VERSION__}</div>
        </aside>

        <div className="help-content-scroll" key={doc.id}>
          <article className="help-article">
            {doc.blocks.map((block, index) => (
              <Block key={index} block={block} />
            ))}
          </article>
        </div>
      </div>
    </div>,
    document.body,
  );
}
