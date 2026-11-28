# D006：Provider 接口与模型注册

## 今天解决什么问题

D5 的 `FauxProvider` 能返回脚本消息，但「用哪个模型」还写死在调用处。真实系统里模型是一组
带元数据的资源：上下文窗口决定压缩时点、单价决定成本核算、能力标记（reasoning/image）决定
哪些请求能发。今天把**模型元数据**与**调用入口**分离，建立注册表。

## PI 源码对照

| 概念 | PI 位置 | 教学版位置 |
|---|---|---|
| Model 元数据 | `ai/src/types.ts` 第 773 行 `Model<TApi>` | `src/ai/model.ts` |
| 注册门面 | `ai/src/models.ts`（Models 类，含 auth/目录刷新） | `src/ai/registry.ts` |
| 目录持久化 | `ai/src/models-store.ts` | 不实现（教学版只做内存注册） |
| faux 默认模型 | `ai/src/providers/faux.ts`（faux-1 / localhost:0） | `src/ai/catalog.ts` |

PI 的 Model 带泛型 `api` 约束、`thinkingLevelMap`、`compat`、`samplingParams` 等 Provider
专属字段；教学版只保留 D6 之前用得到的字段，D7 接真实 Provider 时按需补回。

## 关键设计

1. **全局唯一键 = `provider/id`**。同一家 Provider 可以有多个模型，裸 id 不够；引用字符串
   规范为 `provider/model-id`，由 `parseModelRef` 解析，非法格式（无斜杠、空段、多斜杠）直接抛错。
2. **查询失败返回 undefined，注册冲突抛错**。这与 PI 一致：查询未知模型是正常分支（可回退），
   重复注册是编程错误，必须响。`requireResolve` 给启动期使用，错误信息附带全部已知模型便于排障。
3. **防御性拷贝**。注册表对存入和取出的模型做浅拷贝，外部 mutate 对象不会污染注册状态，
   对应测试 `defends its state against external mutation`。
4. **faux 是一等公民**。内置目录第一个就是 `faux/faux-1`，baseUrl 用不可路由的
   `http://localhost:0` 做显式标记：它永远不该发出真实网络请求。

## 测试清单（37 项中新增 15 项）

- 引用解析的合法往返与 5 种非法格式
- 注册/查询/重复拒绝/未知返回 undefined/按 provider 过滤/注册顺序
- 防御性拷贝、requireResolve 错误信息、config 字符串衔接
- 内置目录字段与防重复注册

## 明天（D7）

实现 OpenAI 兼容 Provider：用 Node 原生 fetch 打通 chat/completions，把今天的 Model 元数据
与实际调用绑定；mock fetch 做确定性测试，真实 key 只进手动 demo 脚本。
