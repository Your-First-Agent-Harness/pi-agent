# Changelog

本文件记录教学项目自身的版本变化。每天的细节在对应 `Dxxx` 分支 README 与任务卡中。

## [Unreleased]

## [0.0.0] - 2026-11-28（D1–D5 启动周）

### Added

- 工程骨架：TypeScript strict（erasable syntax）、ESLint、Vitest、零运行时依赖
- `core/config.ts`：默认值 + `PI_` 环境变量覆盖 + 脱敏输出
- `core/logger.ts`：JSON 结构化日志、级别过滤、可注入 sink/clock
- `ai/types.ts`：PI 兼容的内容块、三类消息、StopReason、构造助手与类型守卫
- `ai/faux.ts`：离线 faux provider，支持顺序/函数脚本、调用快照、AbortSignal
- 课程文档：架构说明、PI 源码地图、G1–G5 关卡定义、D1–D100 逐日任务卡、ADR-000
- 测试基线：4 个测试文件、22 项测试，`npm run check` 全绿
