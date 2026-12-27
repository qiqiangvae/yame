import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Cookie, Eye, EyeOff, ShieldAlert } from 'lucide-react';
import type { CookiePreview, RequestNode } from '../../types';
import { activeEnvironmentOf, useApp } from '../../store';
import { templateWithEnvironment } from '../../lib/wire';
import {
  MASK,
  cookieHeaderText,
  relativeExpiry,
  useCookiePreview,
} from '../../lib/cookiejar';
import { Switch } from '../ui';
import { useT, type MessageKey } from '../../i18n';

interface CookieJarBarProps {
  request: RequestNode;
  onManage: () => void;
}

function normalizeUrl(raw: string): string {
  const url = raw.trim();
  if (!url) return url;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) return url;
  if (url.startsWith('{{')) return url;
  if (/^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:|\/|$)/i.test(url)) return `http://${url}`;
  return `https://${url}`;
}

const REASON_KEYS: Record<string, MessageKey> = {
  domain: 'cookieJar.reason.domain',
  path: 'cookieJar.reason.path',
  secure: 'cookieJar.reason.secure',
  expired: 'cookieJar.reason.expired',
  'invalid-char': 'cookieJar.reason.invalidChar',
};

function describePreviewUrl(raw: string, env: Parameters<typeof templateWithEnvironment>[1]): string {
  return templateWithEnvironment(normalizeUrl(raw), env);
}

