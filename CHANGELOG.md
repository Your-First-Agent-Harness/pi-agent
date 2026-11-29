# Changelog

本文件记录教学项目自身的版本变化。每天的细节在对应 `Dxxx` 分支 README 与任务卡中。

## [1.0.0] - 2027-02-12

- D100 正式发布：100 天路线完成，G5 v1.0.0 最终验收通过；CLI 三模式、扩展系统、eval runner、协议/RPC 和发布审计均有离线证据。详见 [`docs/releases/v1.0.0.md`](./docs/releases/v1.0.0.md)。

## [Unreleased]

- D98 release audit：新增 `npm run audit:release`，检查发布清单、公共模块与 package 文件白名单；`npm pack --dry-run` 通过。
- D97 eval runner：新增 `.eval/runs.jsonl` 结果索引与失败阻断。
- D96 公开课和 D95 扩展 demo 已完成。
- D94 ADR-005 与 W14 周志已完成。
- D93 扩展 API：新增 `ExtensionHost` 与白名单能力，支持 registerTool/registerCommand、生命周期事件、appendEntry、confirm/select/notify UI seam；新增 ADR-005《扩展能力白名单》，明确动态 import 不是安全沙箱。68 个测试文件、555 项测试全绿。
- D92 扩展 loader 与生命周期：支持 manifest 发现/校验、坏扩展隔离、activate/deactivate、reload 和注册表清理。
- D91 slash commands 与三种运行模式：新增 `SlashCommandRegistry` 的注册、解析、未知命令诊断与注销；新增 interactive/print/json-event 共用的 `ModeRuntime`，json-event 输出稳定 JSONL 事件契约，运行时错误转为非零结果而不使进程崩溃。66 个测试文件、550 项测试全绿。
- D90 CLI 参数与 settings 分层：新增 `src/cli/args.ts` 的稳定参数解析/帮助文本，新增 user/project 两层 `settings.json` 合并、环境变量与 CLI 覆盖，以及 `trusted-projects.json` 项目信任门禁；未信任项目默认禁止工具执行，`--approve` 只对当前调用生效。65 个测试文件、543 项测试全绿。
- D89 公开课 #12 `docs/course/12-rpc-protocol.md`：从字节帧、CBOR 子集、严格 schema、握手状态机讲到 snapshot 权威状态、瞬时事件与 transport 无关设计；配套 D88 wire-format 文档与 G4 loopback 验收，形成一套可抓包、可测试、可复用的 RPC 教学闭环。
- D88 G4 v0.4.0 发布：新增 `scripts/d087-g4-acceptance.ts` 与 `npm run accept:g4`，在零网络、零 token 环境中串起 D86 server + D87 client + session handle + snapshot/progress + 远程 prompt；新增 [`docs/protocol-wire-format.md`](./docs/protocol-wire-format.md)，记录 uint32-be 帧、CBOR envelope、握手、请求响应、权威 snapshot 与传输边界。`npm run check` 539 项测试和 G4 验收均通过。
- D87 RPC client（`src/protocol/client/`）：实现传输无关的连接生命周期、hello 握手、响应匹配、断线错误归一化与重连；`ClientState` 按 server snapshot revision 重建本地状态，并分发全局/会话 snapshot 与 progress 事件；`SessionHandle` 封装 prompt/steer/abort/model/thinking 操作和 shared/exclusive lease；新增内存 loopback transport，可与 D86 server 离线跑通远程 prompt。64 个测试文件、539 项测试全绿。
- D86 RPC server（`src/protocol/server/`）：抽象字节连接与 listener，完成 hello/version 握手、握手超时、未鉴权请求拒绝、请求/响应信封与错误归一化；SessionBackend/SessionRuntime 接缝支持 create/attach/detach、prompt/steer/abort、模型与 thinking 设置；ServerSnapshotPublisher 以单调 revision 串行广播权威 server_snapshot，运行时 progress 仅作为临时事件；UnixSocketListener 默认目录 0700、socket 0600、路径长度校验、stale socket 保护与独立 ByteConnection 适配。63 个测试文件、535 项测试全绿。
- D85 消息 schema 与 Client/Server 增量解码器（`src/protocol/schemas.ts`、
  `codec.ts`）：零依赖手写严格校验器（对照 PI 的 TypeBox 取舍：strict object、
  固定键集合、标签联合逐支校验、字段路径错误），覆盖 hello/envelope/event、
  9 条命令与精简 snapshot 词汇（D86 扩充）；ProtocolValidationError 只带路径
  与原因、不持有脏载荷，底层错误消息 500 字符封顶；编码路径先校验后 CBOR 再
  成帧；解码器内置握手顺序状态机——client 首帧必须 hello 且禁止二次 hello，
  server 首帧必须 hello/hello_error（hello_error 即终态），失败锁死拒绝继续
  吃字节；21 项测试覆盖未知属性/坏 CBOR/trailing data/握手违规，总测试数 524
