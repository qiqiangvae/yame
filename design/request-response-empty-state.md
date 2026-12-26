# 设计评审：请求 / 响应面板的「空响应」空间浪费

> 分支依据：`main` @ `3b8238c`（0.7.0-beta.1）
> 评审对象：`src/App.tsx`（外壳 split）、`src/components/request/RequestPanel.tsx`、`src/components/response/ResponsePanel.tsx`、`src/styles/base.css`、`src/styles/response.css`、`src/styles/request.css`、`src/store.ts`
> 本文只做设计结论与改动清单，不含实现代码，未改动仓库。
> 静态原型：`prototype/response-empty-state.html`（可直接用浏览器打开，macOS 深/浅色均可切换）

---

## 0. 结论速览

| 项 | 结论 |
|---|---|
| 现状 | 响应区在 idle 态仍固定占 **≈54% 的工作区高度**（`--split: 0.46`），里面只有一个居中空状态卡片；请求面板被压到 **约 220px**，扣掉头部/URL 行/子标签后正文区只剩 **约 40px**。 |
| 最难受的场景 | ① 首次打开一个请求（改参数要看正文，正文几乎没有）；④ 手动「清除响应」后想继续调请求（空间被收回，但用户此刻只想改请求）。 |
| 推荐 | **方案 B「握手式折叠」**：idle/首次进入时响应区收缩成一条 41px 的细状态栏（发送后展开），empty 态的「引导内容」外提为轨道上的 ghost 发送 CTA；响应「来」的那一刻**先触发一次授予式展宽**，之后用户可以随时把面板压回细条（持久化），也可以 drag 展开。已有响应的面板关闭时仍保留一条**含状态摘要的细条**，不是白占空间。 |
| 分歧点 | 见 §5：**响应面板折叠后，用户是否还能从「细条」看到上一次响应的摘要**；以及**空态是否允许写入「最近一次历史」这类内容**。这两点涉及产品取舍（简洁程度 vs 可发现性），需要产品/用户拍板。 |

---

## 1. 现状诊断

### 1.1 当前排布方式（代码事实）

- `src/App.tsx` L396–406：请求与响应是上下两个 pane，中间一个 `PaneSplitter`：
  ```tsx
  <div className="panes" style={{ '--split': split }}>
    <div className="pane-request"><RequestPanel /></div>
    <PaneSplitter />
    <div className="pane-response"><ResponsePanel /></div>
  </div>
  ```
- `src/styles/base.css` L132–192：
  ```css
  .panes   { --split: 0.46; --split-gap: 8px; display: flex; flex-direction: column; }
  .pane-request  { flex: 0 0 calc((100% - var(--split-gap)) * var(--split)); min-height: 230px; }
  .pane-response { flex: 1 1 0; min-height: 200px; }
  .split-handle  { flex: 0 0 var(--split-gap); height: var(--split-gap); cursor: row-resize; }
  ```
- 拖拽逻辑在 `App.tsx` L26–70：拖动时直接改 DOM 的 `--split`（不重渲染），松手才 `patchConfig({ ui: { split } })`，**clamp 0.3–0.7**，双击恢复 0.46。默认值来自 `src/store.ts` L112 `split: 0.46`。
- 也就是说 split 是**与响应状态完全无关的纯几何量**，idle / loading / success / error 全部共用同一个 0.46。

### 1.2 「有没有响应」的状态来源

- `src/types.ts` L687–696：
  ```ts
  export type ResponseStatus = 'idle' | 'loading' | 'success' | 'error' | 'cancelled';
  export interface ResponseState {
    status: ResponseStatus;
    response?: HttpResponse;
    startedAt?: number;
    sentRequest?: SendRequestInput;
  }
  ```
