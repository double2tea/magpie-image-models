# 图片供应商接入约定

本约定描述 Image Models 当前实现，可供其他来源插件与消费者对齐。
它不是 Magpie 官方插件标准。本文区分 2026-11-14 的两个只读源码证据：
本机行为参考此前的核心源码快照 `7199afbb`；官方主仓 `origin/main` 快照为
`11ddf076b46a5fcb7ed80b58bba052c07a102fdb`（2026-11-14 15:46:34 +08:00）。
本机 Magpie 为 0.1.4143，不把该版本等同于任一源码快照，也未修改核心。

## 核心公共调用

- MCP：`generate_image` 接受提示词、模型、参考图、路径、
  `size`、`quality`、`background`、`complexity`、`n`；异步用同一 ID 查询。
- HTTP：`POST /v1/images/generations`、`POST /v1/images/edits`。
  JSON 和 multipart 由来源插件解析。HTTP 另支持 `output_format`、
  `mask`、`markup`。并非每个供应商都接受全部字段。
- 插件的公共成功结果为 `{created,data:[{b64_json,media_type}]}`；
  原生 Gemini 接口另保留其原生形状。错误为非 2xx 和
  `{error:{message,type}}`，不得吞错或自动重提付费任务。
- 插件收到的显式请求参数必须有明确映射或在上传／提交前报错；
  不能因为可忽略元数据就丢弃用户请求的字段，也不能盲目透传未知参数。
- 标准像素 `size=WIDTHxHEIGHT` 继续有效；能否精确输出由供应商决定。
  不传参数时不擅自加分辨率、画质或背景默认值。

## 可忽略的插件元数据扩展

模型 config 和 `provider.models` 发布相同语义，后者还必须保留核心需要的
`api`、`capabilities.input/output`，避免破坏路由或媒体类型识别。

| 字段 | 形状与含义 |
|---|---|
| `supported_parameters.<name>` | `{type:"enum",values:[非空字符串...]}`，声明可选值 |
| `supported_parameters.input_references` | `{type:"range",min:整数,max:整数}`，声明参考图数量 |
| `media_request.size` | `"pixels"` 或 `"aspect-resolution"` |
| `capabilities` | 来源插件保留的原始能力、组合约束与证据 |

官方源码的 OpenRouter 图片模型测试数据已有 `supported_parameters` 的
enum/range 结构，可作为兼容已有数据形状的参考；它本身不能证明核心会把插件的
同名字段完整发布给消费者。`media_request` 仍是本插件扩展。

比例、清晰度、尺寸、画质、背景、输出格式分别使用 `aspect_ratio`、
`resolution`、`size`、`quality`、`background`、`output_format`。
`edit_precision` 是可忽略扩展；已有消费者不必实现它。
枚举不表达跨参数笛卡尔积保证，实际组合仍由来源校验。

- 原始能力 `null`／字段缺失：未知，省略对应公共元数据，不推断为无限或禁止。
- 原始能力空数组／`edit:false`：明确不支持，来源拒绝请求；
  不支持参考图的公共数量为 0–0。
- 编辑专用模型 `min=1`；可生成也可编辑的 `min=0`。
  有蒙版时更小的上限、源图保持尺寸等条件记录在来源能力中并由来源执行。
  当前公共字段不能完整表达这些交互，不伪造统一控件。
- `ratio@tier` 是本插件的 `size` 扩展编码，不是核心正式语法。
  消费者只有看到 `media_request.size="aspect-resolution"` 才可采用；
  普通消费者仍可使用原有像素请求，无须读取任何扩展元数据。

## 职责与发现

来源插件负责认证、供应商字段转换、上传、异步查询、下载、能力校验。
消费者负责通用控件和请求，不增加供应商／模型名称判断。
当前宿主的 `/models` 会过滤扩展字段。从 0.5.0 起，三个渠道刷新成功时会更新同一宿主
共享的 `provider` 配置。Design 从这里读取新增型号和能力变化，`mediaCatalogRefreshed`
表示该来源已返回过有效目录，可据此判断映射目标是否已撤回。

官方快照的图片 MCP 工具没有 `aspect_ratio`、`resolution`、`edit_precision`、
`enable_prompt_expansion` 等独立入口。普通图片 HTTP 网关读取额外字段到 `Extra`，
但通用图片与 OpenRouter 图片路径重建上游请求时不普遍转发它们；可转发的标准字段
及其处理因适配路径而异，编辑路径包含参考图、`mask`、`markup`。
例如官方火山图片适配器会复制 `Extra`，但不支持 `mask`／`markup`；
不能把某一适配器的行为推广到所有渠道。
因此插件只能保证**抵达插件边界**的字段被映射或拒绝；核心提前丢弃的字段无法由
插件检测。扩展字段通过网关保留或明确报错需要核心后续支持。

官方快照的视频部分对远程和火山适配路径会复制额外字段；TTS `/v1/audio/speech`
保留并重写请求中的模型字段。这些事实不代表图片、音乐、音效或识别已有统一的
额外参数合同，也不扩大本图片插件的职责。

WaveSpeed 读取 `api_schema` 中的请求 schema，按已实现的字段和已识别的约束筛选；
这不保证理解供应商 schema 的全部语义。未知字段或协议明确排除；
新编辑端点可独立选用，生成／编辑配对只使用明确维护的映射。
用户覆盖 > 实时 schema > 内置初始声明。刷新失败时同一账号的内存缓存带有
`Symbol.for("magpie.fellBack")` 标记，无缓存时向宿主报告错误。
Right Code 和 12ai 在刷新时读取 `/v1/models`，根据已支持的图片系列和端点类型筛选。
系列预设与实时声明分别处理，后者可覆盖枚举和参考图上限。未知图片协议记入待适配日志。

新增供应商只需发布同一能力语义并实现协议映射；新媒体语义必须先扩展公共约定，
不承诺任意协议零适配。核心正式接纳、完整元数据转发及其他仓库采纳仍需后续对齐。

## 可运行验证

`node --test *.test.mjs` 验证三个渠道的注册、元数据、参数边界和模拟请求。
设置 `DESIGN_CONTRACT_ROOT=/path/to/packages/minimax-design` 后还会只读调用
真实 Design 的发现、spec、请求适配器，并模拟宿主过滤后的共享配置路径；
不修改消费者代码，也不提交真实生成。模拟调用不是活动网关或界面端到端验证。
真实 schema 快照见 `test-fixtures/wavespeed-models.json`，来源与日期记录在文件内。
