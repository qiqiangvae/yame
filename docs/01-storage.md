# 模块 01 · 本地存储与数据模型

**Owner**：Rust 子 agent A
**文件**：`src-tauri/src/storage.rs`、`src-tauri/src/commands/storage.rs`
**依赖**：`models.rs`、`state.rs`（冻结，由主控提供）

## 1. 职责

`~/.yame` 下所有 YAML 的读写、目录扫描、树结构维护、环境变量、历史、配置。不得依赖 HTTP / UI。

数据根目录：`std::env::var("YAME_HOME")`，否则 `dirs::home_dir()/.yame`。
首次启动自动创建目录、README、默认工作空间与示例请求；每个工作区的 `.gitignore` 与 Git 仓库由模块 03 初始化。

## 2. 磁盘结构

```
~/.yame/
  config.yaml
  README.md
  workspaces/<ws-slug>/
    .git/                    # 该工作区独享的仓库
    .gitignore               # 忽略 **/.secrets.yaml、**/history.yaml、**/snapshots/、*.tmp、.DS_Store
    workspace.yaml           # id, name, createdAt, order, color, hooks
    history.yaml             # history: [HistoryEntry]
    snapshots/<hist-id>.json # 已解析请求 + 完整响应（永不进 Git，500MB 上限）
    .secrets.yaml            # envId -> { variableKey: plainValue }；另有 oauth2:<hash> -> token 缓存（永不进 Git）
    collections/<collection-slug>/
      collection.yaml        # id, name, description, order, createdAt
      <folder-slug>/
        folder.yaml          # id, name, order, createdAt
        <request-slug>.req.yaml
      <request-slug>.req.yaml
    environments/<env-slug>.yaml
```

- 请求文件名：`slug(req.name) + ".req.yaml"`；改名时重命名文件（冲突自动 `-2`）。
- 目录 / 集合：`slug(name)`，同名自动 `-2`。
- ID：`col_/dir_/req_/env_/ws_/hist_` + 12 位 hex；创建后不再变化。
- 排序：每个节点 `order` 数字，新节点为同级最大值 +1。移动后重排为 1..n。
- 所有写文件使用「临时文件 + rename」原子写；YAML 采用 2 空格缩进、`lineWidth: 120`。

## 3. YAML schema

### config.yaml

```yaml
version: 1
activeWorkspaceId: ws_xxx
theme: { mode: dark, accent: aurora, glass: 72, aurora: true, motion: true }
request: { timeoutMs: 30000, followRedirects: true, maxRedirects: 10, verifyTls: true }
ui:
  sidebarWidth: 286
  split: 0.46
  tabs: {}
  lastCollectionId: null
  treeExpanded: {}
  hiddenCaseFolderIds: {}   # workspaceId -> folder ids whose requests are hidden (local view state)
  activeEnvironmentIds: {}  # workspaceId -> envId（本机当前环境，不进 Git）
```

读取时与默认值深合并；未知字段保留（向前兼容）。`patch_config` 接收任意 JSON，深合并后写回。`activeEnvironmentIds` 以整张表写回，删除工作区或环境时对应条目会从磁盘移除。

当前环境属于本机选择：每个使用者可以不同，因此只存在 `config.yaml`，不写 `workspace.yaml`。`WorkspaceMeta.activeEnvironmentId` 由存储层从 `config.yaml` 注入，对外接口保持不变。旧版本 `workspace.yaml` 里的 `activeEnvironmentId` 仅作兼容读取，启动时迁移进 `config.yaml`，之后写 `workspace.yaml` 不再输出该字段。该迁移与其他历史迁移的移除条件见 [模块 19 · 历史迁移与兼容逻辑清单](19-migrations.md)。

### 请求文件

```yaml
id: req_xxx
name: Create customer
method: POST
url: "{{baseUrl}}/v1/customers"
params:
  - { key: limit, value: "10", enabled: true }
headers:
  - { key: Accept, value: application/json, enabled: true }
body:
  type: json
  raw: |
    {
      "email": "ada@example.com"
    }
  form: []
  filePath: null
auth: { type: none }
docs: ""
order: 1
createdAt: 2026-12-19T00:00:00Z
```

- `params` 是 URL 的附加查询参数（前端合并），`url` 不强制拆分。
- 所有字段读入时做默认值归一化，缺失字段不报错。
- `body.type` 非法时回退 `none`；`auth.type` 非法时回退 `none`。旧请求缺少 `auth.oauth2` 时按默认 OAuth 2.0 配置补齐（`authorization_code`、`client_secret_post`、`http://127.0.0.1:53682/callback`），且默认值不写回磁盘以免产生无意义 diff。