- `store.responses[tabId]`（`store.ts` L199）是唯一真源；`store.sending[tabId]` 是冗余的布尔。
- `sendRequest()`（`store.ts` L1235 起）在发送瞬间把该 tab 写成 `{ status: 'loading', startedAt }`；`finishWith()` 再写成 success/error/cancelled。
- `clearResponse(id)`（`store.ts` L1725）**直接 delete `responses[id]`**，于是 `ResponseView` 的 `status` 回落到 `'idle'`，走到 L262 的提前返回分支。
- 结论：**"无响应" 完全可以用 `status === 'idle' || responses[tabId] === undefined` 表达，不需要新增状态字段。** 缺的是"用户是否希望把面板压小"这一**视图偏好**状态（下文 §3 会补）。

### 1.3 各状态的现状渲染

| 状态 | `ResponsePanel.tsx` 中的分支 | 视觉 |
|---|---|---|
| idle（无响应） | L262 `if (!responseState \|\| status === 'idle')` → `EmptyState`（玻璃 orb + "发送请求以查看响应" + method/URL 小条 + ⌘↵ 提示） | 占满整个响应 pane，**约 54% 工作区高度**，居中内容之外全是空白 |
| loading | L709 `ResponseLoading` + header `Sending…` + elapsed + Cancel | 占满响应 pane，骨架条铺满 |
| error | L452 `ResponseState tone="danger"` | 占满，但内容只有一张卡片 + 重试 |
| cancelled | L465 `ResponseState tone="neutral"` | 同上 |
| success | `response-result`，Body/Details 双侧 | 需要这个高度，合理 |

细节：**idle 分支连 `response-head`（49px 状态栏）都不渲染**，只渲染一个 `EmptyState`。所以"折叠成细条"这件事目前连一个可复用的头部都不存在，需要新建（或者复用 head 并把它变成可折叠的 title bar）。

### 1.4 相关既有约定

- `docs/07-response.md` §3 明确写着：6px 拖拽条、`config.ui.split` 0.3–0.7、双击 0.46、空白态用 EmptyState。**文档把 idle 态的空状态当成设计好的东西**，所以改动要先改这份文档的口径。
- `src/styles/ui.css` L646–690：`.empty-state` 是 `flex:1; justify-content:center`，**天生吃满父容器**；`compact` 变体只是减少 padding，不会收缩。这是"空态吃掉空间"的直接原因。
- 已有一个可参考的折叠范式：`FlowPanel` 的 `.flow-assert-pane.collapsed`（`assertions.css` L935，`FlowPanel.tsx` L802），做法是 `ChevronDown/ChevronRight` + `aria-expanded` + 头部保留常驻。**响应条应该沿用这个语言**，而不是发明新交互。
- 动效：`src/lib/motion.ts` 统一提供 `motionSec()/motionMs()/motionAllowed()`，`useExitPresence` 负责退场。已有 token：`--dur-fast 150ms / --dur-base 220ms / --dur-slow 300ms / --dur-exit 140ms`（`tokens.css` L19–29）。**折叠展开必须走 `motionSec()`，不能硬编码。**
- 已有一个"横向让位"的先例：`assertions.css` L5 `.pane-request:has(.assertions-panel) { flex-basis: calc(...max(--split, .58)) }`——用 CSS `:has()` 让请求面板在特定内容下自动变高。**这条思路可以复用**（让 `.panes` 根据 `data-response-state` 调整），但它也埋了一个坑：`--split` 与 `:has()` 的 max() 叠加会让拖拽条位置与手柄实际拖动位置不一致，改动时要一起收拾。
- `docs/06-tabs-request.md` L57 说"请求面板最小 260px"，与 `base.css` 的 `min-height: 230px` 已经不一致（文档漂移，顺手记一笔）。

### 1.5 空态到底浪费了多少

按默认值实测计算（以 macOS 常见窗口 1440×900、系统标题栏 28px 为例）：

```
window 900
− titlebar                        28
= 872
  TabBar (request.css .tabbar)    52
  StatusBar (shell.css, 26+6)     32
  workspace-main padding 底部      9
= 779   .panes 可用高度

.pane-request  = (779 − 8) × 0.46 = 354.7
.pane-response = 779 − 8 − 354.7  = 416.3   ← 空态白占 53.4%
```

