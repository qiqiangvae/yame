# 方案：合并「集合」与「文件夹」为一层

> 分支依据：`main` @ `dfef58a`（v0.7.1）
> 影响文件：`src-tauri/src/{storage,models,cli,version}.rs`、`src-tauri/src/importer/*`、`src/{types,store}.ts`、`src/components/sidebar/*`、`src/i18n/{en,zh}.ts`、`docs/*`、`skills/yame-cli/*`
> 本文只给方案与改动清单，不含实现代码；UI 部分需先出原型（见 §7）。

---

## 0. 结论速览

| 项 | 结论 |
|---|---|
| 现状 | 一个工作区根下只有「集合」，集合内部才是「文件夹」。二者磁盘结构、DTO、节点类型、id 前缀、meta 文件名全部各一份，`storage.rs` 里约 91 处成对分支。 |
| 目标 | 只保留**一种容器节点「文件夹」**。树根就是文件夹列表，文件夹可任意嵌套，不再有「根级只能是集合」的约束。 |
| 迁移策略 | **一次性硬迁移，不做兼容读取**，代码里不留 `if legacy` 分支。理由见 §5：兼容层是永久成本，迁移是一次性成本；旧数据由迁移脚本转换后即按新结构唯一生效。 |
| 代码收益 | Rust 侧净删约 145 行（`read_folder`、`rename_node` 的 Folder arm、`reorder_collections`、`folder_diff`、`FolderDoc`、`scan_collections`）；前端删掉 8 处纯图标/文案三元链；CLI 少 3 条特例规则。 |
| 主要风险 | `TreeNode` 的 serde tag 是前后端 + CLI `--json` + 版本历史的共同契约，必须一次改到位；版本历史 `finalize()` 用「level=collection 且无父集合」判定整块删除，合并后要换判据。 |
| 规模 | Rust ~60 处逻辑改动、前端 ~35 处、测试 ~92 处（多为机械）、文档 9 文件 ~25 段 + 6 个外围文件。 |
| 排期建议 | 6 个阶段，每阶段独立可验证（见 §8）。整体在单个 worktree 内做完再合 main。 |

---

## 1. 为什么要合

`collection` 这一层在实现上几乎完全是 `folder` 的复制品：

- `storage.rs:740-753` `read_collection()` 与 `:755-768` `read_folder()` 只差 meta 文件名、id 前缀、默认名。
- `storage.rs:1415-1497` `rename_node_inner()` 里 Collection arm 与 Folder arm 逐行同构。
- `storage.rs:1602-1632` `reorder_collections()` 与 `:1634-1671` `reorder_children()` 是同一算法的两份实现。
- `version.rs:1653-1674` `collection_diff()` 与 `:1676-1694` `folder_diff()` 逐行同构。
- `cli.rs:847-867` `create_collection()` 与 `:869-891` `create_folder()` 只差 `parent_id` 与 `node_type`。

而在产品语义上，集合**并没有**任何独立能力：变量、认证、钩子都是工作区级（`workspace.yaml` + `environments/`），集合只承担「根级 + 有 description + 导入落点 + 不可移动」这四条约束。这四条要么可以变成通用规则，要么可以直接消失。

结论：这不是两个概念，是一个概念写了两遍，外加四条特例。

---

## 2. 目标模型

### 2.1 节点类型

```
TreeNode = FolderNode | RequestNode | FlowNode      （Rust：TreeNode::Folder | ::Request | ::Flow）
```

- `FolderNode { id, name, description, order, rel_path, children }` —— 统一到这里，`description` 成为所有文件夹可选字段（旧 `folder.yaml` 没有就不写，`#[serde(default)]`）。
- 删除 `models.rs:488-497 CollectionNode`、`:535 TreeNode::Collection`。
- 树的根是一个**文件夹列表**，不再有单独一层。

### 2.2 磁盘结构

```
workspaces/<ws>/
  tree/                          # 原 collections/
    <slug>/
      folder.yaml                # 统一 meta（原 collection.yaml / folder.yaml）
      <slug>/folder.yaml
      <slug>/<req>.req.yaml
      <slug>/<flow>.flow.yaml
```

