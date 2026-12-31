// Prune old per-fingerprint artifacts from the shared cargo target dir.
//
// Every worktree has its own fingerprint, so `build/<pkg>/<hash>/out` grows a
// full copy of the package's artifacts per worktree and never shrinks on its
// own. Keep the newest N of each package (and each incremental unit) and drop
// the rest. Dry-run by default; pass --yes to delete.
//
//   node scripts/prune-cargo-target.mjs [--keep N] [--max-size 20G] [--yes]
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { cargoTargetDir } from './cargo-target-dir.mjs';

const root = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const keep = Math.max(1, Number(args[args.indexOf('--keep') + 1]) || 2);
const apply = args.includes('--yes');
const maxSizeArg = args[args.indexOf('--max-size') + 1];
const maxSize = args.includes('--max-size') ? parseSize(maxSizeArg) : null;

function parseSize(value) {
  const m = /^(\d+(?:\.\d+)?)([KMG]?)$/i.exec(value ?? '');
  if (!m) throw new Error(`bad --max-size: ${value}`);
  const unit = { '': 1, K: 2 ** 10, M: 2 ** 20, G: 2 ** 30 }[m[2].toUpperCase()];
  return Number(m[1]) * unit;
}

function usageBytes(dir) {
  const r = spawnSync('du', ['-sk', dir], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`du failed: ${r.stderr}`);
  return Number(r.stdout.split(/\s/)[0]) * 1024;
}

if (spawnSync('pgrep', ['-x', 'cargo']).status === 0) {
  console.error('cargo is running; try again when the build is done');
  process.exit(1);
}

const targetDir = cargoTargetDir(root);

if (maxSize !== null) {
  const size = usageBytes(targetDir);
  if (size <= maxSize) {
    console.log(`${(size / 2 ** 30).toFixed(1)} GB <= ${(maxSize / 2 ** 30).toFixed(1)} GB; nothing to do`);
    process.exit(0);
  }
}

function dirSize(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) total += dirSize(p);
    else {
      try {
        total += fs.lstatSync(p).size;
      } catch {}
    }
  }
  return total;
}

function listDirs(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => path.join(dir, e.name))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
}

// Stale copies: everything beyond the newest `keep` in a group.
function staleDirs(parent, groupOf) {
  const groups = new Map();
  for (const dir of listDirs(parent)) {
    const key = groupOf(path.basename(dir));
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(dir);
  }
  const stale = [];
  for (const dirs of groups.values()) stale.push(...dirs.slice(keep));
  return stale;
}

const profiles = ['debug', 'release'];
const tripleDirs = fs
  .readdirSync(targetDir, { withFileTypes: true })
  .filter((e) => e.isDirectory() && !['debug', 'release'].includes(e.name))
  .map((e) => path.join(targetDir, e.name));

const stale = [];
for (const base of [targetDir, ...tripleDirs]) {
  for (const profile of profiles) {
    const profileDir = path.join(base, profile);
    const buildDir = path.join(profileDir, 'build');
    if (fs.existsSync(buildDir)) {
      for (const pkg of listDirs(buildDir)) {
        stale.push(...staleDirs(pkg, () => pkg));
      }
    }
    // incremental units are named `<crate>-<hash>`
    stale.push(
      ...staleDirs(path.join(profileDir, 'incremental'), (name) => {
        const i = name.lastIndexOf('-');
        return i > 0 ? name.slice(0, i) : name;
      }),
    );
  }
}

let freed = 0;
for (const dir of stale) {
  const size = dirSize(dir);
  freed += size;
  console.log(`${(size / 2 ** 20).toFixed(1).padStart(7)} MB  ${path.relative(targetDir, dir)}`);
  if (apply) fs.rmSync(dir, { recursive: true, force: true });
}

console.log(
  `\n${apply ? 'freed' : 'would free'} ${(freed / 2 ** 30).toFixed(1)} GB ` +
    `from ${stale.length} dirs (keeping newest ${keep} per group)`,
);
if (!apply) console.log('dry-run; pass --yes to delete');