再看 **354.7px 的请求面板里还剩多少正文**：

```
request-head     45   (request.css L313)
request-url-row  59   (38px 按钮 + 11+10 padding)
request-subtabs  37   (request.css L853)
= 141  → 正文区 213.7px
```

窗口贴近最小高度（tauri.conf `minHeight: 700`）时：

```
.panes ≈ 579 → request 262.7 → 正文 121.7px / response 308px 空态
```

**结论**：首屏时响应区约 **416px 的高度里，实际有信息量的像素是 0**；请求正文区在 213px 上下，JSON body 大约只能看到 8–10 行。在 700px 高的窗口里正文只剩 **~122px**（≈5 行），已经很难改一个嵌套 JSON。

### 1.6 最难受的四个场景（按痛感排序）

1. **首次打开一个已有请求（痛感最高，最高频）。** 用户来看的是"这个请求写了什么"，却要被一个 416px 的"发送请求以查看响应"挤成 213px。空态里那条 ⌘↵ 提示和 URL 回显，在 URL 输入框正上方 60px 处已经存在一次，是纯重复。
2. **用户手动「清除响应」之后（痛感次高）。** `Clear`（`ResponsePanel` L252）把 `responses[id]` 删掉，面板**弹回 54% 的空态**。用户的意图恰恰是"我要腾地方改请求"，结果系统把地方收回去了——这是**方向反了的反馈**。
3. **连续改参数重发。** 每次改完一个 query 参数、想看 body 的下一段，都要在 213px 里滚动。响应区是 416px，可用户此刻的注意力在请求侧。这是"两个面板同时抢空间、没有一个说了算"的典型症状。
4. **切换 tab 时。** 只有部分 tab 发过请求；切到一个没发过的 tab，同一个 54% 空间立刻变成空态；切回去又变回响应。**同一个窗口位置在"有用"和"没用"之间来回跳**，且 `ResponseView` 用 `key={activeTabId}` 整棵重挂载，空态每次都从零出现，观感是闪。

反过来说，**已经发过的 tab 其实没这个问题**——用户此时是"看响应"的心智，54% 是合适的。所以问题不是"响应区太大"，而是**"响应区没有跟随用户此刻的意图调整大小"**。

### 1.7 一个容易忽略的次要问题：loading 会抖动

`sendRequest` 立刻把响应写成 `loading`，此时如果采用任何"随状态改高度"的规则，loading 与 success 的固有高度不同（loading 有骨架但内容少），会**在 300ms 内连续跳两次高度**。这一点直接决定了方案能不能被接受，下文每个候选方案都必须回答。

---

## 2. 候选方案

三个方案都建立在同一个前提上：**响应区高度 = f(响应状态, 用户对该 tab 的显式意图)**，而不是一个全局常数。区别在于"空着的时候它到底该不该存在"。

---

### 方案 A：空态压缩为细状态栏 + 发送后展开（最小侵入）

**交互**

- `status === 'idle'` 时，`.pane-response` 高度收到 **41px**（`response-head` 的高度，`response.css` L32 现为 49px，可保留 49），内容只显示：
  `[PanelBottom 图标] 响应就绪后在此显示` + 右侧 `⌘↵ 发送`。
- 41px 的条**本身就是可点的**：点它（或点右边的 ⌘↵）就发送。它是一个"ghost 发送按钮"，不是装饰。
- `resizer` 在 idle 态**隐藏**（不可拖），因为它没有意义。
- 发送（`status → loading`）时，条**动画展开**到 `--split`（`--dur-slow 300ms`，`--ease-emphasized`）。
- error / cancelled 保持**展开**（用户需要看原因 + 重试按钮）。
- `clearResponse` 后回到 41px —— 与用户意图一致。
- 用户手动拖动 = 显式意图，记住；但有响应之后**不再自动收缩**，避免用户正在读 body 时面板突然缩。

