import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const cargoBin = path.join(os.homedir(), '.cargo', 'bin');
const env = {
  ...process.env,
  PATH: `${cargoBin}${path.delimiter}${process.env.PATH ?? ''}`,
};

const release = process.argv.includes('--release');
const args = ['build', '--manifest-path', 'src-tauri/Cargo.toml', '--bin', 'yame-cli'];
if (release) args.push('--release');

const built = spawnSync('cargo', args, { cwd: root, env, stdio: 'inherit' });
if (built.error) {
  console.error(built.error);
  process.exit(1);
}
if (built.status !== 0) process.exit(built.status ?? 1);

const source = path.join(
  root,
  'src-tauri',
  'target',
  release ? 'release' : 'debug',
  'yame-cli',
);
const binDir = path.join(os.homedir(), '.local', 'bin');
const target = path.join(binDir, 'yame-cli');
fs.mkdirSync(binDir, { recursive: true });
fs.rmSync(target, { force: true });
fs.symlinkSync(source, target);

console.log(`\nInstalled ${target}`);
console.log('Try: yame-cli --help');