### 钩子

工作空间级钩子保存在 `workspace.yaml` 的 `hooks:`；请求级钩子保存在请求文件的 `hooks:`，
并通过 `disabledGlobalHookIds:` 关闭指定的全局钩子。字段与执行语义见
[模块 12 · 钩子](12-hooks.md)。

### 断言

响应断言保存在请求文件的 `assertions:`（`id`、`name`、`enabled`、`expression`、`operator`、`expected`），缺失时按空数组读取；归一化补齐 id、名称与默认操作符。字段、内置表达式与执行语义见 [模块 17 · 断言](17-assertions.md)。

### 环境文件与 secrets

```yaml
id: env_xxx
name: Default
order: 1
variables:
  - { key: baseUrl, value: http://localhost:8080, enabled: true, secret: false }
```

- `secret: true` 的值写入 `<ws>/.secrets.yaml`，环境 YAML 中 `value` 恒为空字符串。
- secret 是变量 key 的属性，不是单个环境的属性：任一环境把 key 标记为 secret，其余含该 key 的环境同步标记，并把各自的值移入 `.secrets.yaml`；取消标记同样反向同步，值写回环境 YAML。环境间只同步标记，不覆盖各自的值。
- 保存环境时，已存在的 key 以提交的 `secret` 为准；在某个环境新增、而其他环境已标记为 secret 的 key，自动继承 secret 标记。由 `save_environment` 与 `set_environment_variables` 统一归一。
- 读取环境时按 `envId + key` 从 `.secrets.yaml` 合并真实值返回前端；前端负责掩码。
- 删除变量时同时删除对应 secret；其他环境中的同名 key 不受影响。
- `.secrets.yaml` 必须已在工作区仓库的 `.gitignore` 中；仓库初始化时写入，缺失时补写。
- OAuth 2.0 的 access token / refresh token / `expiresAt` 存在 `.secrets.yaml` 的 `oauth2:<配置指纹>` 段，不写入请求 YAML 或 `workspace.yaml`；内存缓存与磁盘缓存同读同写。
- OAuth 2.0 配置新增 `accessTokenPath` / `refreshTokenPath` / `tokenTypePath` / `expiresInPath`（响应字段映射）。旧文件缺少这四个字段时按空字符串补齐，语义等同标准顶层键（`access_token` / `refresh_token` / `token_type` / `expires_in`），且空值不产生额外 diff。
- `oauth` 钩子在 `*.req.yaml` / `workspace.yaml` 的 `hooks:` 里使用同一份 `oauth2:` 配置，另有 `variable:` 指定写入的环境变量；`type: oauth` 的时机固定为 `pre`，`oauth2` 为默认配置时不写回磁盘。

### history.yaml

```yaml
history:
  - {
      id: hist_xxx, at: 2026-12-19T00:00:00Z, method: GET, url: "...",
      status: 200, timeMs: 120, size: 1024,
      requestId: req_xxx, requestName: "List posts", error: null,
    }
```

保留条数由 `config.yaml` 的 `history.limit` 控制（默认 150，范围 1–1000），新记录在最前。清空写空数组并删除 `snapshots/` 目录。

### snapshots/<hist-id>.json

每次发送完成后，`record_send` 把该次请求的已解析内容（`SendRequestInput`，含 method、最终 URL、headers、body）和完整 `HttpResponse` 写入 `snapshots/<hist-id>.json`，文件名与历史条目 id 一致。历史条目读取时按文件是否存在填充 `hasSnapshot`；文件缺失的旧记录不能打开快照。

- 历史按配置截断、`clear_history` 或文件不再被任何历史条目引用时删除对应快照。
- 每个工作区的快照总量上限为 500MB，超出时从最旧的历史条目开始淘汰并删除文件。
- `snapshots/` 必须加入工作区仓库的 `.gitignore` 与版本变更过滤；快照可能包含已解析的密钥。

## 4. 命令

### 主控已注册、需要实现

