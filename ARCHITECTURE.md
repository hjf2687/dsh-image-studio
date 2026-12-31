# 映像工坊：自主设计约定

## 目标与边界

这是独立 DSH 插件，不读取或复用其他生图插件。一个包同时提供 Host 工具/HTTP API 与 Web Client。设置只存于 Host；API 密钥永不返回浏览器。

## 三页与入口

- Client 在 `sidebar.panellist` 注册 `image-studio`，在根 `main` keyed slot 注册同 key 主面板。
- 主面板内部为「创作 / 画廊 / 设置」三个标签。
- 创作：模型选择、提示词、模型定义的动态字段、上传或画廊参考图、生成状态与结果；提示词区下方是可展开的提示词库抽屉。
- 画廊：统一网格、搜索、来源/模型筛选、分页、详情、再次参考、下载、删除。列表走 Host 分页接口，只渲染当前页。
- 设置：供应商 → 模型树；供应商和模型编辑；默认模型、统一图片目录、AI 确认策略。编辑中切换节点会提示未保存修改。

## 动态模型协议

Provider:
- `id,name,protocol,baseUrl,apiKey,enabled,authHeader,authScheme,headers,timeoutMs`
- `protocol`: `openai-images` 或 `http-template`。

Model:
- `id,providerId,name,remoteName,enabled,description`
- `endpoint`（OpenAI 默认 `/images/generations`）
- `fields: ParameterField[]`，每个字段有 `key,apiName,label,type,required,defaultValue,options,min,max,step,description,advanced`
- `reference`: `none | data-url | base64 | image-url-objects | multipart`，以及 `field,multiple,editEndpoint`。
- `editEndpoint` 在**任意**参考图模式下生效：只要请求带参考图就改走该路径（SenseNova 的 `/v1/images/edits` 属此类）；仅 `multipart` 模式未配置时才回落到默认 `/images/edits`。
- 通用协议另支持 GET 查询参数、查询串鉴权、二进制图片响应与 Markdown 图片链接提取；点号路径用于嵌套字段。
- 通用模板模型另可设 `method,bodyTemplate,response.imagesPath,response.urlPath,response.base64Path,polling`。
- 模板变量：`{{model}}`、`{{prompt}}`、`{{reference}}`、`{{references}}`、`{{param:字段key}}`。未定义值删除对应对象属性。

模型参数不是在代码中枚举；新增模型时由 fields 决定创作页控件、AI catalog 和请求映射。

## 数据与图片

数据根：`$DSH_HOME/image-studio`（环境变量缺失时用 `~/.dsh/image-studio`）。
- `settings.json`：供应商、模型、默认模型、图片目录、AI 策略。密钥只允许写入，不出现在 API 响应和日志。
- `gallery.json`：图片元数据索引，不在图片目录另建缩略图或子目录。
- `prompt-presets.json`：用户个人预设（`{ name: text }`）。不存在时用包内快照基线，存在时以用户文件为准；快照同步/升级不覆盖它。
- 默认图片目录：`$DSH_HOME/image-studio/images`，可改为任意一个绝对目录。
- 所有对话与手动生成图片直接写入此同一目录。扫描可将目录里已有图片补入索引。
- 用户选择“保存并迁移当前画廊”才更换目录：先复制完整图库，再切换索引与目录，最后清理旧副本，确保任一时刻只有一个活动图库。

## 提示词库快照

