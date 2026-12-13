# 能力发现验证 · 2026-12-13

0.5.0 在已登录账号下只读查询，Right Code 返回 8 条，12ai 返回 89 条并匹配
13 个图片型号，其中包括 `gemini-2.5-flash-image`。WaveSpeed 匹配 48 条。
隔离 Magpie 网关验证了模拟新型号以及参考图上限从来源共享配置同步到 Design。
未调用付费生成。以下保留此前版本的验证记录。

## 历史验证 · 2026-11-14

本轮修改和测试，不发布、不重启应用、不生成付费媒体。

## 真实只读来源

使用现有登录凭据发出 GET，凭据未输出或写入回执：

| 来源 | 实际返回 | 结论 |
|---|---|---|
| Right Code `https://api.site/v1/models` | 7 个模型，行字段 `id/object` | 不足以发现参数；维护声明及显式覆盖 |
| 12ai `https://cdn.12ai.org/v1/models` | 80 个条目，含 ID、所属、端点类型 | 不足以发现参数；不自动猜协议 |
| WaveSpeed `https://api.wavespeed.ai/api/v3/models` | 1144 个条目，含 `api_schema` | 按已实现请求协议筛选并读取参数 |

实际新 hook 再次 GET WaveSpeed 成功，得到 42 个兼容图片端点；
242 个图片端点因额外字段、协议或非位图输出等不满足当前实现而排除，
不把它们称为不可用模型。原有 8 个端点全部保留。
42 个条目的元数据均通过当前 Design `mediaCapability()` 转换。
这不等于 42 个端点全部实际生成或费用验证。

## 自动化

命令：

```sh
DESIGN_CONTRACT_ROOT=/Users/chacha/Documents/Projects/magpie-minimax-design-macos/packages/minimax-design node --test *.test.mjs
```

34 项通过、0 失败、0 跳过；`git diff --check` 通过。
包含三渠道模型 hook 的共同字段合同、未知和不支持区别、显式上限、
用户覆盖、新供应商名称、原有像素及 multipart 调用回归。
Design 联调直接导入消费者代码，覆盖直接提供能力时的发现 → spec → adapter →
插件最终模拟上游请求；16 张上限、17 张拒绝及 `16:9@4K` 到渠道字段的转换均通过。
另一个模拟宿主过滤的用例确认：配置只包含启动时内置声明，动态变化不会进入 Design。
Design 仓库没有被本轮修改。

## 核心边界和未激活状态

本机 Magpie 为 0.1.4143；此前用于核对宿主的源码快照为 `7199afbb`，
本机版本未被证明与该快照一致。
该快照的 host `rowOf()` 和 Go plugin model 结构会丢弃自定义媒体元数据，
且静态 config 的 native-model 转换不会保留扩展字段。
本轮同时使用配置声明和 `provider.models` hook 发布，保持核心原生
`api`、输入／输出类型；这不能越过宿主序列化的字段白名单。
Design 的 provider 配置补充路径只能取得启动时的内置声明，动态模型和能力不会
自动写回该配置。实时能力的端到端发现仍需宿主和消费者共同支持。

另于 2026-11-14 只读核对官方主仓 `origin/main` 快照
`11ddf076b46a5fcb7ed80b58bba052c07a102fdb`（15:46:34 +08:00）：
通用图片及 OpenRouter 图片路径重建请求时不普遍转发额外字段，而火山图片
适配器会复制 `Extra`，不同路径不能混同。插件无法发现请求进入
插件前已被丢弃的参数。此次只保证抵达插件的显式字段被映射或明确拒绝，
不声称扩展参数已能穿透核心。

官方 OpenRouter 图片测试快照含 `supported_parameters` enum/range，但尚未证明
该字段可从插件经宿主完整发布；`media_request` 和 `ratio@tier` 是插件扩展，
未声称 Magpie 核心正式支持。组合限制由来源插件校验。
输出格式、蒙版和条件参考图上限目前没有完整的通用 Design 控件。

本机 local-plugins 仍为任务开始前的 0.4.1 文件；
本轮没有覆盖活动安装或执行 sync，以免未经确认改变正在运行的应用。
修改位于工作区，未提交、推送或发布。需安装新工作区版本并刷新后，
才能验证实际网关／界面的最终暴露结果。
