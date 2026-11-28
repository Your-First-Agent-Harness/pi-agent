# PI 源码地图：每个概念去哪读

本地 PI 源码位置：`~/Desktop/_projects/pi`（pi-monorepo）。
下表所有路径均已核对存在；路径前缀为 `packages/`。建议学习顺序：先读当天任务卡，
再打开 PI 对应文件读 1–2 个核心函数，然后自己实现，最后跑测试。

## pi-ai：模型层（D4–D12, D64）

| 概念 | PI 源码 | 本项目落点 | 天 |
|---|---|---|---|
| 消息/内容块/StopReason 类型 | `ai/src/types.ts`（347–445 行） | `src/ai/types.ts` | D4 |
| 脚本化离线模型 | `ai/src/providers/faux.ts` | `src/ai/faux.ts` | D5 |
| Provider/Model 注册与目录 | `ai/src/models.ts`、`ai/src/models-store.ts` | `src/ai/model.ts`、`registry.ts`、`catalog.ts` | D6 |
| OpenAI 兼容实现 | `ai/src/providers/`（anthropic.ts、deepseek.ts 同构）、`ai/src/api/openai-completions.ts`、`api/transform-messages.ts` | `src/ai/openai-compatible.ts`、`errors.ts`（complete + stream） | D7–D8 |
| 事件流抽象 | `ai/src/utils/event-stream.ts` | `src/ai/event-stream.ts`、`assistant-stream.ts` | D8（Agent 事件 D14） |
| SSE 分片解析 | `ai/src/api/openai-completions.ts` 内流处理 | `src/ai/sse.ts` | D8 |
| 工具调用 partial JSON | `ai/src/utils/json-parse.ts`（PI 依赖 partial-json 包） | `src/ai/partial-json.ts`（零依赖自研）、`assistant-stream.ts` 的 tool_call_delta | D9 |
| 环境变量密钥 | `ai/src/env-api-keys.ts`、`ai/src/auth/` | `src/core/config.ts`（已有） | D11 |
| usage/成本结构 | `ai/src/types.ts` 的 `Usage` | `src/context/usage.ts` | D64 |

## pi-agent-core：运行时与 Harness（D13–D47）

| 概念 | PI 源码 | 本项目落点 | 天 |
|---|---|---|---|
| 低层 agent loop | `agent/src/agent-loop.ts`（792 行） | `src/agent/agent-loop.ts` | D15–D16 |
| Agent 类（状态/订阅/队列） | `agent/src/agent.ts`（588 行） | `src/agent/agent.ts` | D37 |
| 运行时类型与 AgentTool | `agent/src/types.ts`（437 行） | `src/agent/types.ts` | D13/D21 |
| 浏览器代理 | `agent/src/proxy.ts` | 延伸阅读，不实现 | D17 |
| Harness 主编排 | `agent/src/harness/agent-harness.ts`（1185 行） | `src/harness/agent-harness.ts` | D41–D43 |
| Harness 全套类型 | `agent/src/harness/types.ts`（988 行） | `src/harness/types.ts` | D41 |
| 系统提示/技能/模板 | `agent/src/harness/system-prompt.ts`、`skills.ts`、`prompt-templates.ts` | `src/harness/` 同名 | D71–D73 |
| read/write/edit/bash 工具 | `agent/src/harness/tools/{read,write,edit,bash}.ts` | `src/tools/` 同名 | D29–D36 |
| 编辑 diff / 文件变更队列 | `agent/src/harness/tools/edit-diff.ts`、`file-mutation-queue.ts` | `src/tools/` 同名 | D34–D35 |
| 压缩 / 分支摘要 | `agent/src/harness/compaction/compaction.ts`、`branch-summarization.ts` | `src/context/` 同名 | D69–D70 |
| 会话与 JSONL 树存储 | `agent/src/harness/session/session.ts`、`jsonl-repo.ts`、`memory-repo.ts` | `src/session/` 同名 | D52–D57 |
| 会话搜索 | `agent/src/harness/session/search.ts` | `src/session/search.ts` | D58 |
| Node 执行环境 / Result | `agent/src/harness/env/nodejs.ts` | `src/tools/execution-env.ts` | D27–D28 |
| 截断工具 | `agent/src/harness/utils/truncate.ts` | `src/context/truncate.ts` | D65 |