- 快照位于包内 `prompt-library/`，随 npm 包 `files` 发布，Host 启动时由 `loadPromptLibrary()` 读取；**不依赖 ComfyUI 运行**，也不在运行时读取源插件目录。
- 数据来自本地 ComfyUI PromptLibrary 的 `data/`：`scripts/sync-prompt-library.mjs` 只复制 JSON，不执行/导入源插件代码。`_presets.json` 单独复制为 `presets.json`。快照只包含 JSON 数据文件；旧版本生成过的 `SOURCE.md` 会在同步时被删除，不再生成。
- 当前快照已在本地整理：`99_自定义.json` 拆入 `20_动作.json` / `25_人物名.json`，删除 14 条语义重复词条，累计补充 115 条常用/服装词条和 83 个角色名，并把 `NSFW·身体` 中 51 条普通服装/身体词条移回服饰/身体；重新同步会用源目录覆盖这些改动。
- 解析兼容 `{ order, tags }` 与裸 `{ 分类: [...] }` 两种格式；`tags.json` 优先解析以建立分类顺序，其余文件按文件名顺序合并。同分类按 `t` 去重；保留 `t/z/z2/d/cat`（输出为 `tag/label/alias/description/lineCategory`）；空分类省略；名称含「负面」的分类统一置底；名称含 NSFW 的分类标记 `adult=true`（仅作文档标签，不影响查询）。单个文件解析失败只产生 `warnings`，其余文件继续加载。
- 词条、分类、预设都使用内容哈希生成稳定 ID（重启后不变）；`total` 计入过滤后、分页前的全部匹配数。
- 个人预设分两层：包内 `prompt-library/presets.json` 只是首次启动的基线；`loadPromptLibrary({ presetsFile })` 在生产中指向 `$DSH_HOME/image-studio/prompt-presets.json`，该文件存在时完全取代基线，不存在时仍加载基线。同步脚本只更新包内快照，绝不写用户文件。
- Client 端保存预设使用抽屉内联命名表单，不依赖原生 prompt（DSH 桌面 webview 不实现它）；名称输入与覆盖确认都在表单内完成，空目标文本时按钮仍可点击并给出错误提示。
- `PromptLibrary.savePreset()` / `deletePreset()` 串行执行：先校验（名称 trim 1–80、文本 trim 1–32768、最多 100 条），按 trim 后名称 upsert/删除，把完整 `{ name: text }` 写入同目录临时文件再 rename 原子替换（0600），成功后才更新内存查询结果；写失败不改内存。没有 `presetsFile` 的库（例如未加载快照的 Handler）保持只读并返回 409。
- `PromptLibrary.query()` 始终返回全部词条与个人预设，不做 NSFW 过滤；`category` 同时接受稳定 ID 与分类名；`query` 对中文/英文/别名/说明/分类做分词包含匹配；预设按同一查询过滤。`adult` 仅作为分类/词条的展示标签保留，不影响查询。提示词库只服务于创作页手动点选，不注册 AI 工具。
- 词条不分正负：所有词条都写入用户最后聚焦的可编辑文本（主提示词或文本/多行参数），负面分类词条与其他词条行为一致，没有专属角标或自动路由。

默认模型约束：`defaultModelId` 必须同时满足「模型存在且启用」和「其供应商存在且启用」。`updateSettings` 拒绝不满足条件的值（`MODEL_NOT_FOUND`），删除/停用供应商或模型时由 `clearUnusableDefault` 在同一事务里清掉失效的默认值。

删除供应商默认级联：Web 编辑器在确认框里告知将一并删除的模型数量，并发送 `DELETE /api/providers/:id` + `{ cascade: true }`。省略 cascade 的调用者仍得到 409，避免半删。

## 生成流程

创作页与 AI 工具共用 `ImageGenerator.generate()`：
1. 解析供应商/模型、字段和参考图；
2. 调用 OpenAI Images 兼容或通用 HTTP 模板；
3. 支持 URL、Base64、Data URL 输出及可配置异步轮询；
4. 检测真实图片格式并限制字节数；
5. 供应商返回的图片 URL 逐跳校验：默认拒绝本机/内网/链路本地/保留地址（含 DNS 解析后的地址），重定向手动跟随并每跳复查，最多 5 跳；供应商级 `allowPrivateImageDownloads` 可放开；
6. 原图写入统一目录、更新 gallery.json；
7. AI 工具另通过 `ctx.attachments.saveImage()` 生成会话图片引用。

不在开发验证中调用付费供应商，不自动导入参考资料里的密钥。

## AI 工具

- `image_studio_catalog`：列出启用模型及各自参数，供 AI 选择。
- `image_studio_session_images`：列出当前会话可引用图片（消息 ID/附件 ID）。
- `image_studio_generate`：文生图/图生图/参考生图。引用来源：`latest`、`message`、`gallery`。提示词由 AI 自行组织，不读取也不注入提示词库。
- `image_studio_gallery`：检索画廊，获取可复用 gallery ID。

确认策略：`smart | always | never`，默认 smart。工具说明引导 AI：明确指令直接执行；意图不清、主动增加付费创作或可能违背用户预期时可先询问；不要机械地每次都问，也不要完全不问。

`always` **只约束 AI 工具路径**，不影响创作页的手动生成：人在创作页按「生成」本身就是确认动作。`ImageGenerator.generate()` 在 `request.source === 'chat'` 且策略为 `always` 时，于任何供应商请求之前检查策略。无令牌时抛 `CONFIRMATION_REQUIRED` 并附一次性令牌，不产生费用；令牌与"模型/提示词/参数/参考图指纹 + 会话 ID"绑定，改任何一项即 `CONFIRMATION_MISMATCH`，用后即焚，10 分钟过期（`CONFIRMATION_EXPIRED`）。

插件不提供手动取消创作：请求发出后需要等待完成或失败，成功生成的图片会写入画廊。

AI 图片在模型结果中使用 DSH attachment image block；Web 另注册 `tool.call.toolview` 自定义卡片，让结果在对话里可见。

## Host HTTP API

