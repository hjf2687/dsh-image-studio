# 模型配置示例（不含密钥）

这些只是协议示例，不会自动添加到你的配置中。请以供应商当前文档为准，模型名、参数与额度可能变化。

## 千问 OpenAI Images 兼容

供应商：

```json
{
  "name": "千问",
  "protocol": "openai-images",
  "baseUrl": "https://maas.qianwenaiapi.com/compatible-mode/v1",
  "authIn": "header",
  "authHeader": "Authorization",
  "authScheme": "Bearer"
}
```

模型 `qwen-image-3.0-pro`：

- 请求路径：`/images/generations`
- 参考图：`data-url`，字段 `image`，允许多张，最多 3 张；生成与编辑使用同一路径。
- 输出：`data[].url` 或 `data[].b64_json`，插件自动识别。

可添加参数：

| key | API 字段 | 类型 | 示例 |
|---|---|---|---|
| size | size | size | 默认 `1024x1024` |
| n | n | integer | 1–6，默认 1 |
| negative_prompt | negative_prompt | textarea | 按需 |
| seed | seed | integer | 0–2147483647 |
| prompt_extend | prompt_extend | boolean | 默认 true |
| watermark | watermark | boolean | 默认 false |
| response_format | response_format | select | `url` / `b64_json` |

不要把千问 2.1 Pro 不支持的 `negative_prompt` 继承给它。

## SenseNova 同步生成与编辑

供应商基础地址为 `https://token.sensenova.cn`，使用 Bearer 请求头。

模型 `sensenova-u1.5-fast` 或 `sensenova-u1.5-lite`：

- 文生图路径：`/v1/images/generations`
- 参考图方式：`image-url-objects`
- 图片字段：`images`
- 编辑路径：`/v1/images/edits`
- 最多参考图：5
- 响应：`data[].url` 或 `data[].b64_json`

此模式会生成如下 JSON 参考图结构：

```json
{
  "images": [
    { "image_url": "data:image/png;base64,..." }
  ]
}
```

尺寸、输出格式、水印和提示词扩展应作为该模型自己的参数添加。

## NAI 图片直链（GET + 二进制响应）

此示例只对应 `https://nai.sta1n.cn/generate`，不适用于所有 STA1N 入口。

供应商：

```json
{
  "name": "NAI 图片直链",
  "protocol": "http-template",
  "baseUrl": "https://nai.sta1n.cn",
  "authIn": "query",
  "authQueryName": "token"
}
```

模型：

- 接口模型 ID：按供应商当前模型名填写；
- 请求路径：`/generate`
- 请求方式：`GET`
- 提示词字段：`tag`
- 模型 ID 字段：`model`
- 响应类型：`binary`
- 参考图：`none`

参数按当前文档添加，如 `artist、size、steps、scale、cfg、sampler、negative、nocache、noise_schedule`。插件会把这些参数和鉴权信息放进 URL 查询串，并直接校验、保存响应图片。

注意：查询串鉴权可能进入上游访问日志。`sta1n.ai/v1` 与 `nai.sta1n.cn` 的其他 Chat/任务端点不能盲目套用此配置。

## 通用异步任务骨架

适用于「创建任务 → 查询状态 → 返回图片 URL」的接口。下面仅展示配置形状，路径和成功状态值必须替换为供应商真实值：

```json
{
  "endpoint": "/v1/media/generate",
  "method": "POST",
  "bodyTemplate": {
    "model": "{{model}}",
    "prompt": "{{prompt}}",
    "params": {
      "aspect_ratio": "{{param:aspect_ratio}}",
      "images": "{{references}}"
    }
  },
  "reference": {
    "mode": "data-url",
    "field": "params.images",
    "multiple": true,
    "maxImages": 16
  },
  "response": {
    "type": "json",
    "imagesPath": "result_urls"
  },
  "polling": {
    "jobIdPath": "data.task_id",
    "statusPath": "status",
    "pollUrl": "/v1/tasks/{{jobId}}",
    "successValues": ["REPLACE_WITH_REAL_SUCCESS_STATE"],
    "failureValues": ["failed", "error"]
  }
}
```

若首次响应直接包含图片，插件会优先保存，不额外轮询。只有首次响应没有图片且配置了 `polling` 时才提取任务 ID。
