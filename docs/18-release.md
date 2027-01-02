# 模块 18 · 发布流程

本文是 Yame 正式版发布的固定流程。每次发布从上一个正式 tag 开始，到 GitHub Release 完成并清理临时工作区结束。

## 1. 发布规则

- 对比**上一个正式 tag** 与当前 `main` 的全部差异；中间多次提交的修复合并为一条记录，不逐条罗列。
- release log 固定分为**新功能**、**优化**、**修复**三部分。
- 版本号按「用户要不要动手」分级，不按内容多少分级：

  | 段 | 什么时候递增 | 例子 |
  | --- | --- | --- |
  | `z`（默认） | 其余一切：修复、新功能、性能、文档、依赖。一天发几次也用 `z`。 | `0.8.1`：粘贴 cURL、断言用实际值、从任意步骤运行流程 |
  | `y` | ① **不兼容变更**：磁盘布局或文件格式、`yame-cli` 命令与 flag 的破坏性改动、`config.yaml` 键改名、需要用户手动迁移；② **成体系的产品主题**整组落地，不是单个功能 | `0.8.0`：`collections/` 合并成 `tree/`，旧数据必须先迁移 |
  | `x` | 只有发布 `1.0` 时才递增：那意味着对外承诺数据格式与 CLI 契约长期稳定 | — |

- 「这版讲什么」由 tag 附注和 Release 标题承载，不由版本号数字暗示；同一版可以既含功能又含修复，用户看 release log 即可。
- 预发布段（`-beta.N`）只用于内测包，不让它影响正式版本号的推进节奏。
- 同步检查官网 `website/index.html`、`README.md`、`README.zh-CN.md` 和相关 `docs/`，有功能或版本变化就一起更新。
- 发布前必须通过敏感内容审查。
- 发布前先向用户确认版本号和发布范围（是否推送到 GitHub 并创建 Release）。

## 2. 工作区准备

分支命名、合并方式与清理规则见 [docs/20-branching.md](docs/20-branching.md)；发布分支固定为从 `main` 开的 `release/vX.Y.Z`（预发布同样命名，如 `release/v0.8.0-beta.1`），也可以不开发布分支，直接在 `main` 上提交版本号与文档改动并打 tag。

`main` 是已发布的正式版本；`release/next` 只是下一次**可能**发布的内容，不等于这次一定发，所以发布分支的基点只能是 `main`。发版的第一步是把这次要发的 `release/next` 快进合进 `main`（它不会落后于 `main`，`--ff-only` 必然成功），再从 `main` 开发版分支。所有发布改动都在临时 worktree 的发布分支上完成，不直接改 `main`：

```bash
cd ../yame
git switch main
git merge --ff-only release/next
git worktree add ../yame-release-vX.Y.Z -b release/vX.Y.Z main
cd ../yame-release-vX.Y.Z
```

如果要在 worktree 里构建前端，可临时把主仓库的 `node_modules` 链接过来：

```bash
ln -sfn ../yame/node_modules node_modules
```

> `.gitignore` 的 `node_modules/` 只匹配目录，不匹配符号链接。提交前必须删除该链接并确认索引里没有 `node_modules`，否则会被敏感审查脚本 `git add -A` 暂存。

## 3. 盘点差异与确定版本

```bash
git log --oneline vPREV..main
git diff --stat vPREV..main
git diff vPREV..main -- website/index.html README.md README.zh-CN.md docs
```

根据差异判断版本级别，并整理 release log。示例：

- 新增大块用户功能（如断言、流程面板）→ `y` 递增；
- 仅修复、文档或依赖调整 → `z` 递增。

## 4. 同步版本号

一次修改以下 5 个文件，统一写成 `X.Y.Z`（不带 `v`）：

| 文件 | 位置 |
| --- | --- |
| `package.json` | `version` |
| `package-lock.json` | 顶层 `version` 与 `packages[""].version` |
| `src-tauri/Cargo.toml` | `[package]` 下的 `version` |
| `src-tauri/Cargo.lock` | `name = "yame"` 对应的 `version`（不要改其他依赖 crate 的同名版本号） |
| `src-tauri/tauri.conf.json` | `version` |

改完检查是否残留旧版本号：

```bash
grep -rn "OLD_VERSION" package.json package-lock.json src-tauri/Cargo.toml src-tauri/Cargo.lock src-tauri/tauri.conf.json website/index.html README.md README.zh-CN.md docs
```

## 5. 更新文档与官网

- 发布前做一次全量文档巡检：`npm run test:docs` 通过（索引、版本号、路径引用），再按 [docs/21-doc-audit.md](docs/21-doc-audit.md) 人工核对事实与归属。发版是巡检的两个固定时机之一，不做就等于把失效文档发给用户。
- `README.md` / `README.zh-CN.md`：功能列表、验证命令、文档索引；中英文保持同步。
- `website/index.html`：
  - 顶部 `hero-meta` 和底部 `download-meta` 的版本号；
  - 新功能说明（功能卡片、清单或能力区），与当前产品能力一致。
- 相关 `docs/`：功能文档、测试/回归覆盖说明等；新增模块文档要加进 README 的 Docs 列表。
- 官网部署由 `.github/workflows/pages.yml` 在 `main` 推送后自动完成，无需手动部署。

## 6. 构建与验证

环境需要 Node.js 20+、Rust stable、sccache。若当前 shell 找不到 `node`，把 fnm 安装目录和 Cargo 目录加入 `PATH`：

