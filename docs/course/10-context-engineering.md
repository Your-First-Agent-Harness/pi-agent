# 公开课 #10（D75）：上下文工程全景

> 配套代码：`src/context/`（usage/compaction/branch-summary/skills/system-prompt）、
> `src/tools/truncate.ts`、`scripts/d073-g3-acceptance.ts`
> 对照 PI：`agent/src/harness/compaction/`、`harness/skills.ts`、`harness/system-prompt.ts`
> 时长建议：40 分钟讲解 + 20 分钟答疑

## 1. 上下文预算是一条决策链，不是一个开关（8 分钟）

新手以为「上下文管理 = 超长了就压缩」。真实系统是一条五道闸的决策链，
每道闸解决一个不同时间尺度的膨胀问题：

```
单次工具输出洪水  →  轮次历史膨胀  →  分支探索分叉  →  可复用专长  →  每轮现场组装
     截断 D65          压缩 D69        分支摘要 D70      技能 D71      system prompt D72
```

| 防线 | 触发时机 | 动作 | 数据去向 |
|---|---|---|---|
| 截断 spill | 单条输出超字节预算 | 头尾保留 + 省略标记 | 完整内容落 spill 文件 |
| 自动压缩 | `contextTokens > window - reserve` | 旧消息换成摘要条目 | 原文留在树上，LLM 只见摘要 |
| 分支摘要 | 导航离开当前分支 | 独有消息浓缩成 branch_summary | 摘要挂回树上，带文件清单 |
| 技能 | 按需加载的提示资源 | SKILL.md 进入系统提示 | frontmatter + provenance |
| system prompt | 每个 turn 开始 | 模板变量 + 技能段 + 工具段现场拼装 | 快照内冻结 |

关键观察：**没有任何一道闸删除数据**。截断的原文在 spill，压缩的原文在会话树，
分支摘要本身也是追加条目。上下文管理改变的是「LLM 这一轮看见什么」，
不是「系统记住什么」。可审计、可回退是这条链的共同性质。

## 2. 预算从哪来：usage 账与启发式估算（7 分钟）

决策链的输入端是账。D64 的 `UsageAccumulator` 按模型分别累计输入/输出/
缓存读/缓存写/reasoning token，单价表按百万 token 计价；未知模型不报错，
token 照记、成本降级为 0 并进 `unknownModels` 告警。

压缩阈值判断本身不依赖真实 token 数——多数时候你拿不到「当前上下文值多少
token」的实时报价。教学版与 PI 同款启发式：**4 个字符 ≈ 1 token**，
`estimateTokens` 对文本/thinking/toolCall 参数分别计数后向上取整。
判断式只有一行：

```ts
shouldCompact = enabled && contextTokens > contextWindow - reserveTokens
```

`reserveTokens` 是给摘要 prompt 和模型输出留的座位（默认 16384），
`keepRecentTokens` 是压缩后近期上下文的保留预算（默认 20000）。
这两个数字把「窗口多大」和「压缩多狠」解耦成两个可调参数。

## 3. 截断：第一道闸的 UTF-8 细节（6 分钟）

D65 解决的是单条命令输出 10 万行的极端场景。三个必须讲透的设计点：

1. **按字节不按字符**：`string.length` 数的是 UTF-16 码元，一个汉字算 1、
   一个 emoji 算 2，与上下文实际占用完全脱节；统一用 TextEncoder 的 UTF-8 字节口径。
2. **切在字符边界上**：字节落点撞进多字节字符中间时，起点前进、终点回退，
   绝不产出 U+FFFD 替换符。D65 的测试抓到过两个真实缺陷：切片终点回退少走一步
   留下半个 lead byte；`chunk.toString()` 把跨 chunk 的汉字解码成替换符
   （修复：`setEncoding("utf8")` 走 StringDecoder 缓存残字节）。
3. **完整内容必须有去处**：spill 写入失败显式报错，绝不假装落盘成功；
   省略标记写明省略了多少字节，截断处可审计。

行级截断（head/tail）只返回完整行——给模型半条命令输出比不给更危险。

## 4. 自动压缩：100 轮会话现场推演（10 分钟）

跑 `npm run accept:g3` 第一部分，四档规模的实测输出：

| 轮次 | 压缩次数 | 重建上下文消息数 | FACT 存活 |
|---|---|---|---|
| 10 | 8 | 3 | 10/10 |
| 30 | 28 | 3 | 30/30 |
| 50 | 48 | 3 | 50/50 |
| 100 | 98 | 3 | 100/100 |

先解释「为什么几乎每轮都压缩」：benchmark 刻意把预算调紧
（窗口 400、预留 100、保留 150 token，单条消息约 50 token），
目的是在 100 轮内把重复压缩路径压测近百次；生产默认值是这个预算的
百倍量级，压缩频率低得多。调紧的是测试参数，机制是同一套。