- D84 CBOR 解码器与 uint32-be 长度帧（`src/protocol/cbor/decoder.ts`、
  `src/protocol/framing.ts`）：严格子集解码器支持 major 0–5 定长项与
  false/true/null/float64，拒绝 tag、indefinite-length/break、重复 map 键、
  非字符串键、非法 UTF-8、非有限数与保留参数，trailing data 与各类截断一律
  CborError；FrameDecoder 应对任意分片/粘包，4 字节头凑齐即先校验长度，
  超限帧不缓冲任何载荷即进入 failed 态，64KiB 块池避免碎片分片撑爆内存，
  end() 捕获半截头/半截载荷，支持零长度帧；49 项测试（含逐字节喂入与
  CBOR-over-framing 端到端），总测试数 503
- D83 CBOR 子集编码器（`src/protocol/cbor/`，W13 协议周开篇）：严格定长
  RFC 8949 子集，支持 null/bool/安全整数（major 1 负数按 -1-value 编码）/
  float64（含 -0）/UTF-8 字符串/字节串/定长数组/字符串键 map；头部参数取最短
  宽度形式（内联/1/2/4/8 字节）；面向不可信载荷的配置限制（默认 16MB 字节、
  100 万容器元素、深度 64），超限拒绝而非截断；拒绝非有限数、非安全整数、
  稀疏数组/undefined、循环引用、超深嵌套、非 plain object 与可枚举符号键；
  22 条 RFC 8949 Appendix A 向量逐条比对，33 项测试，总测试数 454
- D82 公开课 #11 `docs/course/11-terminal-rendering.md`：ANSI/CSI 速成
  （2004 粘贴/1049 备用屏/2026 同步输出）、stdin→按键→组件→行缓冲→差分帧
  完整管线、行级 diff 的字节账、同步模式防撕裂原理与「增强非保证」定位、
  现场加组件五步流程与检查清单；含答疑预案与光标/Spinner/抓包三道作业
- D81 Demo 日：`npm run demo:d081` headless 交互式 mini-pi（10 项断言，退出码 0），
  四幕覆盖键入问题、Tab 路径补全回填、faux 回复分块「流式」逐帧揭示、工具调用折叠/展开；
  配套 `tui/autocomplete.ts`（精确 > 前缀 > 子序列模糊打分、CompletionModel 循环选择）
  与 `ToolCallView` 折叠组件；8 项测试，总测试数 421
- D80 复盘日：终端 resize 处理（Terminal 尺寸读取 + resize 事件、Tui.handleResize
  更新上下文并作废差分缓存、下一帧强制全量重绘，bindResize 可注销）；键位文档
  `docs/keybindings.md`（KeyId 格式、默认 action 表、Editor/ScrollView 按键、
  粘贴与 raw mode 行为、与 PI 全量表的范围差异）；W12 周志 `docs/weekly/2027-w07.md`；
  2 项测试，总测试数 413
