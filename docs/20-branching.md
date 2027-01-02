# 模块 20 · 分支与合并

本文规定 Yame 从开工到合并的分支纪律。发布流水线见 [docs/18-release.md](docs/18-release.md)，文档巡检见 [docs/21-doc-audit.md](docs/21-doc-audit.md)。

## 1. 基本模型

- 两条常驻分支：`release/next` 汇集下一次发布的已验收改动；`main` 只代表已发布的正式版本，只在发版时由 `release/next` 推进。**不直接在 `main` 或 `release/next` 上提交任务改动**。
- 一个任务 = 一个 worktree + 一个分支。任务在分支上完成、**在验收环节确认可用**之后，才一次性 `--no-ff` 合并进 `release/next`，不直接合 `main`，然后立刻删除分支和 worktree。
- `release/next` 的语义是「已验收、待发布」，不是「待验收集合」。做完了但还没人看过的东西留在自己的分支上（见第 6 节）。
- 一次合并对应一条完整的事实变更：代码、`docs/`、`skills/yame-cli/`、README、官网同步在同一个分支里改完，不把文档留成合并后的补丁。
- 常驻分支不移动。合并只能从检出目标分支的 worktree 里执行 `git merge`，禁止把 `main` 或 `release/next` 检出到别的 worktree 或分支名上。

## 2. 分支命名

| 类别 | 命名 | 用途 |
| --- | --- | --- |
| 功能 | `feat/<slug>` | 新增用户可见能力 |
| 修复 | `fix/<slug>` | 缺陷修复，含视觉回归 |
| 重构 | `refactor/<slug>` | 内部结构调整，行为不变 |
| 文档 | `docs/<slug>` | 仅文档 |
| 测试 | `test/<slug>` | 仅测试与验证脚本 |
| 发布 | `release/next` | 常驻的下一次发布分支，汇集已验收改动 |
| 发布 | `release/vX.Y.Z` | 发版与内测包，从 `release/next` 开，发布后删除，见 18 |
| 验收 | `accept/<date>` | 多条待验收的一次性汇总分支，验完即删，见第 6 节 |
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

- **分支一律从 `main` 开**，不从 `release/next` 开：`main` 是已发布的确定版本，`release/next` 只是待发布改动的汇集处。`release/next` 往往领先 `main` 若干张卡，从它开出来的分支在合并时会和后来的改动相撞（典型是同一个组件被两张卡改到）；从 `main` 开则每个分支只含自己这一个意图，冲突在合并那一刻解一次就够。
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

## 5. 合并门禁

合并前在分支里跑完以下门禁，全绿才有资格进入验收：

```bash
npm run build
npm run test:docs
cargo test --manifest-path src-tauri/Cargo.toml --lib
```

按改动范围追加：`npm run test:e2e`（存储 / HTTP / 历史 / Git 链路）、`npm run test:hooks`、`npm run test:parity`（TS 与 Rust 共享 golden）、`npm run test:cli`、`npm run test:headers`、`npm run test:envgroups`、`npm run test:envsync`、`npm run test:overlayscroll`、`npm run test:stale`、`npm run test:merge`、`npm run test:help`（改 `help/` 时）。

- UI 改动必须先在原型里得到用户确认，再落代码；验收标准见 [docs/15-ui-design.md](docs/15-ui-design.md)。

### 文档检查（进 `release/next` 之前必须过）

合并前逐条确认，缺一条就不合：

1. **本次改动涉及的事实都写进了 `docs/`**，且写的是改完之后的现状（不是「这里改成了 X」的补丁段落，也不是只在修订记录里提一句）。被这次改动推翻的旧描述同时删掉或改写，不留「已废弃」的正文。
2. **涉及 CLI 的必须三处同步**：命令、参数、退出码、输出形状的任何变化，同一个分支里要一起改 `docs/14-cli.md`、`skills/yame-cli/SKILL.md` 的命令表与 `skills/yame-cli/references/` 对应文件。CLI 能做的、做不到的边界变了（例如某个动作以前只能在 app 里做），`SKILL.md` 的能力边界与 `references/` 里的「不支持」说明必须同步——agent 装到别处读不到仓库的 `docs/`，skill 必须自足。
3. **涉及界面行为或用户可见能力的变化**，同步 README（中英两份）与 `website/` 中对应的说法；涉及设置的，写明落在哪一页；会改变用户用法说明的，同步 `help/`（中英各一份）与 `docs/22-help.md` 的入口描述。
4. **本轮不做的部分**要写清边界，别让文档暗示能力已经完整。

