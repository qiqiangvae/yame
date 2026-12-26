import { build } from 'esbuild';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yame-overlayscroll-'));
const outfile = path.join(tmp, 'overlay-scrollbar.mjs');

try {
  await build({
    entryPoints: [path.join(root, 'e2e/overlay-scrollbar.ts')],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    logLevel: 'warning',
  });
} catch (error) {
  console.error('\nOverlay scrollbar test build failed.');
  console.error(error instanceof Error ? error.message : error);
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(1);
}

const child = spawn(process.execPath, [outfile], { cwd: root, stdio: 'inherit' });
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
