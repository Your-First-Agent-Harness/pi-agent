# pi-agent

> 100 天从零实现一个 PI 风格的编码 Agent：多 Provider 模型层、事件驱动 Agent Loop、AgentHarness 编排、JSONL 会话树、上下文压缩、差分渲染 TUI、CBOR RPC 与自扩展机制。
>
> 这是一个按 100 天、每天一个 `Dxxx` 分支推进的教程项目。教学版独立实现、零运行时依赖，命名与架构对齐真实 PI 源码（pi-monorepo），每个主题都能在 [`docs/pi-source-map.md`](./docs/pi-source-map.md) 找到对应源码去对照阅读。

## 当前状态

- **路线进度**：D93 / 100，**G4 v0.4.0 已发布**（tag `v0.4.0`），W14 CLI 与扩展系统推进中，CLI/settings、slash commands、三种运行模式与扩展 API 已落地
- **工程基线**：TypeScript strict + ESLint + Vitest，`npm run check` 全绿，当前 555 项测试（68 个测试文件），运行时依赖 0
- **已落地能力**：模型层（faux/OpenAI 兼容/SSE/partial JSON）、事件驱动 Agent Loop、工具 schema 校验、错误回喂、取消超时、并行/顺序执行；read/write/edit/bash 四工具（ExecutionEnv/ShellEnv 注入、路径保护、变更队列、spill、进程组回收）；有状态 Agent 门面（barrier 订阅、abort/waitForIdle）；Harness 四类状态、phase 状态机、save point、before/after 钩子、steering/follow-up、工具白名单；`npm run accept:g1` 与 `npm run accept:g2` 离线验收通过
- **关卡路线**：G1 v0.1.0（D25 已发布）→ G2 v0.2.0（D53 已发布）→ G3 v0.3.0（D74 已发布）→ G4 v0.4.0（D88 已发布）→ G5 v1.0.0（D100）

## 项目能力概览（括号内为计划落地天数）

### 模型层 pi-ai

- 消息与内容块类型、StopReason、构造助手（D4，已完成）
- 离线 faux provider、脚本化响应与调用快照（D5，已完成）
- Model 元数据、`provider/id` 引用解析、ModelRegistry 与内置 faux 目录（D6，已完成）
- OpenAI 兼容非流式接口：消息映射、错误归一化、AbortSignal/超时（D7，已完成）
- 拉取式 EventStream、SSE 任意分片解析、`stream()` text_delta 流式（D8，已完成）
- partial JSON 工具调用增量解析、tool_call_delta 事件、终态严格校验（D9，已完成）
- usage 与成本核算（D64）

### 运行时 pi-agent-core

- AgentMessage 与 LLM Message 分离、统一事件模型、agentLoop 多轮工具循环（D13–D16，已完成）
- AbortSignal/超时、工具 schema 校验、错误回喂、并行/顺序执行（D20–D23，已完成）
- Result<T,E>、ExecutionEnv、read/write/edit/bash 四工具（D27–D36，已完成；D50 加固进程组回收/spill 落盘/stderr 上限）
- Agent 类与 AgentHarness：barrier 门面（D37）、四类状态与 turn 快照（D41）、
  phase 状态机（D42）、save point 与待落盘写（D43）、before/afterToolCall 钩子（D44）、
  steering/follow-up 队列（D46）、active tools 白名单（D48，已完成）
- 关卡验收：`npm run accept:g1`、`npm run accept:g2`、`npm run accept:g3`、`npm run accept:g4` 离线通过；协议线格式见 [`docs/protocol-wire-format.md`](./docs/protocol-wire-format.md)，安装与试装见 [`docs/install.md`](./docs/install.md)

### 状态与上下文

- JSONL 会话树（id/parentId/leaf）、分支导航、崩溃恢复、搜索（D52–D61）
- SQLite 后端与版本迁移（D62–D63）
- 截断/spill、auto-compaction、branch summarization、skills、prompt templates（D65–D72）

### 终端、协议与产品化

- 自研 TUI：raw mode、差分渲染、CSI 2026、组件与 Editor（D76–D82）
- CBOR 严格子集编解码、uint32-be 增量帧、手写严格 schema、RPC server/client 已落地（D83–D87）；G4 v0.4.0 已发布，RPC 课程见 [`docs/course/12-rpc-protocol.md`](./docs/course/12-rpc-protocol.md)
- CLI 三模式、project trust、扩展系统、evals、发布审计（D90–D100）

## 100 天索引

每天的详细任务卡见 [`docs/curriculum/逐日任务卡-D1-D100.md`](./docs/curriculum/逐日任务卡-D1-D100.md)；
分支 README 负责讲解当天主题，本 README 只维护总览索引。

