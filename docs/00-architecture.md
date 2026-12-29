# Yame · 总体架构与约定

> 产品定位与取舍（四问筛选、明确不做的方向）见 `AGENTS.md`。
>
> 产品：本地优先的 REST API 工作台，液态玻璃视觉，Tauri v2。
> 状态：v1 已确认，进入实现。

## 1. 目标与非目标

**v1 必须可用：**
- 多工作空间；左侧文件夹树（文件夹 / 请求 / 流程，只有一种容器）；多标签。
- REST 请求构建：方法、URL、Params、Headers、Body（none / JSON / Text / XML / URL-encoded / form-data / binary）、Auth（none / Bearer / Basic / API Key / OAuth 2.0）。
- 响应：状态、耗时、大小、HTTP 版本、Body（Pretty / Raw / 换行）、Headers、Cookies、Timing、二进制预览、复制 / 另存 / 清空。
- 环境变量：多环境、启停、secret 掩码、`{{var}}` 替换与解析预览；历史记录。
- Cookie Jar：每个工作区一份，自动捕获与发送，可按请求关闭并手工管理（见 [模块 01 · 存储](01-storage.md)）。
- 系统设置、项目设置、⌘K 命令面板、快捷键、Toast、确认弹窗。
- 导入 Apifox、Postman v2.1、OpenAPI 3、Swagger 2.0 导出；自动识别格式并在根级新建一个文件夹，写入其中的文件夹、请求与环境。
- 全部数据落 `~/.yame`，YAML；每个工作区一个独立 Git 仓库，手动快照、恢复与按工作区备份。
- 深色 / 浅色 / 跟随系统；原生 vibrancy + 液态玻璃；动效可降级。

**v1 不做：** GraphQL / WebSocket / gRPC、Mock Server、团队协作 / 云同步、Insomnia / HAR 导入、代理设置。

## 2. 技术栈

- 桌面：Tauri v2，macOS 原生窗口（Overlay titlebar + vibrancy）。
- 后端：Rust（storage / reqwest / git CLI），命令式 IPC。
- 前端：React 19 + TypeScript + Vite + Zustand + Motion + lucide-react。
- 数据：`~/.yame` 下的 YAML，`serde_yaml`；不引入数据库。
- Git：调用系统 `git` CLI（不捆绑 libgit2）。

## 3. 进程与数据流

```
React UI ──invoke──> Rust commands
   │                   ├── storage（YAML，~/.yame）
   │                   ├── importer（Apifox / Postman / OpenAPI）
   │                   ├── http（reqwest，返回响应）
   │                   └── git（每个工作区一个仓库：快照 / 恢复 / 备份）
   │
   └── Zustand store（单一事实源，乐观更新 + 防抖持久化）
```

- 渲染进程不直接访问文件系统或网络；所有 IO 经 IPC。
- 环境变量替换、Params 合并、Auth 注入在**前端**完成，Rust 只执行“最终 wire request”。
- 请求自动保存：输入停止 600ms 后 `update_request`；切换工作空间 / 关闭窗口前 flush。
- 配置持久化：Zustand 动作立即更新内存，250ms 防抖 `patch_config`；主题即时生效。
- 版本历史是手动的：写入磁盘只保存文件，不自动产生快照；快照、备份、更新都只作用于当前工作区仓库。

## 4. 目录与模块所有权