- D79 组件库与 Editor：UndoStack clone-on-push 通用撤销栈；ScrollView（Viewport
  窗口 + 上下滚动指示列）、Loader（无定时器、外部 tick 驱动的确定性帧）、Markdown
  简化渲染（标题/列表/加粗/行内代码，未知语法降级纯文本）；Editor 多行缓冲、码点级
  光标、回车拆行、退格合并、方向键钳制、ctrl+z/ctrl+y 撤销重做（新编辑清空 redo）；
  11 项测试，总测试数 411
- D78 差分渲染与 CSI 2026（`tui/diff-renderer.ts`）：行级 diff 只发变化行
  （光标定位 + 清到行尾，帧变短补清屏行）、零变化帧输出零字节、首帧/forceRedraw
  全量路径、CSI ?2026h/l 同步输出包裹防撕裂；Viewport 应用自持滚动（偏移钳制、
  到底回跳、内容收缩重钳）；11 项测试覆盖输出字节最小化与强制重绘，总测试数 400
- D77 TUI 接口与双渲染器（`tui/component.ts`、`renderer.ts`、`tui.ts`）：Text/VStack/
  HStack/Box 组件契约（行缓冲渲染、列宽裁剪、权重分栏）；MainScreen 与 AltScreen
  两渲染器共享 renderLines，同一组件树的 inner buffer 快照逐字节一致，差异仅在
  1049 备用屏外壳；Tui 容器支持 addChild/focus 唯一焦点/overlay 栈/输入焦点路由与冒泡，
  withSession 异常时保证终端退出 raw mode；8 项测试，总测试数 389
- D76 TUI 输入层（`src/tui/`）：parseKeypress 翻译控制键/CSI/SS3 方向键/Alt 组合/
  UTF-8 可打印字符（未知序列显式 unknown）；StdinBuffer 跨 chunk 拼装残缺转义序列、
  bracketed paste 状态机（粘贴内容跨 chunk 不产生按键事件，定时器可注入）；
  KeybindingRegistry 表驱动匹配（组件禁硬编码 keyId、用户配置覆盖、反查 action）；
  Terminal 适配器 raw mode 进出与 `ESC[?2004` 粘贴开关，非 TTY 优雅降级，
  withRawMode 的 finally 保证异常时终端状态恢复；字节流夹具 16 项测试，总测试数 381
- D75 公开课 #10 `docs/course/10-context-engineering.md`：预算→截断→压缩→
  分支摘要→技能→system prompt 五道闸决策链（含「只改 LLM 所见、不删系统所记」
  共性）、4 字符/token 启发式与阈值公式、100 轮 benchmark 压缩时点现场推演
  （解释紧预算测试参数与生产默认值的量级差）、重复压缩的摘要链与答疑预案，三道作业

## [0.3.0] - 2027-01-31（D74，G3 关卡）

发布说明见 `docs/releases/v0.3.0.md`。证据边界：benchmark 的 faux 摘要器只证明
压缩记账/切点/重建机制正确，真实模型摘要质量留给 D97–D99 的 evals。

- D73 G3 联验与复盘：`npm run accept:g3` 27 项断言全过；10/30/50/100 轮长任务
  benchmark（faux 事实搬运摘要器），四个规模重建上下文都稳定为 3 条消息、FACT
  存活率 100%；能力矩阵覆盖压缩条目语义、分支摘要、skills、system prompt、usage
  预算、SQLite 重开、UTF-8 截断；W11 周志与 v0.3.0 发布说明（含诚实证据边界：
  faux 证明机制正确性，真实摘要质量留给 evals）
- D72 prompt templates 与 system prompt 组装（`context/system-prompt.ts`）：
  `{{var}}` 模板替换，缺变量一次性报全的 TemplateError（拒绝静默置空）、技能段过滤
  disableModelInvocation、工具段按需注入（空集不输出空标题）、SystemPromptProvider 回调
  可包装或整体替换默认组装；prepareTurn 在 turn 相位内组装，缺变量/provider 抛错均在
  turn 工作开始前失败并由 finally 复位 idle，忙相位 busy 拒绝；13 项测试，总测试数 365