| 天 | 主题 | 主要产出 |
|---|---|---|
| D1 | 立项：100 天路线与关卡 | 仓库、MIT、G1–G5 目标 |
| D2 | PI 架构走读 | 六层架构、目录骨架、ADR-000 |
| D3 | 脚手架与可验证性 | config、logger、strict 工程门禁 |
| D4 | 消息与内容块类型 | PI 兼容的 Message/ContentBlock 类型 |
| D5 | Faux provider | 离线脚本化模型、公开课 #0 |
| D6 | Provider 接口与模型注册 | Model 元数据、ModelRegistry |
| D7 | OpenAI 兼容 Provider | fetch 实现、complete()、错误归一化 |
| D8 | SSE 流式 | EventStream、SSE 分片解析 |
| D9 | partial JSON 工具调用 | 增量参数解析器 |
| D10 | 复盘周 | 边界测试、ADR-001 草稿、周志 |
| D11 | Demo：真实模型 hello world | d011 手动 demo 脚本 |
| D12 | 公开课：统一多 Provider API | 课程回放与作业 |
| D13 | AgentMessage 分离 | convertToLlm、AgentContext |
| D14 | 统一事件模型 | 9 个生命周期事件 |
| D15 | 单轮 agentLoop | 最小循环与事件序列 |
| D16 | 多轮工具循环 | 续轮、轮次护栏、agentLoopContinue |
| D17 | 复盘周 | faux 测试模式文档、ADR-001 定稿 |
| D18 | Demo：第一次自主读文件 | d018 事件时间线 |
| D19 | 公开课：Agent Loop 逐行讲 | 课程回放 |
| D20 | AbortSignal 与超时 | 全链路取消语义 |
| D21 | AgentTool 契约 | 极简 schema、执行前校验 |
| D22 | 工具错误语义 | throw→isError、错误回喂 |
| D23 | 并行/顺序执行 | 执行模式与落盘顺序 |
| D24 | 复盘：失败路径矩阵 | 矩阵测试集 |
| D25 | **G1 验收与 v0.1.0** | d025 验收脚本、v0.1 tag |
| D26 | 公开课：v0.1 复盘 | 反馈归档机制 |
| D27 | Result<T,E> 错误模型 | ok/err 工具与错误联合类型 |
| D28 | ExecutionEnv 抽象 | NodeExecutionEnv |
| D29 | read 工具 | 行号、范围读取 |
| D30 | write 工具与路径保护 | 禁覆盖、越界拦截 |
| D31 | 复盘 + ADR-002 | Result/throw 边界决策 |
| D32 | Demo：多工具协作 | d032 修复闭环 |
| D33 | 公开课：工具粒度设计 | 课程资料包 |
| D34 | edit 与 unified diff | 唯一匹配、diff 回显 |
| D35 | 文件变更队列 | 串行化写竞争 |
| D36 | bash 工具 | 超时、spill、退出码 |
| D37 | Agent 类 | 状态门面、barrier 语义 |
| D38 | 复盘：barrier 与生命周期 | 时序文档 |
| D39 | Demo：缺陷修复回放 | 先红后绿录屏 |
| D40 | 公开课：编辑工具工程细节 | 课程回放 |
| D41 | Harness 四类状态模型 | config/snapshot/session/pending |
| D42 | phase 状态机 | busy 拒绝、typed error |
| D43 | save point | pending writes 确定性落盘 |
| D44 | hooks 机制 | before/afterToolCall |
| D45 | 复盘 + ADR-003 | 快照边界决策 |
| D46 | Demo：steering/follow-up | d046 运行中插话 |
| D47 | 公开课：Harness 生命周期 | 重入安全讲解 |
| D48 | active tools 与资源隔离 | 工具白名单持久化 |
| D49 | G2 联验脚本 | d049 端到端验收 |
| D50 | 缺陷修复日 | 回归测试 |
| D51 | 发布物料 | install.md、本地试装 |
| D52 | 复盘与 release note | v0.2 发布说明 |
| D53 | **G2 发布 v0.2.0** | tag、隔离安装 smoke |
| D54 | 公开课 + 反馈归档 | 会话主题预习 |
| D55 | Session entry 与 JSONL repo | append-only 会话日志 |
| D56 | 会话树与分支导航 | id/parentId/leaf |
| D57 | repository 接口与内存实现 | 契约测试双实现 |
| D58 | 会话搜索 | 分支内搜索与分页 |
| D59 | 复盘：崩溃注入恢复 | SIGKILL 恢复测试 |
| D60 | Demo：杀进程五次 | d060 一致性录屏 |
| D61 | 公开课：会话文件格式 | 树结构讲解 |
| D62 | SQLite 会话后端 | node:sqlite 适配 |
| D63 | 版本迁移 | 迁移注册表与夹具 |
| D64 | usage 与成本追踪 | 累计器与单价表 |
| D65 | 截断与 spill | UTF-8 安全分层截断 |
| D66 | 复盘 + ADR-004 | 存储分工决策 |
| D67 | Demo：后端对比与截断 | d067 双后端演示 |
| D68 | 公开课：存储选型 | 课程回放 |
| D69 | auto-compaction | CompactionEntry、切点算法 |
| D70 | branch summarization | 分支摘要与重试 |
| D71 | skills 资源加载 | frontmatter、provenance |
| D72 | prompt templates 与 system prompt | 模板变量、动态组装 |
| D73 | 复盘与 G3 联验 | 长任务 benchmark |
| D74 | **G3 发布 v0.3.0** | tag、benchmark 报告 |
| D75 | 公开课：上下文工程全景 | 决策链讲解 |
| D76 | 终端 raw mode | 输入解析、bracketed paste |
| D77 | TUI 接口与双渲染器 | main/alternate screen |
| D78 | 差分渲染与 CSI 2026 | 行级 diff、防闪烁 |
| D79 | 组件库与 Editor | 基础组件、撤销栈 |
| D80 | 复盘 | 键位文档、尺寸变化 |
| D81 | Demo：交互式 mini-pi | d081 TUI 演示 |
| D82 | 公开课：终端 UI 原理 | ANSI/CSI 速成 |
| D83 | CBOR 编码器 | RFC 8949 子集 |
| D84 | CBOR 解码与长度帧 | 增量解码、FrameDecoder |
| D85 | 消息 schema | hello/envelope、未知字段拒绝 |
| D86 | RPC server | snapshot 权威状态 |
| D87 | RPC client 与 G4 联验 | session handle、d087 验收 |
| D88 | **G4 发布 v0.4.0** | tag、协议文档 |
| D89 | 公开课：RPC 协议设计 | 抓包示例 |
| D90 | CLI 参数与 settings 分层 | 优先级矩阵、project trust |
| D91 | slash commands 与三模式 | interactive/print/json-event |
| D92 | 扩展 loader | 发现、隔离、热重载 |
| D93 | 扩展 API | 工具/命令/UI/持久化 |
| D94 | 复盘 + ADR-005 | 扩展能力白名单 |
| D95 | Demo：扩展实战 | 权限门禁 + 待办工具 |
| D96 | 公开课：自扩展生态 | 扩展 vs MCP |
| D97 | evals 行为评测 | 隔离目录、runs.jsonl |
| D98 | RC 发布审计 | 产物/兼容性/smoke、rc.1 |
| D99 | 最终审计与物料 | 发布说明、回滚预案 |
| D100 | **v1.0.0 正式发布** | d100 全链路验收、正式 tag |