```
src/
  main.tsx / App.tsx          集成（主控）
  types.ts                    共享 DTO（冻结）
  api.ts                      invoke 封装（冻结）
  store.ts                    Zustand store（冻结）
  lib/                        环境替换、wire request、树工具、格式化
  styles/
    tokens.css, base.css      设计 token 与基础样式（冻结）
    shell.css                 ← 模块 04
    sidebar.css               ← 模块 05
    request.css               ← 模块 06
    response.css              ← 模块 07
    settings.css              ← 模块 08
    overlays.css              ← 模块 09
    hooks.css                 ← 模块 12
    assertions.css            ← 模块 17
    flow.css                  ← 模块 16
  components/
    ui/                       共享原子组件（主控实现）
    shell/                    ← 模块 04（含 Ambient、TitleBar、StatusBar）
    sidebar/                  ← 模块 05（Rail、Sidebar、Tree、HistoryList）
    request/                  ← 模块 06（TabBar、RequestPanel、Body/Auth）
    response/                 ← 模块 07（ResponsePanel、Details、History? 不，历史在 sidebar）
    assertions/               ← 模块 17（AssertionsPanel、AssertionEditor、AssertionRunList）
    settings/                 ← 模块 08（SystemSettings、WorkspaceSettings）
    palette/                  ← 模块 09（CommandPalette、ConfirmDialog? 见 ui）
src-tauri/
  src/lib.rs                 组装、窗口设置、命令注册（主控）
  src/state.rs               AppState（主控）
  src/models.rs              共享 serde DTO（主控）
  src/storage.rs             ← 模块 01
  src/importer/              ← 模块 13（格式识别与转换，写盘复用 storage）
  src/http.rs                ← 模块 02
  src/git.rs                 ← 模块 03
  src/script_hook.rs         ← 模块 12（内嵌 QuickJS 沙箱，app 与 CLI 共用）
  src/commands/              各 agent 只实现自己的 commands 子模块
```

**冻结文件**：`types.ts`、`api.ts`、`store.ts`、`lib/*`、`styles/tokens.css`、`styles/base.css`、`components/ui/*`、`src-tauri/src/models.rs`、`src-tauri/src/state.rs`、`src-tauri/src/lib.rs`、`Cargo.toml`、`tauri.conf.json`。子 agent 不得修改；若需变更，在交付说明中提出，由主控改。

## 5. 共享数据契约

字段统一 camelCase；Rust DTO 使用 `#[serde(rename_all = "camelCase")]`。

### 5.1 配置

```ts
type ThemeMode = 'system' | 'light' | 'dark';
type Accent = 'aurora' | 'mint' | 'sunset' | 'rose' | 'ocean';

interface AppConfig {
  version: 1;
  activeWorkspaceId: string | null;
  theme: { mode: ThemeMode; accent: Accent; glass: number; aurora: boolean; motion: boolean };
  request: { timeoutMs: number; followRedirects: boolean; maxRedirects: number; verifyTls: boolean };
  ui: {
    sidebarWidth: number;          // 240–420
    split: number;                 // request 面板占比 0.3–0.7
    tabs: Record<string, { open: string[]; active: string | null }>;
    lastFolderId: string | null;   // 新请求默认落到的文件夹
    treeExpanded: Record<string, string[]>;        // workspaceId -> 展开的文件夹 id
    hiddenCaseFolderIds: Record<string, string[]>; // workspaceId -> 隐藏了请求的文件夹 id
    pinnedNodeIds: Record<string, string[]>;       // workspaceId -> 收藏到树顶的请求/流程 id
    pinnedCollapsed: boolean;                      // 收藏区是否折叠
    activeEnvironmentIds: Record<string, string>; // 本机当前环境，不进 Git
  };
}
```

### 5.2 工作空间与树

```ts
interface WorkspaceMeta { id; name; slug; createdAt; activeEnvironmentId: string | null }
interface WorkspaceData { workspace: WorkspaceMeta; tree: TreeNode[]; environments: Environment[]; history: HistoryEntry[]; dataDir: string }

type TreeNode = FolderNode | RequestNode | FlowNode;
interface FolderNode   { type:'folder'; id; name; description; order; relPath; children: TreeNode[] }
interface RequestNode  { type:'request'; id; name; method; url; params; headers; body; auth; docs; order; createdAt; relPath }
interface FlowNode     { type:'flow'; id; name; steps: { requestId: string }[]; order; createdAt; relPath }
```

文件夹是唯一的容器节点：根级是文件夹列表，文件夹可任意嵌套，也可以直接放请求与流程；`description` 对所有文件夹可选（缺省为空串）。`CreateNodeInput.type` 只接受 `folder | request | flow`。

版本历史里的 `ChangeEntity.level` 取 `request | folder | project`，父容器名放在 `container`（根级为 `null`）。

### 5.3 请求

