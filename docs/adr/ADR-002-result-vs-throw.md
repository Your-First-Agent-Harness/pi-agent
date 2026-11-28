# ADR-002：Result 与 throw 的边界

- 状态：Accepted
- 日期：2026-11-28（D31）
- 决策者：pi-agent 教程项目

## 背景

D27 引入 `Result<T, FsError>`，D28 的 ExecutionEnv 全部返回 Result；而 Agent 循环、
工具 execute 契约使用 throw。两套错误表达方式需要明确边界，否则会出现「处处 Result
包一层」或「底层随意 throw 导致进程崩溃」两种混乱。

## 决策

按 PI 的分层约定划线：

- **能力层返回 Result，不 throw**：ExecutionEnv（fs/进程）、后续的 SessionRepository
  等 I/O 边界，用 `ok/err` 表达预期失败（not_found、permission_denied、already_exists）。
- **工具与编排层 throw 类型化错误**：AgentTool.execute、AgentLoop、AgentHarness
  遇到失败直接 throw 或转成 isError 的 ToolResultMessage，由循环决定是否回喂模型。
- **跨边界转换集中在一处**：如 read/write 工具把 `Result.err` 转成带
  `FsErrorKind` 前缀的 Error，不在业务代码里散布 unwrap。

## 理由

1. 能力层失败是正常分支（文件不存在是高频事件），throw 会把控制流打散且难以穷举测试。
2. 编排层需要用 try/catch 统一做取消、护栏、事件发射，throw 与 AbortError 语义天然契合。
3. 边界清晰后，grep `node:fs` 应只出现在 ExecutionEnv 实现里，工具可在任意替身环境测试。

## 后果

- 新增 I/O 能力默认返回 Result；新增工具默认通过注入的 env 访问外部世界。
- 评审检查项：工具目录不得直接 import `node:fs`/`node:child_process`。
- unwrap 只允许出现在测试或明确「不可能失败」的位置。
