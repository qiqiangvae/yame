import { build } from 'esbuild';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yame-parity-'));
const outfile = path.join(tmp, 'parity.mjs');

const browserStubs = {
  name: 'browser-stubs',
  setup(pluginBuild) {
    pluginBuild.onResolve({ filter: /^\.\.\/i18n$/ }, () => ({
      path: path.join(root, 'e2e/support/hooks-i18n.ts'),
    }));
    pluginBuild.onResolve({ filter: /^\.\.\/api$/ }, () => ({
      path: path.join(root, 'e2e/support/hooks-api.ts'),
    }));
  },
};

try {
  await build({
    entryPoints: [path.join(root, 'e2e/parity.ts')],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    logLevel: 'warning',
    plugins: [browserStubs],
  });
} catch (error) {
  console.error('\nParity test build failed.');
  console.error(error instanceof Error ? error.message : error);
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(1);
}

const child = spawn(process.execPath, [outfile], {
  cwd: root,
  env: { ...process.env, YAME_PARITY_CASES: path.join(root, 'e2e/parity/cases.json') },
  stdio: 'inherit',
});

const cleanup = () => fs.rmSync(tmp, { recursive: true, force: true });
child.on('error', (error) => {
  console.error(error);
  cleanup();
  process.exit(1);
});
child.on('exit', (code, signal) => {
  cleanup();
  if (signal) process.kill(process.pid, signal);
  process.exit(code ?? 0);
});