```ts
interface KeyValue { key: string; value: string; enabled: boolean; description?: string }
interface FormField extends KeyValue { type: 'text' | 'file'; filePath?: string; fileName?: string }
type BodyType = 'none' | 'json' | 'text' | 'xml' | 'x-www-form-urlencoded' | 'form-data' | 'binary';
interface RequestBody { type: BodyType; raw: string; form: FormField[]; filePath?: string; fileName?: string }
interface OAuth2Config { grantType:'authorization_code'|'client_credentials'|'refresh_token'|'password'; tokenUrl; authorizationUrl; clientId; clientSecret; scope; redirectUri; redirectPort; clientAuth:'client_secret_post'|'client_secret_basic' }
interface AuthConfig { type:'none'|'bearer'|'basic'|'apiKey'|'oauth2'; token; username; password; key; value; addTo:'header'|'query'; oauth2: OAuth2Config }
```

### 5.4 响应

```ts
interface HttpResponse {
  requestId: string;
  ok: boolean;
  status: number; statusText: string; httpVersion: string;
  headers: [string, string][];
  bodyText: string | null; bodyBase64: string | null;
  contentType: string | null;
  size: number; timeMs: number; headerTimeMs: number;
  finalUrl: string;
  truncated: boolean;
  cookies: string[];                       // 原始 Set-Cookie
  cookieJar: CookieJarReport | null;       // scope / sent / hops / writes / persisted / truncated / error
  error: { kind: 'network'|'timeout'|'cancelled'|'invalid'; message: string } | null;
}

interface CookieJarReport {
  scope: string;                    // ws_xxx | ephemeral | off
  sent: string | null;              // 首跳实际发送的 Cookie 头
  secretNames: string[];
  hops: { url: string; status: number; cookieHeader: string | null; setCookieCount: number; redirected: boolean }[];
  writes: { name: string; domain: string; path: string; action: 'stored'|'updated'|'removed'|'rejected'; reason: string | null }[];
  persisted: boolean;
  truncated: boolean;
  error: string | null;
}
```

### 5.5 Git

每个工作区目录（`~/.yame/workspaces/<slug>`）是一个独立仓库；`~/.yame` 本身不是仓库。快照、历史、恢复、分支、远端、备份、更新全部以 `workspaceId` 为边界，命令不会跨工作区。

```ts
interface RemoteStatus {
  configured: boolean;
  remote: string | null;
  remoteUrl: string | null;
  branch: string | null;
  upstream: string | null;
  ahead: number; behind: number;
  lastBackup: string | null;
  error: string | null;
}
```

## 6. IPC 命令清单

下表按 `src-tauri/src/lib.rs` 的 `generate_handler!` 顺序排列，新增命令必须同时改两处。

