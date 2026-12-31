# 映像工坊（Image Studio）

一个独立的 DeepSeek Harness 生图插件。供应商与模型由用户配置，模型参数不在代码中写死；同一模型配置同时驱动「创作」页和 AI 对话工具。

## 功能

- **创作**：文生图、图生图、多图参考；上传本地图片或选择画廊图片；参数控件随模型定义变化。
- **画廊**：对话与手动生成的作品统一网格展示，支持搜索、来源/模型筛选、分页、详情、下载、删除、再次创作和用作参考。
- **设置**：供应商 → 模型树；默认模型、统一图片目录和 AI 确认策略。切换供应商/模型前会提示保存未提交的编辑。
- **提示词库**：创作页的提示词区域提供可展开抽屉，按分类浏览、中文/英文搜索、滚动到底自动续载；词条点击后插入当前聚焦的文本框（主提示词或文本类参数），负面分类词条也按普通词条处理，不再单独标注；个人预设可整段插入、新增与删除。快照中的全部分类（含 NSFW 分类）和全部个人预设都直接可见，不做 NSFW 筛选；用户新增/删除的预设持久化在自己的数据目录，词库只服务于创作页的手动点选，不提供给 AI 使用。
- **对话工具**：AI 可查看模型目录、读取会话附图、检索画廊并生成图片；结果通过 DSH 附件进入模型上下文，同时显示在聊天工具卡中。

## 页面入口

安装并启用后，左侧栏选择「映像工坊」。主面板包含创作、画廊、设置三页。侧边栏条目与主面板使用同一个 `image-studio` ID。

## 模型驱动参数

添加模型时，在「模型参数」中逐项定义：

- 参数 key：创作页状态和 AI `params` 使用的名称；
- API 字段名：发送给供应商的字段，支持 `params.size` 这类嵌套路径；
- 类型：文本、多行文本、数字、整数、开关、单选、尺寸；
- 默认值、必填、范围、步长、选项、说明和是否归入高级参数。

例如，同一个 `size` 可以按模型分别配置为 `1024x1024`、`1K`、中文尺寸名，或完全不出现；插件不会把某个模型的参数强加给其他模型。

## 供应商协议

### OpenAI Images 兼容

适合 `/images/generations` 及类似 JSON/Multipart 接口。支持：

- 自定义生成与编辑路径；
- 提示词和模型字段名；
- URL、Base64、Data URL 输出；
- Data URL、纯 Base64、`image_url` 对象数组、Multipart 参考图。

### 通用 HTTP 模板

支持 `POST / PUT / GET`、请求体模板、查询参数鉴权、异步轮询，以及 JSON、二进制图片和 Markdown 图片链接响应。

模板变量：

```text
{{model}}           接口模型 ID
{{prompt}}          提示词
{{reference}}       单张参考图
{{references}}      参考图数组
{{param:参数key}}    某个动态参数
{{jobId}}           轮询任务 ID（仅轮询 URL）
```

未定义的完整变量会移除所在对象属性。API 字段与响应路径支持点号嵌套和数组下标，如 `params.images`、`choices.0.message.content`。

## 设置与默认模型

- **供应商与模型树**：供应商负责连接与鉴权，模型负责请求路径、参考图与动态参数。删除供应商时，其下模型会一并级联删除（Web 编辑器在确认框中明确告知数量，已生成图片不受影响）。
- **默认模型**：只列出「启用供应商下的启用模型」。停用的供应商或其模型不能设为默认，与 Host 校验一致；否则下拉框会给出一个保存时必然被拒绝的选项。若当前默认因停用而失效，下拉框会保留并标注原因，而不是静默换一个。
- **草稿保护**：供应商/模型编辑器有未保存修改时，切换节点会先弹出确认；重复点击当前节点不会打扰。树上有「未保存」标记。
- **偏好不被覆盖**：「设为默认」只提交 `defaultModelId` 这一个字段，不会连带写回或丢弃你尚未保存的目录、AI 策略等偏好；「保存偏好」也只提交真正变化的字段。
- **动态参数身份**：每个参数行持有稳定的内部 ID（不是数组下标），新增/删除/重排参数时选项文本不会串到别的参数上；参数 key 重复会在保存前就地提示。

## AI 确认策略

`always` **只约束 AI**，不影响创作页的手动生成——人在创作页按下「生成」本身就是确认动作。三种策略：

- **随心所欲（默认）**：明确生图指令直接执行；AI 主动增加创作且意图模糊、成本或数量异常时，可自行决定是否先询问。不机械地每次问，也不被禁止询问。
- **每次先询问**：由执行层强制，不只是提示词。AI 的对话调用不请求供应商，直接返回一次性确认令牌；AI 在你发送新的明确同意消息后，携带令牌和完全相同的参数再次调用才会生成。参数、模型或参考图有任何改动都会使令牌失效，令牌 10 分钟过期且只能使用一次。
- **完全自动**：按对话意图直接执行，不额外确认。

插件不提供「手动取消创作」：发起后需要等待完成或失败，成功生成的图片会保存到画廊。

AI 可使用的图片引用：

