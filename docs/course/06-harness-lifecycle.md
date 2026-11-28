# 公开课 #6（D47）：Harness 生命周期与重入安全

> 配套代码：D41–D46 的 `src/harness/` 与 `src/agent/tool-hooks.ts`
> 对照 PI：`packages/agent/docs/agent-harness.md`（Operation phases / Save points /
> Pending session writes）、`packages/agent/src/harness/agent-harness.ts`
> 时长建议：40 分钟讲解 + 20 分钟答疑

## 1. 一张图看懂四层防线（8 分钟）

```
结构操作 prompt/compact/retry
        │  ① PhaseMachine：idle 才放行，忙时 busy 拒绝
        ▼
createTurnState()  ② 快照：活配置冻结成 TurnSnapshot，在途请求只读它
        │
        ▼
agentLoop 执行（工具、钩子、steer/follow-up 入队）
        │  ③ 钩子：before 拦截/改写，after 补丁/terminate，抛错归一化
        ▼
save point  ④ 顺序：agent 消息 → pending 写 → 持久化 → 订阅通知
        │
        ▼
phase 复位 idle（finally 保证，失败也复位）
```

每一层只解决一个问题：相位机管「能不能进来」，快照管「基于哪份配置跑」，
钩子管「中途怎么拦截」，save point 管「按什么顺序落地」。

## 2. 相位机：两类操作、两套相反的规则（8 分钟）

| 操作类型 | 例子 | 相位要求 | 违反时 |
|---|---|---|---|
| 结构操作 | prompt、compact、retry | 必须 idle | `HarnessError("busy")` |
| 队列操作 | steer、follow-up | 必须非 idle | `HarnessError("invalid_state")` |

两个实现细节值得抄走：

- `begin()` **同步**置相位，在第一个 await 之前完成——否则两个并发 prompt
  可能同时通过 idle 检查。
- `run()` 模板的 `finally` 复位是强制性的：测试用 `it.each` 覆盖了
  turn/compaction/retry 三个相位的失败路径，失败后必须能立刻开新操作。

## 3. 快照：为什么改配置不会当场生效（7 分钟）

活配置（HarnessConfig）的 getter 每次返回防御拷贝，读到的永远是最新值；
但轮次开始时 `createTurnState()` 把它冻结成 TurnSnapshot，模型请求、
工具白名单、systemPrompt 全程引用快照。

于是规则只有一句话：**改配置影响下一轮，不回溯影响在途请求。**
D41 的测试直接验证：快照发出后改 systemPrompt、换工具白名单、追加 transcript，
旧快照一个字段都不变，新快照才反映新状态。

## 4. save point：顺序就是可靠性（7 分钟）

忙时产生的会话写不直接碰 transcript，进 SessionWriteQueue 排队。
save point 的顺序是写死的：

1. 本轮 agent 消息先持久化
2. pending 写按入队顺序持久化
3. 全部落盘成功后才通知订阅者（`persistThenEmit` 屏障）

两个故障语义：

- persister 失败 → 队列原样保留，重试不丢消息（D43 有专门的 fail-once 测试）
- abort → 不丢 pending 写，失败清理路径照常 flush

## 5. 现场演示：死锁写法与正确写法（10 分钟）

### 反模式一：在事件回调里发起结构操作

```ts
// ✗ 错误：message_end 发生在 turn 相位内，prompt 是结构操作
machine.subscribe?.(() => {}); // 相位机本身无订阅，这是 Agent/harness 的组合场景
agent.subscribe(async (event) => {
  if (event.type === "message_end") {
    await agent.prompt([userTextMessage("自动追问")]); // busy！相位还是 turn
  }
});
```

结果要么吃 `HarnessError("busy")`，要么在更复杂的实现里形成
「屏障等回调、回调等屏障」的自死锁。

```ts
// ✓ 正确：回调只入队，安全点统一排空
const followUps = new InputQueue("all");
agent.subscribe((event) => {
  if (event.type === "message_end") {
    followUps.enqueue(userTextMessage("自动追问")); // 同步、无 await、不重入
  }
});
// turn 结束、相位回 idle 后，由上层一次性 drain 注入
```

这正是 D46 demo 的结构：工具执行中入队三条 steer，turn 边界才排空。

### 反模式二：回调里直接改 transcript

```ts
// ✗ 错误：绕过 save point，与主流程的持久化竞争，顺序不可复现
queue.subscribe(() => {
  session.messages.push(customMessage); // 没有持久化、没有顺序保证
});
```

```ts
// ✓ 正确：重入写入走同一条队列，下一个 save point 按序落盘
queue.subscribe((event) => {
  if (event.sequence === 1) {
    queue.enqueue(userTextMessage("来自订阅者的写")); // D45 重入测试同款
  }
});
```

判断标准一句话：**事件栈上只允许「入队」这一种写动作，flush 永远只发生在
协商好的安全点。**

## 6. 答疑预案（5 分钟）

- Q：steer 和 followUp 为什么分两个队列？A：消费时机不同——steer 在最近
  安全点注入当前 run，followUp 等 run 结束；机制相同（都是 InputQueue），
  策略由上层决定。
- Q：one-at-a-time 会不会饿死？A：每个安全点保证放行一条，turn 边界总会
  到达；all 模式留给明确要批量处理的场景。
- Q：钩子和队列什么关系？A：钩子是工具调用的拦截器（before/after），
  队列是用户输入的缓冲；afterToolCall 里可以入队，但不能直接发起结构操作。
- Q：快照里消息是浅拷贝安全吗？A：消息 append-only 不可变，数组拷贝即可；
  可变的是配置数组（activeToolNames），那里做了独立拷贝。

## 课后作业

1. 给 InputQueue 写一条测试：drain 后用 restore 模拟下游失败，断言二次 drain
   得到的消息顺序与首次完全一致。
2. 用 PhaseMachine + SessionWriteQueue 组合一个最小 harness：在 turn 相位内
   连续 enqueue 三条写，finally 里 flush，断言失败路径（operation reject）
   下消息仍然全部落盘。
3. 阅读 PI 的 `drainQueuedMessages`（agent-harness.ts 472 行），对比教学版
   InputQueue.drain，写出 emitQueueUpdate 失败时 unshift 补偿与教学版
   restore 的对应关系。