| 命令 | 说明 | 模块 |
| --- | --- | --- |
| `bootstrap` | 初始化 + 返回 config/workspaces/activeWorkspace | 主控/01 |
| `patch_config` | 深合并配置 | 01 |
| `set_app_icon` | 按 `config.appIcon` 切换运行中的 Dock 图标（非 macOS 空操作） | 04 |
| `import_background` / `read_background` / `remove_background` | 自定义背景：复制图片进 `backgrounds/` / 读回字节 / 删除文件 | 04 |
| `load_workspace` | 读取一个工作空间完整数据 | 01 |
| `create_workspace` / `rename_workspace` / `delete_workspace` / `move_workspace` / `set_active_workspace` | 工作空间；`move_workspace` 调整 `ws list` 顺序 | 01 |
| `save_workspace_hooks` | 保存工作区级钩子 | 12 |
| `create_node` / `update_request` / `update_flow` / `rename_node` / `delete_node` / `move_node` | 树；`update_flow` 更新流程名称与步骤（见模块 16） | 01/16 |
| `duplicate_request` / `duplicate_flow` | 复制节点到原节点正下方并自动打开 | 05 |
| `save_environment` / `set_environment_variables` / `delete_environment` / `set_active_environment` | 环境；`save_environment` 保存整份快照（`force` 用于冲突弹窗覆盖），`set_environment_variables` 按 key 增量写入，不覆盖未提及的变量 | 01 |
| `add_history` / `read_history_snapshot` / `clear_history` | 历史与响应快照 | 01 |
| `import_project` | 解析 Apifox / Postman / OpenAPI / Swagger 文件并写入工作区 | 13 |
| `list_cookies` / `save_cookie` / `delete_cookies` / `clear_cookies` / `preview_cookie_header` | Cookie jar 列表 / 写入 / 删除 / 清空（可按 domain） / 预览某 URL 将发送的 `Cookie` 头 | 01/08 |
| `send_request` / `cancel_request` | HTTP | 02 |
| `save_export_file` | Rust 侧弹保存对话框并写入响应 | 02 |
| `write_dev_export` | QA 管道写 `YAME_EXPORT` 固定路径 | 02 |
| `run_script_hook` | 执行一个 `script` 钩子（内嵌 QuickJS 沙箱，5 秒 / 64 MiB 上限） | 12 |
| `oauth_authorize` / `oauth_exchange` / `oauth_refresh` / `oauth_ensure_token` / `oauth_token_status` / `oauth_cancel` | OAuth 2.0 授权码（PKCE S256）/ 令牌交换 / 刷新 / 发送前续期 / 缓存状态 / 取消授权 | OAuth |
| `version_changes` / `version_sensitive` / `version_commit` | 当前工作区变更与快照 | 03 |
| `version_snapshots` / `version_snapshot_detail` / `version_entity_diff` | 历史与字段 diff | 03 |
| `version_restore_preview` / `version_restore_file` / `version_restore` | 恢复 | 03 |
| `version_remote_status` / `version_set_remote` | 当前工作区远端 | 03 |
| `version_update_preview` / `version_apply_update` | 当前工作区获取远端更新 | 03 |
| `version_push` | 备份到远端 | 03 |
| `version_branches` / `version_switch_branch` | 当前工作区分支列表与切换 | 03 |
| `update_check` / `update_download` / `update_cancel` / `update_install` / `update_restart` | 检查、下载（发出 `yame://update-progress` 进度事件）、取消并保留 `.part` 续传、安装更新并重启 | 08 |
| `update_notes` / `update_menu_state` | 读缓存或拉取并缓存更新日志 markdown；按更新阶段改写 Yame 菜单里 `check-update` 项的文案与可用状态 | 08 |
| `agent_status` / `install_cli` / `uninstall_cli` / `install_skill` / `uninstall_skill` | agent 集成：CLI 与 skill 的安装状态 | 08/14 |
| `dev_flags` | 读取 `YAME_*` QA 环境变量，供 E2E 驱动初始界面状态 | 主控/10 |

所有命令返回 `Result<T, String>`；错误字符串直接面向用户，禁止 panic。涉及文件、Git 或网络 I/O 的命令必须声明为异步执行（`async fn` 或 `#[tauri::command(async)]`），避免占用 WebView IPC 所在的主线程。

## 7. 视觉与交互基线

- 以 `prototype/index.html` 为视觉参照：深色极光、紫色 / 青色玻璃、20px 大圆角、发丝描边、方法色。
- 功能层（rail / sidebar / tabs / palette / settings）玻璃化；内容层（请求、响应卡片）使用厚材质。
- 字号：UI 11–13px，代码 12.5px；macOS 桌面最小点击区 28×28，工具栏按钮 26–30px。
- 动效：160–320ms；Reduce Motion 时关闭漂移、位移与 spring。
- 所有 icon-only 按钮必须有 `aria-label` 与 `title`。
- 焦点可见：`outline: 2px solid var(--accent-2)`，键盘全部可达。
- 空状态、加载态、错误态必须设计；不允许空白面板。

## 8. 主题 token（冻结，见 `tokens.css`）

- 深色底：`#08080f`，面板 `rgba(16,16,28,.66)`，线 `rgba(255,255,255,.09)`。
- 浅色底：`#f4f4fa`，面板 `rgba(255,255,255,.82)`，线 `rgba(20,18,40,.10)`。
- 极光：`#8B7BFF`、`#5FD8FF`、`#7EE7A8`、`#FF6BCB`。
- 方法色：GET `#7FE6FF`、POST `#8EF0B0`、PUT `#FFD47E`、PATCH `#D7A8FF`、DELETE `#FF9DAA`。
- 字体：系统字体；等宽 `SF Mono / ui-monospace`。

## 9. 构建与验证

```bash
npm install
npm run build            # tsc --noEmit + vite build
npm run tauri:dev        # 开发窗口
npm run tauri:build      # 产物 .app（验收用）
```

- Rust：`cargo check` / `cargo test`（在 `src-tauri`）。
- 数据目录测试：可用 `YAME_HOME=/tmp/yame-test` 隔离（Rust 读取该环境变量）。
- 最终交付：源码、`docs/`、`prototype/`、可运行 `.app`、截图、README。