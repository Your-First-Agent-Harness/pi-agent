# ADR-001：为什么不引 LLM SDK 与第三方运行时依赖

- 状态：Accepted
- 日期：2026-11-28（D10）
- 决策者：pi-agent 教程项目

## 背景

模型层（D6–D9）需要四项能力：OpenAI 兼容 HTTP 调用、SSE 流式解析、
partial JSON 容错、事件流抽象。对照实现 PI 分别使用官方 `openai` SDK 与
`partial-json` npm 包。本项目需要决定：直接装包，还是零依赖手写。

## 决策

**生产代码零运行时依赖**，四项能力全部基于 Node 24 原生能力（fetch、
ReadableStream、TextDecoder、AbortSignal.any）手写；依赖只允许出现在
devDependencies 且限于类型检查、测试、lint、TS 执行器等工具链。

## 理由

1. **教学目标决定可见性。** SDK 把消息映射、SSE 分片、错误归一化收进黑盒，
   而这些正是课程要讲的机制。手写实现总计约 900 行，完全在 100 天容量内。
2. **供应链可解释。** PI 自身用 pin 版本、min-release-age、shrinkwrap 白名单
   等一整套机制治理依赖，教学项目复刻这套机制的收益远小于直接不依赖。
3. **Node 24 原生能力已够用。** 流式读取、信号合并、结构化克隆均为内置，
   不需要 polyfill；手写 partial JSON 还能精确控制「流中宽松、终态严格」的语义。
4. **测试零网络零 token。** fetch 可注入使全部 112 项测试离线确定运行，
   依赖越少，环境漂移导致的假失败越少。

## 代价与缓解

- 代价：多 Provider 适配（Anthropic 原生 Messages API、Bedrock、OAuth）需要
  自己写映射，工作量大。缓解：课程只承诺 OpenAI 兼容面；D12 公开课讲清 PI
  的多 Provider 架构作为延伸阅读，不纳入 100 天范围。
- 代价：手写解析器可能有兼容性长尾。缓解：用任意分片等价、逐步截断快照等
  性质测试代替个案堆砌；覆盖率门槛 80%，当前实际 97.9%。
- 红线：若某天原生能力确实无法满足（如完整 CBOR 以外的二进制生态），
  引入依赖必须先写 ADR 说明替代方案成本。

## 后果

- `package.json` 的 dependencies 字段保持不存在；评审时新增依赖默认拒绝。
- 每个手写模块的文件头必须注明 PI 对照源码，保证学习者能随时切换到生产实现。
