// 设计文档巡检的机械部分：索引、版本号、文档里引用的仓库路径。
// 事实层面是否过时只能人读，见 docs/21-doc-audit.md。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '..');
const problems = [];
const notes = [];

const fail = (section, message) => problems.push({ section, message });
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const exists = (file) => fs.existsSync(path.join(root, file));

// 1. 文档索引：docs 下的每篇都要进两份 README，README 里列的也要真的存在
function checkIndex() {
  const docs = fs
    .readdirSync(path.join(root, 'docs'))
    .filter((name) => name.endsWith('.md'))
    .map((name) => `docs/${name}`)
    .sort();

  for (const readme of ['README.md', 'README.zh-CN.md']) {
    const text = read(readme);
    const listed = new Set([...text.matchAll(/\]\((docs\/[^)\s]+\.md)\)/g)].map((m) => m[1]));

    for (const doc of docs) {
      if (!listed.has(doc)) fail('索引', `${doc} 没有出现在 ${readme} 的文档列表里`);
    }
    for (const doc of listed) {
      if (!exists(doc)) fail('索引', `${readme} 链接的 ${doc} 不存在`);
    }
  }
}

// 2. 版本号：五个文件互相一致；官网跟着最近一个正式 tag（预发布版本不更新官网）
function checkVersions() {
  const pkg = JSON.parse(read('package.json')).version;
  const lock = JSON.parse(read('package-lock.json'));
  const cargo = read('src-tauri/Cargo.toml').match(/^\[package\][^[]*?^version = "([^"]+)"/m)?.[1];
  const cargoLock = read('src-tauri/Cargo.lock').match(/^name = "yame"\nversion = "([^"]+)"/m)?.[1];
  const tauri = JSON.parse(read('src-tauri/tauri.conf.json')).version;

  const sources = [
    ['package-lock.json version', lock.version],
    ['package-lock.json packages[""]', lock.packages?.['']?.version],
    ['src-tauri/Cargo.toml', cargo],
    ['src-tauri/Cargo.lock', cargoLock],
    ['src-tauri/tauri.conf.json', tauri],
  ];
  for (const [name, value] of sources) {
    if (value !== pkg) fail('版本号', `${name} 是 ${value}，package.json 是 ${pkg}`);
  }

  let formalTag;
  try {
    formalTag = execFileSync('git', ['tag', '--list', 'v*', '--sort=-v:refname'], { cwd: root, encoding: 'utf8' })
      .split('\n')
      .find((tag) => /^v\d+\.\d+\.\d+$/.test(tag));
  } catch {
    notes.push('读不到 git tag，跳过官网版本核对');
  }

  const website = read('website/index.html');
  const shown = [...website.matchAll(/\bv(\d+\.\d+\.\d+(?:-[\w.]+)?)\b/g)].map((m) => m[1]);
  if (shown.length === 0) {
    fail('版本号', 'website/index.html 里找不到版本号');
  }
  const expected = pkg.includes('-') ? formalTag?.slice(1) : pkg;
  if (expected) {
    for (const version of new Set(shown)) {
      if (version !== expected) fail('版本号', `website/index.html 写的是 v${version}，应为 v${expected}`);
    }
  }
}

// 3. 路径引用：文档里反引号包住的仓库路径必须存在
const TOP_DIRS = new Set([
  'src',
  'src-tauri',
  'scripts',
  'docs',
  'skills',
  'e2e',
  'public',
  'prototype',
  'website',
  'assets',
]);

function markdownFiles() {
  const files = fs.readdirSync(path.join(root, 'docs')).map((name) => `docs/${name}`);
  const walk = (dir) => {
    for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(rel);
      else if (entry.name.endsWith('.md')) files.push(rel);
    }
  };
  walk('skills');
  return files.filter((file) => file.endsWith('.md'));
}

function checkPaths() {
  for (const file of markdownFiles()) {
    const text = read(file);
    const refs = new Set();
    for (const span of text.matchAll(/`([^`\n]+)`/g)) refs.add(span[1].trim());
    for (const link of text.matchAll(/\]\(([^)\s]+)\)/g)) refs.add(link[1].trim());

    for (const ref of refs) {
      // `path::symbol` 只校验文件；构建产物目录不进仓库，跳过
      const target = ref.replace(/::.*$/, '').replace(/[?#].*$/, '');
      if (!target || target.includes(' ') || target.includes('`')) continue;
      if (target.startsWith('/') || target.startsWith('~') || target.startsWith('http')) continue;
      if (target.includes('{{') || target.includes('<') || target.includes('…')) continue;
      const [head] = target.split('/');
      if (!TOP_DIRS.has(head)) continue;
      if (/^(src-tauri\/)?target(\/|$)/.test(target) || target.startsWith('node_modules')) continue;
      if (exists(target.replace(/\/$/, ''))) continue;
      // 通配写法只要求目录存在
      if (target.includes('*')) {
        if (exists(head)) continue;
      }
      fail('路径', `${file} 引用 ${ref}，仓库里没有`);
    }
  }
}

checkIndex();
checkVersions();
checkPaths();

const bySection = new Map();
for (const { section, message } of problems) {
  if (!bySection.has(section)) bySection.set(section, []);
  bySection.get(section).push(message);
}

for (const message of notes) console.log(`· ${message}`);

if (problems.length === 0) {
  console.log('文档检查通过：索引、版本号、路径引用均一致。');
  process.exit(0);
}

for (const [section, list] of bySection) {
  console.log(`\n${section}（${list.length}）`);
  for (const message of list) console.log(`  ✗ ${message}`);
}
console.log(`\n共 ${problems.length} 个问题。`);
process.exit(1);