- 目录 `collections/` → `tree/`，因为里面不再是「集合」。同时把这 5 处硬编码（`storage.rs:622, 929, 1127, 1607, 2230`）提炼成 `TREE_DIR` 常量。
- meta 文件统一 `folder.yaml`，`collection.yaml` 不再读写。
- id 前缀统一 `dir_`；`fallback_id` 与 `new_id` 都只生成 `dir_`。`col_` 前缀在迁移脚本里一次性改写。
- `ImportBatchNode` 已经是「`request: Option<..>` 区分容器/请求」的二分结构（`storage.rs:1091-1105`），合并后 `write_import_nodes` 的两段可合成一个 `write_container()`。

### 2.3 通用规则（替换掉四条特例）

| 原特例 | 合并后规则 |
|---|---|
| 根级只能是集合 | 容器可放在根，也可放在任意容器内 |
| 集合不可移动（`storage.rs:1544-1549`、`cli.rs:1005-1007`） | 任何容器都可移动；唯一限制是不能移进自己或自己的后代（现有 folder 环检测 `storage.rs:1565` 直接推广） |
| 新建集合走独立 Dialog，新建文件夹直接内联创建 | 统一走一个「新建文件夹」入口，行为一致（见 §7） |
| 「隐藏接口用例」只对 folder 生效（`Tree.tsx:439`、`lib/tree.ts:127-129`） | 对所有容器生效（规则变简单，根级也能隐藏；祖先行的眼睛锚点逻辑不变） |

### 2.4 配置键

- `config.yaml` 的 `ui.lastCollectionId` → `ui.lastFolderId`（含义是「新请求默认落到哪个容器」）。迁移脚本改写。
- `ui.hiddenCaseFolderIds`、`treeExpanded` 键名不变（语义本来就与集合无关）。
- `workspace.yaml` 无变化。

---

## 3. 后端改动

### 3.1 `src-tauri/src/storage.rs`（~45 处）

| 位置 | 改动 |
|---|---|
| `:14-18` 模块头注释 | 按新磁盘结构重画 |
| `:622/929/1127/1607/2230` `ws_dir.join("collections")` | 收敛为 `TREE_DIR` 常量 |
| `:621-650 scan_collections()` | **删除**；根级扫描并入 `scan_child_entries()`，根目录就是一个 children 列表 |
| `:652-668 scan_children()` `:681 ChildEntry` `:684-737` | `ChildEntry::Folder` 改名 `Container`，根级与内层走同一套递归 |
| `:740-753 read_collection()` / `:755-768 read_folder()` | 合成 `read_container(path, dir)`，只读 `folder.yaml`，前缀 `dir_` |
| `:2552-2569 CollectionFile / FolderFile` | 合成 `ContainerFile { id, name, description, order, created_at }` |
| `:859-906 node_order/name/rel_path/find_in_tree` | 每个函数少一个 arm |
| `:913-1036 create_node_inner()` | `node_type` 只剩 `folder | request | flow`；`:921-951` 的 collection 分支删除 |
| `:1415-1497 rename_node_inner()` | 删 `:1474-1496` Folder arm，保留一个容器 arm |
| `:1602-1632 reorder_collections()` | **删除**，根级重排调用 `reorder_children(ws_dir, &tree_dir, ..)` |
| `:1527-1600 move_node_inner()` | 删 `:1544-1549` Collection 专用 arm 与 `:1588-1590` 死分支；「不能进自己/后代」推广到所有容器 |
| `:1107-1206 import_batch / write_import_nodes` | 根级容器与内层容器共用 `write_container()` |
| `:2229-2243 seed_examples()` | 目录名跟进 `tree/`，meta 改 `folder.yaml` |

### 3.2 `src-tauri/src/models.rs`（6 处定义）

- 删 `CollectionNode`、`FolderNode` 里的 `#[serde(tag)]` 体系不变，但只剩 `"folder"`。
- `TreeNode` 的 serde tag 从三容器变体 → `folder | request | flow`。
- `CreateNodeInput.node_type` 合法值收窄。
- `ChangeEntity`（`:946-970`）：
  - `level`: `request | folder | project`（去掉 `collection`）。
  - `collection: Option<String>` → `container: Option<String>`（父容器名，根级为 `None`）。
  - `detail: Option<String>`：`"folder"` 这个取值删除，字段保留给其他用途（如 flow step 明细），无值时不写。
