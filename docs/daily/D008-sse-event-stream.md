# D008：SSE 流式与事件流抽象

## 今天解决什么问题

D7 的 `complete()` 必须等整段回复生成完才能返回，终端没有打字机效果。今天打通流式：
模型边生成边推送 `text_delta`，调用方用 `for-await` 消费，终态拿到聚合好的
`AssistantMessage`。

## PI 源码对照

| 概念 | PI 位置 | 教学版位置 |
|---|---|---|
| 拉取式事件流 | `ai/src/utils/event-stream.ts` 的 `EventStream<T,R>` | `src/ai/event-stream.ts` |
| Assistant 事件流 | 同文件 `AssistantMessageEventStream` | `src/ai/assistant-stream.ts` |
| SSE 增量读取 | `ai/src/api/openai-completions.ts`（PI 在 SDK 流上封装） | `src/ai/sse.ts` + `OpenAICompatibleProvider.stream` |

## 关键设计

1. **拉取模型而不是回调地狱**。`EventStream` 内部是队列 + 等待者：生产者 `push`，
   消费者 `for-await`；没人消费时事件进队列，没有事件时消费者排队等。终态由
   `isComplete` 判定，`result()` 返回终态提取的最终结果。
2. **错误只有一条路径**。不设 error 事件，统一 `fail(error)`：迭代器抛出、`result()`
   reject。构造时给最终 Promise 挂静默 catch，防止 `fail()` 早于消费者挂处理器时出现
   unhandled rejection（今天测试实测踩到的坑）。
3. **SSE 解析器是纯文本状态机**。按 `\n` 切行（兼容 `\r\n`），`data:` 多行用 `\n`
   连接，空行派发事件，冒号开头是心跳注释，半行留在 buffer 跨 `push` 拼接，
   `flush()` 处理没有尾随空行的残余事件。
4. **任意分片等价性测试**。把一份固定 SSE 文档在每个可能的切点拆开喂入，输出必须与
   整份解析完全一致——网络分片本来就不可假设，这条测试替代了对真实 TCP 的依赖。
5. **stream() 立即返回流**。后台 `runStream` 读 `response.body` 的 reader，
   TextDecoder 流式解码，SSE 事件中的 `delta.content` 累积为文本，`[DONE]` 哨兵忽略，
   `finish_reason` 映射为教学版 StopReason；非 2xx、坏 JSON、abort/timeout 全部走 fail。
6. **complete 与 stream 共用请求准备**。`prepareRequest()` 统一 URL、Bearer 头、
   `AbortSignal.any` 信号与 body（只有 `stream` 字段不同），两条路径的鉴权和取消语义
   不会漂移。

## 测试清单（79 项中新增 22 项）

- EventStream：队列回放、背压等待、end 显式结果、fail 双路传播、终态后 push 静默忽略
- SseParser：单事件、多行 data、注释/CRLF、无空格冒号、flush 残余、全切点分片等价、`[DONE]` 判定
- Provider.stream：1/2/3/7/100 五种切块大小下 delta 与终态消息一致、请求体 `stream:true`、
  500 错误归一化、坏 JSON 失败、外部 abort 透传 AbortError

## 明天（D9）

partial JSON：工具调用的 `tool_calls[].function.arguments` 会跨多个 delta 到达，
实现容忍尾部截断的增量 JSON 解析器，并在事件流中加入 `tool_call_delta`，
流结束时做一次完整校验。
