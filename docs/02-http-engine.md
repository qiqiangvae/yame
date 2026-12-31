# 模块 02 · REST 请求引擎

**Owner**：Rust 子 agent B
**文件**：`src-tauri/src/http.rs`、`src-tauri/src/commands/http.rs`（含响应另存的保存对话框）
**依赖**：`models.rs`、`state.rs`（冻结）

## 1. 职责

接收前端已经完成环境替换 / Params 合并 / Auth 注入的「最终请求」，用 reqwest 执行，返回结构化响应。必须支持取消、超时、重定向、TLS 校验开关、压缩、字符集解码、二进制、form-data 文件。

前端负责：`{{var}}` 替换、query 合并、Bearer/Basic/API-Key/OAuth2 注入、Content-Type 默认值。OAuth 2.0 的 token 交换与续期由 Rust 后端完成，前端在构建 wire request 前通过 `oauth_ensure_token` 取得有效 access token。token 响应默认读顶层 `access_token` / `refresh_token` / `token_type` / `expires_in`；配置了 `accessTokenPath` 等字段时按 JSON Path 取第一个命中值，`expires_in` 兼容数字与字符串数字，`token_type` 缺失按 `Bearer`。该解析同时服务请求认证与 `oauth` 钩子。续期时 refresh token 被令牌端点拒绝（4xx 且不是 429，响应带 `error` 字段，或 2xx 的 JSON 响应体里找不到配置的 access token 路径——这类网关会把 `{"code":401,"message":"…"}` 这类业务错误包在 200 里）就丢弃已存 token：`client_credentials` 随即改用客户端凭据重新取一枚，两次都失败时错误里同时给出两条原因；`authorization_code` 无法在后台重新授权，报错并提示重新授权；缺 access token 的错误会附上响应体前 240 字，方便看到服务端实际说了什么。网络错误、5xx、429 以及非 JSON 的 2xx 响应（HTML 错误页、空响应）视为暂时失败，保留已存 token 以便重试。
Rust 负责：网络执行与字节级处理。

## 2. 输入

```rust
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SendRequestInput {
    pub request_id: String,     // 用于取消；前端 uuid
    pub method: String,         // GET/POST/...
    pub url: String,
    pub headers: Vec<KeyValue>,
    pub body: WireBody,
    pub timeout_ms: u64,
    pub follow_redirects: bool,
    pub max_redirects: u32,
    pub verify_tls: bool,
}

pub struct WireBody {
    pub kind: String,           // none/json/text/xml/x-www-form-urlencoded/form-data/binary
    pub raw: Option<String>,
    pub form: Vec<FormField>,
    pub file_path: Option<String>,
}
```

- 只允许 `http` / `https`；其他 scheme 返回 `invalid`。
- header key 为空或 `enabled=false` 的忽略；同名 header 允许多个。
- 方法大写校验，非法回退 GET。

## 3. 请求构造

- `none`：无 body。
- `json` / `text` / `xml`：UTF-8 bytes；若未显式设置 Content-Type，按类型设置 `application/json` / `text/plain` / `application/xml`。
- `x-www-form-urlencoded`：对 enabled 的 text 字段使用 `url::form_urlencoded::Serializer` 编码；Content-Type 默认 `application/x-www-form-urlencoded`。
- `form-data`：`reqwest::multipart::Form`；text 字段 → text part；file 字段读取本地文件（路径不存在返回可读错误），文件名取文件名。让 reqwest 自动生成 boundary；不要手写 Content-Type。
- `binary`：读取 `body.file_path` 为 bytes；未设置 Content-Type 时用 `mime_guess` 推断。
- 前端若设置了 Content-Type，尊重前端，不覆盖。

## 4. 执行

