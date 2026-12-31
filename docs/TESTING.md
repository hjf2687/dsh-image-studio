# 验证与测试约定

本插件不引入任何测试框架依赖，全部使用 Node 内置 `node:test`。

## 顺序：typecheck → build → test

```powershell
pnpm run verify
```

等价于：

```powershell
pnpm run typecheck   # tsc --noEmit
pnpm run build       # tsdown → lib/index.js + lib/client.js
pnpm test            # node --test tests/*.test.mjs
```

顺序不可交换，原因有两条：

1. **契约测试读取构建产物**。`tests/client-contract.test.mjs` 会真正执行 `lib/client.js`，验证 DSH lazy-CJS 包装（`window.__ModuleLoader__.load({ id, factory })`）与导出形状。以前这个测试在产物缺失时直接 `return`，于是「构建坏了」也能绿灯；现在改为**缺失即失败**。
2. **TypeScript 不落到产物**。`node --test` 通过 Node 原生类型剥离直接导入 `src/` 下的纯逻辑模块，不经过 `lib/`，因此逻辑测试可以先跑；但任何涉及客户端 bundle 的断言必须有 build 产物。

单独跑设置页纯逻辑测试：

```powershell
pnpm run test:settings
```

## 提示词库测试

```powershell
pnpm run test:prompt-library
# 不依赖构建产物，直接测 src（当前会话的定向验证方式）：
$env:IMAGE_STUDIO_TEST_SOURCE=1; node --test tests/host-prompt-library.test.mjs
```

该测试只读取包内 `prompt-library/` 快照，**不需要安装或启动 ComfyUI**。它会输出实际条数诊断（当前快照为 3636 条 / 26 分类 / 2 个预设，全部默认可见，以测试输出的 `snapshot:` 行为准）；测试本身断言当前快照的精确计数，重新同步导致条数变化时应同步更新 `SNAPSHOT` 常量与文档中的数字。

个人预设持久化也在同一文件中覆盖：从包内 2 条基线初始化、保存新增/同名覆盖、删除既有预设、重启后从用户文件读取、并发保存与增删交错不丢数据、名称/文本/100 条上限校验，以及 `POST/DELETE /api/prompt-library/presets` 的 HTTP 契约（鉴权仍由 Connection 检查，未加载词库的旧 Handler 返回 409）。这些测试**全部使用 `os.tmpdir()` 下的临时数据根与临时 `prompt-presets.json`**，不会读写真实的 `$DSH_HOME/image-studio` 用户数据；Unix 上还会校验文件权限为 0600（Windows 不校验 mode）。

同步脚本可在临时目录里被完整测试（复制、跳过 `_`/`.` 文件、预设改名、清理陈旧文件与旧版 `SOURCE.md`、默认 dry-run 不写盘、残缺源拒绝、source/target 相同或互相包含时拒绝、临时目录替换与失败回滚）。`tests/sync-prompt-library.test.mjs` 还通过注入 rename 故障验证正常回滚与回滚失败时的备份位置提示。想核对真实源目录是否发生变化：

```powershell
node scripts/sync-prompt-library.mjs --source "D:\path\to\ComfyUI-PromptLibrary\data" --dry-run
```

提示词库 Host 测试的源码模式也会带动 `tests/host-runtime.test.mjs`、`tests/host-security.test.mjs`，它们断言生产工具总数为 4；提示词库仅供创作页手动使用，不注册 AI 工具。

## 测试分层

| 文件 | 覆盖 |
|---|---|
| `tests/client-settings.test.mjs` | 设置页纯逻辑：参数行稳定 uid、选项文本不串行、偏好稀疏 patch、默认模型候选集合、切换节点确认判定 |
| `tests/client-contract.test.mjs` | 客户端注册表、密钥只写、生成入口统一、三页常驻、设置页契约、verify 顺序、客户端 bundle 加载 |
| `tests/client-create-*.test.mjs` | 创作复用、参数过滤、引用容量、上传竞态与 Object URL 生命周期 |
| `tests/client-gallery-*.test.mjs` | 分页契约、请求序号、对话框焦点规则及集成约束 |
| `tests/client-prompt-library*.test.mjs` | 全量分类与预设展示、搜索与滚动自动续载、单/多词条插入移除、词条不分正负、焦点与抽屉接线 |
| `tests/host-prompt-library.test.mjs` | 包内快照条数与分类顺序、`{order,tags}`/裸分类解析、去重与坏文件 warnings、全量搜索/分类/分页、HTTP GET API、用户预设持久化（基线/保存/覆盖/删除/重启/并发/校验/HTTP POST+DELETE）、同步脚本（含旧版 `SOURCE.md` 清理） |
| `tests/package-pack.test.mjs` | `npm pack --dry-run --ignore-scripts --json` 发布清单：包含 `docs/**`，并验证 README 相对链接目标均在包内 |
| `tests/host-*.test.mjs` | Host 存储、生成、安全、运行时 |

`tests/host-*.test.mjs` 通过 `IMAGE_STUDIO_TEST_SOURCE=1` 可直接导入 `src/host/index.ts`，默认导入 `lib/index.js`。

## 并行开发注意

`lib/` 是构建输出，当前已被 Git 跟踪；请提交最终验证后的产物，避免源码与发布包漂移。多个代理同时构建会互相覆盖，因此：

- 需要验证打包时使用独立输出目录，例如 `tsdown --out-dir tmp/verify-lib`，不要写 `lib/`；
- 不要在别人正在修改 `src/` 时跑全量 build，构建失败可能来自对方的半成品文件，而不是你的改动；
- 提交前由整合者统一跑一次 `pnpm run verify`。