```json
{ "type": "latest" }
{ "type": "message", "messageId": "消息 ID", "attachmentId": "可选附件 ID" }
{ "type": "gallery", "id": "画廊图片 ID" }
```

`latest` 取最近一条真实用户消息中的图片；`message` 可取当前会话 surface 中任意角色的历史附图。`image_studio_session_images` 用于发现消息与附件 ID。

## 提示词库

插件内置一份提示词库快照，生产启动只读包内 `prompt-library/`，**不需要安装或运行 ComfyUI**：

- 当前快照：26 个分类、3636 条词条、2 个个人预设；默认全部返回，不做 NSFW 过滤。
- 分类顺序以 `tags.json` 的 `order` 为准，其余文件按文件名顺序并入；角色名集中在 `25_人物名.json`，个人预设单独存放。
- 快照已做过本地整理（多轮）：`99_自定义.json` 已拆入 `20_动作.json` / `25_人物名.json`；`25_人物名.json` 已修复 12 条绝区零中文占位标签、合并鸣潮重复联动角色、补入 54 位热门二次元角色并按作品分块排序；同时修复了跨分类语义重复与错位归类，补入身体/表情/动作/服饰/NSFW 类常用词条。**重新执行同步脚本会用源目录覆盖这些改动**。
- 快照只包含 JSON 数据文件，不包含生成出来的来源说明文档；**源目录中未发现任何许可证文件，因此本快照不声明任何开源许可证或再分发授权**；它只作为用户本人本地数据的只读副本供插件检索。
- 包内 `presets.json` 的 2 条只是**初始基线**；用户新增/覆盖/删除个人预设后，结果保存在数据根的 `prompt-presets.json`（见下文“图片与配置存储”）。重新同步快照或升级插件都不会覆盖用户自己的预设文件。

创作页的提示词库抽屉：

- 分类横向滚动，中文/英文/别名/说明/分类都可搜索；词条网格固定高度、内部滚动，滚到底自动加载下一页，不再有「加载更多」按钮；
- 词条以逗号规范追加到当前聚焦的文本框（主提示词或文本/多行参数），再次点击可精确移除；负面分类词条与其他词条完全一致，没有专属角标，也不做自动路由；
- 个人预设作为独立分组，点击后整段追加到主提示词；预设可新增（把当前主提示词保存为预设）和删除，写入后立即反映到接口与抽屉，不需要重载整个词库；
- 全部分类（含 NSFW 分类）与全部个人预设默认可见、可搜索、可插入；没有「显示 NSFW」开关，也不做成人内容过滤。

HTTP 接口：

```text
GET    /api/prompt-library?query=&category=&offset=0&limit=60
       → { entries, total, offset, limit, categories, presets, warnings }
POST   /api/prompt-library/presets  { name, text }
       → { presets }
DELETE /api/prompt-library/presets  { name }
       → { presets }（名称不存在时 404 PRESET_NOT_FOUND）
```

`limit` 为 1–100（默认 60）；接口返回全量词条与个人预设，不接受也不解析 `includeNsfw`；`category` 接受稳定分类 ID 或分类名；`entries/categories` 中的 `adult` 仅作展示标签，不影响查询结果；`presets` 会随 `query` 过滤。解析失败的单个文件只进入 `warnings`，不会拖垮整个词库。

预设写接口沿用 Connection 鉴权与统一错误结构：名称去除首尾空白后 1–80 个字符，文本去除首尾空白后 1–32768 个字符，最多 100 条；同名（按 trim 后比较）为覆盖（upsert），删除不存在的名称返回 404；每次写入都返回完整 `presets`。写入串行执行，并通过临时文件 + rename 原子落盘（Unix 上权限 0600），失败不会改内存中的查询结果。

提示词库**不注册 AI 工具**：它只服务于创作页的手动点选。AI 工具保持 4 个（模型目录、会话附图、生成、画廊），生成工具的说明也不再引导 AI 检索词库。

重新同步本地快照（不会执行或复制源插件的 Python/JS 代码）：

```powershell
pnpm run sync:prompt-library -- --source "D:\path\to\ComfyUI-PromptLibrary\data"
# 只看将复制/删除哪些文件：
node scripts/sync-prompt-library.mjs --source "D:\path\to\ComfyUI-PromptLibrary\data" --dry-run
```

同步脚本**默认 dry-run**，只有显式传 `--commit` 才会替换快照；源目录必须包含 `tags.json` 和至少两个普通 JSON 文件，避免残缺目录清空词库。源目录与目标目录必须相互独立：路径相同、目标是源的祖先、或源是目标的子目录都会在读写前拒绝，dry-run 也不例外。替换会先写入同级临时目录，成功后再切换，失败时回滚；若回滚也失败，错误信息会给出旧快照备份位置，便于手动恢复。同步脚本复制源目录中不以 `_` / `.` 开头的 JSON（含 `tags.json`、`99_自定义.json`），把 `_presets.json` 复制为 `presets.json`，并删除旧版本遗留的 `SOURCE.md`；源目录中已删除的分类文件会从快照移除。同步只改包内只读快照，**不会触碰数据根的用户预设文件 `prompt-presets.json`**。同步后运行 `pnpm run test:prompt-library` 核对条数与解析结果。注意：本快照已做过本地整理，重新同步会覆盖所有本地改动（恢复源目录的 `99_自定义.json`、移除 `25_人物名.json`、覆盖 `30_服饰.json` 等），整理前请先备份。

