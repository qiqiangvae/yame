import { Cookie, Copy, TriangleAlert } from 'lucide-react';
import type { ParsedCookie } from '../../lib/format';
import type { CookieJarReport, CookieWrite } from '../../types';
import { EmptyState, IconButton } from '../ui';
import { useT, type MessageKey } from '../../i18n';

interface ResponseCookiesProps {
  cookies: ParsedCookie[];
  onCopy: (cookie: ParsedCookie) => void;
  jar?: CookieJarReport | null;
  /** Used to explain why the jar sat this request out. */
  request?: { useCookieJar: boolean; manualCookie: boolean } | null;
  onOpenJar?: () => void;
}

const REASON_KEYS: Record<string, MessageKey> = {
  domain: 'cookieJar.reason.domain',
  path: 'cookieJar.reason.path',
  secure: 'cookieJar.reason.secure',
  expired: 'cookieJar.reason.expired',
  'invalid-char': 'cookieJar.reason.invalidChar',
  'domain-mismatch': 'cookieJar.reason.domain',
  'public-suffix': 'cookieJar.reason.publicSuffix',
  'too-large': 'cookieJar.reason.tooLarge',
  invalid: 'cookieJar.reason.invalid',
};

function writeFor(cookie: ParsedCookie, jar: CookieJarReport): CookieWrite | undefined {
  return (
    jar.writes.find(
      (write) => write.name === cookie.name && write.path === (cookie.path || '/'),
    ) ?? jar.writes.find((write) => write.name === cookie.name)
  );
}

function dotLabel(write: CookieWrite, t: ReturnType<typeof useT>): string {
  if (write.action === 'rejected') {
    return write.reason
      ? t(REASON_KEYS[write.reason] ?? 'response.cookies.jar.rejectedShort')
      : t('response.cookies.jar.rejectedShort');
  }
  if (write.action === 'removed') return t('response.cookies.jar.dotRemoved');
  if (write.action === 'updated') return t('response.cookies.jar.dotUpdated');
  return t('response.cookies.jar.dotStored');
}

function statusBar(
  jar: CookieJarReport,
  cookies: ParsedCookie[],
  request: ResponseCookiesProps['request'],
  onOpenJar: (() => void) | undefined,
  t: ReturnType<typeof useT>,
) {
  if (cookies.length === 0) return null;
  const link = onOpenJar ? (
    <button type="button" className="cookie-status-link" onClick={onOpenJar}>
      {t('response.cookies.jar.open')} →
    </button>
  ) : null;

  if (jar.scope === 'off') {
    const manual = request?.manualCookie === true;
    return (
      <div className={`cookie-status ${manual ? 'info' : 'muted'}`}>
        <Cookie size={13} aria-hidden="true" />
        <span>
          {manual
            ? t('response.cookies.jar.manual')
            : t('response.cookies.jar.disabled')}
        </span>
      </div>
    );
  }
  if (!jar.persisted) {
    return (
      <div className="cookie-status danger">
        <TriangleAlert size={13} aria-hidden="true" />
        <span>
          {t('response.cookies.jar.notPersisted', { message: jar.error ?? '' })}
        </span>
        {link}
      </div>
    );
  }
  const created = jar.writes.filter((write) => write.action === 'stored').length;
  const updated = jar.writes.filter((write) => write.action === 'updated').length;
  const rejected = jar.writes.filter((write) => write.action === 'rejected').length;
  if (created + updated === 0 && rejected === 0) return null;

  let text: string;
  if (created > 0 && updated > 0) {
    text = t('response.cookies.jar.stored', { created, updated });
  } else if (created > 0) {
    text = t('response.cookies.jar.storedSimple', { created });
  } else if (updated > 0) {
    text = t('response.cookies.jar.updated', { updated });
  } else {
    text = t('response.cookies.jar.rejectedOnly');
  }
  if (rejected > 0) text = `${text} · ${t('response.cookies.jar.rejected', { count: rejected })}`;

  return (
    <div className={`cookie-status ${rejected > 0 ? 'warning' : 'success'}`}>
      <Cookie size={13} aria-hidden="true" />
      <span>{text}</span>
      {link}
    </div>
  );
}

export function ResponseCookies({
  cookies,
  onCopy,
  jar,
  request,
  onOpenJar,
}: ResponseCookiesProps) {
  const t = useT();
  if (cookies.length === 0) {
    return (
      <div className="response-cookies">
        <EmptyState
          compact
          icon={<Cookie size={20} />}
          title={t('response.cookies.none')}
          description={t('response.cookies.noneDesc')}
        />
      </div>
    );
  }

  return (
    <div className="response-cookies">
      {jar ? statusBar(jar, cookies, request, onOpenJar, t) : null}
      <div className="response-cookie-scroll">
        <table
          className="response-cookie-table"
          aria-label={t('response.cookies.aria')}
        >
          <thead>
            <tr>
              <th scope="col" className="cookie-dot-head">
                <span className="sr-only">{t('response.cookies.jar.column')}</span>
              </th>
              <th scope="col">{t('response.cookies.name')}</th>
              <th scope="col">{t('response.cookies.value')}</th>
              <th scope="col">{t('response.cookies.domain')}</th>
              <th scope="col">{t('response.cookies.path')}</th>
              <th scope="col">{t('response.cookies.expires')}</th>
              <th scope="col" className="center">
                {t('response.cookies.httpOnly')}
              </th>
              <th scope="col" className="center">
                {t('response.cookies.secure')}
              </th>
              <th scope="col">
                <span className="sr-only">{t('response.cookies.copy')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {cookies.map((cookie, index) => {
              const write = jar ? writeFor(cookie, jar) : undefined;
              const label = write ? dotLabel(write, t) : '';
              return (
              <tr
                key={`${cookie.name}-${index}`}
                className={write?.action === 'removed' ? 'jar-removed' : ''}
              >
                <td className="cookie-dot">
                  {write ? (
                    <span
                      className={`jar-dot ${write.action}`}
                      role="img"
                      aria-label={label}
                      title={label}
                    />
                  ) : (
                    <span className="jar-dot none" aria-hidden="true">
                      —
                    </span>
                  )}
                </td>
                <td className="cookie-name" title={cookie.name || undefined}>
                  {cookie.name || '—'}
                </td>
                <td className="cookie-value" title={cookie.value || undefined}>
                  {cookie.value || '—'}
                </td>
                <td title={cookie.domain || undefined}>{cookie.domain || '—'}</td>
                <td>{cookie.path || '/'}</td>
                <td title={cookie.expires || t('response.cookies.session')}>
                  {cookie.expires || t('response.cookies.session')}
                </td>
                <td className="center">
                  <span className={cookie.httpOnly ? 'cookie-flag on' : 'cookie-flag'}>
                    {cookie.httpOnly ? t('common.yes') : '—'}
                  </span>
                </td>
                <td className="center">
                  <span className={cookie.secure ? 'cookie-flag on' : 'cookie-flag'}>
                    {cookie.secure ? t('common.yes') : '—'}
                  </span>
                </td>
                <td className="center cookie-copy">
                  <IconButton
                    size="sm"
                    label={t('response.cookies.copyAria', {
                      name: cookie.name || t('response.cookies.copy'),
                    })}
                    icon={<Copy size={12} />}
                    onClick={() => onCopy(cookie)}
                  />
                </td>
              </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}