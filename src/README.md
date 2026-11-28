# src 模块地图

依赖纪律：上层可以依赖下层，下层绝不反向依赖。所有 I/O 经 `tools/execution-env.ts` 抽象，
模型相关逻辑集中在 `ai/`。空目录中的 `.gitkeep` 是占位符，对应天数开始实现时删除。

| 模块 | 职责 | 对应 PI 包 | 启动天 |
|---|---|---|---|
| `core/` | 配置、日志等基座 | coding-agent/core 的通用部分 | D3（已启动） |
| `ai/` | 消息类型、Provider、流式、faux、usage | pi-ai | D4（已启动） |
| `agent/` | agentLoop、事件流、Agent 类 | pi-agent-core 运行时 | D13 |
| `harness/` | AgentHarness、phase、快照、save point、hooks | pi-agent-core/harness | D41 |
| `tools/` | read/write/edit/bash、ExecutionEnv、Result | agent/harness/tools | D27 |
| `session/` | JSONL 会话树、repository、搜索、SQLite | agent/harness/session + storage | D55 |
| `context/` | 截断、compaction、分支摘要、成本 | agent/harness/compaction | D64 |
| `tui/` | 终端、差分渲染、组件、Editor | pi-tui | D76 |
| `protocol/` | CBOR、帧、schema、client/server | pi-protocol + client/server | D83 |
| `cli/` | 参数、settings、三模式、slash commands | coding-agent | D90 |
| `extensions/` | 扩展 loader、生命周期、扩展 API | coding-agent/core/extensions | D92 |
| `evals/` | faux 驱动的行为评测 | pi-evals | D97 |
