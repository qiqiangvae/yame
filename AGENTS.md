## 产品定位与取舍

Yame 是一个小、快、顺手、agent 友好的 API 客户端。日常动作是打开就能发一个请求、看响应、改一下重发；同时让 agent（yame-cli 与 skill）能可靠地读写同一份工作区。它不是 Postman 的复刻，也不是团队协作平台。

一条需求要能通过四问才值得做：

1. 它让某个每天都会做的动作变快、少几步，还是只是多一个能力？
2. 它是简化现有路径，还是在旁边再加一条并行的路？
3. agent 会不会一起受益？
4. 一年后没做它会不会后悔？

明确不做：组织/协作/权限/共享/团队空间、可视化仪表盘与统计报表、插件市场、多协议（GraphQL/gRPC/WebSocket）、云同步与账号体系、主题皮肤，以及任何单纯为了对齐 Postman 的补全。

## UI设计规范

1. 涉及到 UI 的改动必须先出 html 原型图；
2. 原型图的场景切换必须做在页面上（可见的切换按钮），不能依赖 URL 参数或 hash。

## 文档归属

1. 同一条事实只允许有一处定义：`docs/` 面向改这个仓库的人（数据模型、执行语义、存储格式、迁移、UI 行为、为什么这么设计），`skills/yame-cli/` 面向用它的 agent（命令、参数、输出形状、退出码、常见写错），`help/` 面向用应用的人（操作怎么做、脚本能调什么、表达式怎么写；随应用打包，中英各一份，设计见 `docs/22-help.md`）。agent 装到 `~/.config/alma/skills/` 后读不到仓库的 `docs/`，所以后者必须自足。
2. 既像设计契约又像用法的事实（表达式语法表、operator 枚举、hook 字段表、流程步骤与 run mode、secret 的 flag 语义）一律判给 `skills/yame-cli/references/`；`docs/` 只写为什么受控、missing 怎么算、执行顺序、失败语义，并指路到具体 reference 文件。
3. 新增能力时先判断事实归属，另一处只写一句指路（必须写完整路径，如 `skills/yame-cli/references/assertions.md`），不复述参数、示例与字段清单。

## 数据边界

工作区目录里的 YAML 随工作区 Git 提交、会被克隆到别人的机器上，所以只放「换台机器看到的一样是对的」东西：请求/流程内容、名字、`order`、`createdAt`、`color` 与 `mark`、环境变量与环境列表。

只影响这台机器的人看到什么的状态，一律进 `~/.yame/config.yaml` 的 `ui`（标签页、展开/折叠、固定、选中的环境、隐藏的文件夹、侧栏宽度、换行开关、调试/测试模式），或进 gitignore 的文件（`.secrets.yaml`、`.cookies.yaml`、`history.yaml`、`snapshots/`）。

新增字段先问一句：**两台机器看到不一致，会不会有人觉得坏了？** 会 → 工作区文档；不会（视图、选中、本机环境选择）→ `config.yaml`。判据与现有字段的判法见 `docs/01-storage.md` 第 2.1 节。

## 分支规范

1. `main` 是稳定分支，不直接提交、不移动到其他 worktree；一个任务一个 worktree 一个分支，**验收通过后合 `release/next`，不直接合 `main`**（`main` 只在发版时由 `release/next` 推进），合完立刻删分支和 worktree；
2. 分支命名 `<type>/<slug>`（`feat` / `fix` / `refactor` / `docs` / `test` / `release` / `design`），工具自动生成的随机名开工后立刻 `git branch -m` 改掉；
3. 合并前必须 `npm run build`、`npm run test:docs` 全绿，并按改动范围跑对应测试；UI 改动先过原型确认；合并进 `release/next` 之前还要过文档检查——本次改动的事实写进 `docs/`、CLI 变化同步 `docs/14-cli.md` 与 `skills/yame-cli/`、用户可见变化同步 README 与官网，清单见 `docs/20-branching.md` §5「文档检查」；
4. 测试全绿不等于功能可用：验收前不合 `release/next`，多条待验收时开一条一次性 `accept/<date>` 汇总分支整体验，通过后逐条合并；一次只起一个 dev 应用（端口与数据目录都是单实例）；
5. 默认不推送，只有发布流程在用户明确授权后才 push `main` 与 tag，禁止 force push。详见 `docs/20-branching.md`。

## 发布规范

1. 每次发布需要对比上一次发布和本次发布更新的差异，中间多次提交的修复视为中间过程。release log 分为**新功能**、**优化**和**修复**；
2. 需要对比官网内容，如果有变动需要同时修改官网；readme.md 同步修改；
3. 版本号分级（z / y / x 各自的含义与递增条件）见 `docs/18-release.md` 第 1 节，不在这里复述；
4. 发布前需要检查敏感信息，不得对外公布；
5. 发布前必须跑 `npm run test:docs`，并按 `docs/21-doc-audit.md` 做一次全量文档巡检；
