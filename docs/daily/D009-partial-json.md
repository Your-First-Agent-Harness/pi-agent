# D009：工具调用的 partial JSON 解析

## 今天解决什么问题

D8 的流式只处理文本。真实工具调用里，OpenAI 把参数 JSON 切成多个 delta 分片：
`{"pa` → `th":"notes` → `.md"}`，每个分片单独都不是合法 JSON。要在流中就拿到
可读的参数（用于 UI 展示、审计事件），又要在终态保证参数完整严格，需要两层解析策略。

## PI 源码对照

| 概念 | PI 位置 | 教学版位置 |
|---|---|---|
| 流式 JSON 容错 | `ai/src/utils/json-parse.ts`（PI 依赖 `partial-json` npm 包） | `src/ai/partial-json.ts`（零依赖自研） |
| 字符串修复 | 同文件 `repairJson` | 同名同语义移植 |
| 工具调用增量 | `ai/src/api/openai-completions.ts` 的 `parseStreamingJson` 调用点 | `OpenAICompatibleProvider.runStream` |

PI 的分层是「repair（修字符串）→ 第三方 partial 解析 → 空对象兜底」。我们用自研
状态机替代第三方包，分层保持一致。

## 关键设计

1. **三层职责分离**
   - `repairJson`：只管字符串字面量——裸控制字符转义、非法 `\x` 补双反斜杠、悬空反斜杠补全
   - `completePartialJson`：只管结构——未闭合引号/对象/数组补全、悬空键补 `:null`、
     缺值补 `null`、尾逗号剥离、半截字面量（`tru → true`）
   - `parseStreamingJson`：编排器，标准解析 → 修复 → 补全 → `{}` 兜底，**永不抛错**
2. **状态机的两个坑（测试实测）**
   - 值字符串的引号一打开就要清 `pendingValue`，不能等值字符去清，否则未闭合字符串
     在结尾被误判成缺值，产出 `"notes"null` 这种坏结构
   - 悬空反斜杠必须在扫描中补成转义对，收尾时再补引号；否则与已 repair 的输入冲突，
     会把闭合引号变成被转义的引号
3. **流中宽松、终态严格**。`tool_call_delta` 事件携带 `parseStreamingJson` 的尽力结果，
   允许部分结构；done 之前对累积的完整 `argsText` 做一次原生 `JSON.parse`，
   失败直接 ProviderError——Agent Loop 永远不会收到半截工具参数。
4. **index 是并行工具调用的身份**。OpenAI 用 `tool_calls[].index` 区分同批多个调用，
   Map 累积 id/name/参数文本，终态按 index 排序生成 ToolCall 块，落盘顺序确定。
5. **事件流新增 `tool_call_delta`**：包含 index、可选 id/name、当前参数快照；
   与 text_delta 共享同一条 EventStream，终态消息的 content 先文本块后工具块。

## 测试清单（103 项中新增 24 项）

- repairJson：控制字符、非法转义、悬空反斜杠、合法 JSON 不变
- completePartialJson：10 种截断形态（未闭合对象/数组/字符串、悬空键、缺值、尾逗号、半截字面量）、
  转义引号、原始悬空反斜杠
- parseStreamingJson：空值、完整 JSON、逐步截断快照全部为对象、垃圾输入不抛错
- Provider.stream：参数 4 分片 × SSE 3 字节切块双重碎片、并行工具按 index 排序、
  终态坏 JSON 失败、缺 id/name 失败

## 明天（D10）

周五复盘日：不写新功能。补齐 D6–D9 的边界测试与周志 `docs/weekly/`，
起 ADR-001《为什么不引 LLM SDK / partial-json 等运行时依赖》，清理 issue 池，
确保模型层（W2 前四天）以稳定基线进入 Agent Loop 周。