export function CookieJarBar({ request, onManage }: CookieJarBarProps) {
  const t = useT();
  const data = useApp((state) => state.data);
  const env = useApp((state) => activeEnvironmentOf(state));
  const updateRequest = useApp((state) => state.updateRequest);
  const enabled = request.useCookieJar !== false;
  const manualCookie = request.headers.some(
    (header) => header.enabled && header.key.trim().toLowerCase() === 'cookie',
  );
  const resolvedUrl = useMemo(() => describePreviewUrl(request.url, env), [request.url, env]);
  const waiting = !resolvedUrl || resolvedUrl.includes('{{');
  const preview = useCookiePreview(
    data?.workspace.id ?? null,
    waiting ? '' : resolvedUrl,
    enabled && !manualCookie,
  );
  const [revealed, setRevealed] = useState(false);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setPopoverOpen(false);
    setRevealed(false);
  }, [request.id]);

  useEffect(() => {
    if (!popoverOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setPopoverOpen(false);
      anchorRef.current?.focus();
    };
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (anchorRef.current?.contains(target) || popoverRef.current?.contains(target)) return;
      setPopoverOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDown);
    // The popover holds a read-only summary, so focus it as a whole rather
    // than letting focus stay behind it.
    popoverRef.current?.focus();
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onDown);
    };
  }, [popoverOpen]);

  const toggleSwitch = (next: boolean) => {
    void updateRequest(request.id, { useCookieJar: next });
  };

  const manage = (
    <button type="button" className="jar-bar-btn" onClick={onManage}>
      {t('cookieJar.manage')}
    </button>
  );
  const icon = <Cookie size={13} aria-hidden="true" />;
  const switchControl = (
    <Switch
      small
      checked={enabled}
      onChange={toggleSwitch}
      label={t('cookieJar.toggle')}
    />
  );

  if (!enabled) {
    return (
      <div className="jar-bar gray">
        {icon}
        <span className="jar-bar-text muted">{t('cookieJar.bar.disabled')}</span>
        {switchControl}
        {manage}
      </div>
    );
  }

  if (manualCookie) {
    return (
      <div className="jar-bar info">
        {icon}
        <span className="jar-bar-text">{t('cookieJar.bar.manualOverride')}</span>
        {manage}
      </div>
    );
  }

  if (waiting) {
    return (
      <div className="jar-bar">
        {icon}
        <span className="jar-bar-label">{t('cookieJar.bar.label')}</span>
        <span className="jar-bar-text muted">{t('cookieJar.bar.waitingUrl')}</span>
        {switchControl}
        {manage}
      </div>
    );
  }

  // While the preview is loading, or when the jar has nothing relevant, the
  // bar stays out of the way.
  if (!preview) return null;
  if (preview.items.length === 0 && preview.excluded.length === 0) return null;

  const onlyExcluded = preview.items.length === 0;
  const shownHeader = cookieHeaderText(preview, revealed);

  const anchorRect = anchorRef.current?.getBoundingClientRect();
  const popover =
    popoverOpen && anchorRect
      ? createPortal(
          <div
            ref={popoverRef}
            id="jar-popover"
            tabIndex={-1}
            className="jar-popover"
            role="dialog"
            aria-label={t('cookieJar.bar.previewAria')}
            style={{ left: anchorRect.left, top: anchorRect.bottom + 6 }}
          >
            {preview.items.length ? (
              <section>
                <h6>{t('cookieJar.bar.send', { count: preview.items.length })}</h6>
                {preview.items.map((item) => (
                  <div className="jar-pop-item" key={`${item.name}-${item.path}`}>
                    <div className="jar-pop-main">
                      <div className="jar-pop-name">
                        <span className="jar-pop-name-text">{item.name}</span>
                        <span className="jar-pop-value">
                          = {item.secret && !revealed ? MASK : item.value}
                        </span>
                      </div>
                      <div className="jar-pop-meta">
                        <span>{item.domain}</span>
                        <span className="sep">·</span>
                        <span>{item.path}</span>
                        <span className="sep">·</span>
                        <span>{relativeExpiry(item.expiresAt).text}</span>
                        {item.secure ? <span className="jar-flag">Secure</span> : null}
                        {item.httpOnly ? <span className="jar-flag">HttpOnly</span> : null}
                        {item.sameSite ? (
                          <span className="jar-flag">{item.sameSite}</span>
                        ) : null}
                      </div>
                      {item.secure &&
                      /^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(resolvedUrl) ? (
                        <div className="jar-pop-note">
                          <ShieldAlert size={11} />
                          <span>{t('cookieJar.bar.loopbackNote')}</span>
                        </div>
                      ) : null}
                    </div>
                  </div>
                ))}
              </section>
            ) : null}
            {preview.excluded.length ? (
              <section>
                <h6>{t('cookieJar.bar.skip', { count: preview.excluded.length })}</h6>
                {preview.excluded.map((item) => (
                  <div className="jar-pop-item" key={`${item.name}-${item.path}-${item.reason}`}>
                    <div className="jar-pop-main">
                      <div className="jar-pop-name">
                        <span className="jar-pop-name-text">{item.name}</span>
                      </div>
                      <div className="jar-pop-meta">
                        <span>{item.domain}</span>
                        <span className="sep">·</span>
                        <span>{item.path}</span>
                      </div>
                    </div>
                    <span className="jar-pop-reason">
                      {t(REASON_KEYS[item.reason] ?? 'cookieJar.reason.domain')}
                    </span>
                  </div>
                ))}
              </section>
            ) : null}
          </div>,
          document.body,
        )
      : null;

  return (
    <div className={`jar-bar ${onlyExcluded ? 'gray' : ''}`}>
      {icon}
      {onlyExcluded ? (
        <>
          <span className="jar-bar-text">
            {t('cookieJar.bar.noneMatch', { count: preview.excluded.length })}
          </span>
          <button
            ref={anchorRef}
            type="button"
            className="jar-bar-link"
            aria-haspopup="dialog"
            aria-expanded={popoverOpen}
            aria-controls={popoverOpen ? 'jar-popover' : undefined}
            onClick={() => setPopoverOpen((open) => !open)}
          >
            {t('cookieJar.bar.view')}
          </button>
        </>
      ) : (
        <>
          <span className="jar-bar-label">{t('cookieJar.bar.label')}</span>
          <code className="jar-bar-header" title={shownHeader}>
            {shownHeader}
          </code>
          <button
            ref={anchorRef}
            type="button"
            className="jar-bar-chip"
            aria-haspopup="dialog"
            aria-expanded={popoverOpen}
            aria-controls={popoverOpen ? 'jar-popover' : undefined}
            title={t('cookieJar.bar.previewAria')}
            onClick={() => setPopoverOpen((open) => !open)}
          >
            {t('cookieJar.bar.count', { count: preview.items.length })}
          </button>
          <button
            type="button"
            className="jar-bar-icon"
            aria-pressed={revealed}
            title={revealed ? t('cookieJar.bar.hide') : t('cookieJar.bar.reveal')}
            aria-label={revealed ? t('cookieJar.bar.hide') : t('cookieJar.bar.reveal')}
            onClick={() => setRevealed((value) => !value)}
          >
            {revealed ? <EyeOff size={13} /> : <Eye size={13} />}
          </button>
        </>
      )}
      {switchControl}
      {manage}
      {popover}
    </div>
  );
}