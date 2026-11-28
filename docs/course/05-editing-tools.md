# 公开课 #5（D40）：文件编辑工具的工程细节

> 配套代码：D34–D36 的 `src/tools/`（edit-diff、file-mutation-queue、bash-tool）
> 对照 PI：`packages/agent/src/harness/tools/edit.ts`、`edit-diff.ts`、
> `file-mutation-queue.ts`、`bash.ts`、`utils/shell-output.ts`
> 时长建议：40 分钟讲解 + 20 分钟答疑

## 1. 为什么 edit 不用行号而用字符串匹配（8 分钟）

 sed 风格的「第 12 行替换」在 Agent 场景下很脆：模型读到的文件带行号前缀，
 一旦前面有过一次编辑，行号全部漂移，第二次编辑就打偏。

PI 与教学版都选择 `oldString → newString` 的精确字符串替换：

- 匹配锚点是**内容**不是位置，前面的编辑不会让后面的锚点失效
- 锚点必须足够长以唯一，短到能匹配多处本身就是坏信号
- 替换前先给 unified diff，模型和人都能在落盘后核对「我以为的修改」

## 2. 唯一匹配：0 次和多次都是错误（10 分钟）

`findUniqueMatch`（`src/tools/edit-diff.ts`）的三种结局：

| 匹配数 | 行为 | 错误信息 |
|---|---|---|
| 0 | 拒绝，文件不动 | `oldString not found in file` |
| 1 | 执行替换 | 返回 unified diff |
| >1 | 拒绝，文件不动 | `ambiguous, matched N times at lines ...`（带行号） |

多次匹配时把所有命中行号塞进错误文本是刻意的：错误回喂后模型能直接拿到
「该把锚点加长到哪一段」的线索，这是 D22「错误回喂自我修复」在工具层的落地。

配套的教学版 unified diff 是单 hunk：定位首个差异行与末个差异行，
输出 `--- a/`、`+++ b/`、`@@` 头与 `-`/`+` 行，够模型读懂、够测试断言。

## 3. 变更队列：并行工具调用下的写竞争（10 分钟）

D23 允许一个 turn 里并行执行多个工具。两个写工具同时碰同一个文件时，
「读—改—写」交错会丢更新。`FileMutationQueue` 的解法是**按路径分 tail 链**：

```
enqueue(mutation)
  previous = tails.get(path) ?? resolved
  next = previous.catch(吞掉前序错误).then(执行本次变更并记 outcome)
  tails.set(path, next)
```

- 同路径：严格按入队顺序串行，最终内容确定、可重放
- 异路径：互不等待，保留并发收益
- 前一个变更失败不阻塞同路径后续（`.catch(() => {})`），失败进 `outcomes` 台账
- `flush()` 等全部 settle 并返回逐条结果，是 D43 save point 的前置件

注意 `enqueue` 返回的是 Promise 但调用方有意不 await（队列自己保顺序），
ESLint 要求显式 `void` 表达这个意图——D35 的 lint 事故就出在这里。

## 4. bash 工具：有界命令执行的四道闸（10 分钟）

`NodeShellEnv`（`src/tools/bash-tool.ts`）把「能跑命令」约束成四个可测边界：

1. **超时**：默认 30s 定时器，触发后 `SIGKILL` 子进程，结果打 `timedOut` 标记
2. **取消**：spawn 传入 AbortSignal，上层 abort 时进程一起收掉
3. **输出上限**：stdout 超 100KB 截断并置 `truncated`，给 spill 引用路径，
   防止一条命令把上下文灌爆
4. **退出码归一**：非零退出不抛异常，返回 `exit code: N` + stdout/stderr 文本，
   由模型判断成败；只有进程没起来这类 io_error 才走 Result.err

bash 工具自声明 `executionMode: "sequential"`，D23 的规则是批内任一工具声明
顺序执行，整批降级——命令之间的副作用顺序不该交给调度器赌。

**D50 已关闭的简化**：早期教学版直接 `child.kill("SIGKILL")` 只杀 shell、
spill 只返回引用路径不落盘。D50 缺陷修复日已补齐：spawn 改 `detached: true`，
超时走 `process.kill(-pid)` 整组回收（含未脱离进程组的孙进程），
spill 写入真实临时文件（保留截断内容 + 截断说明头），stderr 同样受 100KB 上限约束。
对应回归测试见 `test/bash-tool.test.ts` 的三个 D50 用例。

## 5. 现场演示：一次编辑冲突（7 分钟）

跑 `npm run demo:d039`，重点停在第三次工具调用：

1. 测试红（exit 1，node:test 输出 fail 1）
2. read 拿到 math.js 真实内容
3. 第一次 edit 用「以为的锚点」`return a + b;` —— 0 匹配，isError 回喂
4. 模型按错误改用真实锚点 `return a - b;`，diff 落盘
5. 再跑测试，pass 1 / fail 0

讲解点：失败的编辑没有产生任何文件写入（唯一匹配在写之前拦截），
所以「重试」不需要回滚，这是先校验后落盘顺序的价值。

## 6. 答疑预案（5 分钟）

- Q：为什么不直接让模型用 bash 跑 sed？A：sed 没有唯一匹配保护、没有 diff、
  错误不可结构化；edit 把这三件事做成契约，护栏可测。
- Q：队列为什么不全局串行？A：竞争只发生在同路径，全局串行平白丢掉异路径并发。
- Q：bash 能拦恶意命令吗？A：不能，也不是它的职责。四道闸管的是资源边界，
  命令授权属于 D90 的 project trust 与 D92 的扩展权限层。
- Q：spill 路径现在没写文件算不算 bug？A：是记录在案的教学简化，契约
  （truncated 标记 + 引用路径）已就位，补落盘不改接口。

## 课后作业

1. 给 `FileMutationQueue` 写一条测试：同路径三个变更、中间一个 reject，
   断言第三个仍执行且 outcomes 台账顺序正确。
2. ~~把 bash 超时升级为进程组清理~~（D50 已实现，作业改为阅读
   `test/bash-tool.test.ts` 的进程组用例，解释为什么孙进程不能自己 `detached`）。
3. 用 `findUniqueMatch` 的多匹配错误文本，设计一次模型自我修复的 faux 脚本
   （参考 `scripts/d039-defect-replay.ts` 的结构）。