- 超时取值：构建 wire 请求时解析 `timeout_ms`——请求文件的显式 `timeoutMs` 覆盖全局 `config.request.timeoutMs`，不填 / null / 0 一律继承全局；CLI `--timeout` 最优先。显式值同样受下面的 1000–300000 ms 夹取，可放大也可收紧。前端构建在 `src/lib/wire.ts`，CLI / 流程 / e2e 构建在 `src-tauri/src/wire.rs`。
- 两处插值共用同一套 `{{...}}` 语义：先看 `$` 生成器命名空间，再看环境 / 临时变量。生成器的语法、默认值与参数错误见 `skills/yame-cli/references/generators.md`。
- `reqwest::Client` 按传输配置缓存复用（key 为 `follow_redirects` / `max_redirects` / `verify_tls`），保留连接池、DNS 缓存和 TLS 会话；超时按请求设置：
  - `RequestBuilder::timeout(Duration::from_millis(timeout_ms.clamp(1000, 300_000)))`
  - `danger_accept_invalid_certs(!verify_tls)`
  - `redirect(Policy::limited(max_redirects))` 或 `Policy::none()`
  - 不启用 reqwest 自带的 cookie store；Cookie Jar 由 `src-tauri/src/cookies.rs` 在工作区范围内自行匹配与拼装，见下方「Cookie Jar」。
  - User-Agent 默认 `Yame/0.1`（若用户未设置）。
  - 代理：所有出站 client（请求引擎、OAuth、更新下载）都经 `src-tauri/src/proxy.rs::configure` 构建。环境变量的代理（`HTTPS_PROXY` / `HTTP_PROXY` / `ALL_PROXY`，大小写均可，及 `NO_PROXY`）优先，由 reqwest 自己读取；都没设时读取 macOS 系统代理（SCDynamicStore 的 HTTP / HTTPS host 与 port），并把系统例外列表和 loopback（`localhost`、`127.0.0.1`、`::1`）、私有网段（`10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`）、`.local` 合成 `no_proxy`，所以 localhost 与局域网请求永远直连。不启用 reqwest 的 `system-proxy` 特性：它的 macOS 匹配器不读例外列表，会把 localhost 也送去代理。更新下载 client 另设 15 秒 connect timeout（否则直连被阻断时会卡到 30 分钟总超时）。
- 请求体/上传文件的读取与编码是阻塞 I/O，放到 blocking 线程池执行；响应体按 `Content-Length` 预分配缓冲区（上限 10 MiB）。
- 取消：`AppState` 持有 `Mutex<HashMap<String, CancellationToken>>`（`tokio_util`）。命令开始时插入 token，`tokio::select!` 等待请求或 token cancelled；取消时映射为 `cancelled` 错误；结束后移除。
- 计时：
  - `header_time_ms`：从开始到收到响应头；
  - `time_ms`：从开始到读完 body。
  - 无 DNS / TLS 分阶段数据，UI 不得伪造。
