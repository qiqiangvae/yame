# 模块 13 · API 格式导入

**文件**：`src-tauri/src/importer/*`、`src/components/settings/ImportSection.tsx`、`src/styles/settings.css`
**命令**：`import_project(workspaceId, path) -> ImportSummary`

## 1. 职责

把主流 API 工具导出的接口定义导入当前工作区：在根级新建一个文件夹，保留原有的文件夹层级与请求内容，并按来源创建环境。导入只读用户选择的文件，写盘复用 storage 层。

支持的格式：

| 格式 | 文件 |
| --- | --- |
| Apifox 项目导出 | `.apifox.json` / `.json` |
| Postman Collection v2.1 | `.json` |
| OpenAPI 3.x | `.json` / `.yaml` / `.yml` |
| Swagger 2.0 | `.json` / `.yaml` / `.yml` |

单条 cURL 不走导入流程：侧栏文件夹菜单或请求空态提供「从 cURL 粘贴」，由 `src/lib/curl.ts` 解析成一条普通请求（method、URL、headers、body、Basic 认证）；不认识的参数直接报错，不静默丢弃。CLI 的同一条流程是 `req create <path> --curl <命令|@file|->`（`src-tauri/src/curl.rs` 逐字段复刻 `parseCurl`，两份实现由 `e2e/parity/cases.json` 的 `curl` 用例同时钉住，未知 flag 同样退 4 且不建节点）；命令用法见 `skills/yame-cli/references/addressing.md`。同一个 `src/lib/curl.ts` 也提供反向的 `buildCurlCommand`（把已解析的 wire 请求拼成 curl 命令），响应栏与请求面板的「复制为 cURL」都用它。

## 2. 流程

1. 前端在工作区设置的 Import 分区选择文件（系统文件选择器）。
2. `import_project` 读取文本：先按 JSON 解析，失败再按 YAML 解析。
3. 按内容识别格式（顺序）：`$schema.app == "apifox"` 或存在 `apiCollection` → Apifox；`info.schema` 含 `getpostman.com` 或 `info._postman_id` → Postman；存在 `openapi` → OpenAPI 3；`swagger == "2.0"` → Swagger 2.0；其余报错。
4. 转换器把整个文件解析成统一的中间树（导入根文件夹名 + 文件夹/请求 + 环境），全部完成后才开始写盘。解析失败不产生任何数据。
5. 写盘：`storage::import_batch` 只扫描一次工作区树，先在 `tree/` 下建一个根级文件夹（写 `folder.yaml`，id `dir_`），再批量创建其中的文件夹与请求；环境走 `storage::save_environment`。
6. 同名环境复用原环境，不重复创建：导入文件的变量覆盖普通变量，用户已填的 secret 值保留，导入文件里没有的变量也保留。
7. 若工作区原本没有 active environment，导入的第一个环境自动设为 active。
8. 返回 `ImportSummary { format, project, containers, requests, environments }`（`containers` 是导入根文件夹**以下**的文件夹数，根自身不计）；前端刷新工作区并在分区内展示汇总。

工作区根下已有的同名文件夹、以及导入树内部的同名文件夹与请求，显示名和磁盘路径都会自动加数字后缀，不覆盖已有数据；同名环境按名称复用。

## 3. 统一中间模型

- `ImportedProject { format, name, children, environments }` —— `name` 是导入后根级文件夹的名字。
- `ImportedNode`：`Container { name, children }` 或 `Request(ImportedRequest)`。容器即文件夹，没有第二种容器。
- `ImportedRequest { name, method, url, params, headers, body, auth, docs }`
- `ImportedEnvironment { name, variables }`

字段直接使用 `models.rs` 的 `KeyValue` / `RequestBody` / `AuthConfig` / `FormField`，不引入第二套 DTO。URL 统一写成 `{{baseUrl}}`（或多服务变量）+ 路径。

写盘侧的 `ImportBatchNode` 与 `ImportedNode` 同形（`request: Option<..>` 区分容器与请求），`write_import_nodes` 通过 `write_container` 递归落盘。

## 4. 格式映射

### 4.1 Apifox

