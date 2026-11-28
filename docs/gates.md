# 关卡定义（G1–G5）

五个关卡对应五次版本发布。每个关卡必须有：可复现的验收脚本（`scripts/dXXX-*.ts`）、
release note（`docs/releases/`）、离线可跑的确定性测试。真实模型只允许出现在手动 demo 中。

| 关卡 | 日期 | 版本 | 主题 | 发布日（周节奏） |
|---|---|---|---|---|
| G1 | D25 | v0.1.0 | 模型层 + Agent Loop + 工具契约跑通 | 周六 |
| G2 | D53 | v0.2.0 | Harness 编排 + 内置工具 + 会话持久化 | 周六 |
| G3 | D74 | v0.3.0 | 上下文工程：压缩、分支摘要、技能、成本 | 周六 |
| G4 | D88 | v0.4.0 | TUI + CBOR 协议 + RPC client/server | 周六 |
| G5 | D100 | v1.0.0 | 编码 Agent 产品化：CLI、扩展、evals、正式发布 | 周四 |

## G1 v0.1.0 —— 它是个 Agent 了（D25）

**能力验收**

- `Provider` 接口 + 一个 OpenAI 兼容实现 + `faux` 离线实现
- `agentLoop` 支持多轮工具调用，事件序列与 PI 文档一致
- 工具 schema 校验、错误回喂、AbortSignal 取消、并行/顺序两种执行模式
- `scripts/d025-g1-acceptance.ts` 用 faux 跑通「读文件 → 调工具 → 总结」全链路，退出码 0

**质量门槛**：lint/typecheck/test 全绿；核心 loop 行覆盖 ≥ 80%。

## G2 v0.2.0 —— 它能当工具用了（D53）

**能力验收**

- `read / write / edit / bash` 四个内置工具，全部经 `ExecutionEnv`，含路径保护与输出截断
- `Agent` 类：subscribe、prompt、continue、abort、steering/follow-up 队列
- `AgentHarness`：phase 状态机、turn snapshot、save point、before/afterToolCall 钩子
- JSONL 会话落盘，杀进程重开后能从最后一个 leaf 恢复
  - 分期说明（D52 记录）：v0.2.0（D53）交付落盘侧——save point 的 append-only JSONL
    持久化已在 `accept:g2` 中断言；恢复侧（session entry、parentId/leaf、SIGKILL 恢复）
    按课程排在 D55–D59，完成后回填本脚本的 leaf 恢复断言

**质量门槛**：失败路径矩阵测试（取消、工具抛错、连续非法参数、磁盘写失败）全部通过。

## G3 v0.3.0 —— 它能聊得长了（D74）

**能力验收**

- auto-compaction：超阈值自动摘要，`CompactionEntry` + `firstKeptEntryId` 语义
- 会话树分支导航 + branch summarization
- skills、prompt templates、system prompt 资源加载
- usage/成本核算与预算阈值；SQLite 后端可选

**质量门槛**：10/30/50/100 轮长任务 benchmark 脚本，压缩后关键事实不丢（faux 脚本化断言）。

> D74 验收结论：`npm run accept:g3` 27 项断言退出码 0；四个规模重建上下文均稳定为
> 3 条消息、FACT 存活率 100%（faux 条件）。npm pack 独立解压 smoke：365 项测试与
> g1/g2/g3 三个验收脚本全绿。证据边界：faux 摘要证明机制正确，真实模型摘要质量
> 待 evals（D97–D99）评估。发布说明：`docs/releases/v0.3.0.md`，tag `v0.3.0`。

## G4 v0.4.0 —— 它有脸、能联网了（D88）

**能力验收**

- 自研 TUI：raw mode、差分渲染、CSI 2026 同步输出、Editor 输入、Markdown 渲染
- pi-protocol 教学版：CBOR 子集编解码、uint32-be 长度帧、schema 校验、增量解码器
- server（snapshot 权威状态）+ client（session handle）跑通一次远程 prompt

**质量门槛**：帧碎片/粘包测试、协议拒绝未知字段测试、TUI 快照测试。

## G5 v1.0.0 —— 它是个产品了（D100）

**能力验收**

- CLI 完整参数、settings 层级、project trust、slash commands
- interactive / print / json-event 三种模式
- 扩展系统：loader、生命周期事件、registerTool / registerCommand、热重载
- evals：faux 驱动的行为测试套件；RC 审计、API 兼容性检查、正式发布物料

**质量门槛**：`npm pack` 后在隔离目录安装成功并跑通 smoke；v1.0.0 release note 与 tag 齐备。

## 诚实证据边界

确定性测试和 faux demo 证明的是**组件契约、失败路径与可复现组合**，不等同于真实模型智能、
真实用户规模、真实成本下降或线上 SLO。这些需要独立的外部试验与生产数据，发布说明中不得夸大。
