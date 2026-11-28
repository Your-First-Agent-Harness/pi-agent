# 测试模式：faux 脚本化与确定性

> 沉淀于 D17 复盘日。本项目全部测试离线、零 token、毫秒级，真实模型只允许出现在
> `scripts/` 的手动 Demo 中。

## 1. faux 是接口的第一个实现

`FauxProvider` 与真实 Provider 实现同一个 `Provider` 接口（`src/ai/faux.ts`）：

- 顺序脚本：按调用次序返回预设 AssistantMessage
- 函数脚本：根据入参动态生成回复，用于断言「模型看到了什么上下文」
- `calls` 快照：深拷贝每次入参，测试可断言消息角色序列与工具回填内容
- AbortSignal：已 abort 的调用不记录、直接抛 AbortError

## 2. Agent Loop 测试三件套

```ts
const provider = createFauxProvider([toolCallResponse, textResponse]);
const collector = new EventCollector();
const stream = agentLoop(prompts, context, { tools }, undefined, streamOf(provider));
for await (const event of stream) void collector.sink(event);
const result = await stream.result();
```

- **事件断言**：`collector.types()` 比对完整生命周期序列
- **上下文断言**：`provider.calls[n]` 检查第 n 轮模型入参（如第二轮必须含 toolResult）
- **结果断言**：`stream.result()` 返回本次运行新增的全部 AgentMessage

## 3. 失败路径优先

每个新模块先写失败用例再写成功用例：

| 模式 | 示例位置 |
|---|---|
| 未知工具 → isError 工具结果 | `agent-loop-multiturn.test.ts` |
| 工具抛错 → 错误文本回喂模型 | 同上 |
| 轮次护栏 → max turns 拒绝 | 同上 |
| 续跑前置校验（空上下文/assistant 末位） | `agentLoopContinue` 测试组 |
| 流失败单通道 | EventStream.fail → 迭代器抛、result() reject |
| 任意分片等价 | SSE/partial JSON 的全切点测试 |

## 4. 时间与网络的处理

- 不真实等待：超时测试用假 fetch 监听 signal 断言，定时器只在实现内出现
- 不真实网络：fetch 通过构造参数注入（`fetchImpl`），测试本地实现 Response/ReadableStream
- 不真实时钟：需要时间的测试显式传入 timestamp 或注入 clock（见 logger 测试）

## 5. 覆盖率纪律

门槛：语句/行/函数 80%、分支 75%；当前实际语句 97.9%。
未覆盖行只允许是防御性死代码（undefined 守卫、穷尽性 throw），不为覆盖率写无断言测试。
