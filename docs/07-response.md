# 模块 07 · 响应面板

**Owner**：前端子 agent G
**文件**：`src/components/response/*`、`src/components/compare/*`、`src/lib/textDiff.ts`、`src/styles/response.css`、`src/styles/compare.css`
**冻结**：store / types / api / ui primitives（含 CodeArea）

## 1. 职责

展示当前标签的响应（成功 / 失败 / 加载 / 取消 / 空），包括状态、耗时、大小、Body、Headers、Cookies、Timing、复制 / 另存 / 清空、二进制预览。不负责发送（模块 06 触发）。不负责历史列表（模块 05）。

## 2. 状态来源

- `store.responses[activeRequestId]`：
  ```ts
  { status: 'idle' | 'loading' | 'success' | 'error' | 'cancelled';
    response?: HttpResponse;
    startedAt?: number;
    sentRequest?: SendRequestInput; }
  ```
- 当前标签的请求快照（method / url）用于空状态展示。
- `sentRequest` 保存本次实际发送的解析后请求（变量已替换、含预请求钩子改动），供复制 cURL 使用；历史快照标签在加载快照时写入 `snapshot.request`。
- actions：`cancelRequest(id)`、`clearResponse(id)`、`saveResponse(id, path)`、`toast`。

## 3. 布局

- 卡片圆角 20，厚材质；位于请求面板下方。
- 与请求面板之间有 8px 拖拽条（`--split-gap`）：cursor row-resize，拖动更新 `config.ui.split`（0.3–0.7），双击恢复 0.46。拖拽条属于本模块，但作用于整体布局（通过 store.patchConfig）。
- 响应区有**两种高度**，由响应状态与该标签的折叠意图决定（详见 `design/request-response-empty-state.md`）：
  - **折叠条（41px）**：还没收到过任何响应时（首次进入）、以及用户手动折叠之后。细条只负责展开已有响应，**点它不会发送请求**（发送只走请求面板的发送按钮 / `⌘↵`）；未授予时它连按钮都不是。resizer 隐藏（`pointer-events: none`）——它此刻没有可描述的边界。
  - **展开**：loading / success / error / cancelled，以及「已授予 + 展开 + 无响应」的空态。高度仍是 `--split`。
  - 高度只在 `idle → loading` 时变化**一次**（41px → `--split`，`--dur-slow` + `--ease-layout`，单调收尾、冲不过目标）；响应到达不再改高度，读正文时面板不会自己动。`prefers-reduced-motion` 与 `[data-motion='reduced']` 下这次变化为 0ms。
  - 折叠意图按标签记忆，**仅存内存**，不写 `config.ui.split`、不落盘。
  - 拖拽到折叠阈值以下松手 = 折叠（`--split` 保留原值，不被污染）。
- Header（49px）：
  - 成功：绿色状态 pill `201 Created`（圆点 + 文本，非仅颜色）。
  - 4xx/5xx：红色 pill；3xx：琥珀；1xx/其它：中性。
  - 元信息 pill：`<182> ms`、`<1.34> KB`、`HTTP/2`；hover title 显示精确字节 / 毫秒。
  - 断言 pill（请求配置了启用的断言时）：全部通过显示通过数，否则显示失败条数；hover title 显示启用 / 通过 / 失败汇总。
  - 右侧：Pretty / Raw segmented、Copy、Copy cURL、Save、Clear（带 title/aria-label）。Copy cURL 在所有结果 tab、错误、取消与历史快照状态可用，取本次实际发送的 URL、headers、auth、body（含默认 Content-Type）；加载中沿用仅 Cancel，不显示 Copy cURL。
- Tabs（28px）：Body / Cookies (count) / Timing / Hooks (count) / Assertions (count) / Temp variables (count)。整条 tab 栏是共享的 `TabGroup`（`src/components/ui/TabGroup.tsx`），每个 tab 保留 `role=tab` 与 `aria-controls`，面板用 `aria-labelledby` 指回它。
  - 当前激活 tab 的下划线由 `TabGroup` 提供：切换时在两个 tab 之间滑动（Motion 共享 `layoutId`，220ms），减少动效时直接落到新位置。
  - 计数徽标沿用 `.count-pill`，激活 tab 上的配色与其它 tab 组一致。