```rust
bootstrap() -> Bootstrap
patch_config(patch: serde_json::Value) -> AppConfig
load_workspace(workspace_id: String) -> WorkspaceData
create_workspace(name: String) -> WorkspaceMeta
rename_workspace(workspace_id: String, name: String) -> WorkspaceMeta
delete_workspace(workspace_id: String) -> ()
set_active_workspace(workspace_id: String) -> WorkspaceMeta
create_node(input: CreateNodeInput) -> TreeNode
update_request(workspace_id: String, request_id: String, rel_path: Option<String>, patch: RequestPatch) -> RequestNode
rename_node(workspace_id: String, node_id: String, name: String) -> TreeNode
delete_node(workspace_id: String, node_id: String) -> ()
move_node(input: MoveNodeInput) -> ()
save_environment(input: SaveEnvironmentInput) -> Environment
delete_environment(workspace_id: String, env_id: String) -> Option<String> // 新 active env
set_active_environment(workspace_id: String, env_id: Option<String>) -> ()
add_history(workspace_id: String, entry: HistoryInput) -> HistoryEntry
read_history_snapshot(workspace_id: String, id: String) -> Option<HistorySnapshot>
clear_history(workspace_id: String) -> ()
```

具体 DTO 见 `models.rs`（已冻结）。

### 行为细则

- `bootstrap`：确保根目录、默认工作空间（Playground + Examples 集合 + 2 个示例请求）、环境 Default、active workspace；返回最新配置。工作区仓库由模块 03 在启动时初始化。
- `create_workspace`：自动 seed 一个 Default 环境（`baseUrl` 指向 `http://localhost:8080`），可选 seed 示例集合（v1 首个工作空间即可）。
- `create_node`：
  - `type: "collection"` → 根目录；`folder` / `request` → parent 必须是 collection/folder。
  - 名称 trim；空名回退 `New collection/folder/request`。
  - 返回新节点（含 children: []）。
- `update_request`：只允许 patch 请求字段；内容无变化时不重写文件；`name` 变化时安全重命名文件；ID / createdAt 不可变。前端传入保存时的 `relPath` 作为定位提示：仍指向同一 ID 的请求文件时直接更新该文件，不再扫描整个工作区；提示失效时才回退到全量扫描。
- `rename_node`：collection/folder 需重命名目录并更新 meta；request 走 update。
- `delete_node`：collection/folder 递归删除；request 删文件。
- `move_node`：
  - collection 只能改根级顺序；folder/request 可跨目录移动；
  - 禁止把 folder 移入自身或后代；禁止 request 作为 parent；
  - 移动后重写源/目标目录的 `order`（按当前顺序，被移动项放到末尾）。
  - v1 只要求“移入目录 + 放到末尾”，前端拖拽排序在同类内由 `order` 重排；接受 index 参数但允许忽略精确序号。
- `save_environment`：无 id 时创建；name 变化时重命名文件；若请求带 `makeActive: true`，更新 `config.yaml` 的 `ui.activeEnvironmentIds`；同步 secret 标记到其他环境并改写受影响的环境文件；返回完整 Environment（含 secret 真实值）。
- `delete_environment`：删除文件与 secret；若为 active，自动选下一个并写入 `config.yaml`；返回新的 activeEnvironmentId。
- `add_history`：prepend，按 `history.limit` 截断；只写元数据，不生成快照。
- `record_send`（供 `send_request`、CLI、e2e 调用）：写 `snapshots/<hist-id>.json`，prepend 历史并按 `history.limit` 截断，清理不再引用的快照，再按 500MB 上限淘汰最旧记录。
- `read_history_snapshot`：按历史 id 读取快照；id 非法或文件不存在时返回 `None`。取消的请求不写历史与快照。
- 所有命令不得 panic；IO / YAML 错误转为中文或英文的可读错误字符串。
- 互斥：storage 内部用 `Mutex` 保护写操作；读取可并行。

## 5. 示例数据

首次启动的 Playground：
- Examples 集合：
  - `GET {{baseUrl}}/posts?_limit=8`（URL 带 query 也可以）
  - `POST {{baseUrl}}/posts`，JSON body `{title, body, userId}`，Accept/Content-Type。
- 环境 Default：`baseUrl=http://localhost:8080`。

## 6. 验收

- 冷启动生成完整目录；二次启动不重复 seed。
- 创建 / 重命名 / 删除 / 移动后，磁盘与返回树一致；同名冲突自动编号。
- 环境 secret 不出现在环境 YAML，`.secrets.yaml` 被 gitignore。
- secret 标记跨环境一致：任一环境标记后所有含该 key 的环境都隐藏值，取消后恢复明文。
- 用 `YAME_HOME=/tmp/yame-test` 可以完整跑通。
- 单元测试：slug / unique name / 深合并 / secret 拆分 / 树排序 / 移动防环。
- `cargo check` 无 warning（允许 dead_code 已在主控标注）。