- D71 skills 资源加载（`context/skills.ts` + node 适配器）：技能即带元数据的提示资源；
  零依赖手写 frontmatter 子集解析（key: value/布尔/引号，坏 fence 与不支持语法结构化报错）、
  SKILL.md 目录约定与根级 .md 扫描、多来源去重（先到先得，影子来源落 duplicate_skill 诊断）、
  provenance source 标签随技能保留；SkillRegistry 热加载 + snapshotSkills 浅拷贝快照，
  在途轮次用旧集、下一轮见新集；坏元数据/读失败均为 warning 诊断不中断扫描；11 项测试，总测试数 352
- D70 branch summarization（`context/branch-summary.ts`）：toolCall 累计文件操作
  （read/write/edit 路径去重，bash 不计）、最近公共祖先切分旧分支独有消息、
  BranchSummaryEntry 持久化结构化摘要与文件清单（模型摘要后确定性追加，不依赖模型自觉）、
  navigateWithSummary 切换 leaf 前自动生成；withRetry 只重试 transient 错误、指数退避、
  完整事件序列可观测（sleep 注入零等待测试），aborted/确定性失败不重试；三后端契约覆盖；
  14 项测试，总测试数 341
- D69 auto-compaction（`context/compaction.ts`）：4 字符/token 估算与阈值判断
  （`contextTokens > window - reserve`）、反向累计切点只落在 user 轮次边界（不切断
  assistant/toolResult）、CompactionEntry + firstKeptEntryId 追加落树（历史不删除）、
  rebuildContext 让 LLM 只见摘要 user 消息 + 保留段；重复压缩沿上一轮 firstKept 划界并
  透传 previousSummary；SummaryProvider 注入支持 faux 离线摘要；三后端契约测试覆盖
  compaction 持久化，JSONL 重开往返与坏行号校验；17 项测试，总测试数 327
- D68 公开课 #9 `docs/course/09-storage-choices.md`：文件/SQLite/PG 三档边界
  与 D66 实测数据、SessionRepository 契约的可替换性、v1→v3 迁移注册表四条硬规则、
  usage 成本账如何联动截断（D65）与压缩（D69）两道预算防线；含答疑预案与三道作业
- D67 Demo 日（`npm run demo:d067`，19 项断言）：第一幕 JSONL/SQLite 同负载
  200 条消息重开后条目数、leaf、transcript 逐条一致；第二幕真实子进程打印
  10 万行（每千行含中文标记），展示文本压在 50KB 预算内且头尾保留、省略标记
  显式可见、全程无 U+FFFD，spill 文件完整保存 10 万行，行级 head/tail 截断只给完整行
- D66 复盘日：ADR-004《JSONL 与 SQLite 的分工》（契约唯一、JSONL 默认、
  SQLite 隔离在 `session/sqlite/`、诚实记录 8.2x 写入与 1.37x 体积成本）；
  `npm run demo:d066` 双后端基准脚本（2000 条消息同负载，时序仅参考、
  一致性断言决定退出码）；W10 周志 `docs/weekly/2027-w05.md`
- D65 分层截断与 shell output spill（`tools/truncate.ts` 纯模块）：UTF-8 字节口径的
  sliceUtf8（字符边界回退，绝不切出替换符）、truncateMiddle 头/尾保留 + 显式省略标记、
  行级 truncateHeadLines/truncateTailLines（只给完整行）、SpillWriter 接缝与
  spillIfNeeded（超限才落盘、完整内容入文件、写入失败显式报错）；bash 工具接入新模块，
  修复跨 chunk 多字节字符被 toString 切成 U+FFFD 的真实缺陷（setEncoding + StringDecoder），
  spill 从「只存截断后内容」升级为完整输出；15 项测试，总测试数 310