再走一遍单轮内部的时序：

1. 追加 user/assistant 两条消息（append-only，树上只增不改）
2. `maybeCompact` 估算当前 token，未过阈值直接返回
3. 过阈值 → `findCutPoint` 从尾部反向累计，达到 keepRecent 后落在
   **最近的 user 消息边界**——assistant 与 toolResult 永远成对保留，
   模型不会看到没有请求对应的工具结果
4. 摘要器吃旧消息生成摘要；重复压缩时上一轮摘要经 `previousSummary` 带入，
   事实沿摘要链逐代传递（benchmark 的 FACT 100% 存活验证的就是这条链）
5. 追加 `CompactionEntry`（带 firstKeptEntryId），原文一条不删
6. 下一轮 `rebuildContext` 产出：1 条摘要 user 消息 + 保留段，规模与轮次无关

为什么摘要用 user 角色而不是 CustomMessage？因为 CustomMessage 在
`convertToLlm` 边界会被过滤，摘要必须是 LLM 可见消息；固定前缀
`## Context summary (compaction)` 标明它是 checkpoint 而非用户原话。

## 5. 分支摘要与技能：另外两种「浓缩」（5 分钟）

分支摘要（D70）处理空间维度的膨胀：用户在分叉里探索了另一个方案后切回主线，
分叉的独有消息不能丢、也不能原样塞进主线上下文。导航时自动：

- 按最近公共祖先切出分叉独有条目
- 从 toolCall 累计 read/write/edit 的文件路径（去重、保序），
  **文件清单由代码确定性追加，不依赖模型自觉**
- 摘要失败只重试瞬时错误，指数退避事件序列可观测；aborted 立即冒泡

技能（D71）回答另一个问题：专长提示放哪。答案是「哪也不放，需要时加载」。
SKILL.md 就是带 frontmatter 的 Markdown，加载器只做扫描、解析极简 YAML 子集、
按来源去重（provenance 标签让影子来源可追溯）。`disableModelInvocation`
的技能不进模型上下文；注册表热加载后，**在途轮次继续用旧快照、下一轮见新集**——
与 ADR-003 的快照边界完全一致。技能不是新机制，是带元数据的提示资源。

## 6. system prompt：每轮现场拼装的产物（4 分钟）

D72 收口整条链：系统提示不是配置文件里的静态字符串，而是 turn 开始时按
「模板 → `{{变量}}` 替换 → 技能段 → 工具段」现场拼装，应用层还可用
SystemPromptProvider 回调整体接管。

失败语义值得单独强调：模板缺变量一次性报全缺失清单（绝不静默置空），
provider 抛错在 turn 工作开始前失败，`PhaseMachine.run` 的 finally 保证
相位复位 idle——调用方永远拿不到「半启动」的轮次。

## 7. 答疑预案

- Q：压缩把重要细节概括丢了怎么办？A：机制上原文不删除，可回退；质量上
  教学版的 faux 只证明机制，真实摘要质量靠 D97–D99 的 evals 兜底，这是
  v0.3.0 发布说明里写明的证据边界，不夸大。
- Q：为什么不用真分词器，4 字符近似会不会误触发？A：阈值判断只需要单调的
  保守估计，启发式在所有消息类型上一致偏大或偏小即可；接真实分词器是
  Provider 层的可替换接缝，不影响压缩机制。
- Q：压缩条目本身也会占上下文，会不会越压越胖？A：rebuildContext 只取
  **最后一条** compaction 的摘要，旧压缩条目留在树上供审计但不进 LLM 视野；
  新摘要通过 previousSummary 继承旧摘要的事实，而不是堆叠全文。
- Q：技能和系统提示词模板有什么区别？A：模板是骨架（变量占位 + 段落顺序），
  技能是可插拔的内容块（带加载来源和开关），工具段是按激活白名单动态生成的；
  三者在每轮拼装时合流，职责互不重叠。

## 课后作业

1. 把 `scripts/d073-g3-acceptance.ts` 的 `CONTEXT_WINDOW/keepRecentTokens`
   调成生产默认量级（128000/20000），观察 100 轮内压缩次数变化，解释为什么
   FACT 存活率结论不变而压缩频率大变。
2. 给 `findCutPoint` 写一个反例测试：构造「user 消息后面紧跟 assistant +
   toolResult」的序列，断言任何切点都不会落在这对消息中间；再故意把实现
   改坏一次，确认测试变红。
3. 设计一个 `CompactionEntry` 摘要失真的检测方案（提示：在 faux 摘要器里
   随机丢弃 10% 的 FACT，思考 benchmark 断言会怎样失败、真实系统可以用
   什么指标替代 FACT 存活率）。
