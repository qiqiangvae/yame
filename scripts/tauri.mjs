import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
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
const command = args[0];

// Keep the bundled CLI in step with the app. Dev builds use it as a sibling
// binary; release builds copy it into the resource folder Tauri bundles.
// shortcut: host-arch CLI only; a universal build needs a lipo step.
if (command === 'dev' || command === 'build') {
  const release = command === 'build';
  const targetIndex = args.indexOf('--target');
  const target = targetIndex >= 0 ? args[targetIndex + 1] : null;
  if (target === 'universal-apple-darwin') {
    console.error('Universal builds need a separate lipo step for yame-cli.');
    process.exit(1);
  }
  const cargoArgs = [
    'build',
    '--manifest-path',
    path.join(root, 'src-tauri', 'Cargo.toml'),
    '--bin',
    'yame-cli',
  ];
  if (release) cargoArgs.push('--release');
  if (target) cargoArgs.push('--target', target);
  const built = spawnSync('cargo', cargoArgs, { cwd: root, env, stdio: 'inherit' });
  if (built.error) {
    console.error(built.error);
    process.exit(1);
  }
  if (built.status !== 0) process.exit(built.status ?? 1);
  if (release) {
    const targetDir = path.resolve(root, env.CARGO_TARGET_DIR);
    const profileDir = target
      ? path.join(targetDir, target, 'release')
      : path.join(targetDir, 'release');
    const source = path.join(profileDir, 'yame-cli');
    if (!fs.existsSync(source)) {
      console.error(`yame-cli was not built at ${source}`);
      process.exit(1);
    }
    const dest = path.join(root, 'src-tauri', 'resources', 'yame-cli');
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(source, dest);
    fs.chmodSync(dest, 0o755);
  }
}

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