**空间账**：idle 时 `.pane-request` = 779 − 8 − 41 = **730px**，正文区 ~589px（≈25 行 JSON）。相比现状 +375px。

**取舍**

- ✅ 改动最小：只动 `ResponsePanel` 的 idle 分支 + `base.css` 的一个 modifier 类 + `App` 传一个 `data-response-state`。
- ✅ 不动 split 的持久化语义，resizer 的核心逻辑零风险。
- ✅ loading/error/success 全部走现有 416px，**没有固有高度跳变**（只在 idle→loading 单次变化）。
- ❌ 只解决 idle。"清除响应后想改请求"解决了，但"已经有响应、想改请求"的场景（1.6 场景 3）**完全没解决**——用户仍然要在 213px 里挤。
- ❌ 空态里现在那些有信息量的东西（method + URL 回显、引导文案）被砍掉，只剩一句话。对完全的新手来说，可发现性略降（但 `⌘↵` 提示保留）。

---

### 方案 B（推荐）：握手式折叠 + 授予式展宽（Grant-on-first-response）

> 核心思路：**用户不该为「还没发生的事」先付费**，但也不该被锁在只有一条细线里。

**交互**

1. **首次进入一个无响应的 tab**：响应区 = 41px 细条（同上）。请求区独占。
2. **细条是空的，但它旁边有一个 ghost CTA。** 空态里的引导内容**从响应区搬到 split 轨道上**（见下）：悬浮在请求面板底部与细条之间的 8px 缝隙里，一条居中的 `⌘↵ 发送 · GET https://…` 胶囊，半透明，hover/focus 才实心。**发送按钮本来就是常驻的（`send-btn`，request.css L754），所以这个 ghost 是可选增强，不是必须品**——首版可以不做。
3. **按 ⌘↵ 或点发送 → 细条展开**到 `--split`（默认 0.46），展开与 loading 骨架同帧开始（骨架是"展开后的内容"，不是"另一次跳变"）。
4. **响应到达 = 一次性授予（grant）。** 系统把面板"给"用户，**并且这一 tab 从此记住"这里有响应"**。之后：
   - 用户**可以随时**把面板拖小，甚至拖到最小（拖到 < 120px 就吸附成 41px 细条）；
   - 细条在"已折叠但有响应"时**不是空的**——它显示 `● 200 OK · 182 ms · 1.34 KB`（即 `response-head` 的核心信息），点一下就重新展开；
   - 折叠状态**按 tab 记忆**（`Map<tabId, boolean>`，进程内，不落盘——见 §4 风险项）。
5. **切换 tab**：每个 tab 独立记住自己的折叠状态。发过响应的 tab 展开；没发过的是细条。**跨 tab 不做动画**（`key` 重挂载本来就是瞬时的，加会抖）。
6. **error / cancelled**：回到细条时摘要变红/灰（`● 超时 · 30.0 s`），既保留了"这条挂了"的信息，又不占空间。
7. **用户改参数后（"已有响应但又改了"）**：**不做任何自动收缩**。面板保持原样，只在响应头状态 pill 右侧加一个极轻的 `已过期` 标记（`response-head` 里新增一个 muted dot + 文案，由 store 里 `dirty` / 请求字段变更时间对比 `sentRequest` 得出，见 §4）。**不要**为了"提醒重发"而把面板缩起来——那是打断，不是帮助。

**空间账**：idle 时与方案 A 相同（正文 ~589px）。**关键差别**：有响应的 tab 在用户想改请求时也能一键压到 41px，把 375px 还给请求面板——这是方案 A 拿不到的收益。

**取舍**