- 内容区：
  - Body 模式：左侧 CodeArea（行号、JSON 高亮、可选 wrap）；右侧常驻 Details 栏（默认 360px，可在 220–640px 间拖动调整，双击拖拽条恢复默认）显示 Headers + Timing（沿用原型）。
  - Cookies 模式：表格 name / value / domain / path / expires / httpOnly / secure；Set-Cookie 原始行可复制。
  - Timing 模式：完整执行时间线（钩子 + 主请求）+ 每阶段数值；详情：最终 URL、HTTP 版本、开始时间。
  - Hooks 模式：本次执行的钩子清单、状态、耗时与详情。
  - Assertions 模式：`AssertionRunList`（`src/components/assertions/AssertionRunList.tsx`）——顶部一行摘要（启用 / 通过 / 失败条数，禁用时加一枚“n 条禁用”胶囊，右侧是“响应后钩子之后评估 · 只判断，不触发动作”），下面每条断言一行：状态图标、名称、完整表达式，右侧「实际 x = 期望 y」胶囊，失败时再加一行失败原因；失败条目在行下展开「期望 / 实际」并排对比，公共前后缀之外的部分高亮；禁用项显示「已禁用 · 未评估」。可编辑时失败条目带「用实际值」。结果来自响应后钩子之后的纯判断，不改变响应状态或历史。流程面板步骤详情的「断言」tab 用的是同一份列表，外观完全一致。
- Temp variables 模式：单请求钩子写入的临时变量（语义见 [模块 12 · 钩子](12-hooks.md) §5）。顶部说明“仅本次打开有效 · 切换环境或退出后清空 · 保存到环境才会写进环境文件”与「清空」；下面是一张表格，表头「变量名 / 值 / 操作」，每行显示变量名与值（secret 默认遮罩，可切换显示），操作列在悬停/聚焦时出现保存到环境、显示/隐藏、移除图标，已保存的行在操作列显示「已存」；空态给出引导文案。表格与流程面板的运行变量快照共用 `src/components/ui/VariableList.tsx`，沿用请求参数 / 请求头的 KV 表格结构（`.kv-table` / `.kv-head` / `.kv-row`，见 `src/styles/request.css`），两处数据来源不同。同一张表也出现在侧栏环境菜单的「临时变量」弹框（500px 级别宽度、底部清空与完成），弹框可随时打开，不依赖当前响应页签。
- 折叠条：未收到响应时只有请求目标胶囊 `POST {{baseUrl}}/v1/customers` + `⌘↵` 提示（**没有**「响应就绪后在此显示」这句占位文案），整条不可点、不发送；折叠前有过响应时携带摘要 `● 200 OK · 182 ms · 1.34 KB`（状态 pill 用状态色，耗时/大小在 < 1100px 收起，进 title）。条本体在已授予时是 `<button aria-expanded>`，点它展开；未授予时是静态 `<div>`。
- 空白（已授予、未折叠）：不再是一整块 EmptyState。上方是发送引导 + `⌘↵`，中部是**这条请求最近 3 次历史**（点击打开快照，无快照的条目禁用），下方是**URL 变量解析值**（secret 仍按掩码显示，缺失变量标灰）。底部回显方法与 URL。未授予的标签永远只有细条，不出现这块内容。
- 加载：header 显示 `Sending…` + elapsed（每 100ms 更新，组件本地 interval，卸载清理）；body 区域显示骨架或简洁 spinner；可 Cancel。
- 错误/取消：错误卡片显示 kind + message + 重试按钮；普通标签调用 `store.sendRequest(activeTabId)`，历史快照标签调用 `store.resendHistory`（快照文件缺失时改为重新读取）。取消显示中性提示 + 重新发送。

## 4. Body 展示

- `bodyText`：
  - 来源：`Content-Type` 为文本型，或响应没有 `Content-Type` 但 body 是合法 UTF-8 且不含 NUL（部分网关的错误响应省略该头，见 [模块 02 · HTTP 引擎](02-http-engine.md)）。
  - content-type 为 JSON 或文本可 parse JSON → Pretty 用格式化 JSON（2 空格）+ 高亮；Raw 显示原文。超过 1 MB 的文本不做 Pretty（同步 parse/stringify 会阻塞界面），只显示 Raw。
  - 文本：plain `<pre>`（CodeArea 只读模式，行号可关闭）。
  - XML/HTML：按文本显示（不做高亮，v1）。
