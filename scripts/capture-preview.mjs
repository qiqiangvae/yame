#!/usr/bin/env node
/**
 * Screenshot the browser preview (mock IPC) through the Chrome DevTools
 * Protocol. Real wall-clock waiting keeps CSS animations/transitions and
 * debounced app state settled, unlike --virtual-time-budget screenshots.
 *
 * Usage: node scripts/capture-preview.mjs <out.png> <query> [waitMs]
 * Requires: Chrome headless with --remote-debugging-port=9222, Vite on :1420.
 */
import fs from 'node:fs';

const [out, query = '', waitArg = '4500'] = process.argv.slice(2);
if (!out) {
  console.error('usage: capture-preview.mjs <out.png> <query> [waitMs]');
  process.exit(1);
}
const waitMs = Number(waitArg) || 4500;
const url = `http://localhost:1420/?mock=1&${query}`;

async function cdp() {
  const targets = await (await fetch('http://127.0.0.1:9222/json/list')).json();
  let target = targets.find((item) => item.type === 'page');
  if (!target) {
    const created = await fetch(
      `http://127.0.0.1:9222/json/new?${encodeURIComponent('about:blank')}`,
      { method: 'PUT' },
    );
    if (!created.ok) throw new Error(`Could not create target: ${created.status}`);
    target = await created.json();
  }

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });

  let seq = 0;
  const pending = new Map();
  ws.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      pending.get(message.id)(message);
      pending.delete(message.id);
    }
  };

  const call = (method, params = {}) =>
    new Promise((resolve) => {
      const id = ++seq;
      pending.set(id, resolve);
      ws.send(JSON.stringify({ id, method, params }));
    });

  await call('Page.enable');
  await call('Runtime.enable');
  await call('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 856,
    deviceScaleFactor: 2,
    mobile: false,
  });
  await call('Emulation.setDefaultBackgroundColorOverride', {
    color: { r: 8, g: 8, b: 15, a: 1 },
  });
  await call('Page.navigate', { url });
  await new Promise((resolve) => setTimeout(resolve, waitMs));

  const errors = await call('Runtime.evaluate', {
    expression: `JSON.stringify({
      error: document.querySelector('.app-error h1')?.textContent ?? null,
      title: document.title,
      settings: !!document.querySelector('.settings-window'),
      palette: !!document.querySelector('.palette'),
      rows: document.querySelectorAll('.tree-row').length,
      request: document.querySelector('.request-head')?.textContent?.slice(0, 40) ?? null,
    })`,
    returnByValue: true,
  });
  console.log(`[preview] ${errors.result?.result?.value ?? ''}`);

  const shot = await call('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: false,
    fromSurface: true,
  });
  if (!shot.result?.data) throw new Error('Screenshot failed');
  fs.writeFileSync(out, Buffer.from(shot.result.data, 'base64'));
  ws.close();
  await fetch(`http://127.0.0.1:9222/json/close/${target.id}`).catch(() => undefined);
  console.log(out);
}

cdp().catch((error) => {
  console.error(error);
  process.exit(1);
});