- ✅ 覆盖全部四个场景，包括"已有响应想改请求"。
- ✅ "授予式"避免了最恶心的体验：用户在读 body 时面板不会自己变。
- ✅ 折叠条带摘要 → 折叠**不丢信息**，只丢像素。这是它优于"纯空条"的关键。
- ✅ 复用 `flow-assert-pane` 的 chevron + `aria-expanded` 语言，用户不用学新东西。
- ❌ 比 A 多一个状态（每 tab 的折叠意图），多一个"grant"时机判断，**多一处可能与 split 持久化打架的地方**。
- ❌ 折叠条在 41px 里要同时放状态 pill + 耗时 + 大小 + 展开箭头，窄窗口（< 1100px，已有 `windowNarrow` 判断）必须收敛成只留 pill + 箭头。
- ❌ ghost CTA（步骤 2）如果做，视觉上是新的东西，要单独审。

---

### 方案 C：不折叠，但让空态「有用」（内容派）

**交互**：响应区保持 416px 不动，把 `EmptyState` 换成真正有信息的内容：

- 顶部：`⌘↵ 发送` 的大号引导（现在已有）；
- 中部：**这条请求最近 5 次历史**（`store.data.history` 里 `requestId === 当前请求` 的条目，`HistoryEntry` 已有 `method/url/status/timeMs/size/at`，`types.ts` L444），点一下 `openHistorySnapshot(entry)`（`store.ts` L1893）直接看上次的响应；
- 底部：可变变量的提示（如果 URL 里有 `{{var}}`，把当前环境解析出的值列出来——目前 `missingVariables` 只报缺失，`VarRender.tsx` 已有解析能力）。

**取舍**

- ✅ 零布局风险，不碰 split / resizer / 动画，一天能上。
- ✅ 对"这个接口上周调过"的场景价值真实。
- ❌ **不解决核心问题**：用户抱怨的是"占据请求面板的空间"，这个方案反而肯定了这块空间是对的。用户改 JSON 时正文依旧只有 213px。
- ❌ 引入了"响应区放非响应的东西"的语义混乱，长期会变成杂物抽屉。
- ❌ 历史的可发现性本来在左侧 Sidebar 的"历史"标签（`HistoryList.tsx`）已经解决过一次，再放一处是重复入口。

**结论**：C 不能作为主方案，但 **C 的第 2、3 点应该作为 A/B 的补充**——当响应区被用户**手动拖大但仍是 idle** 时（即用户表达了"我要大响应区"），这时候显示历史/变量摘要才是有意义的。也就是"C 只在 B 的 granted 展开态里生效"，见 §3 落地项 F5。

---

### 三个方案的横向对比

| 维度 | A 细条 | B 握手式折叠（推荐） | C 内容派 |
|---|---|---|---|
| 首次打开正文高度 | 589px | 589px | 213px（不变） |
| 清除响应后 | 好 | 好 | 不变（差） |
| 有响应时想改请求 | **差（不解决）** | 好（手动折叠） | 差 |
| 切 tab 抖动 | 无 | 无（不跨 tab 动画） | 无 |
| 新增状态 | 1 个派生 | 1 个 `Map<tabId, collapsed>` | 0 |
| 回归风险 | 低 | 中（split 持久化 / resizer hover 区） | 极低 |
| 可撤销性 | 高 | 中 | 高 |
| 工作量 | 1 小片 | 4–5 小片 | 1 小片 |

---

## 3. 推荐方案：B（分步落地清单）

> 每一片都能独立交付、独立回滚。按顺序做，第 1 片就有 80% 的用户价值。

### 前置：一张状态表（这是设计的核心，先对齐再写代码）

| 响应状态 | 用户对该 tab 的意图 | 响应区高度 | 响应条内容 | resizer |
|---|---|---|---|---|
| idle，未授予 | — | **41px** | `响应就绪后在此显示` + `⌘↵` | 隐藏 |
| idle，已授予 | 未折叠 | `--split` | 完整空态（含历史/变量摘要，见 F5） | 显示 |
| idle，已授予 | 已折叠 | 41px | `响应已清除 · 点此展开` | 隐藏 |
| loading | — | `--split`（从 41px 展开，300ms） | head：`Sending…` + elapsed + Cancel | 显示 |
| success | 未折叠 | `--split` | 完整结果 | 显示 |
| success | 已折叠 | 41px | `● 200 OK · 182 ms · 1.34 KB` + chevron | 隐藏 |
| error / cancelled | 未折叠 | `--split` | 错误卡片 + 重试 | 显示 |
| error / cancelled | 已折叠 | 41px | `● 超时 · 30.0 s` + chevron（红色 pill） | 显示（允许重试时直接拖开） |