- `bodyBase64`：
  - `image/*` → `<img src="data:...">`，棋盘格背景，最大宽高 100%，可点击打开？v1 只预览。
  - `application/pdf` → 提示“Binary response” + Save 按钮（不做内嵌 PDF）。
  - 其它 → 十六进制/大小提示 + Save。
- `truncated: true` → 顶部黄色提示条 `Response truncated at 10 MB`。
- 大文本：CodeArea 虚拟化不要求；限制高度与滚动。10MB 文本渲染可能卡顿，先用 `content-visibility` / 只渲染前 1MB？Rust 已截断；仍需注意。使用 `<pre>` 显示，避免逐行 React 节点爆炸（行号可仅对 ≤ 5000 行显示）。
- 正文查找：查找条在正文代码区右上角那颗悬浮药丸里，规则见 [docs/15-ui-design.md](15-ui-design.md) 4.9。响应侧只额外约定搜索对象是**当前显示的文本**——Pretty 与 Raw 各自按屏幕上那份内容匹配，切换模式后计数按新文本重算。
- 复制：复制当前显示文本（Pretty 后），toast；二进制无复制。
- Save：调用 `api.saveExportFile(defaultName, filterName, extensions, content, isBase64)`；Rust 侧弹出保存对话框（默认文件名 `response-<status>-<timestamp>.json/.txt/.bin`）并原子写入，路径不经过 WebView。
- Clear：清空当前响应状态（不删除历史）**并把该标签折叠成细条**——用户点清除的意图就是要回请求区的空间；历史快照标签不显示清空，关闭标签即释放内存。
- 折叠入口：响应头最左侧的 chevron（`aria-expanded` / `aria-controls`），成功、失败、取消态均可用；加载中不提供折叠。

## 5. Headers 与 Cookies

- Details 栏顶部用 `响应头 / 请求头` 分段切换展示两组 headers 并带各自数量，默认响应头；请求头取本次实际发送的 `sentRequest.headers`（历史快照取 `snapshot.request.headers`），无发送请求时禁用请求头切换。
- Headers 保留重复项；每行 key（`9.5px` mono 三级）+ value（`10.5px` 二级，单行省略，title 完整）；点击复制单条并按当前分组提示“已复制响应头 / 已复制请求头”。
- 可切换 `Raw` 查看完整 headers 文本？v1 Details 足够；不额外做。
- Cookies：解析 `headers` 中所有 `set-cookie`；字段解析容错；无 cookies 显示空状态。
- Cookie Jar 状态：`response.cookieJar` 存在时，表格首列按 `writes` 给每条 cookie 标存储结果（stored / updated / removed / rejected 及拒收原因）；表格上方汇总本次新增、更新与被忽略的数量，并给 `View Cookie Jar` 入口。`scope: 'off'` 时说明本次因开关关闭或手工 `Cookie` 头而未使用 jar；`persisted: false` 时提示「只在内存里、未能写盘」及错误。没有可展示的写入时不显示汇总条。
- Headers 数量 tab 不单独存在（常驻 Details），避免与原型不一致；Cookies 计数使用解析数量。

## 6. Timing

真实数据只有：
- `headerTimeMs`（Waiting / 首字节前）
- `timeMs - headerTimeMs`（Download）
- 主请求总耗时。
不显示 DNS / TLS 分项（Rust 不提供）；UI 不得伪造。

钩子耗时来自 `store.hookRuns[requestId]` 的 `durationMs`，`pre` / `post` 分别累加；跳过（`skipped`）的钩子不占时间、不显示。

Timing tab 展示完整执行时间线：
- 分段条与图例：请求前钩子、等待、下载、响应后钩子；总时间 = 四段之和。
- 行列表按执行顺序分组：`请求前钩子 → 请求 → 响应后钩子 → 总计`；每个钩子单独一行（名称 + 类型标签 + 耗时），条宽按占总时间比例。
- 没有钩子时退化为等待 / 下载 / 总计三行。
- 复制耗时包含钩子分段；无钩子时与旧格式一致。

Details 栏的简版 Timing 只展示主请求的等待 / 下载 / 总耗时，不展开钩子。
- 可显示 `finalUrl`（重定向后）与 `HTTP/2`。
- `request` 时间线：发送开始 → headers → 完成。

## 7. 交互与样式

