# ADR-004：JSONL 与 SQLite 的会话存储分工

- 状态：Accepted
- 日期：2027-01-23（D66，对应教学日历 W10 复盘日）
- 决策者：pi-agent 教程项目
- 基准脚本：`npm run demo:d066`（2000 条消息同负载双后端对比）

## 背景

D55–D60 交付了 JSONL 会话仓库：一行 header + append-only 条目行，崩溃恢复
只有「尾部未提交行可丢」一种语义。D62 又加入基于 Node 24 内置 `node:sqlite`
的 SQLite 后端，D63 补齐 v1→v3 格式迁移。两个后端并存后必须回答：什么场景
用哪个？上层代码能否感知差异？

D66 在同一台机器、同一份含多字节内容的 2000 条消息流上跑了对比基准
（时序为机器相关的参考值，CI 只断言行为一致性，不断言快慢）：

| 维度 | JSONL | SQLite | 观测比值 |
|---|---|---|---|
| 追加写入（2000 条） | 107.50ms | 882.78ms | SQLite ≈ 8.2x |
| 重开重建 | 3.33ms | 3.90ms | ≈ 1.2x |
| 分支读取（100 次均值） | 1.04ms | 1.02ms | ≈ 1.0x |
| 落盘体积 | 491.8KB | 672.0KB | SQLite ≈ 1.37x |

PI 的对应实现见 `packages/agent/src/harness/session/jsonl-repo.ts` 与
`packages/storage/sqlite-node/src/sqlite/repo.ts`，两者同样实现一份仓库契约。

## 决策

### 1. 契约唯一，后端可替换

上层（agent loop、harness、compaction）只依赖 `SessionRepository` 接口
（D57）。内存、JSONL、SQLite 三个实现共享同一份 `describe.each` 契约测试，
行为差异被测试锁死，业务代码不允许出现 `if (后端是 sqlite)` 之类的分支。

### 2. JSONL 是默认后端

- 人类可读、可 grep、可手工审计，崩溃语义简单到可以在课堂上推演
  （D59/D60：只有最后一行可能被截断，中间行损坏直接拒绝）。
- 零配置、单文件、随项目目录走，适合教学项目和本地单进程 Agent。
- 格式迁移是纯文本变换（D63 的 `migrateSessionFile`），可用普通 diff 审阅。

### 3. SQLite 是可选后端，隔离在独立目录

- 适用场景：多会话索引、按属性查询、并发读写、需要引擎级事务保证的长任务。
- 代码只允许存在于 `src/session/sqlite/`；核心包（types/base/repository）
  不引用任何 sqlite 符号，D62 已用 grep 验证这条边界。
- 引擎保证页级原子性，不需要教学版自己实现崩溃恢复；格式版本随条目
  payload 存储，加载后走与 JSONL 相同的解析与迁移规则。

### 4. 诚实记录两个后端的成本

- 教学版 SQLite 每条 entry 一次独立 `INSERT`（隐含独立事务），追加写入
  观测慢约 8 倍；生产做法是批量包在显式事务里，列为已知简化（见后果）。
- SQLite 文件大约 1.37 倍体积：页开销之外，payload 以 JSON 整列冗余存储，
  换来的是无需自定义序列化即可重建完整条目。
- 两者重开后都把全量条目载入内存数组，分支读取走同一条 parentId 回溯路径，
  因此读取性能实测持平——SQLite 的查询优势在教学版的访问模式下尚未被兑现。

### 5. 两个后端都不破坏零运行时依赖原则

JSONL 只用 `node:fs/promises`，SQLite 只用 Node 24 内置 `node:sqlite`，
均无需原生编译或第三方包，与 ADR-001 保持一致。

## 理由

1. 会话的本质是 append-only 事件日志（ADR-003 的 save point 结论），JSONL
   与这个模型同构；SQLite 解决的是规模与查询问题，不是正确性问题。
2. 契约 + 共享契约测试让后端选择变成部署期决策而不是设计期决策，教学项目
   可以先讲透最简单的文件后端，再引入数据库而不改任何上层代码。
3. 把 8 倍写入差距和 1.37 倍体积写进 ADR，而不是藏起来：基准脚本可复现，
   结论随机器变化，但量级关系和原因（隐式事务、页开销、payload 冗余）稳定。

## 后果

- 新增任何存储后端（PostgreSQL、远端 KV 等）的唯一入场券：实现
  `SessionRepository` 契约并加入 `describe.each` 契约测试表。
- `src/session/sqlite/` 之外出现 sqlite import 即视为架构违规，code review
  直接打回。
- 教学版不做 SQLite 写入性能优化；若后续长任务 benchmark（D73）证明写入
  成为瓶颈，优化方案是显式 `BEGIN/COMMIT` 批量事务，必须附带新的基准对比。
- 基准脚本只允许断言一致性（条目数、leaf、transcript 逐条相等），时序数字
  打印但不设阈值，避免 CI 在快慢机器上给出互相矛盾的结论。
- D67 的双后端 Demo 直接复用本 ADR 的基准脚本与一致性断言，另加 10 万行
  命令输出的 spill/截断实战。
