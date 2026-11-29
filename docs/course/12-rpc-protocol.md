# 公开课 #12（D89）：从字节帧到远程 Agent

> 配套代码：`src/protocol/cbor/`、`src/protocol/framing.ts`、`src/protocol/server/`、`src/protocol/client/`
> 对照 PI：`packages/protocol/`、`packages/server/`、`packages/client/`
> 时长建议：45 分钟讲解 + 20 分钟抓包与答疑

## 1. 先定义边界：RPC 不是对象调用（8 分钟）

本项目的 server 与 client 不共享对象引用，也不假设两端运行在同一个进程。
两端之间只有一个有序字节流，因此协议必须明确回答四个问题：

1. 一条消息在哪里结束？
2. 字节如何变成可信的结构化值？
3. 连接建立后第一条消息是什么？
4. 状态变化和瞬时通知谁更权威？

教学版把答案拆成四层：

```text
业务命令/事件
      ↓ schema
CBOR value
      ↓ uint32-be length frame
ByteTransport / Unix socket / loopback
```

每层只做一件事。这样可以用内存管道测试协议，不必把网络、文件系统和业务 Agent 同时拉进测试。

## 2. 帧：解决粘包与拆包（8 分钟）

TCP 和 Unix socket 都只提供字节流，不提供消息边界。一次 `data` 事件可能只有半个长度头，也可能包含三条完整消息。

教学版帧布局是 4 字节 big-endian payload 长度：

```text
00 00 00 12 | CBOR payload（18 bytes）
```

`FrameDecoder` 的核心不变量：

- 头部未凑齐时，不尝试解释 payload
- 头部凑齐后立即校验长度上限
- payload 未收齐时只缓存缺少的字节
- 一次 push 可返回 0、1 或多条帧
- `end()` 时仍有半截头或半截 payload，必须报错
- 超限或损坏后进入 failed 状态，不继续消费后续字节

测试应该优先覆盖边界，而不是只测“一次 write 正好一帧”：逐字节输入、任意分片、粘包、零长度帧、截断和超限都比 happy path 更能证明实现正确。

## 3. CBOR 子集：少一点编码，换来可审计（8 分钟）

项目没有引入运行时依赖，而是实现了 RFC 8949 的一个明确子集：安全整数、浮点数、文本、字节串、定长数组、字符串键 map，以及布尔值和 null。

主动拒绝以下输入：

- indefinite-length 容器
- tag 和 break
- 非字符串 map key
- 重复 key
- 非有限浮点数
- 非 plain object、循环引用、稀疏数组
- 超深嵌套与超大容器

这不是“自己发明一个二进制格式”，而是选择一个可列举、可测试、可拒绝的协议边界。对 Agent RPC 来说，拒绝不明确的值通常比“尽可能猜测”更安全。

## 4. schema 与握手：把不可信字节挡在业务层外（8 分钟）

解码器分三步工作：

```text
frame → CBOR value → strict schema → typed message
```

schema 使用严格 object：未知字段拒绝、必填字段拒绝、联合类型逐支校验，并把错误归一化为路径和原因，不把脏 payload 挂到异常对象上。

连接握手同样是状态机：

```text
client: awaiting hello → request...
server: awaiting hello → hello / hello_error
```

版本不支持、首帧不是 hello、hello 重复发送或握手超时，都会终止连接。握手完成后，server 只接受 request，client 只接受 response/event。

## 5. snapshot 与 event：谁才是真相？（7 分钟）

D86 的 server 维护单调递增的 `server_snapshot.revision`。客户端收到旧 revision 时丢弃，重连后用新的 hello snapshot 重建本地状态。

事件分成两类：

- **权威状态**：`server_snapshot`、`session_snapshot`
- **瞬时提示**：`session_progress`

例如模型正在输出文字时，progress 可以显示“正在生成”，但客户端不能把 progress 当作最终 transcript。最终状态必须来自 session snapshot 或请求响应。

这个区分也让断线恢复变简单：瞬时提示丢了可以接受，权威 snapshot 会在握手或下一次广播中重新到达。

## 6. transport 无关：同一协议跑在不同管道上（4 分钟）

`PiServer` 依赖 `ByteConnection`，`PiClient` 依赖 `ByteTransportFactory`。协议层不知道底层是 Unix socket、内存管道还是未来的 TCP/WebSocket 适配器。

D87 的 loopback transport 用于三件事：

1. 不需要 token 或网络即可跑 client/server 联验
2. 模拟异步交付，暴露握手和响应匹配时序问题
3. 让测试可以精确控制断线、重连和错误

抽象 transport 不是为了“未来可能扩展”而增加接口，而是为了把可验证的协议状态机从 I/O 细节中解放出来。

## 7. 一次远程 prompt 的完整时序

```text
Client                         Server
  | -- frame(hello) ----------> |
  | <--- frame(hello+snapshot) |
  | -- frame(request:create) -> |
  | <--- event(session_snapshot)|
  | <--- response(create) ----- |
  | -- frame(request:prompt) -> |
  | <--- event(session_progress)|
  | <--- event(session_snapshot)|
  | <--- response(prompt) ----- |
```

D88 的 `npm run accept:g4` 在零网络环境中验证这条链路：握手成功、创建 session、远程 prompt、收到 snapshot 与 progress、释放 handle。

## 课后作业

1. 给 `FrameDecoder` 增加一个“最大累计待处理帧数”限制，并说明它与单帧长度限制的差异。
2. 模拟客户端收到旧 revision 的 snapshot，验证本地状态不会回退。
3. 给 transport 写一个延迟发送实现：随机把一帧拆成 1–5 个 chunk，重复运行 G4 验收。
4. 阅读 `docs/protocol-wire-format.md`，尝试用十六进制编辑器标出一条 request 的长度头、CBOR map 和字符串字段。
