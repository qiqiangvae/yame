import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const cargoBin = path.join(os.homedir(), '.cargo', 'bin');
const env = {
  ...process.env,
  PATH: `${cargoBin}${path.delimiter}${process.env.PATH ?? ''}`,
};

const matrix = process.argv.includes('--matrix');
const filter = matrix ? 'public_api_matrix' : 'public_api_regression';

console.log(`\nYame e2e · ${filter}`);
console.log('Requires network access to the public APIs in e2e/cases.json.\n');

const child = spawn(
  'cargo',
  [
    'test',
    '--manifest-path',
    'src-tauri/Cargo.toml',
    '--lib',
    filter,
    '--',
    '--ignored',
    '--nocapture',
  ],
  { cwd: root, env, stdio: 'inherit' },
);

child.on('error', (error) => {
  console.error(error);
  process.exit(1);
});
child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  process.exit(code ?? 0);
});