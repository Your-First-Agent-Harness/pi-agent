# 公开课 #2（D19）：Agent Loop 逐行讲

> 配套代码：D13–D18 的 `src/agent/`；对照 PI：`packages/agent/src/agent-loop.ts`
> 时长建议：45 分钟讲解 + 15 分钟答疑

## 1. 循环的本质：一个 while 加事件发射（10 分钟）

Agent Loop 不是框架魔法，核心只有四步：

```
组装上下文 → 调模型 → 有工具调用就执行并回填 → 没工具调用就结束
```

对照 `src/agent/agent-loop.ts` 的 `runLoop`：`while (turn < maxTurns)` 内先
`convertToLlm` 过滤 UI-only 消息，再 `streamFn` 调模型，根据 assistant 消息里
有没有 toolCall 块决定续轮还是收尾。

## 2. 两层消息类型（10 分钟）

- `Message`（ai 层）：LLM 认识的 user/assistant/toolResult
- `AgentMessage`（agent 层）：多一个 custom 角色承载 UI-only 事件
- 边界函数 `convertToLlm` 保证 custom 消息永远不会发给模型

现场演示：在上下文里塞一条 custom 通知，断言 `provider.calls[0]` 看不到它。

## 3. 十个生命周期事件（10 分钟）

跑 `npm run demo:d018`，对照输出讲事件序列：

```
agent_start → turn_start → message_* → tool_execution_* → turn_end
            → turn_start（第二轮）→ … → agent_end
```

关键点：事件流与数据流分离，UI 只订阅事件，所以同一循环能驱动 TUI、RPC、JSON 三种前端。

## 4. 死循环的三个原因与工程护栏（10 分钟）

1. 工具永远报错：错误必须转成 isError 的 toolResult 回喂，让模型有机会自我修正，
   而不是让异常炸掉进程（见 `tool-execution.ts`）
2. stopReason/toolCall 判断错误：以内容块里有没有 toolCall 为续轮唯一依据
3. 没有轮次上限：`maxTurns` 护栏达到上限直接失败，默认 10 轮

## 5. 答疑预案（5 分钟）

- Q：为什么工具失败不 throw 到循环外？A：throw 是给进程级故障的；可恢复失败要让模型看见。
- Q：agentLoopContinue 为什么拒绝 assistant 末位？A：LLM API 要求最后一条必须是
  user/toolResult，否则请求直接被拒。
- Q：和 PI 的差距？A：PI 还有并行工具执行（D23）、barrier 语义的 Agent 类（D37）、
  Harness 相位机（D41+），本项目按同样顺序逐步补齐。

## 课后作业

1. 写一个 `uppercase` 工具，用 faux 编排「调用工具 → 总结」两轮，断言第二轮入参含 toolResult。
2. 把 maxTurns 设成 1 跑一个纯工具响应，观察护栏错误信息。
3. 在循环上下文里放 custom 消息，验证它被 convertToLlm 过滤。
