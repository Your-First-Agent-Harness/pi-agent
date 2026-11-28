# D088：pi-agent RPC Wire Format

## 一帧

每条消息使用 4 字节 big-endian 无符号长度头，后跟一段 CBOR payload：

```text
┌──────────────┬──────────────────────────────┐
│ length: u32  │ CBOR message                │
│ big-endian   │ exactly length bytes         │
└──────────────┴──────────────────────────────┘
```

长度只描述 payload，不包含 4 字节头。`FrameDecoder` 支持任意分片和粘包，并在长度超过配置上限时立即进入 failed 状态。

## 握手

客户端连接后的第一帧必须是：

```json
{"type":"hello","version":1}
```

服务端返回：

```json
{
  "type":"hello",
  "version":1,
  "connectionId":"...",
  "snapshot":{"serverId":"...","protocolVersion":1,"revision":0,"sessions":[],"models":[]}
}
```

版本不支持、首帧错误或握手超时，则返回一次 `hello_error` 并关闭连接。握手完成后不允许再次发送 hello。

## 请求与响应

请求：

```json
{"type":"request","id":"request-1","request":{"command":"list"}}
```

成功响应：

```json
{"type":"response","id":"request-1","ok":true,"result":{"command":"list","sessions":[]}}
```

失败响应：

```json
{"type":"response","id":"request-1","ok":false,"error":{"code":"not_found","message":"..."}}
```

客户端以 `id` 匹配响应，并校验响应中的 command 必须与原请求一致。

## 事件与权威状态

服务端事件统一包在 event envelope 中：

```json
{"type":"event","event":{"type":"server_snapshot","snapshot":{...}}}
```

- `server_snapshot`：带单调递增 `revision`，是服务器状态的权威来源。
- `session_snapshot`：单个会话状态更新。
- `session_progress`：瞬时进度提示，不应作为持久状态。
- `session_removed`：会话已不可用。

客户端忽略 revision 更旧的 server/session snapshot；重连后以新的 hello snapshot 重建本地状态。

## 传输边界

协议层只依赖 `ByteConnection` / `ByteTransport`。D86 提供 Unix domain socket listener；D87 提供可注入的 client transport factory，并使用 loopback transport 做零网络验收。这样同一套 codec、握手和状态机可以复用于 Unix socket、测试管道或未来的其他字节传输。
