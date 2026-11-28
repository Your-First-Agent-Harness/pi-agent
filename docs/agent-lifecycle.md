# Agent 生命周期与事件时序（D38 沉淀）

## 单轮无工具

```
agent_start
turn_start
  message_start / message_end        （用户 prompt）
  message_start / message_end        （assistant 回复）
turn_end  (toolResults=[])
agent_end
```

## 多轮工具调用

```
agent_start
turn_start
  message_start / message_end        （用户 prompt）
  message_start / message_end        （assistant，含 toolCall 块）
  tool_execution_start
  tool_execution_end                 （ToolResultMessage，可能 isError）
turn_end  (toolResults=[...])
turn_start                           （续轮）
  message_start / message_end        （assistant 总结，无 toolCall）
turn_end
agent_end
```

## 并行批次的顺序规则（D23）

- preflight（未知工具/schema 校验）保持顺序语义
- execute 并发：`tool_execution_end` 按完成顺序到达
- transcript 回填严格按 assistant 给出的 toolCall 源顺序
- 批内任一工具声明 sequential，整批降级顺序执行

## barrier 语义（D37 Agent 类）

- 低层 `agentLoop` 返回观察流，不等待订阅者
- `Agent` 类在分发事件时 `await sink(event)`，订阅者按注册顺序形成 barrier：
  慢订阅者会延迟后续事件，但不会丢事件
- `message_end` 先于工具 preflight 被所有订阅者处理完

## 失败与取消的落点

| 情况 | 行为 |
|---|---|
| 未知工具 / schema 拒绝 / execute 抛错 | isError 工具结果回喂模型，循环继续 |
| 连续错误达 maxToolErrors | 流失败，抛错终止 |
| 轮次达 maxTurns | 流失败，抛错终止 |
| AbortSignal abort | turn 边界/工具派发前检查，AbortError 终止 |
| 超时 | AbortSignal.timeout 合并，TimeoutError 终止 |
| 模型调用故障 | 单通道 fail：迭代器抛、result() reject |
