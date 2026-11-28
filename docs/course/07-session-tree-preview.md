# 公开课 #7（D54）：会话树预习——从 JSONL 到可分叉的记忆

> 配套代码：D43 的 SessionWriteQueue、D49 联验里的 JsonlPersister
> 对照 PI：`packages/agent/src/harness/session/`、`harness/types.ts` 的
> SessionTreeEntry 联合（375-465 行）、`docs/agent-harness.md` 的 Pending session writes
> 时长建议：40 分钟讲解 + 20 分钟答疑

## 1. 为什么一个文件不够：从线性日志到会话树（8 分钟）

v0.2.0 已经能把消息按 save point 追加进 JSONL：每条消息一行 JSON，
append-only、顺序确定、崩了也不丢已落盘内容（D43/D49）。但真实使用有三个新需求：

1. **分叉**：用户说「回到刚才那个方案，换个思路重做」——需要从历史某点另起一条分支
2. **导航**：分支多了要能列出、切换、比较
3. **恢复**：SIGKILL 后重开，要能找到最后一个 leaf 接着跑

线性 JSONL 做不到分叉，PI 的答案是**会话树**：每个条目带 `id` 与 `parentId`，
条目前向引用父条目，天然构成一棵树；`leaf` 条目标记当前分支末端。

## 2. 条目的形状（10 分钟）

PI 的 SessionTreeEntry 是一个判别联合，教学版 W9 会实现其中核心几种：

| 条目 | 作用 | 关键字段 |
|---|---|---|
| MessageEntry | 一条 user/assistant/toolResult 消息 | id、parentId、message |
| LeafEntry | 标记当前分支末端 | targetId（指向 leaf 或 null=根） |
| ActiveToolsChangeEntry | 工具白名单变更（D48 已备数据） | activeToolNames |
| CompactionEntry | 压缩切点（G3 主题） | firstKeptEntryId |
| CustomEntry | 业务自定义事件 | kind + 任意 payload |

两个必须记住的不变量：

- **append-only 不可变**：条目一旦写入永不修改，「切换分支」不是改历史，
  而是追加一条新的 leaf 条目
- **leaf 是持久化的不是内存游标**：PI 明确要求 setLeafId 也要落盘，
  重开存储时从最后一条 leaf 条目重建当前位置

## 3. 存储接口长什么样（7 分钟）

D57 会定义教学版 repository 契约，并给两个实现（内存 + JSONL 文件），
同一套契约测试双跑：

```ts
interface SessionRepository {
  append(entry: Omit<SessionTreeEntry, "id" | "parentId" | "timestamp">): Promise<SessionTreeEntry>;
  getEntry(id: string): Promise<SessionTreeEntry | undefined>;
  entriesOnBranch(leafId: string): Promise<SessionTreeEntry[]>;  // 沿 parentId 回溯
  setLeaf(targetId: string | null): Promise<void>;
  getCurrentLeaf(): Promise<string | null>;
  search(query: string, options): Promise<SessionTreeEntry[]>;   // D58
}
```

为什么先定接口再写文件实现：内存实现让测试毫秒级、零文件依赖；
JSONL 实现只负责序列化与恢复，行为差异被契约测试锁死。

## 4. 崩溃恢复的推演（8 分钟）

现场白板推演 SIGKILL 场景（D59 会把它变成真实测试）：

```
正常：append(Message) → fsync 行 → append(Leaf) → fsync
杀点 A：消息已写、leaf 未写 → 重开后 leaf 指向上一个安全点，
        最后一条消息成为「未提交尾部」，按策略丢弃或重建
杀点 B：leaf 写一半 → JSONL 最后一行 JSON.parse 失败 →
        解析器截断最后一行而非整体报错，前面的条目全部有效
```

关键设计：**恢复逻辑只依赖日志本身**，不需要额外的 checkpoint 文件；
leaf 条目就是 checkpoint。这也是 PI「pending writes 总会被持久化」承诺的落地方式。

## 5. 和已学组件怎么接（7 分钟）

```
Agent Loop 产生消息
   → SessionWriteQueue（D43，忙时排队）
   → save point 调 SessionRepository.append（D55 新接口）
   → JSONL 文件（v0.2.0 的 JsonlPersister 升级为树条目格式）
   → leaf 条目持久化当前分支位置
   → 重开时 getCurrentLeaf + entriesOnBranch 重建 transcript
```

ToolRegistry 的 active_tools_change（D48）、G3 的 CompactionEntry 都是树上的
普通条目，不需要特殊存储通道——这就是统一成「事件溯源」风格的收益。

## 6. 答疑预案（5 分钟）

- Q：JSONL 会不会越来越大？A：会，G3 的 compaction 在树上追加压缩条目并记录
  firstKeptEntryId，读上下文时跳过被压缩的段；物理文件归档是更后期的事。
- Q：为什么不用 SQLite 直接存？A：D62 会加 node:sqlite 后端，repository 接口
  不变；JSONL 先行是为了可读、可 diff、零原生依赖地把契约跑通。
- Q：分支条目之间消息会重复存吗？A：树结构共享祖先，分支只存新增条目，
  回溯时沿 parentId 拼接，没有冗余拷贝。
- Q：搜索怎么做？A：D58 先实现分支内线性扫描 + 分页，保持零依赖；
  复杂索引留给 SQLite 后端。

## 课后作业

1. 用纸笔画一棵包含 2 次分叉、3 个 leaf 的会话树，标出每条 MessageEntry 的
   parentId 链，并写出从每个 leaf 回溯得到的消息序列。
2. 阅读 D49 脚本里的 JsonlPersister，写出它升级为 SessionRepository 还缺
   哪三个能力（提示：id 生成、parentId、leaf）。
3. 设计「最后一行损坏」的 JSONL 解析规则：给出截断函数的输入输出示例。
