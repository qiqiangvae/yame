/**
 * One-shot migration from the collection/folder layout to a single folder layer.
 *
 * Before: `workspaces/<ws>/collections/<slug>/collection.yaml`, ids `col_*`.
 * After:  `workspaces/<ws>/tree/<slug>/folder.yaml`, ids `dir_*`.
 *
 * The app no longer reads the old shape (it refuses to open such a workspace),
 * so this has to run once before launching the new build. It is idempotent:
 * a second run finds nothing to do and exits 0.
 *
 * Usage:
 *   node scripts/migrate-tree-layout.mjs [--home DIR] [--dry-run]
 *
 * `--home` defaults to `$YAME_HOME`, then `~/.yame`. Workspaces are their own
 * Git repositories, so renames go through `git mv` when git is available and
 * fall back to a plain rename when it is not.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const homeFlag = args.indexOf('--home');
const home =
  homeFlag >= 0
    ? args[homeFlag + 1]
    : process.env.YAME_HOME?.trim() || path.join(os.homedir(), '.yame');

if (!home || !fs.existsSync(home)) {
  console.error(`No Yame data directory at ${home ?? '(none)'}`);
  process.exit(1);
}

const stats = {
  workspaces: 0,
  renamedDirs: 0,
  renamedMetas: 0,
  rewrittenIds: 0,
  rewrittenConfigKeys: 0,
  rewrittenConfigIds: 0,
};

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

function git(dir, gitArgs) {
  const result = spawnSync('git', gitArgs, { cwd: dir, encoding: 'utf8' });
  return result.status === 0 ? result : null;
}

function isGitRepo(dir) {
  return fs.existsSync(path.join(dir, '.git'));
}

/** Prefer `git mv` so the rename lands in the workspace history. */
function move(from, to, repoDir) {
  if (dryRun) return;
  if (isGitRepo(repoDir) && git(repoDir, ['mv', from, to])) return;
  fs.renameSync(from, to);
}

/** Every regular file under `dir`, as paths relative to it. */
function walk(dir, out = [], base = dir) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.name === '.git') continue;
    if (entry.isDirectory()) walk(full, out, base);
    else if (entry.isFile()) out.push(path.relative(base, full));
  }
  return out;
}

function readText(file) {
  return fs.readFileSync(file, 'utf8');
}

function writeText(file, text) {
  if (dryRun) return;
  fs.writeFileSync(file, text);
}

/* ------------------------------------------------------------------ */
/* workspace migration                                                 */
/* ------------------------------------------------------------------ */

/**
 * `col_abc` → `dir_abc`. Applied to the `id:` field of every YAML under
 * `tree/`; a plain string replace would also hit names and URLs.
 */