## 怎么读这个仓库

```bash
cd pi-agent
npm install --ignore-scripts
npm run check         # lint + typecheck + 539 项测试
npm run accept:g4     # G4 server/client 远程 prompt 验收
```

- 想跟课程：打开 `docs/curriculum/逐日任务卡-D1-D100.md`，从 D1 按天推进。分支规则：一个分支只对应一天——每天从最新 `main` 切 `Dxxx`，check 绿后 `--no-ff` 合并回 `main` 并保留分支，关卡日再打 tag；当天讲解见 `docs/daily/Dxxx-*.md`。
- 想对照真实实现：按 `docs/pi-source-map.md` 的路径打开本地 pi-monorepo 源码。
- 想看架构决策：`docs/adr/`。
- 想了解每关验收标准：`docs/gates.md`。

## 重要文档

| 路径 | 说明 |
|---|---|
| `docs/architecture.md` | PI 9 包架构、教学六层、数据流与事件流、工程纪律 |
| `docs/pi-source-map.md` | 教学概念 → PI 真实源码文件地图 |
| `docs/gates.md` | G1–G5 关卡定义与验收标准 |
| `docs/install.md` | 环境要求、git/tarball 安装、隔离试装与故障排查 |
| `docs/curriculum/逐日任务卡-D1-D100.md` | 100 天逐日任务（含直播作战附录） |
| `docs/adr/` | 架构决策记录 |
| `src/` | ai / agent / harness / tools / session / context / tui / protocol / cli / extensions / evals |

## 诚实证据边界

确定性测试与 faux demo 证明的是组件契约、失败路径和可复现组合，不等同于真实模型智能、
真实用户规模、真实成本下降或线上 SLO。本项目是教学实现，与 PI 生产版在 Provider 覆盖、
安全沙箱、供应链加固和分布式可靠性上存在明确差距，各天任务卡会逐项标注。

## License

MIT