检查方式：`npm run test:docs`（索引、路径引用、版本号）只覆盖机械部分，上面四条要人工逐条对照本次 diff 里的每个能力点，确认「代码里能做」和「文档里写着能做」一致。

合并到 `release/next`（不要合进 `main`）：

```bash
cd ~/Code/yame
git switch release/next
git merge --no-ff <type>/<slug> -m "merge: <一句话，英文，描述这次变更的结果>"
```

`--no-ff` 保留「一次任务一个合并点」，历史里能一眼看出哪些提交属于同一个意图。合并后立刻在 `release/next` 的 worktree 上重跑 `npm run build`；冲突解决涉及逻辑时连测试一起重跑。

## 6. 验收

门禁只证明「测试没红」，不证明「功能是对的」。功能对不对由验收环节判断，验收之前不合 `release/next`。

**单条验收**：直接在那个任务的 worktree 里起应用，看真实行为。

```bash
cd ../yame-<slug>
npm run tauri:dev
```

**多条一起验收**：开一条一次性的汇总分支，把所有待验收的分支合进来，跑一轮整体回归（尤其是两处改动互不影响的验证），然后逐条判断。

```bash
git worktree add ../yame-accept -b accept/<date> main
cd ../yame-accept
git merge --no-ff feat/a fix/b refactor/c
npm run tauri:dev
```

逐条处理：通过的合进 `release/next`，不通过的留在自己分支上继续改，`release/next` 和 `main` 始终没有被半成品污染过。汇总分支是一次性的，验收结束后连同 worktree 一起删；下次重新从 `main` 开，不要长期保留——它会和 `main` 漂移，越积越难合。

**为什么不能拿 `release/next` 或 `main` 当验收环境**：验收不通过时，改动已经在常驻分支上了，只能 `revert`。今天链路条配色那次就是（`c010c34` 落地后发现理解错了方案，只能 `9e53719` revert）。有验收分支的话，那次只是「别合」。

**一次只能起一个应用**：dev 的 `devUrl` 写死 1420，第二条 dev server 会让应用连到错的 `vite`；数据目录又都在 `~/.yame`。所以验收是串行的，多条待验收走上面的汇总分支，不要并行起多个 app。

**环境隔离**：验收用真实数据会被测试操作污染时，用 `YAME_HOME=/tmp/yame-accept` 起一份隔离的。

## 7. 清理与陈旧分支

合并完成即清理，不留待以后：

```bash
git worktree remove ../yame-<slug>
git branch -d <type>/<slug>
```

每月巡检时按此表处理剩余分支：

| 状态 | 判定 | 处置 |
| --- | --- | --- |
| 已合并进 `release/next` 或 `main` | `git branch --merged release/next` 列出 | 删分支，删对应 worktree |
| 未合并、30 天内无提交 | 最后一次提交早于 30 天 | 决策：合并、放弃或保留；保留需在看板留一张卡说明 |
| 未合并、仍在进行 | 有近期提交 | 保留，确认 worktree 没有未提交改动 |
| `release/v*` 已打 tag | tag 已存在 | 删除分支与 worktree（`release/next` 常驻，不删） |

```bash
git branch --merged release/next
git branch --no-merged release/next
git for-each-ref --sort=committerdate --format='%(committerdate:short) %(refname:short)' refs/heads | head -20
git worktree list
```

未提交改动会随 worktree 一起消失，删除前先 `git -C <worktree> status --short`。

## 8. 推送

- 默认**只在本地**工作，分支不推送到 GitHub。
- 只有发布流程才推送，且推送 `main` 与 tag 必须在用户明确授权本次发布之后进行，见 [docs/18-release.md](docs/18-release.md)。
- 禁止 `git push --force`，禁止推送功能分支后靠远程分支协作。

## 9. 内测包与预发布

- 内测包同样走从 `release/next` 开的 `release/vX.Y.Z[-tag]` 分支，产品代码与正式版共用一条主线；内测包的分支可以只打 DMG 不推 tag，产物放 `dist-beta/`（已 gitignore）。
- 预发布版本号用 SemVer 预发布段（如 `0.9.0-beta.1`），打在「即将发布的那个版本」上；版本分级的定义见 [docs/18-release.md](docs/18-release.md) 第 1 节。