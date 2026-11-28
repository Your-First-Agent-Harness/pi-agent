# 公开课 #1（D12）：统一多 Provider API 怎么设计

> 配套代码：D6–D11 的 `src/ai/`；对照 PI：`packages/ai/`
> 时长建议：45 分钟讲解 + 15 分钟答疑

## 1. 各家 API 的三个共同面（10 分钟）

OpenAI、Anthropic、Google、DeepSeek 的 HTTP 接口形态不同，但 Agent 真正依赖的只有三个面：

| 共同面 | 含义 | 本项目落点 |
|---|---|---|
| 消息 | user / assistant / toolResult 三种角色 + 类型化内容块 | `ai/types.ts` |
| 工具 | 模型输出 toolCall，外部执行后回填 toolResult | D21 契约 + D9 流式参数 |
| 流式 | 增量事件而不是整段响应 | `ai/sse.ts`、`assistant-stream.ts` |

统一层的职责是把 Provider 私有形状翻译成这三个面的内部表示；内部代码永远不直接认识
Anthropic 或 OpenAI 的字段名。PI 用 30+ Provider 工厂验证了这个抽象的边界。

## 2. 为什么 faux 是一等公民（10 分钟）

- 真实 API 有三个测试杀手：网络不确定、要花钱、响应不可重复。
- `FauxProvider`（D5）实现同一个 `Provider` 接口，返回脚本化消息，使 116 项测试
  零网络、零 token、毫秒级完成。
- 设计纪律：faux 不是 mock 堆砌，它是接口的第一个实现，先于真实 Provider 存在；
  真实 Provider（D7）反而只是接口的第二个实现。

演示：`test/faux.test.ts` 中「脚本耗尽抛错」「abort 不记录调用」两个用例。

## 3. partial JSON 逐字符演示（15 分钟）

现场把 `{"path":"notes.md","recursive":true}` 在每个字符处切开：

```bash
npx vitest run test/partial-json.test.ts -t "progressively truncated"
```

讲解三层容错：

1. `repairJson`：修字符串内部（裸控制字符、非法转义、悬空反斜杠）
2. `completePartialJson`：修结构（未闭合引号/对象/数组、悬空键、缺值、尾逗号、半截字面量）
3. `parseStreamingJson`：标准解析 → 修复 → 补全 → 空对象兜底，永不抛错

关键语义：**流中宽松（UI 可读），终态严格（坏 JSON 直接 ProviderError，不产出半成品消息）**。

## 4. 答疑预案（10 分钟）

- Q：为什么不用官方 SDK？A：见 ADR-001；SDK 隐藏的恰好是课程要讲的机制，且 Node 24 原生能力足够。
- Q：图片输入怎么办？A：D7 的映射先降级为占位文本，视觉模型接入时在 content block 层扩展。
- Q：取消和超时怎么区分？A：同一套 AbortSignal.any 合并，信号原因原样抛出，调用方按 name 识别。
- Q：SSE 粘包/拆包？A：解析器是纯文本状态机，全切点等价测试保证任意分片输出一致。

## 课后作业

1. 给 `ModelRegistry` 注册一个自定义模型（任意 provider/id），写测试断言 `requireResolve` 能找到它。
2. 构造一个带尾逗号的截断工具参数 JSON，验证 `parseStreamingJson` 的输出，并解释每一层做了什么。
3. （选做）填入真实 key 运行 `npm run demo:d011`，对比 complete 与 stream 的耗时和 delta 数。