function rewriteIds(dir) {
  let changed = 0;
  for (const rel of walk(dir)) {
    if (!rel.endsWith('.yaml')) continue;
    const file = path.join(dir, rel);
    const before = readText(file);
    const after = before.replace(/^(\s*id:\s*)(['"]?)col_/gm, '$1$2dir_');
    if (after !== before) {
      writeText(file, after);
      changed += 1;
    }
  }
  return changed;
}

function migrateWorkspace(wsDir) {
  stats.workspaces += 1;
  const collections = path.join(wsDir, 'collections');
  const tree = path.join(wsDir, 'tree');

  if (fs.existsSync(collections)) {
    if (fs.existsSync(tree)) {
      throw new Error(
        `${wsDir} has both collections/ and tree/; resolve by hand before migrating`,
      );
    }
    move(collections, tree, wsDir);
    stats.renamedDirs += 1;
    console.log('  collections/ -> tree/');
  }

  // Every folder carries `folder.yaml`.
  for (const dir of walkDirs(tree)) {
    const legacy = path.join(dir, 'collection.yaml');
    if (!fs.existsSync(legacy)) continue;
    const target = path.join(dir, 'folder.yaml');
    if (fs.existsSync(target)) {
      throw new Error(`${dir} has both collection.yaml and folder.yaml`);
    }
    move(legacy, target, wsDir);
    stats.renamedMetas += 1;
  }

  const ids = rewriteIds(tree);
  if (ids > 0) {
    stats.rewrittenIds += ids;
    console.log(`  rewrote ${ids} metadata id(s)`);
  }
}

/** Directories under `root` that contain at least one file (folder candidates). */
function walkDirs(root, out = []) {
  if (!fs.existsSync(root)) return out;
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (entry.name === '.git' || !entry.isDirectory()) continue;
    const full = path.join(root, entry.name);
    out.push(full);
    walkDirs(full, out);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* config.yaml                                                         */
/* ------------------------------------------------------------------ */

/**
 * `ui.lastCollectionId` → `ui.lastFolderId`, and the id keys stored in
 * `ui.treeExpanded` / `ui.hiddenCaseFolderIds` follow the `col_` → `dir_` change.
 * Hand-edited YAML, so this rewrites the few lines involved rather than
 * round-tripping the whole file through a parser and losing comments/order.
 */
function migrateConfig(file) {
  if (!fs.existsSync(file)) return;
  let text = readText(file);
  const before = text;

  if (/^(\s*)lastCollectionId:/m.test(text)) {
    text = text.replace(/^(\s*)lastCollectionId:/gm, '$1lastFolderId:');
    stats.rewrittenConfigKeys += 1;
  }

  // Ids appear as map keys (`col_abc:`) or flow-list items (`- col_abc`), never
  // as free text, so anchor on those two shapes instead of any `col_` substring.
  const rewriteKeyList = (block) => {
    let count = 0;
    const updated = block
      .replace(/^(\s*(?:-\s+)?)col_/g, (match, lead) => {
        count += 1;
        return `${lead}dir_`;
      })
      .replace(/(:\s*)col_([A-Za-z0-9_-]+)/g, (match, lead, slug) => {
        count += 1;
        return `${lead}dir_${slug}`;
      });
    stats.rewrittenConfigIds += count;
    return updated;
  };

  // `ui.lastFolderId: col_x` and the id maps both live under `ui:`.
  const lines = text.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    if (!/^(\s*)(lastFolderId|treeExpanded|hiddenCaseFolderIds)\b/.test(lines[index])) continue;
    // `lastFolderId: col_x` is a scalar on the same line.
    if (/\bcol_/.test(lines[index])) {
      lines[index] = rewriteKeyList(lines[index]);
      continue;
    }
    // The maps are nested; indent defines the block.
    const indent = lines[index].match(/^\s*/)[0].length;
    for (let next = index + 1; next < lines.length; next += 1) {
      const line = lines[next];
      if (line.trim() === '') continue;
      const lineIndent = line.match(/^\s*/)[0].length;
      if (lineIndent <= indent) break;
      if (/\bcol_/.test(line)) lines[next] = rewriteKeyList(line);
    }
  }
  text = lines.join('\n');

  if (text !== before) {
    writeText(file, text);
    console.log(`  config.yaml: rewrote ui keys`);
  }
}

/* ------------------------------------------------------------------ */
/* run                                                                 */
/* ------------------------------------------------------------------ */

console.log(`${dryRun ? '[dry run] ' : ''}Migrating ${home}`);

const workspacesRoot = path.join(home, 'workspaces');
const workspaces = fs.existsSync(workspacesRoot)
  ? fs
      .readdirSync(workspacesRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(workspacesRoot, entry.name))
      .filter((dir) => fs.existsSync(path.join(dir, 'workspace.yaml')))
  : [];

// Work files first: a failure leaves config.yaml untouched, so a re-run
// starts from a state where every moved folder is already in its new place.
for (const wsDir of workspaces) {
  console.log(`workspace ${path.basename(wsDir)}`);
  migrateWorkspace(wsDir);
}
migrateConfig(path.join(home, 'config.yaml'));

const leftovers = workspaces.filter(
  (dir) =>
    fs.existsSync(path.join(dir, 'collections')) ||
    walk(dir).some((rel) => path.basename(rel) === 'collection.yaml'),
);

console.log(
  `\n${dryRun ? 'Would migrate' : 'Migrated'} ${stats.workspaces} workspace(s): ` +
    `${stats.renamedDirs} collections/ -> tree/, ` +
    `${stats.renamedMetas} collection.yaml -> folder.yaml, ` +
    `${stats.rewrittenIds} metadata id(s), ` +
    `${stats.rewrittenConfigKeys} config key(s), ` +
    `${stats.rewrittenConfigIds} config id(s)`,
);

if (leftovers.length > 0) {
  console.error(`\nStill on the old layout: ${leftovers.map((dir) => path.basename(dir)).join(', ')}`);
  process.exit(1);
}