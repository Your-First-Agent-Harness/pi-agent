# 会话文件格式（教学版 v3）

> 对应代码：`src/session/`；对照 PI：`coding-agent/docs/session-format.md`、
> `agent/src/harness/session/jsonl-repo.ts`。
> 教学版直接以 v3（树 + custom 角色）落盘，v1/v2 由 `migrations.ts` 升级支持。

## 1. 物理布局：一个会话一个 JSONL 文件

```
第 1 行：SessionHeader（且只能有一行）
第 2 行起：每行一个 SessionTreeEntry，UTF-8、append-only
```

示例：

```jsonl
{"type":"session","version":1,"id":"s-7f3a","timestamp":"2027-01-15T10:00:00.000Z","cwd":"/workspace"}
{"type":"message","id":"e1","parentId":null,"timestamp":"2027-01-15T10:00:01.000Z","message":{"role":"user",...}}
{"type":"message","id":"e2","parentId":"e1","timestamp":"2027-01-15T10:00:02.000Z","message":{"role":"assistant",...}}
{"type":"leaf","id":"e3","parentId":"e2","timestamp":"2027-01-15T10:00:03.000Z","targetId":"e2"}
```

选择 JSONL 而不是 SQLite 起步的原因：

- 可读、可 diff、可用 `tail -f` 观察，教学时能直接肉眼审计
- 追加写天然适配「会话是事件日志」的心智模型，崩溃恢复只需要看尾部
- 零原生依赖；SQLite 后端在 D62 通过同一个 SessionRepository 契约接入

## 2. Header 校验规则

解析器（`parse.ts`）对第一行逐字段校验，任一失败抛 `SessionError("invalid_session")`：

| 字段 | 规则 |
|---|---|
| type | 必须等于 `"session"` |
| version | 必须等于当前 `SESSION_FORMAT_VERSION`（3）；旧版本走 `JsonlSessionRepository.migrate` |
| id | 非空字符串；重开时必须与请求的 sessionId 一致 |
| timestamp | 非空 ISO 字符串 |
| cwd | 非空字符串 |

## 3. 条目与树结构

每个条目公共头部四字段：`type`、`id`、`parentId`、`timestamp`。

- `parentId` 前向引用父条目，根条目为 `null`
- 已实现类型：`message`（承载 AgentMessage）、`leaf`（分支游标）
- `leaf.targetId` 指向当前分支末端，`null` 表示显式回到根
- 三种游标状态必须区分：
  - 没有任何 leaf 条目 → 隐式模式，当前分支末端 = 文件尾部
  - 最后 leaf 的 targetId 为 `null` → 显式回根
  - targetId 为条目 id → 显式分支末端

分叉 = 追加 leaf 条目改游标，再追加的消息挂到新游标下；祖先条目在分支间共享，
不复制、不改写。

## 4. 崩溃与恢复（D59）

写入单位是「整行 append」，所以 SIGKILL 最多留下一条不完整的尾部行：

- `recoverSessionText` 逐行试解析：健康文件原样返回（`recovered=false`）
- 最后一条不可解析 → 判定为未提交尾部，截断并报告 `droppedContent`
- 中间行不可解析 → 真正的文件破坏，抛带行号的 SessionError，拒绝静默丢弃
- header 损坏不可恢复
- `JsonlSessionRepository.recover` 修复文本后走正常 `open` 重建，
  重开后的 leaf 游标完全由最后一条 leaf 条目推导，不依赖任何内存状态

## 5. 迁移注册表（D63）

`migrations.ts` 把每个版本跳变做成显式注册的 `MigrationStep`：

| 跳变 | 名称 | 内容 |
|---|---|---|
| v1 → v2 | linear-to-tree | 线性条目补 id/parentId 链 |
| v2 → v3 | rename-hook-message | `hookMessage` 角色改名 `custom` |

安全规则：缺步骤直接阻断（不允许跳级猜测）、只升不降（降级报 SessionError）、
迁移是纯函数，`JsonlSessionRepository.migrate` 负责重写文件并重新 open。
每个版本跳变都有独立夹具测试（`test/session-migrations.test.ts`）。

## 6. 与 PI 的版本差距

PI 的 format v3 在 v1 基础上增加了 thinking/model/active_tools 变更条目、
compaction/branch_summary/custom 条目与 metadata。教学版按课程节奏增量引入：

| 能力 | 教学版日程 |
|---|---|
| message + leaf | D55-D56（已交付） |
| active_tools_change | D48 已备数据，落条目随会话树集成 |
| compaction / branch_summary | G3（D69-D70） |
| SQLite 后端 | D62（实现同一 SessionRepository 契约） |