"授予（grant）"= 该 tab 第一次收到 success/error/cancelled。**grant 之前不可能被折叠**，因为本来就只有 41px。

### 落地小片

| # | 改动 | 一句话 | 涉及文件 |
|---|---|---|---|
| **F1** | idle = 细条（最小可用） | `ResponsePanel` 的 idle 分支不再渲染 `EmptyState`，改为渲染一条 41px 的 `response-collapsed-bar`（复用 `response-head` 的样式与 `PanelBottom` 图标，右侧放 `⌘↵ 发送`）；`App` 在 `.panes` 上挂 `data-response="idle\|loading\|success\|error\|cancelled"`，`base.css` 加一条 `.panes[data-response='idle'] .pane-response { flex: 0 0 41px }`。 | `ResponsePanel.tsx`、`App.tsx`、`base.css`、`i18n/{zh,en}.ts`（新增 1 条 key） |
| **F2** | resizer 与动画 | `.panes[data-response='idle'] .split-handle { pointer-events: none; opacity: 0 }`（改 `cursor`、`height` 会让布局跳，只用 opacity + pointer-events 最安全）；给 `.pane-response` 加 `transition: flex-basis var(--dur-slow) var(--ease-emphasized)`，并用 `@media (prefers-reduced-motion: reduce)` + `[data-motion='reduced']` 双保险关掉；持续时间用 `motionSec(0.3)` 对齐（CSS 与 JS 两条路都要锁死 0，否则 reduced-motion 下会出现"动画已经结束但状态还没切"）。 | `base.css`、`response.css` |
| **F3** | 每 tab 的折叠意图 | 新增仅内存的 `Map<tabId, boolean> collapsed`（不要进 `config`，不要落盘——见风险 R2）；细条变为 `<button aria-expanded>`（沿用 `flow-assert-pane` 的 chevron 语言），success/error 下点它切换折叠；`ResponseView` 在已有响应时把 `status` 摘要渲染进细条（`● 200 OK · 182 ms · 1.34 KB`）。 | `ResponsePanel.tsx`、`store.ts`（或 `App` 内 `useState`）、`response.css` |
| **F4** | grant 时机 + 不抖动 | 在 `useEffect` 里监听 `status` 从 `loading → success/error/cancelled`，把该 tab 的 `collapsed` 置 `false`（这就是"授予"）；**不影响 `loading` 期间的高度**，避免两次跳变；确认 `ResponseLoading` 在 41px 起始状态下不会因为 `min-height: 200px`（`base.css` L152）被截断——需要把 `.pane-response` 的 `min-height` 改成 `min(200px, 100%)` 或只在展开态生效。 | `ResponsePanel.tsx`、`base.css` |
| **F5** | 空态内容（C 的补充） | **只在"已授予 + 展开 + idle"** 时展示：最近 3 次该请求的历史（`store.data.history` 过滤 `requestId`，点开 `openHistorySnapshot`）+ URL 里变量解析后的值。未授予的 idle 永远只有细条，不出现这块。 | `ResponsePanel.tsx`、`response.css`、i18n |
| **F6**（可选） | 过期标记 | `response-head` 状态 pill 右侧加一枚 muted `已过期`（`dirty[tabId]` 为真时出现），**不自动缩面板**；点击它 = 重新发送。 | `ResponsePanel.tsx`、i18n |
| **F7**（可选） | 轨道 ghost CTA | `.split-handle` 区域在 idle 下渲染一条居中的 `GET https://… · ⌘↵` 胶囊，hover 变实心。纯增强，删掉不影响主流程。 | `App.tsx`、`base.css` |

