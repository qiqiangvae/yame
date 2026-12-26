import { spawnSync } from 'node:child_process';
import path from 'node:path';

/** The cargo target directory in effect for this checkout.
 *
 * `CARGO_TARGET_DIR` wins, otherwise cargo's own answer from `cargo metadata`
 * (which honours a global `build.target-dir` in `~/.cargo/config.toml`).
 * Never assume `src-tauri/target`: a machine-wide target dir moves it. */
export function cargoTargetDir(root, env = process.env) {
  if (env.CARGO_TARGET_DIR) return path.resolve(root, env.CARGO_TARGET_DIR);
  const metadata = spawnSync(
    'cargo',
    ['metadata', '--format-version', '1', '--no-deps', '--manifest-path', 'src-tauri/Cargo.toml'],
    { cwd: root, env, encoding: 'utf8' },
  );
  if (metadata.error) throw metadata.error;
  if (metadata.status !== 0) {
    throw new Error(`cargo metadata failed:\n${metadata.stderr}`);
  }
  return JSON.parse(metadata.stdout).target_directory;
}

/** Absolute path of a built binary, e.g. `yame` in debug or release. */
export function cargoBinary(root, name, { release = false, env = process.env } = {}) {
  return path.join(cargoTargetDir(root, env), release ? 'release' : 'debug', name);
}