- `ImportSummary.folders` → `containers`（CLI/前端同步）。
- `SensitiveFinding.collection`、`ConflictEntity.collection`（`:1007`、`:1089`）同名改动跟随。

### 3.3 `src-tauri/src/cli.rs`（~18 处）

- `col create` 子命令**删除**，只留 `folder create`（无外部用户，不留别名）。`cli.rs:253-260` 分发、`:46-59` HELP 同步。
- `create_collection()` / `create_folder()` 合成 `create_container()`。
- 路径契约 `cli.rs:5` 与 `skills/yame-cli/references/addressing.md`：`Folder/Folder/Request`，`ls` 仍只接受容器（报错文案「not a container」保留）。
- `summary()` / `node_name/id/rel_path/children` / `node_kind()` 各少一个 arm；`--json` 的 `type` 统一为 `"folder"`。
- `move_node`（CLI 侧）删「Collections stay at the workspace root」。
- `import` 汇总文案 `{} requests, {} folders` → 用 `containers`。
- `change_line()` 里 `entity.collection` 前缀改读 `entity.container`。

### 3.4 导入 `src-tauri/src/importer/`（4 处）

- `ImportedNode::Folder` 改名 `Container`。
- `write_project()`（`:129-135`）语义从「新建集合」变为「在根新建一个文件夹」，参数只是改名。
- `count_folders()` → `count_containers()`。
- 三个格式转换器（apifox/postman/openapi）**零改动** —— 它们产出的本来就是「名字 + 目录树」。
- `docs/13-import.md` 的「import 总是新建一个集合，没有合并模式」改写成「总是新建一个根级文件夹，没有合并模式」，结论不变。

### 3.5 版本历史 `src-tauri/src/version.rs`（~14 处，净删 ~35 行）

- 删 `FolderDoc`（`:167`），统一 `ContainerDoc { name, description, order }`。
- `prefetch()` 的 `collection_prefix` 改成 `TREE_DIR + "/"`，补读的 meta 文件名改 `folder.yaml`。
- `collection_name()` → `container_name()`，读 `folder.yaml`。
- `map()`：`parts[1] == "folder.yaml"` 单一分支；`level: "folder"`；`container` 为父容器相对路径（根级 `None`）。
- 删 `folder_diff()`（`:1676`），`file_sections()` 只留 `folder.yaml → container_diff`，段标题「文件夹信息」。
- `level_order()`：`request => 0, folder => 1, project => 2`。
- **`finalize()`（`:626-651`）换判据**：整块删除的识别从「`level == "collection" && collection.is_none()`」改为「`level == "folder"` 且该容器目录下所有路径都在同一次提交里删除」——实现上用 `id` 前缀 `folder:<dir>` + 该 dir 内是否存在非 del 变更判定，不再依赖父级字段为空。
- `docs/03-git.md:53` 的「映射为接口、集合、文件夹、环境」改为「接口、文件夹、环境」。

---

## 4. 前端改动

### 4.1 类型与工具

- `src/types.ts:342-377`：删 `CollectionNode`，`TreeNode = FolderNode | RequestNode | FlowNode`；`CreateNodeInput.type` 收窄；`ChangeLevel` 与 `collection` 字段跟随后端改名（`:761/769/782/851`）。
- `src/lib/tree.ts`：`isContainer()`（`:10-15`）退化成 `node.type === 'folder'`；`collectCollections()`（`:105-110`）改名 `rootFolders()`；`resolveHiddenCases()`（`:127-129`）去掉 folder 判定，所有容器都可隐藏；`:205/213/216` 的 `as FolderNode | CollectionNode` 断言收敛。

### 4.2 `src/components/sidebar/Tree.tsx`（~30 处 → ~22 处）