- D64 usage 与成本追踪（`context/usage.ts`）：Usage 累计器（输入/输出/缓存读/缓存写/
  reasoning 子集）、每百万 token 单价表与 calculateCost、未知模型降级为 0 成本并记入
  unknownModels 告警（token 账照记）；MessageEntry 增加可选 usage 字段，append/parse/
  重开 JSONL 全链路往返；faux 模型零单价保证离线零成本；6 项测试，总测试数 295
- D63 迁移注册表（`session/migrations.ts`）：v1 线性→v2 树（补 id/parentId 链）、
  v2→v3（hookMessage 改名 custom），缺步骤阻断、只升不降、纯函数可重写；
  落盘格式对齐 PI 升到 version 3，JsonlSessionRepository.migrate 一键升级；总测试数 289
- D62 SQLite 会话后端（`session/sqlite/`，node:sqlite 内置模块零新依赖）：
  SqliteSessionRepository 实现同一 SessionRepository 契约，契约测试扩为三实现
  （内存/JSONL/SQLite），文件库重开重建树与 leaf；核心包 grep 零 sqlite 引用；总测试数 283
- D61 公开课 #8 `docs/course/08-session-format.md`：JSONL vs SQLite 取舍、树三态
  游标、崩溃恢复边界、PI v1→v3 迁移故事与三道作业
- D60 五次崩溃一致性 demo（`npm run demo:d060`）：真实临时文件上五个写入阶段截断，
  recover 后 leaf/parentId 链/分支 transcript 全量比对，含中间行损坏拒绝抽查
- D59 崩溃注入恢复（`session/recovery.ts`）：SIGKILL 单行未提交尾部截断、中间行损坏
  拒绝静默丢弃、JsonlSessionRepository.recover 修复后重建；修复 leaf 三态语义
  （undefined 隐式/null 显式根/string 显式分支）；`docs/session-format.md`、W9 周志；总测试数 276
- D58 会话搜索（`session/search.ts`）：零索引扫描、分支内默认隔离（跨分支不可见）、
  文本/类型/时间窗过滤、offset/limit 分页、命中片段与 matchIndex；总测试数 271
- D57 SessionRepository 契约（`session/repository.ts`）+ BaseSessionRepository 公共树逻辑、
  InMemorySessionRepository 内存实现、JSONL 实现改为继承基类；describe.each 契约测试
  双实现同行为，SQLite 后端（D62）可直接复用；总测试数 265
- D56 会话树与分支导航：LeafEntry 持久化游标、setLeaf/forkFrom、entriesOnBranch 沿
  parentId 回溯（含悬空/环检测）、重开重建当前分支；修复「分叉后追加消息不持久化新 leaf」
  缺陷（回归测试捕获）；总测试数 257
- D55 JSONL 会话仓库（`src/session/`）：SessionHeader 版本化头部、append-only
  MessageEntry（id/parentId 链）、纯函数解析器（header/条目逐字段校验、损坏行行号）、
  SessionFileStore 接缝与重开重建；6 项测试，总测试数 252
- D54 公开课 #7 `docs/course/07-session-tree-preview.md`：会话树预习（条目联合、
  parentId 链、leaf 即 checkpoint、SIGKILL 恢复推演）；反馈收件箱扩至 5 条并重新归档

## [0.2.0] - 2027-01-14（D53，G2 关卡）

发布说明见 `docs/releases/v0.2.0.md`。范围偏差：G2 的 leaf 恢复侧按课程排在 D55–D59，
本版本交付 save point 的 append-only JSONL 落盘侧，恢复断言后续回填。

### Added（D26–D53 摘要）

- 工具层：Result<T,E> 错误模型、ExecutionEnv/NodeExecutionEnv（D27–D28）、
  read/write 工具与 path-guard 越界/保护文件拦截（D29–D30）、ADR-002 能力层 Result/编排层 throw（D31）