- 根文件夹名：`info.name`；`apiCollection` 根节点视为虚拟根，其 `items` 作为该根文件夹的内容。
- 用例：每个接口的 `api.cases` 也导入为同一文件夹下的请求，紧跟接口定义之后，命名为 `<接口名> - <用例名>`。用例优先使用自己的 `path` / 参数 / `requestBody` / 认证，缺失时回退接口定义；文件字段保留用例中的本地路径。
- 服务：`projectSetting.servers`。默认服务 → `{{baseUrl}}`；其他服务 → `{{baseUrl_<服务名>}}`（非法字符转 `_`）。API 未指定 `serverId` 时继承最近的文件夹。
- 环境：每个 Apifox 环境建同名环境；写入 `baseUrl`、各服务 `baseUrls`、环境变量。`{{SECRET_*}}` 占位按原文本保留。
- 参数：`parameters.query` → Params（`enable: false` 保留为禁用项）；`parameters.header` → Headers；`parameters.path` 用示例/默认值替换 `{name}` 与 `:name`；Cookie 忽略。
- 公共 Header：`commonParameters.parameters.header` 中 `defaultEnable` 的项加到每个请求；`{% mock ... %}` 脚本值置空。
- Body：`application/json` 优先取首个 `examples[].value`，否则由 `jsonSchema` 生成样例（解析 `#/definitions/*`）；`multipart/form-data` / `x-www-form-urlencoded` → 表单字段（`type: file` 保留为文件字段）；XML / 文本按类型写入；`none` 不建 Body。
- 认证：Bearer / Basic / API Key；文件夹认证向下继承，显式 `none` 清除继承。
- 文档：`api.description` 写入请求 docs。

### 4.2 Postman v2.1

- 根文件夹名：`info.name`；`item` 递归为文件夹与请求。
- URL：优先 `url.raw`；有 `url.query` 时从 raw 去掉查询串并把 query 写入 Params；无 raw 时由 protocol / host / port / path 拼接；`url.variable` 用于替换 `:key`。
- Headers、Body：`raw`（json/xml/text）、`urlencoded`、`formdata`（file 保留）、`file` → binary、`graphql` → text；`disabled` 转为 `enabled: false`。
- 认证：Bearer / Basic / API Key；按 Postman 的 collection → item 层级继承；`noauth` 显式清除。
- 环境：Postman collection 的 `variable` 导入为名为 `<根文件夹名> variables` 的环境，供 `{{var}}` 解析。

### 4.3 OpenAPI 3 / Swagger 2.0

- 根文件夹名：`info.title`。按 operation 的第一个 tag 建文件夹；无 tag 的请求直接挂在根文件夹下。
- 请求名：`summary` → `operationId` → `METHOD path`。
- URL：`{{baseUrl}}` + path；path 参数用 `example` / `default` / `enum[0]` 替换。
- 参数：query / header 进入 Params / Headers；cookie 忽略。`$ref` 参数与 `requestBody` 会解析。
- Body：按 content type 优先级取 JSON → urlencoded → multipart → XML → text；有 `example` / `examples` 用示例，否则按 schema 生成样例（支持 `$ref`、`allOf`、`oneOf/anyOf`、数组、枚举、默认值）。
- Swagger 2.0：`host` + `basePath` + `schemes[0]` 组成 baseUrl；`in: body` 用 schema，`in: formData` 生成表单；`consumes` 决定表单或 JSON。
- 环境：OpenAPI 每个 server 建一个环境（名取 server description，否则 `<title> environment` / `<title> server N`），`baseUrl` 替换 server variables 默认值；Swagger 只建一个环境。
- 认证：全局或 operation 的 `security` 取第一个 scheme；支持 http bearer、http basic、apiKey（header/query）。

## 5. 边界

- 只支持本地 http/https 请求定义；GraphQL、WebSocket、gRPC、测试用例、Mock、脚本不导入。
- Apifox 的 mock 脚本、Postman 的脚本/变量类型、OpenAPI 的回调与链接不导入。
- 文件解析在写盘前完成；写盘阶段遇到 IO 错误会返回错误，已写入的部分保留。
- 导入不修改已有节点，只在 `tree/` 下新增一个根级文件夹。

## 6. 验收

- 真实 Apifox 项目（41 个接口定义 + 249 个用例 = 290 请求 / 15 文件夹 / 13 环境）导入后树、URL 变量、鉴权、Body、环境均正确。
- Postman / OpenAPI / Swagger 样例可被识别并生成对应的根级文件夹与环境。
- 无效文件返回可读错误，工作区不新增任何节点。
- `cargo test --lib importer::` 覆盖格式识别、三种转换与真实写盘。