**最小可交付** = F1 + F2。**完整体验** = F1–F5。

### 需要新增的状态

1. `Map<tabId, boolean>` — 每 tab 的折叠意图（仅内存）。
2. 派生的 `responseViewState` — 由 `responses[tabId].status` 映射为 `idle | collapsed | loading | result`，供 `App` 的 `data-response` 使用。**不需要写进 store 的持久化 config**。
3. （F6 才需要）"参数是否在响应之后被改过"的判断——最省事的做法是复用现有的 `dirty[tabId]`，不必新增字段。

### 回归风险清单

| 风险 | 说明 | 缓解 |
|---|---|---|
| **R1 resizer 逻辑** | `PaneSplitter` polyfill 的 `rect` 是在 `pointerdown` 时取的，如果 `pointerdown` 发生在 idle（41px）而中途展开，`rect` 已过期。另外 `assertions.css` L5 的 `:has()` + `max(--split, .58)` 会让**手柄位置与拖拽基准不一致**。 | idle 下直接禁用 pointer-events（F2）；同时把 `:has()` 那条改成读 `data-response`，避免两套高度规则并存。 |
| **R2 split 持久化** | `cfg.ui.split` 是全局的，写入一次所有工作区共享。若把"折叠"写进 `split`（比如存 0.05），会把用户的正常值污染成非法值，且 `PaneSplitter` 的 `clamp(0.3, 0.7)` 会把它弹回去。 | **折叠状态绝不写进 `config.ui.split`**，单独内存 `Map`。 |
| **R3 tab 切换抖动** | `ResponseView` 用 `key={activeTabId}` 重挂载，任何 `transition` 都会让新 tab 从默认值"过渡"到目标值，视觉上就是闪。 | 高度过渡只加在 `.pane-response` 上，且用 `data-granted` 之类只在**同一 tab 内**变化的属性触发；跨 tab 时给过渡加 `transition: none` 一帧（或接受 300ms 一次，需在设计验收时明确）。**这一条建议直接在实现时用一个 `key` 变化跳过过渡的 class。** |
| **R4 reduced-motion** | 项目有**两套**动效开关（`theme.motion` → `html[data-motion='reduced']` 与 OS `prefers-reduced-motion`），`motion.ts` 明确说两边都要处理。CSS 里写 `transition` 必须同时写两段关闭。 | 交付时用 `motionSec()` 在 JS 侧取时间，CSS 侧复制 `base.css` L274–298 的既有写法。 |
| **R5 细条的信息密度** | 41px 里塞状态 pill + 耗时 + 大小 + chevron，1100px 以下必爆。 | 沿用 `windowNarrow`（`ResponsePanel.tsx` L120），窄窗口只留 pill + chevron，耗时/大小进 `title`。 |
| **R6 空态可发现性下降** | 全新用户可能不知道细条能点。 | 细条右侧常驻 `⌘↵ 发送` 文案；F7 的 ghost CTA 作为补充。 |
| **R7 a11y** | 细条是个可点区域但不是按钮语义；展开/折叠需要 `aria-expanded` + `aria-controls`。 | 细条本体用 `<button type="button" aria-expanded aria-controls="response-panel-body">`，状态 pill 保留 `role="status" aria-live="polite"`（现状已有）。 |
| **R8 文档漂移** | `docs/07-response.md` §3 明确写了"空白态用 EmptyState"、`docs/06-tabs-request.md` L57 写"最小 260px"（代码是 230px）。 | F1 落地时同一次 PR 更新两份文档，否则下一轮评审会当成回归。 |

### 验收标准（给实现做自检）

