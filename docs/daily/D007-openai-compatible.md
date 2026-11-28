# D007：OpenAI 兼容 Provider（非流式）

## 今天解决什么问题

D6 的注册表只解决了「有哪些模型」，今天解决「怎么真的调一次模型」。目标是用 Node 原生
`fetch` 打通 OpenAI 兼容的 `chat/completions`，不引入官方 SDK——零运行时依赖是本项目红线，
手写一遍也能看清 SDK 替你藏掉的消息映射、错误归一化和取消语义。

## PI 源码对照

| 概念 | PI 位置 | 教学版位置 |
|---|---|---|
| Provider 工厂样板 | `ai/src/providers/deepseek.ts` | `openai-compatible.ts` 构造函数 |
| 真实请求实现（PI 用 openai SDK） | `ai/src/api/openai-completions.ts` | `OpenAICompatibleProvider.complete` |
| 消息形态转换 | `ai/src/api/transform-messages.ts` | `toOpenAIMessages` |
| 错误归一化 | `ai/src/utils/error-body.ts` | `src/ai/errors.ts` |

PI 的实现还包含 OAuth、重试、prompt cache、图片多部分内容等生产能力；教学版只保留非流式
文本 + 工具调用历史，其余在对应天数补齐。

## 关键设计

1. **纯函数与 I/O 分离**。`toOpenAIMessages`、`mapFinishReason`、`parseCompletionResponse`
   都是导出的纯函数，不碰网络，单测可以逐函数断言；Provider 类只负责 fetch、鉴权与信号。
2. **消息映射规则**
   - user 文本块拼接；图片降级为单行占位（PI 同款策略，等视觉模型接入再编码 image_url）
   - assistant 的 thinking 块丢弃（D71 处理 thinking 连续性），toolCall 序列化为
     `tool_calls`，参数是 JSON 字符串
   - toolResult 映射为 `role: "tool"` + `tool_call_id`，这是多轮工具调用能闭环的关键
3. **finish_reason 映射**：`stop/end_turn/content_filter → stop`，`length → length`，
   `tool_calls/function_call → toolUse`，未知值保守映射为 `error`，绝不假装成功。
4. **取消与超时取并集**：外部 `AbortSignal` 与 `AbortSignal.timeout()` 用 `AbortSignal.any`
   合并；信号触发时原样抛出信号原因（AbortError/TimeoutError），调用方按 name 区分，
   只有网络层故障才包装成 `ProviderError`。
5. **错误不返回半成品**：非 2xx 抛带状态码和 500 字摘要的 `ProviderError`；响应缺
   `choices[0].message` 或工具参数是坏 JSON，同样抛错——Agent Loop 只处理结构完整的消息。
6. **fetch 可注入**：构造参数 `fetchImpl` 默认全局 fetch，测试传入假实现，零网络、零等待。

## 测试清单（57 项中新增 20 项）

- 消息映射：三角色 + 工具历史、thinking 丢弃、图片占位
- finish_reason 8 种取值映射
- 响应解析：纯文本、工具调用、畸形响应、坏工具 JSON
- Provider：无 key 拒绝、请求 URL/头/体形状、401 归一化、网络故障包装、
  外部 abort 透传 AbortError、20ms 超时触发 TimeoutError（假 fetch 监听信号，不真等）

## 明天（D8）

SSE 流式：自研 `EventStream<T>`（push/end/订阅/终止态）+ SSE 行解析器（任意分片、
`data: [DONE]`），让 Provider 支持 `stream()`，为 D9 的 partial JSON 和 D15 的 agentLoop 铺路。
真实 key 的手动演示按任务卡留在 D11 的 `scripts/d011-real-model.ts`。