- 状态 pill、方法色、状态色使用 token；错误红 `--danger`。
- Header/Details 字体与原型一致；深/浅主题适配。
- 所有按钮 28×28 命中区；键盘可达；Copy/Save 有 toast。
- resize split 时两侧内容不溢出；Details 左边缘可横向拖动调整宽度，宽度写入 `config.ui.responseDetailsWidth`，窄窗口（< 1100px）下以浮层显示并复用该宽度（不显示拖拽条）。
- reduce motion：加载 spinner 仍可（低强度），骨架渐隐关闭。

## 8. 快照对比

- 入口在历史侧栏的右键菜单：先「对比快照」选基准 A，再对另一条记录「与 A 对比」；只对比响应正文，请求差异仍在各自的快照标签里看。
- 侧栏选中基准后行尾显示 `A` 徽标，底部基准条列出时间与下一步提示，可取消；基准不写入 store，离开 History 即失效。
- 点击对比后串行调用两次 `read_history_snapshot`（先 A 后 B），面板先显示加载态；任一文件缺失或读取失败显示错误与重试。对比状态是内存里的 `snapshotCompare`，不落盘；切换工作区或清空历史即关闭，进行中的读取用序号作废。
- 文本来源是 `response.bodyText`；任一侧是二进制（`bodyBase64` 且无 `bodyText`）时面板只提示无法并排对比。
- **规范化口径（本节是唯一事实来源）**：两侧都能按 JSON 解析、且各自不超过 1 MB（1 048 576 个 UTF-16 码元）时，先规范化再逐行比较——对象键递归排序、2 空格缩进、数字按 JSON 数值语义（`1.0` 与 `1`、`1e2` 与 `100`、`0.10` 与 `0.1` 相同；超出 ±2^53 的整数与 |x| ≥ 1e21 的浮点例外，各按语言的数字格式化）。因此重新格式化、键序变化判为零差异。任一侧不是 JSON，或任一侧超过 1 MB，则按原文逐行比较、不做格式化（界面在面板顶部提示实际大小与 Raw 降级，CLI 在 stderr 说明）。行尾 `\r\n` 与 `\r` 都当作换行。
- 这套口径有两份实现：界面 `src/lib/textDiff.ts`，CLI `src-tauri/src/text_diff.rs`（`history diff`）。跨语言无法共享代码，两者跑同一份语料 `e2e/parity/cases.json` 的 `diff` 段（同一批正文对 + 期望的 `canonical` / `raw` / `same` 与新增、删除、未变行数），口径漂移由语料暴露，不允许靠注释对齐。
- 行级三态：未变 / 新增 / 删除；同一变更块内的删除与新增按顺序配对成并排行，剩余行单独占一侧。给出新增、删除、未变行数；零差异时只显示「两份正文一致」。
- 「忽略空白」按行匹配时去掉全部空白字符（显示不变），与 GNU `diff -w` 一致；交换按钮只交换显示与比较方向，不重新读文件。这个开关只有界面有，CLI 的 `history diff` 不提供。
- 大文本行用 `content-visibility: auto` 跳过屏外排版；纯函数 `src/lib/textDiff.ts` 先剥公共前后缀、再按唯一行锚点切块，块内才用 LCS，超出预算的块退化为整块删除 + 新增（`coarse`）。机制测试见 `e2e/text-diff.ts`。

## 9. 验收

- GET / POST / 4xx / 5xx / 网络错误 / 超时 / 取消 六种状态显示正确。
- JSON pretty/raw、wrap、复制、另存、清空正确；另存的文件内容与显示一致。
- ⌘F 查找：Pretty / Raw 计数与高亮一致，当前项可循坏切换并滚入视野；Esc 后高亮消失、滚动位置回到打开前；换行模式下高亮仍贴合折行后的文本。
- 图片响应预览；10MB 截断提示。
- Headers 重复项与 Cookies 解析正确；Timing 与总耗时一致（不伪造阶段）。
- 切换标签时每个响应互不串台；发送中切换回来仍是 loading。
- 快照对比：同一请求的两份快照显示新增 / 删除 / 未变三态与行数；同一内容经 JSON 重格式化或键序变化后判零差异；> 1 MB 走 Raw 降级并提示；对比自身零差异；二进制响应只提示不支持。
- 最小窗口与深浅主题下布局正常；无控制台错误。