## 图片与配置存储

默认数据根为 `$DSH_HOME/image-studio`；未设置 `DSH_HOME` 时为 `~/.dsh/image-studio`。

- `settings.json`：供应商、模型和偏好；密钥只保存在 Host，不返回浏览器。
- `gallery.json`：画廊元数据索引。
- `images/`：默认统一图片目录，可在设置中修改。
- `prompt-presets.json`：用户自己的个人预设（`{ 名称: 完整提示词文本 }`）；文件不存在时使用包内 `presets.json` 的 2 条基线，第一次保存时创建。

更换图片目录时，默认选择「保存并迁移当前画廊」：先完整复制，再切换目录和索引，最后清理旧副本。不会在会话目录或图片目录内另建缩略图。

「扫描目录」可将统一目录中尚未索引的图片补入画廊，来源标记为「目录收录」。

### 画廊分页

画廊不再一次加载全部记录：`GET /api/gallery?query=&source=&modelId=&offset=0&limit=60` 返回 `{ images, total, offset, limit }`，客户端只渲染当前页的图片（原图按需加载）。`modelId` 过滤按模型的真实 ID 匹配，而不是显示名称。共享状态接口 `GET /api/state?galleryLimit=0` 返回空 `gallery` 加 `galleryTotal`，因此打开工坊时不必先下载全部提示词和参数；不带参数的 `/api/state` 仍返回完整画廊，保持兼容。

## 本地构建

需要 Node.js 24+ 与 pnpm 11.9：

```powershell
pnpm install
pnpm run verify
```

`prepack` 也会执行同一套验证，避免发布过期或缺失的构建产物。npm 发布包包含 `docs/**`，打包冒烟测试会检查 README 中的相对文档链接都存在于 `npm pack` 文件清单。

`verify` 按固定顺序执行三步，缺一不可：

1. `pnpm run typecheck` — `tsc --noEmit`；
2. `pnpm run build` — 产出 `lib/index.js` 与 `lib/client.js`；
3. `pnpm test` — `node --test tests/*.test.mjs`。

顺序有意义：契约测试会加载真实的 DSH lazy-CJS 客户端 bundle，**`lib/client.js` 缺失时直接失败**，不会静默跳过。所以请先 build 再 test；只想跑设置页纯逻辑测试可用 `pnpm run test:settings`，提示词库 Host 测试可用 `pnpm run test:prompt-library`。测试不依赖任何额外测试框架，全部基于 Node 内置 `node:test`。细节见 [TESTING.md](./docs/TESTING.md)。

安装到普通 Web profile 可使用：

```powershell
dsh plugin --profile <profile> add D:\tools\AI\DSH-plugins\dsh-image-studio
```

Desktop profile 由 Electron 独占管理，可在其 `package.json` 中添加本地链接：

```json
"@hjf2687/dsh-image-studio": "link:D:/tools/AI/DSH-plugins/dsh-image-studio"
```

并在 Desktop 的 `cordis.patch.yml` 中加入：

```yaml
- insert:
    - id: image-studio
      name: '@hjf2687/dsh-image-studio'
```

在 profile 中执行 `pnpm install --ignore-scripts` 建立链接。也可通过 DSH 插件管理界面添加此目录；安装后刷新当前 Web GUI。

## 安全说明

- 不随插件附带任何供应商密钥，也不会自动导入参考文档中的密钥。
- 生成接口可能产生费用；开发测试使用本地 Mock，不调用真实付费模型。
- 供应商错误会限制长度并脱敏；不会把 API 密钥转发给图片下载 URL。
- 供应商请求手动处理重定向：同源保留请求头，跨源仅保留 `Accept` 与必要的 `Content-Type`，不会把 Authorization、查询串或自定义密钥头转发到新源。
- 所有 HTTP API 与媒体路由都在处理前调用 DSH Connection 的 `requestRejection`，执行与宿主 `/api` 相同的 Host/Origin 与浏览器会话检查；未认证请求得到 401，跨站来源得到 403。
- 该检查依赖宿主提供 Connection 服务。宿主**未提供** Connection 时 HTTP API 直接 fail-closed：返回 `HTTP_AUTH_UNAVAILABLE`（503），不再以「不加检查」的方式继续运行；此时只有插件内的对话工具可用，因为它们不走 HTTP。
- 供应商返回的图片 URL 默认禁止解析到本机、内网、链路本地和保留地址，并逐跳检查重定向；本地服务确有需要时，可单独为该供应商开启 `allowPrivateImageDownloads`。
- 查询串鉴权仅用于接口明确要求的供应商，因为查询串可能进入上游访问日志。

更多配置示例见 [MODEL_RECIPES.md](./docs/MODEL_RECIPES.md)，构建与测试约定见 [TESTING.md](./docs/TESTING.md)。