```bash
export PATH="$HOME/.local/share/fnm/node-versions/<version>/installation/bin:$HOME/.cargo/bin:$PATH"
```

执行构建和验证：

```bash
npm run build
cargo test --manifest-path src-tauri/Cargo.toml --lib
npm run test:hooks
npm run tauri:build -- --bundles app,dmg
```

- `scripts/tauri.mjs` 默认把 `CARGO_TARGET_DIR` 指向 `~/.cache/cargo-target`，因此产物在：
  - 应用：`~/.cache/cargo-target/release/bundle/macos/Yame.app`
  - DMG：`~/.cache/cargo-target/release/bundle/dmg/Yame_X.Y.Z_aarch64.dmg`
- 核对应用包版本：

```bash
/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" \
  ~/.cache/cargo-target/release/bundle/macos/Yame.app/Contents/Info.plist
```

按改动范围可选跑 `npm run test:e2e`、`npm run test:cli`、`npm run test:cli:api`。

共享 target 目录里每个 worktree 都会留一份自己 fingerprint 的 `build/<pkg>/<hash>/out`（yame 一份几百 MB 到几 GB），cargo 不会自己清。`npm run prune:cargo` 默认 dry-run，列出并统计要删的旧 fingerprint 目录（每个包、每个 incremental 单元保留最新 2 份）；确认后加 `-- --yes` 执行，`-- --keep N` 改保留份数，`-- --max-size 20G` 则只在目录超过阈值时才清。cargo 在跑时脚本会拒绝执行。

## 7. 敏感内容审查

提交前运行发布 skill 的门禁脚本：

```bash
bash ~/.claude/skills/coding-publish-skill/scripts/scan-sensitive.sh
```

- 退出码必须为 `0`；
- 「需人工过目」项逐条确认：凭据模式只能是占位符、测试数据或文档示例；`.env.*` 模板只含占位符；本次提交文件清单不含 PII、生产配置、未脱敏日志或 `node_modules`；
- 发现真实密钥或敏感信息立即停止发布，按 skill 的处置流程处理。

## 8. 提交、打 tag 与推送

在发布 worktree 里提交版本号与文档改动，提交信息包含完整 release log：

```bash
git add <改动文件>
git commit -m "chore: release vX.Y.Z" -m "<release log：新功能 / 优化 / 修复>"
```

打附注 tag、把发布分支合回 `main` 并推送，最后让 `release/next` 快进跟上 `main`：

```bash
cd ../yame-release-vX.Y.Z
git tag -a vX.Y.Z -m "vX.Y.Z: <一句话概述>"
git push origin vX.Y.Z
cd ../yame
git switch main
git merge --ff-only release/vX.Y.Z
git switch release/next
git merge --ff-only main
git push origin main release/next
```

不开发布分支时，版本号提交直接落在 `main` 上并打 tag，同样让 `release/next` 快进跟上 `main` 再推送。

推送后核验远程引用，确认 `vX.Y.Z^{}` 与 `main` 指向同一提交：

```bash
git ls-remote origin refs/heads/main refs/tags/vX.Y.Z refs/tags/vX.Y.Z^{}
```

## 9. 创建 GitHub Release

release notes 先写到 `/tmp/release-notes-vX.Y.Z.md`（不放进仓库）。先用本地发布私钥签名 DMG（私钥位于 `~/.config/yame/release-signing.pem`，不进入仓库；必须离线备份，丢失后无法再签发已被内置公钥信任的更新），再把 DMG 和 `.sig` 一起上传。客户端会校验 `.sig`，缺少签名的 Release 不会被视为可用更新。预发布版本（如 `v0.6.1-beta`）同样需要签名，并会在 GitHub Release 中标记为 pre-release；客户端按 SemVer 把预发布版本纳入升级候选（`0.6.1-beta < 0.6.1`）：

```bash
DMG=~/.cache/cargo-target/release/bundle/dmg/Yame_X.Y.Z_aarch64.dmg
node scripts/sign-update.mjs "$DMG"
gh release create vX.Y.Z \
  --repo qiqiangvae/yame \
  --title 'vX.Y.Z' \
  --notes-file /tmp/release-notes-vX.Y.Z.md \
  "$DMG" "$DMG.sig"
```

核验 Release 非草稿、非预发布，且 DMG 与签名已上传：

```bash
gh release view vX.Y.Z --repo qiqiangvae/yame \
  --json url,tagName,isDraft,isPrerelease,assets
```

## 10. 清理

```bash
git worktree remove ../yame-release-vX.Y.Z
git branch -d release/vX.Y.Z
git status --short   # 应为空
```

`release/next` 常驻不删，继续汇集下一次发布的已验收改动。

## 11. Release log 模板

```text
vX.Y.Z 正式版，<一句话概括本次更新>。

新功能
- <功能名称>：<用户可见能力与关键约束>。

优化
- <体验、性能或文档改进>。

修复
- <修复的问题与影响范围>。
```

GitHub Release 正文在同样三部分外补充「安装」小节（下载 DMG、首次打开清除隔离属性命令）。

Release 正文里除「安装」小节外的那半段，就是 app 内更新日志面板渲染的正文，因此只能用面板支持的那部分 markdown：`##` 三节标题（新功能 / 优化 / 修复）、`-` 列表、`**加粗**`、行内反引号 code、`[文字](链接)`、围栏代码块。不要用表格、图片和嵌套列表。
