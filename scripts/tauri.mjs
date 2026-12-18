import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

const cargoBin = path.join(os.homedir(), '.cargo', 'bin');
const env = {
  ...process.env,
  PATH: `${cargoBin}${path.delimiter}${process.env.PATH ?? ''}`,
  // Share one Cargo target directory across Orca worktrees so dependency
  // artifacts are reused instead of recompiled in every fresh worktree.
  // An explicit CARGO_TARGET_DIR in the environment still wins.
  CARGO_TARGET_DIR:
    process.env.CARGO_TARGET_DIR ??
    path.join(os.homedir(), '.cache', 'yame-cargo-target'),
};

const args = process.argv.slice(2);
const child = spawn('tauri', args, {
  stdio: 'inherit',
  env,
  shell: process.platform === 'win32',
});

child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  process.exit(code ?? 0);
});
child.on('error', (error) => {
  console.error(error);
  process.exit(1);
});