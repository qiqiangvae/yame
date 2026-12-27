# 模块 20 · 分支与合并

本文规定 Yame 从开工到合并的分支纪律。发布流水线见 [docs/18-release.md](docs/18-release.md)，文档巡检见 [docs/21-doc-audit.md](docs/21-doc-audit.md)。

## 1. 基本模型

- `main` 是唯一稳定分支，任何时刻都能构建、能发布。**不直接在 `main` 上提交**。
- 一个任务 = 一个 worktree + 一个分支。任务在分支上完成并验证后，一次性 `--no-ff` 合并回 `main`，然后立刻删除分支和 worktree。
- 一次合并对应一条完整的事实变更：代码、`docs/`、`skills/yame-cli/`、README、官网同步在同一个分支里改完，不把文档留成合并后的补丁。
- `main` 不移动。合并只能从 `main` 的 worktree 里执行 `git merge`，禁止把 `main` 检出到别的 worktree 或分支名上。

## 2. 分支命名

| 类别 | 命名 | 用途 |
| --- | --- | --- |
| 功能 | `feat/<slug>` | 新增用户可见能力 |
| 修复 | `fix/<slug>` | 缺陷修复，含视觉回归 |
| 重构 | `refactor/<slug>` | 内部结构调整，行为不变 |
| 文档 | `docs/<slug>` | 仅文档 |
| 测试 | `test/<slug>` | 仅测试与验证脚本 |
| 发布 | `release/vX.Y.Z` | 发版与内测包，见 18 |
| 实验 | `design/<slug>` | 原型、方案探索，允许只停留在文档 |

`<slug>` 用英文小写连字符，描述**结果**而不是过程：`fix-search-area-background` 合格，`fix-it-again` 不合格。分支名是唯一长期留存的任务标识，编辑器或 agent 工具自动生成的随机名（如 `driving-macaw`）要在开工后立刻改：

```bash
git branch -m feat/response-copy-cookie
```

## 3. 开工

```bash
git worktree add ../yame-<slug> -b <type>/<slug> main
cd ../yame-<slug>
ln -sfn ../yame/node_modules node_modules   # 需要跑前端时
```

- worktree 目录名可以与分支名不同，但必须能对应上。
- 要真实启动应用做验收时用 `YAME_HOME=/tmp/yame-<slug>` 隔离，不要污染 `~/.yame`。
- 端口冲突时改 Vite 端口，不要杀掉用户正在用的 dev 实例。

> `node_modules` 是符号链接，`.gitignore` 的 `node_modules/` 只匹配目录。提交前删除该链接，并确认 `git status` 里没有它。

## 4. 提交

- 一个分支内允许多个提交，保持「一个提交一个动作」。
- 标题格式 `<type>: <一句话，英文，描述结果>`，`type` 与分支前缀一致。
- 正文写**为什么**和**影响面**，不写改了哪几行。
- 不提交构建产物、`dist-beta/`、临时验证页面、`node_modules`。为验证临时写的 HTML/脚本用完即删，不进提交。
- 顺手发现的无关问题不夹带，另开分支。

## 5. 合并

合并前在分支里跑完以下门禁，全绿才合并：

```bash
npm run build
npm run test:docs
cargo test --manifest-path src-tauri/Cargo.toml --lib
```

按改动范围追加：`npm run test:e2e`（存储 / HTTP / 历史 / Git 链路）、`npm run test:hooks`、`npm run test:parity`（TS 与 Rust 共享 golden）、`npm run test:cli`、`npm run test:headers`、`npm run test:envgroups`、`npm run test:overlayscroll`、`npm run test:stale`。

- UI 改动必须先在原型里得到用户确认，再落代码；验收标准见 [docs/15-ui-design.md](docs/15-ui-design.md)。
- 改动了数据模型、存储格式、CLI 命令或参数时，同一分支内必须同步 `docs/`、`skills/yame-cli/` 和 README。

合并：

```bash
cd ~/Code/yame
git merge --no-ff <type>/<slug> -m "merge: <一句话，英文，描述这次变更的结果>"
```

`--no-ff` 保留「一次任务一个合并点」，历史里能一眼看出哪些提交属于同一个意图。合并后立刻在 `main` 的 worktree 上重跑 `npm run build`；冲突解决涉及逻辑时连测试一起重跑。

## 6. 清理与陈旧分支

合并完成即清理，不留待以后：

```bash
git worktree remove ../yame-<slug>
git branch -d <type>/<slug>
```

每月巡检时按此表处理剩余分支：

| 状态 | 判定 | 处置 |
| --- | --- | --- |
| 已合并进 `main` | `git branch --merged main` 列出 | 删分支，删对应 worktree |
| 未合并、30 天内无提交 | 最后一次提交早于 30 天 | 决策：合并、放弃或保留；保留需在看板留一张卡说明 |
| 未合并、仍在进行 | 有近期提交 | 保留，确认 worktree 没有未提交改动 |
| `release/*` 已打 tag | tag 已存在 | 删除分支与 worktree |

```bash
git branch --merged main
git branch --no-merged main
git for-each-ref --sort=committerdate --format='%(committerdate:short) %(refname:short)' refs/heads | head -20
git worktree list
```

未提交改动会随 worktree 一起消失，删除前先 `git -C <worktree> status --short`。

## 7. 推送

- 默认**只在本地**工作，分支不推送到 GitHub。
- 只有发布流程才推送，且推送 `main` 与 tag 必须在用户明确授权本次发布之后进行，见 [docs/18-release.md](docs/18-release.md)。
- 禁止 `git push --force`，禁止推送功能分支后靠远程分支协作。

## 8. 内测包与预发布

- 内测包同样走 `release/vX.Y.Z[-tag]` 分支，产品代码与正式版共用一条主线；内测包的分支可以只打 DMG 不推 tag，产物放 `dist-beta/`（已 gitignore）。
- 预发布版本号用 SemVer 预发布段（`0.8.0-beta.1`），打在 `x.y.z` 上表示「即将发布的那个大版本」。数据模型发生不兼容变化时必须升 `y`，不允许把不兼容变化塞进 `z`。