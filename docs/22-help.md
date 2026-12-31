# 模块 22 · 内置使用文档

给用 app 的人看的说明书。`docs/` 写给改这个仓库的人，`skills/yame-cli/` 写给 agent，`help/` 写给坐在屏幕前发请求的人：界面上的操作怎么做、脚本能调什么、表达式怎么写。文档随应用打包，离线可读，和手上的版本一致；不进 i18n 目录，因为正文是多段 markdown 而不是短文案。

## 1. 内容与归属

| 位置 | 内容 |
| --- | --- |
| `help/zh/*.md`、`help/en/*.md` | 每个主题一个文件，文件名就是主题 id |
| `src/lib/helpDocs.ts` | 主题顺序（`HELP_SECTIONS`）、markdown 解析、搜索 |
| `src/lib/helpContent.ts` | 用 Vite `?raw` 把 14 个文件映射成按语言解析的文档 |
| `src/components/help/HelpPanel.tsx` | 帮助面板 |
| `src/styles/help.css` | 面板样式 |

主题 id 固定为 `quickstart`、`variables`、`script`、`assertions`、`flows`、`cli`、`shortcuts`，两种语言都必须有全部文件；目录顺序只看 `HELP_SECTIONS`，不看文件名排序。每个文件第一行 `# 标题` 就是目录与文章标题，标题文字不进 `src/i18n`。

**不复制契约。** 生成器清单、断言表达式与操作符、hook 字段与 `ym` 接口的用法事实仍以 `skills/yame-cli/references/` 与 `docs/` 为准，`help/` 只做面向人的改写和示例。改这些契约时同一个分支里把 `help/` 对应段落一起改；`npm run test:help` 只看结构是否齐全，看不到语义是否过时。

## 2. 解析与渲染

`parseHelpMarkdown` 是纯函数，把一份文件解析成 block 列表：

| 写法 | block |
| --- | --- |
| `#` / `##` / `###` | `heading`（1–3；`#` 是文章标题） |
| 段落 | `paragraph` |
| `- ` / `1. ` | `list`（unordered / ordered） |
| ` ``` ` 围栏 | `code`（语言标记保留但不高亮） |
| 管道表格 | `table`（第一行表头，第二行分隔线丢弃） |
| `> ` 引用 | `callout`（黄色提示块） |

行内只认 `` `code` `` 与 `**bold**`（`parseInline`）；不解析链接和图片。`searchHelp(query, docs, limit)` 的命中顺序是主题标题 → 小节标题 → 正文，命中主题标题时行标题就是主题名，命中正文时也返回主题名；最多 5 条。`sectionMatches` 给面板侧栏过滤用，匹配标题或全文。

`src/lib/helpContent.ts` 用 `import ... from '../../help/zh/xxx.md?raw'` 显式导入（不依赖 `import.meta.glob`），按语言解析一次后缓存。`src/global.d.ts` 里有 `*.md?raw` 的模块声明。Node 里跑测试时没有 Vite 的 `?raw`，`e2e/help.ts` 直接从磁盘按同样的路径读文件。

## 3. 入口与浮层关系

| 入口 | 打开 |
| --- | --- |
| Yame 菜单 → 使用文档 | 快速上手。Rust 菜单项 id `help` → 事件 `yame://menu/help` |
| 命令面板 `⌘K` 输入关键词 → 帮助分类 | 命中的主题。空查询不出现这个分类；命中行带小节标题作为副标题 |
| 设置 → 关于 → 帮助行 → 打开 | 快速上手 |
| 钩子编辑器脚本字段底部「查看可用接口」 | `script` |
| 断言编辑器底部「查看可用表达式」 | `assertions` |

面板与设置同一套窗口壳（左上角关钮 + 居中标题），但更大：1020×680，最大 94vw × 92vh；左侧 228px 目录 + 搜索，右侧正文独立滚动，切主题回到顶部。`z-index: 310`：盖在模态（300）与设置/命令面板（250 / 290）之上，所以能从编辑器模态里直接打开。面板打开时 Esc 只关面板；`Modal` 的 Esc 处理在焦点不在自己面板内时不响应，`useOverlayFocus`（设置窗口）在 `.help-overlay` 存在时跳过 Esc 与 Tab 陷阱。打开命令面板、系统设置或项目设置时会把帮助关掉（`openPalette` / `openSettings` / `openWorkspaceSettings` 里 `help: false`）。

## 4. 状态

`store.overlays.help`（布尔）与 `store.overlays.helpSection`（主题 id，默认 `quickstart`）。动作：`openHelp(section?)`、`closeHelp()`、`setHelpSection(section)`。面板里的搜索词是组件本地状态，每次打开清空。

## 5. 调试与验证

- 浏览器预览：`?mock=1&state=help`，可加 `helpSection=script`、`theme=light`；`dev_flags` 读 `helpSection`，Rust 侧环境变量 `YAME_HELP_SECTION`。
- `npm run test:help`：双语主题齐全、每个文件有 `#` 标题且标题唯一、块解析（标题/段落/列表/代码/表格/提示块）、行内解析、搜索的排序与上限、`script` 主题提到 `crypto` 不可用与 `{{$uuid}}`。
- `npm run test:docs`：索引与路径引用。

## 6. 本轮不做

- 不做官网 `/docs` 页面，面板里也不放外链；文档只有 app 内置这一份。
- 不预生成 HTML、不导出 PDF、不读用户自己的 markdown。
- 行内不支持链接与图片，代码块不做语法高亮；需要时再扩展 `parseInline` 与渲染。
- 不做「在文档里直接跳到对应面板」的深链；文档只描述界面。

## 修订记录

- 2026-12-31：新增内置使用文档（`help/` 内容源、帮助面板、菜单/命令面板/关于页/编辑器入口）。
