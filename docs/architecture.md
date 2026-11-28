# 架构说明：PI 是什么，我们要造什么

> 配套 100 天任务卡：[`curriculum/逐日任务卡-D1-D100.md`](./curriculum/逐日任务卡-D1-D100.md)
> 真实源码地图：[`pi-source-map.md`](./pi-source-map.md)

## 1. PI 是谁

PI（pi-monorepo，npm 组织 `@earendil-works`，作者 Mario Zechner / badlogic）是一个**可自我扩展的编码 Agent**，与 Claude Code、Codex CLI 同类。它的工程价值不在模型，而在模型外面那层 **Agent Harness**：工具循环、会话状态、上下文压缩、终端 UI、RPC 协议、扩展机制。

PI 是一个 9 包 monorepo，依赖方向自底向上，构建顺序也是这个顺序：

```
pi-tui          终端 UI 框架（差分渲染、组件、Editor）
   │
pi-ai           多 Provider 统一 LLM API（消息类型、流式、工具调用、auth、faux）
   │
pi-agent-core   Agent 运行时（agentLoop、Agent、AgentHarness、内置工具、会话、压缩）
   │
pi-storage-sqlite-node（SQLite 会话后端，可选）
   │
pi-protocol     运行时中立的 CBOR 编解码 + 字节流帧 + 消息 schema
   │
pi-client / pi-server（RPC 客户端与守护进程，snapshot 权威状态）
   │
pi-coding-agent 交互式编码 CLI（四种运行模式、扩展系统、evals）
```

## 2. 教学版六层架构

我们不复制 monorepo（9 个包对教学是负担），而是在**单包内按目录分层**，层与层的依赖纪律与 PI 完全一致：上层可以依赖下层，下层绝不反向依赖。

```
┌─────────────────────────────────────────────────────────────┐
│ 接入层   src/cli（interactive / print / json 三种模式）       │
│          src/extensions（扩展 loader 与生命周期）             │
├─────────────────────────────────────────────────────────────┤
│ 编排层   src/harness（AgentHarness：phase、snapshot、save     │
│          point、hooks、steering/follow-up 队列）              │
├─────────────────────────────────────────────────────────────┤
│ 运行时   src/agent（agentLoop、事件流、Agent 类）              │
│          src/tools（read/write/edit/bash + ExecutionEnv）     │
├─────────────────────────────────────────────────────────────┤
│ 状态层   src/session（JSONL 会话树、repository、SQLite）       │
│          src/context（截断、compaction、branch 摘要、成本）    │
├─────────────────────────────────────────────────────────────┤
│ 模型层   src/ai（消息类型、Provider、SSE 流式、faux）          │
├─────────────────────────────────────────────────────────────┤
│ 基座     src/core（config、logger）、src/protocol、src/tui    │
└─────────────────────────────────────────────────────────────┘
```

`src/protocol` 与 `src/tui` 是两个相对独立的基座：protocol 运行时中立（不依赖 Node API），tui 只在接入层被使用。

## 3. 一次请求的数据流（D13–D19 会逐行实现）

```
用户输入
  │  UserMessage 追加进 context.messages
  ▼
agentLoop（src/agent/agent-loop.ts）
  │  1. transformContext（D54 压缩裁剪，前期恒等）
  │  2. convertToLlm：AgentMessage[] → LLM Message[]
  │  3. Provider.stream / complete（src/ai）
  ▼
AssistantMessage（含 0..n 个 toolCall 内容块）
  │  4. 无 toolCall 且 stopReason=stop → 循环结束
  │  5. 有 toolCall → 参数校验 → beforeToolCall 钩子
  ▼
工具执行（src/tools，经 ExecutionEnv，不直接碰 Node fs）
  │  6. 成功返回 content；失败 throw → 捕获为 isError 的 ToolResultMessage
  ▼
ToolResultMessage 回填 context，进入下一轮 turn
```

事件流与数据流分离：循环通过 `EventStream` 吐出 `agent_start / turn_start / message_start /
message_update / message_end / tool_execution_start|update|end / turn_end / agent_end`，
UI 只订阅事件、不持有循环状态。这是 PI 能同时支持 TUI、RPC、JSON 三种前端的根本原因。

## 4. 四条必须守住的工程纪律（来自 PI 的 AGENTS.md）

1. **erasable TypeScript**：不用 `enum`、`namespace`、参数属性等需要 JS 转译的语法，Node 直接 strip 类型即可运行。
2. **底层不抛错、上层抛错**：`ExecutionEnv` 等能力层用 `Result<T, E>` 表达预期失败；`Session`、`AgentHarness` 这类编排 API 直接 throw 带类型的错误。
3. **所有 I/O 经抽象**：工具只认识 `ExecutionEnv`，不直接 import `node:fs`，这样同一套工具可以在 Node、浏览器、沙箱里跑。
4. **测试不花一分钱 token**：全部确定性测试走 `faux` provider（D5 已落地），真实模型只出现在手动 demo 和后期 evals 里。

## 5. 与 personal-agent 的关系

同目录下的 `personal-agent/` 是通用 Agent Harness 教学（工具/MCP/记忆/编排/可观测/产品化）；
本项目聚焦 **PI 这条具体技术路线**：会话树、压缩与分支摘要、差分渲染 TUI、CBOR RPC、自扩展机制。
两个项目工程体例一致（100 天、Dxxx 分支、五关卡、vitest、零运行时依赖），可以对照学习。