前缀 `/image-studio`。插件持有的是裸 `webServer` 路由，宿主不会自动鉴权，因此处理器在执行任何路由逻辑**之前**调用 Connection 的 `requestRejection(req)`，与宿主 `/api` 共用 Host/Origin 与浏览器会话校验：401 未认证、403 跨站。宿主**未提供** Connection 服务时 fail-closed：所有 HTTP 路由返回 503 `HTTP_AUTH_UNAVAILABLE`，而不是跳过检查；对话工具不走 HTTP，仍完全可用。测试通过显式注入鉴权桩来覆盖有/无 Connection 两条路径。
- `GET /api/state`（无参数：完整画廊，保持兼容；`?galleryLimit=0`：`gallery: []` + `galleryTotal`）
- `PUT /api/settings`（稀疏 patch，只写实际改动的字段）
- `POST /api/providers`、`PUT /api/providers/:id`、`DELETE /api/providers/:id`（`{ cascade: true }` 连同其模型一起删）
- `POST /api/models`、`PUT/DELETE /api/models/:id`
- `POST /api/generate`（强制 `source: 'studio'`）
- `POST /api/gallery/scan`
- `GET /api/gallery`（`query`、`source`、`modelId`、`offset`、`limit` → `{ images, total, offset, limit }`）
- `GET /api/gallery/:id`
- `DELETE /api/gallery/:id`
- `GET /api/prompt-library`（`query`、`category`、`offset`、`limit` → `{ entries, total, offset, limit, categories, presets, warnings }`；返回全量词条与预设，不解析 `includeNsfw`）
- `POST /api/prompt-library/presets`（`{ name, text }` → `{ presets }`；新建/同名覆盖返回 201）
- `DELETE /api/prompt-library/presets`（`{ name }` → `{ presets }`；名称不存在返回 404 `PRESET_NOT_FOUND`）
- `GET /media/:fileName`

API 响应统一 `{ ok: true, data }` 或 `{ ok: false, error: { code,message } }`。密钥字段只写；provider 响应只含 `hasApiKey` 与自定义 header 名。

## Client 实现

React/JSX，React 与 Cordis 使用 DSH shared modules。组件样式使用 `--dsw-alias-*` 语义变量，Client 入口通过 `ensureStylesInjected()` 全局注入一次，工具卡与侧栏图标不再重复携带样式表。SVG 图标为本插件自有，无图标库、无组件库、无 Tailwind。构建产生 Node ESM `lib/index.js` 与 DSH lazy-CJS `lib/client.js`。

设置页约定：

- 偏好（默认模型/目录/AI 策略）以「Host 值 + 稀疏 overlay」编辑，保存时用 `preferencesPatch()` 只提交真正变化的字段；「设为默认」单独提交 `{ defaultModelId }`，不触发整表写回，因此不会覆盖未保存的偏好。
- 供应商/模型编辑器通过 `onDirtyChange` 上报未保存状态，切换节点前 `window.confirm` 提示；保存/删除成功后清除标记。保存期间用同步锁与禁用控件阻止重复提交，不会吞掉请求期间的新编辑。
- 数字/整数默认值在编辑期间保留原始字符串（支持 `1.`、`-` 等中间态），失焦或保存时解析；非法值不会转换为 `NaN` 发给 Host。
- 参数行使用 `settings/draft.ts` 的稳定 `uid`（`FieldDraft`）作为 React key，选项文本随行存放，杜绝用数组下标当 key 导致的串字段。
- 默认模型下拉由 `defaultModelCatalog()` 生成，只含启用供应商下的启用模型，与 Host 校验同源；不可用项显示原因而不是可选中。

提示词库抽屉约定：

- 抽屉放在创作页提示词区域，展开/收起按钮带 `aria-expanded`，不新增主标签页、不使用弹窗。
- 分类栏横向滚动；请求带最新序号，旧响应不得覆盖新状态；词条网格内部滚动、滚到底自动续载下一页（无「加载更多」按钮），加载/空/错误都有明确反馈。
- 26 个分类（含 NSFW 分类）与全部个人预设默认渲染、可搜索、可插入，没有 NSFW 开关或过滤；词库不接入 AI。
- 词条以逗号规范追加/精确移除，不重复，写入当前聚焦的文本框；负面分类与其他词条一致；个人预设整段追加到当前聚焦的文本框。所有插入走 draft 的 functional `setState`，不打断上传状态。
- 键盘可操作、触控目标沿用 `coarse` 的 44px、375px 不横向溢出、尊重减少动态效果设置。

## 验证流程

`pnpm run verify` = `typecheck` → `build` → `test`，顺序不可交换：`tests/client-contract.test.mjs` 会加载构建产物 `lib/client.js` 并在缺失时**失败**（此前是静默 return，导致坏构建也能绿灯）。`tests/client-settings.test.mjs` 直接导入 `src/client/settings/draft.ts` 的纯逻辑（Node 原生 TypeScript 类型剥离），无新增测试依赖。详见 [docs/TESTING.md](./docs/TESTING.md)。
