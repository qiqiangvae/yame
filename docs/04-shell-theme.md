# 模块 04 · 应用外壳、窗口与主题

**Owner**：前端子 agent D
**文件**：`src/components/shell/*`、`src/styles/shell.css`
**冻结**：`App.tsx`、`store.ts`、`types.ts`、`api.ts`、`styles/tokens.css`、`styles/base.css`、`components/ui/*`

## 1. 职责

macOS 窗口观感、极光背景、整体布局、顶部拖拽区、状态栏、主题应用（深/浅/系统）、强调色、玻璃强度、动效开关。不实现侧栏、请求、响应、设置内容本身。

## 2. 窗口配置（主控写入 tauri.conf.json）

- `titleBarStyle: "Overlay"`、`hiddenTitle: true`、`transparent: true`。
- macOS 原生 vibrancy（underWindowBackground），traffic lights 保留原生位置。
- 窗口默认 1440×900，最小 1080×700，可缩放。
- 前端 `body` 透明；最外层 `.app` 不设置不透明背景，极光层用低不透明度渐变叠加，让桌面/原生材质透出来。非 macOS 兜底深色背景。

## 3. 布局

```
.app  (100vw × 100vh, 透明, overflow hidden)
  <Ambient/>                  极光 + 噪点，绝对定位 z-0
  <div class="app-grid">      grid: 68px 284px minmax(0,1fr)
    <Rail/>                   ← 模块 05
    <Sidebar/>                ← 模块 05
    <main class="workspace">
      <TabBar/>               ← 模块 06
      <RequestPanel/>         ← 模块 06
      <ResponsePanel/>        ← 模块 07
      <StatusBar/>            ← 本模块
    </main>
  </div>
  <CommandPalette/> + overlays ← 模块 09
```

- 侧栏宽度来自 `config.ui.sidebarWidth`，由模块 05 拖拽修改；grid 使用 CSS 变量 `--sidebar-width`。
- 请求/响应分割比例来自 `config.ui.split`，由模块 06/07 之间的拖拽条修改。
- 窗口顶部 52px 为拖拽区；`data-tauri-drag-region` 放在 rail 顶部、sidebar header 空白、tabbar 空白处。按钮区域不添加。
- 原生 traffic lights 位于左上；rail 顶部 padding-top 52px 避让。**不要绘制假红绿灯。**

## 4. Ambient（极光背景）

- 四团缓慢漂移的径向渐变：紫 `#8B7BFF`、青 `#5FD8FF`、粉 `#FF6BCB`、绿 `#7EE7A8`，低透明度，`filter: blur(90px)`。
- 深色：深蓝黑基底 + 极光；浅色：近白基底 + 淡紫/青/粉。
- 细噪点：内联 SVG turbulence，透明度 ≤ 4%，`mix-blend-mode: overlay`。
- `config.theme.aurora === false` 时隐藏漂移层，仅保留静态渐变。
- `prefers-reduced-motion` 或 `config.theme.motion === false` 时停止动画（`animation: none`）。

### 4.1 自定义背景图

`config.theme.background` 三选一：`ambient`（极光）、`transparent`（透出桌面）、`image`（`config.theme.backgroundImage`）。背景图由后端托管，前端只能拿到字节：

- `import_background(path)` 把所选文件复制到 `~/.yame/backgrounds/bg_<12 hex>.<ext>`，返回相对 `~/.yame` 的路径（如 `backgrounds/bg_ab12cd34ef56.png`）；原文件可移动或删除。上限 60 MB，按文件头嗅探真实格式（PNG / JPEG / WebP / GIF / BMP / AVIF / HEIC），扩展名以嗅探结果为准，改名成图片的 SVG / HTML 不会被当图片。
- `read_background(rel)` 只接受 `backgrounds/<file>` 形式的相对路径，拒绝绝对路径与 `..`；返回字节，前端转成 Blob URL 渲染，不启用 asset 协议、不放宽 CSP。同一路径的 Blob URL 在设置预览与主背景间复用。
- `remove_background(rel)` 删除该文件，文件不存在视为成功（可重复调用）。
- 切换或清除背景时，前端先切 `config` 再删除旧文件；选「移除图片」回到 `ambient`、`backgroundImage` 置空并删除文件。替换图片同样删除上一张，不留下孤儿文件。
- 图片上叠 `theme.backgroundScrim`（0–100 的压暗，保证文字对比度）与 `theme.backgroundBlur`（0–24px 模糊）。

## 5. 主题

`document.documentElement.dataset.theme = 'dark' | 'light'`；system 通过 `matchMedia('(prefers-color-scheme: dark)')` 解析，并监听变化。

强调色映射（`data-accent`）：
| accent | accent-1 | accent-2 |
| --- | --- | --- |
| aurora | #8B7BFF | #5FD8FF |
| mint | #3FCDA6 | #8BE9FF |
| sunset | #FF9B6B | #FF6BCB |
| rose | #FF8FA3 | #C084FC |
| ocean | #4FACFE | #2FE0D0 |

- `--glass` = config.theme.glass（0–100）；映射到面板背景 alpha（0.35–0.85）与 blur（12–40px）。提供 CSS 变量 `--glass-alpha`、`--glass-blur`。
- 所有面板使用 token 颜色；禁止硬编码主题色。
- 主题切换即时生效，无需重启；设置页（模块 08）只修改 store。

## 6. 状态栏

- 高 26px，位于 main 底部；左：绿色本地点 + `~/.yame`、版本历史入口与当前工作区的变更数（来自 store.versionChanges）。
- 右：当前请求光标位置（CodeArea 可上报 `Ln x, Col y`，可选；无则显示 `UTF-8 · JSON`）、编码、`⌘↵ Send` 提示。
- 点击版本历史入口打开当前工作区的版本中心。

## 7. 动效

- 使用 Motion（`motion/react`）：
  - 启动：rail/sidebar/main 依次淡入上浮 6–8px，总时长 ≤ 500ms。
  - 主题切换：CSS 过渡 180ms，不做大面积 layout 动画。
  - reduce motion：全部 `initial=false`，关闭 spring。
- 不做持续高耗能动效；极光用 CSS transform。

## 8. 可访问性与尺寸

- 最小窗口 1080×700 下布局不破：rail 68 + sidebar ≥ 240 + main。
- 焦点环：`outline: 2px solid var(--accent-2); outline-offset: 2px`；对鼠标点击不显示（`:focus-visible`）。
- 滚动条：8px，半透明圆角；hover 变亮。
- `-webkit-app-region` 不使用；统一 Tauri drag region。

## 9. 文件与导出

```
components/shell/Ambient.tsx      纯 CSS 极光 + 噪点
components/shell/StatusBar.tsx    状态栏（读取 store）
components/shell/AppFrame.tsx?    可选；不强制
styles/shell.css                  所有外壳样式
```

- Shell 组件通过 props 或 store 取数据；不要直接 invoke。
- 不得修改 App.tsx；集成由主控完成。

## 10. 验收

- 深/浅/系统三种模式视觉正确；切换不闪烁。
- 5 套强调色影响 Send 按钮、选中态、focus ring、极光高光。
- glass 0 → 几乎不透明；100 → 强模糊（但仍可读）。减少透明度时回退到高不透明（CSS `prefers-reduced-transparency` / 设置中的 motion 不相关；如实现不了，至少 glass=0 可读）。
- 最小窗口无横向滚动、无内容溢出。
- 原生 traffic lights、拖拽移动窗口正常。
- 代码/文本对比度达到 WCAG AA（正文 4.5:1）。