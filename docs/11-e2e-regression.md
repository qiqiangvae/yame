# Public API Lab · E2E 回归

把实际导入的 **Public API Lab** 文件夹（fixture 里是根级文件夹 `tree/public-apis/`）作为可重复执行的端到端回归 fixture。测试走真实链路：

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
| `e2e/fixtures/home-template/` | 隔离的 `YAME_HOME` 模板：`config.yaml` + `workspaces/public-api-lab`（32 个请求、5 条流程：4 条示例链路 + 1 条断言失败负例） |
| `e2e/cases.json` | 24 个 case 的期望值（状态码、body 标记、content-type、大小、timeout、redirect 覆盖、期望失败的断言） |
| `src-tauri/src/e2e.rs` | 文件驱动测试：复制 fixture、启动真实存储、执行、评估断言、跑流程、写历史、提交 Git |
| `scripts/e2e.mjs` | `npm run test:e2e` 入口 |
| `scripts/cli-api-e2e.mjs` | `npm run test:cli:api`：用同一份 `cases.json` 驱动 `yame-cli run` |
| `src-tauri/src/http.rs` → `public_api_matrix` | 更底层的 24 个引擎 case（multipart / deflate / Set-Cookie / DNS 失败等） |

## 运行

```bash
npm run test:e2e             # 文件驱动 e2e，24 个 case + 5 条流程
npm run test:cli:api         # 同一份 cases.json 走 yame-cli run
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
- 流程：fixture 里全部 5 条流程自动执行，在单请求 case 之后用同一 workspace/环境跑
  - 4 条示例链路（httpbin UUID / Bearer、GitHub → httpbin、JSONPlaceholder）：整条 `ok`、每步 `ok`、每步启用的断言全过
  - 1 条负例 `flow_assertion_failure`：第 0 步因断言 `ast_e2e_fail` 失败而 `failed`，后续步骤 `skipped`（验证断言失败即停）
- 断言：Public API Lab 请求附带响应断言（共 24 个 case）
  - e2e 回归对每个无传输错误的 case 评估断言（`assertions::evaluate_all`，与 CLI `run` 同一路径），任何启用断言非 `ok` 即 case 失败；传输错误的 case（如 timeout）不评估断言
  - 负例 `req_httpbin_assert_fail`（一条 200 断言通过、一条 201 断言故意失败）用 `expectAssertionFailure` 校验：指定断言必须 `failed`，其余启用断言必须 `ok`
  - `npm run test:cli:api` 走 `yame-cli run`，同样校验断言，负例要求退出码非 0 且失败断言被报出
- 存储：history 落盘数量校验（失败断言的运行同样写历史）
- Git：工作区仓库真实初始化后的手动提交校验

## 新增 case

1. 在 `e2e/fixtures/home-template/workspaces/public-api-lab/` 里新增请求（使用稳定公开 API）。
2. 在 `e2e/cases.json` 增加一项，至少包含 `id` 和 `name`，按需添加
   `expectStatus` / `contains` / `contentTypePrefix` / `minSize` / `expectErrorKind` /
   `timeoutMs` / `followRedirects` / `expectAssertionFailure`。
   - `expectAssertionFailure`：断言 id（找不到时按断言名匹配）说明“这一条要失败”。
     适用于故意让断言失败的负例：该断言必须 `failed`，请求里其余启用断言必须 `ok`，
     响应字段（`expectStatus` / `contains` 等）照常校验。CLI 侧对应的 case 期望非零退出码。
3. 本地跑 `npm run test:e2e` 确认。

公开 API 受网络与第三方限流影响；优先选择无 key、稳定的接口，并保持 `id` 稳定。
UI 级回归不包含在本套件内：界面通过 `docs/screenshots/` 与真实窗口截图验收；
本套件专注本地数据 → 引擎 → 历史 → Git 的完整链路。