| 位置 | 改动 |
|---|---|
| `:102 ContainerNode` | 只剩 `FolderNode` |
| `:216-221 canDropInside` / `:247-273 planDrop` | 删「集合只能同级排序」，容器可拖进任何非自身后代的容器 |
| `:439 hideRequests` | 去掉 `node.type === 'folder'` 前置条件 |
| `:474-483` 图标分叉、`:806-810 collections memo` | 图标统一 `Folder`；根列表直接用 children |
| `:930-943` 集合专用 `NameDialog` | 删除，统一用内联创建（新建文件夹后进入重命名，与请求一致） |
| `:966 beginCreate` / `:986-994` 删除文案 | 类型收窄，文案不再分叉 `common.collection` / `common.folder` |
| `:1071-1140 buildMenu` | 容器菜单统一：New folder / New request / New flow / Hide requests / Rename / Move to / Delete |
| `:1407-1414 newCollectionSignal`、`store.ts:236/2435 requestNewCollection` | 改名 `requestNewFolder`，侧栏 `+` 直接新建文件夹 |
| `:1457-1475` 空状态、`:1506-1516` 根列表 | 文案与 aria 改「文件夹」 |
| `src/components/sidebar/MoveDialog.tsx:9/60-70/79/140-156` | 图标与「新建文件夹」分支收敛 |
| `src/components/hooks/RequestPicker.tsx:109-116` | 图标分叉收敛 |
| `src/components/settings/WorkspaceSettings.tsx:106/172/259/318` | `collectionsCount` → `foldersCount` |

### 4.3 样式与 i18n

- `src/styles/sidebar.css:785 .tree-row.collection`、`:818-836 .tree-collection-icon.c0..c4`（5 个色相）、`:838 .tree-folder-icon`、`:1616/1637 .move-row.collection`。
  **注意**：`Tree.tsx:446` 的 className 是 `tree-row ${node.type}`，type 字符串一改这些选择器全部失配，必须同一次改完。
- 根级色相：原集合有 5 个循环色相，合并后建议**只保留一个**（弱化根级特殊性）；若要保留，改为按 index 的通用色相，与「集合」无关。
- `src/i18n/{en,zh}.ts`：约 12 个 key 需要改文案或删除，包括 `common.collection`、`common.collectionsCount`、`tree.collections`、`tree.empty.noCollections*`、`tree.empty.newCollection`、`collection.new.*`（3 个）、`version.diffCollection`、`version.diffFolder`、`version.groupCollection`、`version.cascadeTag`。

### 4.4 mock backend

`src/dev/mockBackend.ts:727-731`（create_node 两分支）、`:772-784`（move_node 三条集合规则）、`:398-470`（版本实体 fixture）、`:546`（`startsWith('collection:')`）、`:1084`（`folders: 15`）跟随新契约。

---

## 5. 迁移

**不做兼容读取**：同时维护新旧两条读取路径是永久成本（每个读取点都要判一次、每份 fixture 都要覆盖两种形状），而且会让「磁盘上到底哪种结构合法」长期悬着。迁移动用一次性脚本 + 校验，之后新结构是唯一合法结构。

代价是升级必须执行迁移，因此迁移脚本要与代码同版本发布，并在启动时校验磁盘结构：发现旧结构（存在 `collections/` 或 `collection.yaml`）时明确报错，而不是静默降级读取。

迁移脚本要做的事（对每个工作区）：

1. `git mv collections tree`（工作区自带 git 仓库，rename 会进历史）。
2. 对每个根级容器目录：`git mv <dir>/collection.yaml <dir>/folder.yaml`。
3. 全树 YAML 里 `id: col_xxx` → `id: dir_xxx`（同一次提交）。
4. `config.yaml`：`ui.lastCollectionId` → `ui.lastFolderId`，`ui.treeExpanded` / `hiddenCaseFolderIds` 里的 id 键同步改写（id 变了）。
5. 校验：迁移前后 `yame-cli ls -r --json` 的路径集合与请求数必须完全一致；`git status` 只剩 rename + id 改写。
6. 迁移对象：本机全部已有工作区（`~/.yame`）。测试用的临时工作区副本（如 `/tmp/yame-glass`）不需要迁移，直接重建。

`e2e/fixtures/home-template/`：4 个 `folder.yaml` + 1 个 `collection.yaml` → 全部改为 `tree/` 下的 `folder.yaml`。

---

## 6. 测试面