- edit 工具：findUniqueMatch 唯一性校验、unified diff 生成、FileMutationQueue 按路径串行化（D34–D35）
- bash 工具：NodeShellEnv 进程组超时 SIGKILL、100KB 截断 + spill、退出码归一、sequential 自声明（D36）
- Agent 门面类：state 快照、subscribe barrier、prompt/continueRun/abort/waitForIdle（D37）
- 复盘沉淀：`docs/agent-lifecycle.md` 事件时序与失败落点、barrier 生命周期回归测试（D38）
- D39 缺陷修复回放 demo（`npm run demo:d039`）：faux 驱动「测试红 → read 定位 →
  edit 首次失败回喂 → 精确修复 diff → 测试绿」，脚本内置四项证据自检与非零退出码
- D40 公开课 #5 `docs/course/05-editing-tools.md`：唯一匹配、unified diff、
  变更队列 tail 链、bash 四道闸与教学简化边界，含编辑冲突现场演示脚本与三道作业
- D41 AgentHarness 四类状态模型（`src/harness/`）：HarnessConfig 活配置（防御拷贝 getter）、
  TurnSnapshot 轮次快照（createTurnState 冻结，在途轮次不受改配置影响）、SessionState、
  PendingWrite 台账；4 项状态语义测试，总测试数 209
- D42 phase 状态机：idle/turn/compaction/retry 四相位，结构操作同步占位、忙时抛
  HarnessError("busy")，队列操作 idle 时抛 invalid_state，run() 模板 finally 必复位；
  含三相位失败复位与 finish 幂等测试，总测试数 216
- D43 save point 与待落盘会话写（`session-write-queue.ts`）：忙时写入队、save point
  按序 flush（agent 消息先于 pending 写）、persister 失败保队列可重试、abort 不丢写；
  persistThenEmit 保证 message_end 先持久化后通知；总测试数 222
- D44 工具钩子（`agent/tool-hooks.ts`）：beforeToolCall 可 block（不触 execute，reason
  回喂）或改写 args；afterToolCall 补丁 content/isError/terminate；钩子抛错归一化 isError；
  terminate 仅在整批一致时提前停止；总测试数 229
- D45 复盘：ADR-003《快照与在途请求的边界》、重入测试 3 项（监听器/钩子内发起写入
  不丢不乱序、失败补偿）、W7 周志；总测试数 232
- D46 steering/follow-up 输入队列（`harness/input-queue.ts`）：one-at-a-time/all
  两种排空模式、FIFO、drain 失败 restore 补偿、idle 相位拒绝；`npm run demo:d046`
  演示工具执行中插话与安全点注入；总测试数 238
- D47 公开课 #6 `docs/course/06-harness-lifecycle.md`：四层防线（相位机/快照/
  钩子/save point）、重入安全的死锁写法 vs 入队正确写法、三道作业
- D48 ToolRegistry 工具白名单（`harness/tool-registry.ts`）：重名/未知名/重复激活
  拒绝且失败不改状态、按名即时解析、每会话实例隔离、active 变更产出
  active_tools_change 持久化条目；HarnessErrorCode 扩 invalid_argument；总测试数 243
- D49 G2 联验脚本（`npm run accept:g2`）：临时会话目录内串起四工具 + Registry +
  PhaseMachine + HarnessState + JSONL save point + 输入队列 + 钩子，18 项断言全过；
  leaf 恢复项诚实标注待 D55-D59 补验
- D50 缺陷修复日（每项配回归测试）：① stderr 补上 100KB 输出上限，错误流不再能
  绕过截断；② spill 引用改为真实落盘文件（保留内容 + 截断说明头）；③ 超时改
  detached 进程组 `process.kill(-pid)` SIGKILL，孙进程不再残留；总测试数 246
- D51 发布物料：`docs/install.md`（环境/git/tarball 三套安装路径与故障排查）、
  package.json `files` 白名单（139 项可控打包内容，无 .env/node_modules）、
  隔离目录解压试装全绿（check 246 项 + accept:g1/g2 + demo:d046）