## pi-storage / pi-protocol / client / server（D59, D83–D89）

| 概念 | PI 源码 | 本项目落点 | 天 |
|---|---|---|---|
| SQLite 会话后端 | `storage/sqlite-node/src/index.ts` | `src/session/sqlite/` | D62 |
| CBOR 编码/解码 | `protocol/src/cbor/encoder.ts`、`decoder.ts` | `src/protocol/cbor.ts` | D83–D84 |
| 长度帧与增量解码 | `protocol/src/framing.ts` | `src/protocol/framing.ts` | D84 |
| 消息 schema 校验 | `protocol/src/schemas.ts`、`codec.ts` | `src/protocol/schemas.ts` | D85 |
| 服务端会话与快照 | `server/src/server.ts`、`sessions.ts`、`snapshots.ts` | `src/protocol/server/` | D86 |
| 客户端与句柄 | `client/src/client.ts`、`session-handle.ts`、`transport.ts` | `src/protocol/client/` | D87 |

## pi-tui：终端 UI（D76–D82）

| 概念 | PI 源码 | 本项目落点 | 天 |
|---|---|---|---|
| TUI 接口与主/备屏渲染器 | `tui/src/tui.ts`、`tui-main-screen.ts`、`tui-alt-screen.ts` | `src/tui/` 同名 | D77–D78 |
| 终端与原始输入 | `tui/src/terminal.ts`、`stdin-buffer.ts`、`keys.ts` | `src/tui/terminal.ts` | D76 |
| 组件库 | `tui/src/components/`、`editor-component.ts` | `src/tui/components/` | D79–D81 |
| 布局与配色 | `tui/src/layout.ts`、`terminal-colors.ts` | `src/tui/layout.ts` | D78 |
| 自动补全/模糊匹配 | `tui/src/autocomplete.ts`、`fuzzy.ts` | `src/tui/autocomplete.ts` | D81 |

## pi-coding-agent：产品化（D90–D100）

| 概念 | PI 源码 | 本项目落点 | 天 |
|---|---|---|---|
| CLI 参数解析 | `coding-agent/src/cli/args.ts` | `src/cli/args.ts` | D91 |
| 设置分层与项目信任 | `core/settings-manager.ts`、`core/project-trust.ts` | `src/cli/settings.ts` | D91 |
| 会话管理与迁移 | `core/session-manager.ts`、`coding-agent/src/migrations.ts` | `src/session/manager.ts` | D56/D63 |
| 斜杠命令 | `core/slash-commands.ts` | `src/cli/slash-commands.ts` | D92 |
| 三种运行模式 | `modes/print-mode.ts`、`modes/json-event.ts`、`modes/interactive/interactive-mode.ts` | `src/cli/modes/` | D92–D93 |
| 扩展系统 | `core/extensions/{loader,runner,wrapper,types}.ts` | `src/extensions/` 同名 | D93–D94 |
| 内置工具全集 | `core/tools/{grep,find,ls,bash,read,write,edit}.ts` | `src/tools/` | D29–D36 起持续补 |
| 用量统计 | `core/usage-totals.ts` | `src/context/usage.ts` | D64 |
| 行为评测 | `evals/src/pi-harness.ts`、`evals/src/smoke.eval.ts` | `src/evals/` | D97 |

## 阅读方法

1. 先读文件顶部的接口/类型定义，再找一个最小实现（如先 `faux.ts` 再 `anthropic.ts`）。
2. PI 用 TypeBox 写工具 schema（`Type.Object`），本项目 D21 先手写极简 schema，
   任务卡里会标注两者差异，不引入运行时依赖。
3. 遇到 1000 行级文件（agent-harness.ts、types.ts）不要通读，按当天主题只看相关函数。