- 响应：
  - `status`, `status_text`, `http_version`（`HTTP/1.1` / `HTTP/2`）。
  - headers 保留重复项，顺序稳定；Set-Cookie 单独提取为 `cookies: string[]`。
  - body：读取 bytes；`content-type` 的 charset 决定 `encoding_rs` 解码；默认 UTF-8，失败用 lossy。
  - 文本型（text/*、json、xml、javascript、x-www-form-urlencoded、svg）→ `body_text`；没有 `Content-Type` 时，合法 UTF-8 且不含 NUL 字节的 body 也按文本进 `body_text`（部分网关的错误响应省略该头）；其余 → `body_base64`。
  - 上限 10 MiB：超出截断并 `truncated: true`；图片 / PDF 等二进制同样限制。
  - `size` 为实际接收字节数（reqwest 解压后）；`content_type` 原样。
  - `final_url` 取 `response.url()`。
- Cookie Jar（工作区级）：
  - 请求 `useCookieJar: false` 或已带 enabled 的 `Cookie` 头时整个请求绕过 jar，既不发送也不记录。
  - 发送前按 RFC 6265 匹配：domain（host-only / 子域）、path、过期时间、`Secure`（HTTPS，或 http 下的 `localhost` / `127.0.0.1`）；路径长者优先、同长时创建早者优先，用 `; ` 拼成一条 `Cookie` 头。总长超过 `config.cookies.maxHeaderBytes`（默认 8192）时截断并标 `truncated`。
  - 请求链的每一跳（含重定向，以及 CLI 流程 / 钩子里的 `request` 子请求）都捕获 `Set-Cookie`：`Max-Age` 优先于 `Expires`，`Max-Age <= 0` 删除；同名同 domain 同 path 覆盖并保留原 `createdAt`。`Domain` 与当前 host 不匹配、裸 TLD、超长（4096 字节）、非法内容或头里不允许的字符一律拒收，在 `CookieJarReport.writes` 里记 `rejected` 与原因。
  - 链结束后合并回磁盘：重读磁盘 jar、套用本链写入与删除、原子写回；整段在同一把全局锁内，不做基线校验（见 [模块 01 · 存储](01-storage.md) §3.5）。写入失败不影响本次响应，但 `persisted: false` 并带 `error`。
  - `HttpResponse.cookieJar` 汇报 `scope`（`ws_xxx` / `ephemeral` / `off`）、首跳 `sent` 与需掩码的 `secretNames`、每跳 `hops`、`writes`、`persisted` / `truncated` / `error`；UI 据此解释某条 cookie 为什么被发送、保存或跳过。
  - 会话策略 `config.cookies.sessionPolicy`：`keep` 保留会话 cookie；`clearOnQuit` 在应用启动时删除所有没有 `expiresAt` 的 cookie。
- 错误映射：
  - timeout → `{kind:"timeout", message:"Request timed out (30s)"}`，括号内是本次实际生效的超时秒数
  - cancelled → `{kind:"cancelled", message:"请求已取消"}`
  - builder/connect/dns/tls → `{kind:"network", message}`（附底层错误信息）
  - invalid URL / scheme → `{kind:"invalid", message:"URL 无效..."}`
  - 错误时仍返回 `HttpResponse`，status 0、headers 空，便于 UI 统一处理。
  - 不允许 panic；请求体构造错误（文件不存在等）返回 `invalid`。

## 5. 文件保存

`save_export_file(default_name, filter_name, extensions, contents, is_base64)`：
- Rust 侧弹出保存对话框，用户选择路径后写入；WebView 不接触任意文件路径。
- 若 `is_base64`，base64 解码后写 bytes；否则 UTF-8 写入。
- 原子写；返回是否保存（取消返回 `false`）；错误可读。
- `write_dev_export(contents)` 仅供 QA 管道使用，只写入进程环境变量 `YAME_EXPORT` 指定的路径。

## 6. 前端约定（供 UI 模块使用）

- 发送前调用 `buildWireRequest()`（`src/lib/wire.ts`），负责：
  1. 环境变量替换（URL / headers / params / body / auth）；缺失变量保留 `{{name}}` 并在 UI 警告，不阻止发送。以 `$` 开头的占位走内置生成器，优先于同名变量；每次出现重新生成，断言里的同名生成器不保证等于请求里那次。参数错误或未知生成器与缺失变量同等处理：占位原样发出、计入警告，不影响退出码。
  2. URL 合并 enabled params。
  3. 注入 auth：Bearer → `Authorization: Bearer <token>`；Basic → base64；API Key → header 或 query；OAuth 2.0 → `Authorization: Bearer <access_token>`（token 已由后端缓存/续期，不落请求 YAML）。
- 响应进入 store 的 `responses[requestId]`；取消按钮调用 `cancel_request(requestId)`。
- 发送按钮 loading 期间禁止同一请求重复发送；切换标签不打断请求。

## 7. 验收

- GET https://httpbin.org/get、POST json、form-urlencoded、multipart 文件、binary、超时、取消、重定向、自签证书开关全部可用。
- 中文 / gzip / br 响应正确显示；图片响应显示预览；10MB 截断标记。
- 取消后 Rust 不泄漏 token；并发两个请求互不影响。
- 单元测试：body 构造（JSON / form / urlencoded）、错误映射、文本判定；文件读取失败。
- `cargo check` 通过。