- D52 复盘：v0.2.0 release note（含 G2 leaf 恢复能力的诚实分期说明）、
  gates.md 分期记录、W8 周志；覆盖率语句 95.94%/分支 88.83%
- 周志 W5/W6、反馈归档机制（D26）、多工具协作 demo（D32）
- 测试：167 项（D25）→ 205 项（D38），32 个测试文件，全绿，运行时依赖保持 0

## [0.1.0] - 2026-11-28（D25，G1 关卡）

### Added

- G1 验收脚本 `scripts/d025-g1-acceptance.ts`（`npm run accept:g1`，退出码 0）
- release note：`docs/releases/v0.1.0.md`
- 模型层：faux、OpenAI 兼容 complete/stream、SSE、partial JSON、ModelRegistry、ProviderError
- Agent 运行时：agentLoop/agentLoopContinue、10 事件、ToolSchema、错误回喂、
  双护栏（maxTurns/maxToolErrors）、AbortSignal 超时、并行/顺序执行
- 167 项测试全绿，运行时依赖 0

## [0.0.x] 早期迭代

### Added

- D10 复盘：9 项边界测试（unicode 转义、false 字面量、flush 多行、retry 字段、
  等待态 fail、默认 sink、无 body 响应等），覆盖率语句 95.2% → 97.9%
- `docs/weekly/2026-w48.md` 周志、`docs/adr/ADR-001` 零运行时依赖决策
- 总测试数 112

### D9

- `ai/partial-json.ts`：零依赖 partial JSON——repairJson 字符串修复、completePartialJson 结构补全、
  parseStreamingJson 永不抛错的流式解析
- 事件流新增 `tool_call_delta`；`stream()` 支持按 index 累积并行工具调用，终态严格校验参数
- 24 项增量解析测试，总测试数 103

### D8

- `ai/event-stream.ts`：拉取式 EventStream（队列/背压/result/fail，静默处理早到 reject）
- `ai/assistant-stream.ts`：AssistantMessageEventStream（text_delta/done）
- `ai/sse.ts`：SSE 子集解析器，支持任意分片、CRLF、多行 data、心跳、flush
- `OpenAICompatibleProvider.stream()`：SSE 流式接口，delta 聚合、[DONE] 与 finish_reason 处理
- 22 项流式测试（含全切点分片等价），总测试数 79

### D7

- `ai/errors.ts`：ProviderError（HTTP 状态码 + 响应体摘要）与截断辅助
- `ai/openai-compatible.ts`：零依赖 OpenAI 兼容 Provider，含消息映射、finish_reason 映射、
  响应解析、Bearer 鉴权、AbortSignal.any 取消/超时、fetch 注入点
- 20 项 Provider 测试（含 abort/timeout/错误归一化），总测试数 57

### D6

- `ai/model.ts`：PI 兼容的 Model 元数据、ModelCost、`provider/model-id` 引用解析
- `ai/registry.ts`：ModelRegistry（注册防重、查询、列举、requireResolve 带已知模型清单）
- `ai/catalog.ts`：内置目录与离线 faux-1 模型
- 15 项注册表测试，总测试数 37

## [0.0.0] - 2026-11-28（D1–D5 启动周）

### Added

- 工程骨架：TypeScript strict（erasable syntax）、ESLint、Vitest、零运行时依赖
- `core/config.ts`：默认值 + `PI_` 环境变量覆盖 + 脱敏输出
- `core/logger.ts`：JSON 结构化日志、级别过滤、可注入 sink/clock
- `ai/types.ts`：PI 兼容的内容块、三类消息、StopReason、构造助手与类型守卫
- `ai/faux.ts`：离线 faux provider，支持顺序/函数脚本、调用快照、AbortSignal
- 课程文档：架构说明、PI 源码地图、G1–G5 关卡定义、D1–D100 逐日任务卡、ADR-000
- 测试基线：4 个测试文件、22 项测试，`npm run check` 全绿
