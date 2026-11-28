# ADR-003：快照与在途请求的边界

- 状态：Accepted
- 日期：2027-01-06（D45，对应教学日历 W7 复盘日）
- 决策者：pi-agent 教程项目

## 背景

D41–D44 给 Agent 加上了 AgentHarness 编排层后，同一份状态会被三个时刻访问：
配置变更（用户/扩展随时可改）、轮次执行（模型请求在途中可能长达数十秒）、
save point 落盘（异步持久化）。如果没有明确边界，会出现三类典型 bug：

1. 在途请求读到被中途改掉的 systemPrompt 或工具白名单，行为不可复现；
2. 事件订阅者在回调里发起写入，与主流程的写入竞争，transcript 顺序随机；
3. 失败/取消时 pending 写被丢弃，重开会话丢消息。

PI 的对应设计见 `packages/agent/docs/agent-harness.md` 的
「Operation phases」「Save points」「Pending session writes」三节。

## 决策

### 1. 四类状态按变化速度分层（D41）

| 状态 | 生命周期 | 访问规则 |
|---|---|---|
| HarnessConfig（活配置） | 跨轮次，可随时改 | getter 每次返回防御拷贝，读到的永远是最新值 |
| TurnSnapshot（轮次快照） | 单个 turn | `createTurnState()` 冻结，在途轮次只读快照 |
| SessionState（会话） | 整个会话 | append-only transcript，读取返回数组拷贝 |
| PendingWrite（待落盘写） | 入队到 save point 之间 | 台账防御拷贝，失败可重试 |

### 2. 在途请求不可变（D41/D42）

- 轮次开始时同步 `createTurnState()`，之后模型请求、工具解析只引用快照；
  改配置影响**下一轮**，绝不回溯影响在途请求。
- 结构操作（prompt/compact/retry）经 PhaseMachine 同步占位，忙时抛
  `HarnessError("busy")`；队列操作（steer/follow-up，D46）相反，idle 时
  抛 `invalid_state`。
- `run()` 模板的 finally 保证任何失败路径都复位 idle，状态机不允许卡死。

### 3. save point 是唯一的落盘协商点（D43）

- 忙时产生的会话写先入 `SessionWriteQueue`，不直接碰 transcript。
- save point 的顺序固定为：本轮 agent 消息 → pending 写（按入队顺序）→
  持久化成功后才通知订阅者（`persistThenEmit` 屏障）。
- persister 失败不清空队列，允许重试；abort 不丢弃 pending 写，
  在操作失败清理时照常 flush。

### 4. 钩子是编排层拦截器，不是工具内部逻辑（D44）

- `beforeToolCall` 的 block/args 改写发生在 execute 之前，block 转
  isError 工具结果回喂，工具函数完全不被调用。
- `afterToolCall` 只补丁结果（content/isError/terminate），terminate 是
  控制面信号，**整批每个工具都要求终止**才提前停止。
- 钩子抛错归一化为 isError 工具结果，不允许炸穿循环。

## 理由

1. 快照把「配置的时间维度」显式化：每个模型请求都能回答「我基于哪份配置运行」。
2. 同步占位 + finally 复位让并发规则可以穷举测试（busy、invalid_state、失败复位）。
3. 单写者协商点（save point）把顺序保证收敛到一个函数里，重入写入只需入队，
   不需要锁。
4. 钩子与工具解耦后，策略（审批、脱敏、终止条件）可以整体插拔，工具保持纯粹。

## 后果

- 任何新增的可改配置都必须进 HarnessConfig 并在 `createTurnState()` 里快照，
  不允许在 execute 途中读活配置。
- 新增的会话写入口默认走 SessionWriteQueue，禁止在事件回调里直接改 transcript。
- D55 的 JSONL 会话仓库实现 `SessionPersister` 接口即可接管落盘，
  状态机与队列代码不需要修改。
- 已知简化：教学版 PhaseMachine 不含 PI 的 `branch_summary` 相位（D70 加入）；
  钩子每类只支持单个函数，PI 的多 handler 注册与 handler 间补丁传递留到扩展系统
  （D92/D93）补齐。