1. 高 700px 窗口打开一个未发送的请求，请求正文可见行数 ≥ 20 行（JSON 场景）。
2. idle → 发送 → 响应到达：**整个过程中 `.pane-response` 的高度只变化 1 次**（41 → split），不得出现 41 → 200 → split 的多段跳。
3. 响应到达后手动把响应区拖到 < 120px，松手后吸附为 41px 且 resizer 隐藏；再点细条能恢复。
4. 在两个 tab 之间来回切换 10 次，不出现高度闪动；每个 tab 各自的折叠状态保持。
5. 开启系统「减弱动态效果」后，全部高度变化在一帧内完成（0ms），功能不退化。
6. `⌘↵` 在细条状态下依然能发送。

---

## 4. 静态原型

路径：`prototype/response-empty-state.html`（相对本 worktree 根目录）

包含 6 个并排的状态片段（1440×900 缩放 mock）：现状 / 方案 A idle / 方案 B idle / 方案 B loading / 方案 B success·折叠 / 方案 B 已授予空态(F5)，可视化语言沿用 `prototype/panel-gap.html` 的卡片与渐变分隔线，配色取自 `src/styles/tokens.css` 的深色主题（`--accent-1 #8b7bff`、`--accent-2 #5fd8ff`、`--text #f5f5fb`、`--line rgba(255,255,255,.085)`）。

原型只表达**布局比例与细条信息密度**，不表达动效时序（时序见 §3 的 `--dur-slow` 300ms / `--ease-emphasized`）。

---

## 5. 真正的分歧点（需要拍板，不由本文替产品决定）

### D1. 折叠后的细条，要不要携带上一次响应的摘要？

- **带摘要**（本文推荐）：`● 200 OK · 182 ms · 1.34 KB`。折叠只牺牲像素，不牺牲信息；缺点是细条在 41px 里必须处理状态色 + 三个数字 + 箭头的密度，窄窗口要降级，且实现上要在 `idle`/`success`/`error` 三种情况下分别设计文案。
- **纯空条**：`响应` 两个字 + 箭头。更安静、更像 macOS 的 disclosure，但用户折叠后**完全失去"上一条是不是 200"的信息**，得重新展开才知道——对一个 API 调试工具来说这可能是不可接受的。
- 影响面：`response.css` 的细条排版、i18n 文案数量、R5。
- **需要产品/用户决定**：如果产品定位更接近 "极简 IDE"，选纯空条；如果更接近 "调试工具，信息优先"，选带摘要。

### D2. 空态（已授予、未折叠）要不要放历史/变量这类"非响应内容"？

- **放**（F5）：把 416px 填成有用的东西，对"这接口上周调过"场景价值真实。
- **不放**：保持语义纯粹——响应区只显示响应。空就是空，用户想大就自己拖大。
- 影响面：这是"响应面板是什么"的定位问题，不是布局问题。F5 是完全独立可删的一片，所以**这一条可以先不做决定**，F1–F4 不受影响。
- **建议**：先上 F1–F4，观察用户的折叠/展开行为，再决定 F5。如果用户几乎从不手动展开一个 idle 面板，说明 F5 没有受众。

### D3（低优先级）. idle 时需要 ghost CTA（F7）吗？

发送按钮在 `request-url-row` 里已经非常显眼（`.send-btn`，38px 高、accent 底色）。在 8px 的分割缝里再放一个，可能是**重复引导**。倾向于**不做**，但保留在清单里，方便日后如果细条可发现性数据不好时再补。

---

## 6. 附：与现有文档的差异记录

| 文档 | 文档说法 | 代码现状 | 处理 |
|---|---|---|---|
| `docs/07-response.md` §3 | 空白态用 `EmptyState`（玻璃 orb + 文案 + ⌘↵） | 一致 | 若采纳 A/B，需改文档口径为"细条 + 可选的已授予空态" |
| `docs/07-response.md` §3 | 拖拽条 6px | `base.css` `--split-gap: 8px` | 文档过时，顺手修 |
| `docs/07-response.md` §3 | split 范围 0.3–0.7、双击 0.46 | 一致（`App.tsx` L44/L67、`store.ts` L112） | — |
| `docs/06-tabs-request.md` L57 | 请求面板最小 260px | `base.css` `min-height: 230px` | 文档过时，顺手修 |