# 反馈处理流程（D26 建立）

1. 外部反馈先登记到 `inbox.json`，状态初始为 `new`
2. 周五复盘时逐条分诊：`triaged` / `accepted` / `rejected`
3. 运行归档脚本生成分组文档：
   ```bash
   node --import tsx scripts/d026-archive-feedback.ts
   ```
4. `accepted` 条目进入后续任务卡或 issue 池，`rejected` 必须写明理由

纯逻辑（分组与渲染）在 `src/feedback/archive.ts`，由 `test/feedback-archive.test.ts` 锁定行为。