| 位置 | 处数 | 说明 |
|---|---|---|
| `storage.rs` `#[cfg(test)]`（`:3044-4645`） | ~35 | 多为 `TreeNode::Collection`/`::Folder` match 与 `node_type: "collection"` 字面量，跟随编译错误机械修 |
| `version.rs` 测试（`:3155-4020`） | ~40 | fixture 路径 `collections/billing/...` 全量改，`detail: "folder"` 断言删除 |
| `cli.rs`（`:4225-4239`、`:4604-4607`） | 2 | `--scope collection` 参数若保留则改语义 |
| `flow.rs:760`、`importer/mod.rs:454/548-556/630`、`e2e.rs:80-92` | ~6 | 构造 `TreeNode::Collection` 与 `collect_requests` 的 arm |
| `scripts/cli-e2e.mjs:138-141/767` | 3 | CLI 契约断言，改为 `folder` |
| `e2e/hooks.ts:695/825/878/932` | 4 | `type: 'collection'` 字面量 |

验证口径：`cargo test`（含被删函数不再被引用）+ `npm run build` + `test:cli` + `test:e2e` + `test:hooks` + `test:parity` + `test:headers` + `test:stale` + `test:envgroups` + `test:overlayscroll`，再在真 app 里手工验收树操作（新建/重命名/拖拽/隐藏/删除/版本历史 diff）。

---

## 7. UI 需要先出原型

按 `AGENTS.md`「UI 改动必须先出 html 原型」，本方案涉及可见行为变化的有 4 处，实现前先出原型并确认：

1. **侧栏顶部 tab**：现在是 `Collections / History`。集合概念消失后，建议改 `Requests / History`（或保留 History 同级但换首个 tab 名）。三个候选待定，见 §9。
2. **新建入口**：侧栏 `+` 从「弹出集合命名对话框」变成「直接新建文件夹 + 内联重命名」。要确认用户不会因为「点 + 之后没有对话框」而困惑。
3. **图标与色相**：根级容器是否还保留 `Layers` 图标与循环色相。
4. **空状态**：`tree.empty.noCollections*` 那套文案与插图（新建 CTA）如何改成文件夹语境。

---

## 8. 实施顺序

| 阶段 | 内容 | 验证 |
|---|---|---|
| P1 | 数据模型 + 存储层（`models.rs`、`storage.rs`） | `cargo test --lib` 全绿 |
| P2 | CLI（`cli.rs` + `skills/yame-cli/references/{addressing,version}.md`） | `npm run test:cli`、`test:cli:api` |
| P3 | 版本历史（`version.rs`） | `cargo test`、真机版本面板 diff 截图 |
| P4 | 前端类型 + 树 + 菜单 + i18n + CSS（原型确认后） | `npm run build`、浏览器实测树操作 |
| P5 | 迁移脚本 + 本机数据迁移 + fixtures | 迁移前后 `ls -r --json` 一致 |
| P6 | 文档全局重写 + README ×2 + website + skills | 人工通读 |

每阶段单独提交，整个分支只在 P6 完成后 `--no-ff` 合 main；不合 main 前不改版本号。

回滚：P1-P3 是纯后端 + 契约，回滚只需 revert 这几次提交；数据迁移（P5）在 P1-P3 合并后立刻执行，回滚需反向脚本（`tree` → `collections`，`folder.yaml` 还原，`dir_` → `col_`）。因此 P5 与 P6 之间不要夹其他改动。

---

## 9. 待定（需拍板）

| # | 问题 | 我的建议 |
|---|---|---|
| 1 | 根目录 `collections/` 要不要改名 `tree/` | 改。留着这个名字等于把删掉的概念留在磁盘上，而且它出现在 CLI `relPath`、版本 diff、README 里 |
| 2 | 侧栏 tab 名 `Collections` 改成什么 | `Requests`（简洁）；备选 `Tree`、`Workspace` |
| 3 | 根级容器是否也允许「隐藏用例」 | 允许。规则少一条，用户不用记「哪一层能隐」 |
| 4 | 根级容器图标/色相是否保留特殊性 | 不保留，统一 `Folder` 图标 + 单一色。根级的特殊性来自位置，不来自外观 |

---

修订记录

- 2026-12-27 首版
- 已实现：分支 `collection-folder-assets-images-2024-banner-cms`，代码与文档均已按本方案落地（`TreeNode = Folder | Request | Flow`、`tree/<slug>/folder.yaml`、`dir_` 前缀、`ui.lastFolderId`、`ChangeEntity.container`、`ImportSummary.containers`、无 `col` 子命令、`check_legacy_layout` 拒绝旧布局 + `scripts/migrate-tree-layout.mjs`）。