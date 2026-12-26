# Public API Lab · E2E 回归

把实际导入的 **Public API Lab** 集合作为可重复执行的端到端回归 fixture。测试走真实链路：

```
YAML fixture
  → storage::init / bootstrap      （数据目录、环境、树）
  → 环境变量替换 + Auth 注入         （与前端 wire builder 的语义一致）
  → http::execute                  （真实 reqwest 网络请求）
  → storage::record_send           （真实历史与响应快照写入）
  → git::commit                    （当前工作区仓库的真实 Git 提交）
```

它不是 mock，也不是只测 HTTP 函数：每个 case 都从 workspace YAML 读取请求定义，执行后写入历史并验证持久化，最后验证 Git 提交成功。

## 文件

| 路径 | 作用 |
| --- | --- |
| `e2e/fixtures/home-template/` | 隔离的 `YAME_HOME` 模板：`config.yaml` + `workspaces/public-api-lab`（含 4 条示例流程） |
| `e2e/cases.json` | 23 个 case 的期望值（状态码、body 标记、content-type、大小、timeout、redirect 覆盖） |
| `src-tauri/src/e2e.rs` | 文件驱动测试：复制 fixture、启动真实存储、执行、写历史、提交 Git |
| `scripts/e2e.mjs` | `npm run test:e2e` 入口 |
| `src-tauri/src/http.rs` → `public_api_matrix` | 更底层的 24 个引擎 case（multipart / deflate / Set-Cookie / DNS 失败等） |

## 运行

```bash
npm run test:e2e             # 文件驱动 e2e，23 个 case
npm run test:e2e -- --matrix # HTTP 引擎矩阵，24 个 case
```

或直接：

```bash
cd src-tauri
cargo test --lib public_api_regression -- --ignored --nocapture
cargo test --lib public_api_matrix -- --ignored --nocapture
```

测试使用 `/tmp/yame-e2e-*` 隔离数据目录，不读写 `~/.yame`。设置 `YAME_E2E_KEEP=1` 可保留临时目录用于排查。

## 覆盖

- JSONPlaceholder：GET、query、POST、PUT、PATCH、DELETE、404、1 MB 大响应
- httpbin：query + header、POST JSON、URL-encoded form、Bearer、Basic、重定向跟随/关闭、
  gzip、binary image、418、慢接口、timeout
- GitHub API：公开仓库信息
- Open-Meteo：公开天气 API
- Cat Fact Ninja：公开 JSON API（替代已不稳定的 Dog CEO）
- 流程：4 条示例链路（httpbin UUID / Bearer、GitHub → httpbin、JSONPlaceholder），可用 `yame-cli flow run` 直接执行
- 断言：Public API Lab 请求附带响应断言，单请求与流程/CLI 运行都会评估
- 存储：history 落盘数量校验
- Git：工作区仓库真实初始化后的手动提交校验

## 新增 case

1. 在 `e2e/fixtures/home-template/workspaces/public-api-lab/` 里新增请求（使用稳定公开 API）。
2. 在 `e2e/cases.json` 增加一项，至少包含 `id` 和 `name`，按需添加
   `expectStatus` / `contains` / `contentTypePrefix` / `minSize` / `expectErrorKind` /
   `timeoutMs` / `followRedirects`。
3. 本地跑 `npm run test:e2e` 确认。

公开 API 受网络与第三方限流影响；优先选择无 key、稳定的接口，并保持 `id` 稳定。
UI 级回归不包含在本套件内：界面通过 `docs/screenshots/` 与真实窗口截图验收；
本套件专注本地数据 → 引擎 → 历史 → Git 的完整链路。