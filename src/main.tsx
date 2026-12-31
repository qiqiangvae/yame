import { Component, type ErrorInfo, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { t } from './i18n';
import { mountOverlayScrollbars } from './lib/overlayScrollbar';
import './styles/tokens.css';
import './styles/base.css';
import './styles/ui.css';
import './styles/shell.css';
import './styles/sidebar.css';
import './styles/request.css';
import './styles/response.css';
import './styles/settings.css';
import './styles/hooks.css';
import './styles/assertions.css';
import './styles/flow.css';
import './styles/overlays.css';
import './styles/version.css';
import './styles/compare.css';
import './styles/test-mode.css';
import './styles/help.css';

function showFatal(title: string, detail: string) {
  const root = document.getElementById('root');
  if (!root) return;
  root.innerHTML = '';
  const wrap = document.createElement('div');
  wrap.className = 'app-error';
  wrap.style.cssText =
    'width:100%;height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:32px;text-align:center;background:#08080f;color:#f5f5fb;font-family:-apple-system,BlinkMacSystemFont,sans-serif;';
  const mark = document.createElement('div');
  mark.className = 'mark';
  mark.textContent = '!';
  mark.style.cssText =
    'width:52px;height:52px;border-radius:18px;display:grid;place-items:center;font-size:22px;font-weight:700;color:#15122a;background:linear-gradient(145deg,#d4c9ff,#9de9ff);';
  const heading = document.createElement('h1');
  heading.textContent = title;
  heading.style.cssText = 'margin:0;font-size:16px;font-weight:600;';
  const body = document.createElement('pre');
  body.textContent = detail;
  body.style.cssText =
    'margin:0;max-width:680px;white-space:pre-wrap;text-align:left;font-size:11px;line-height:1.5;color:#ff8fa3;user-select:text;';
  wrap.append(mark, heading, body);
  root.append(wrap);
}

class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[yame] render error', error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="app-error">
          <div className="mark">!</div>
          <h1>{t('app.somethingWrong')}</h1>
          <p style={{ whiteSpace: 'pre-wrap', textAlign: 'left', userSelect: 'text' }}>
            {this.state.error.message}
          </p>
          <button type="button" className="btn btn-primary" onClick={() => location.reload()}>
            {t('app.reload')}
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

function isEditableTarget(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  return target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT';
}

document.addEventListener('contextmenu', (event) => {
  if (!isEditableTarget(event.target)) event.preventDefault();
});

window.addEventListener('error', (event) => {
  if ((event.target as HTMLElement | null)?.id === 'root') return;
  showFatal(t('app.runtimeError'), event.error?.stack ?? event.message);
});
window.addEventListener('unhandledrejection', (event) => {
  const reason = event.reason;
  showFatal(
    t('app.unexpectedError'),
    reason instanceof Error ? (reason.stack ?? reason.message) : String(reason),
  );
});

async function start() {
  const container = document.getElementById('root');
  if (!container) throw new Error(t('app.rootMissing'));

  const params = new URLSearchParams(window.location.search);
  if (!('__TAURI_INTERNALS__' in window) && params.has('mock')) {
    const { installMockBackend } = await import('./dev/mockBackend');
    installMockBackend();
  }

  mountOverlayScrollbars();

  const { default: App } = await import('./App');
  createRoot(container).render(
    <ErrorBoundary>
      <App />
    </ErrorBoundary>,
  );
}

void start();