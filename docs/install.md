# 安装与本地试装

> 适用版本：v0.3.0（D74 正式打 tag；流程自 D51/D53 起持续有效）
> 本项目是**教学项目**：零运行时依赖、不发布到 npm registry，通过 git 与本地 tarball 安装。

## 1. 环境要求

| 依赖 | 版本 | 说明 |
|---|---|---|
| Node.js | ≥ 24 | 使用原生 fetch、AbortSignal.any、node:test；低版本无法运行 |
| npm | 随 Node 24 自带 | 仅用于安装 devDependencies 与脚本 |
| 操作系统 | macOS / Linux | 测试在 macOS 完成；bash 工具依赖 POSIX shell |

检查：

```bash
node --version   # 期望 v24.x
```

## 2. 从 git 安装（推荐学习路径）

```bash
git clone https://github.com/Your-First-Agent-Harness/pi-agent.git
cd pi-agent
git checkout D053          # 可选：锁定到 G2 发布点；main 为最新进度
npm install --ignore-scripts
npm run check              # lint + typecheck + 全部 Vitest 用例，必须全绿
```

`--ignore-scripts` 是本仓库的固定姿势：所有依赖都是纯 JS/TS 工具链，
没有需要执行的安装脚本，关掉生命周期脚本可以防投毒。

## 3. 从 tarball 隔离试装（发布验证用）

不依赖 git 工作区，模拟使用者拿到发布包的场景。注意 tarball 作为依赖安装时
npm 不会装 devDependencies，因此发布验证用「解压成独立工程」而不是塞进 node_modules：

```bash
# 在仓库根目录打包
npm pack --pack-destination /tmp   # 产出 /tmp/pi-agent-0.3.0.tgz

# 隔离目录解压并独立安装
mkdir /tmp/pi-smoke && tar -xzf /tmp/pi-agent-0.3.0.tgz -C /tmp/pi-smoke --strip-components=1
cd /tmp/pi-smoke
npm install --ignore-scripts
npm run check              # 365 项测试在包内必须同样全绿
npm run accept:g1          # G1 验收脚本退出码 0
npm run accept:g2          # G2 联验脚本退出码 0
npm run accept:g3          # G3 长任务 benchmark 与能力矩阵退出码 0
```

tarball 内容由 package.json 的 `files` 白名单控制：`src/`、`test/`、
`scripts/`、`docs/` 与工程配置；`.env`、`coverage/`、`.git/` 不会进入包。

## 4. 离线演示（零 token）

所有 demo 与验收脚本都用 faux provider，不触网、不花钱：

| 命令 | 内容 |
|---|---|
| `npm run demo:d018` | 第一次自主读文件的事件时间线 |
| `npm run demo:d032` | 多工具协作修复工作区 |
| `npm run demo:d039` | 缺陷修复回放：红 → 定位 → 失败重试 → 绿 |
| `npm run demo:d046` | 运行中插话：steering/follow-up 队列 |
| `npm run accept:g1` | G1 关卡验收（模型层 + Agent Loop） |
| `npm run accept:g2` | G2 联验（Harness + 四工具 + save point） |

## 5. 可选：接真实模型

真实模型调用只允许出现在手动脚本中，测试与 CI 永不触网：

```bash
cp .env.example .env
# 填入 PI_MODEL_API_KEY / PI_MODEL_NAME / PI_MODEL_BASE_URL
npm run demo:d011          # 无 key 时脚本安全跳过，退出码 0
```

`.env` 已在 `.gitignore` 中，永远不要把真实密钥提交进仓库。

## 6. 卸载

```bash
rm -rf node_modules package-lock.json   # git 安装
rm -rf /tmp/pi-smoke                    # tarball 试装目录
```

## 故障排查

| 现象 | 处理 |
|---|---|
| `npm run check` 报 lint 错误 | 不要用管道吞退出码；直接看完整输出，按 `file:line` 修 |
| demo 报 `Could not find '.'` | Node 24 的 `node --test` 不接受目录参数，用 `node --test` |
| bash 工具测试偶发慢 | 进程组回收测试含 50ms 超时与轮询，CI 慢机器上可重跑 |
| Windows 下 bash 工具失败 | 已知限制：ShellEnv 依赖 POSIX shell，教学版不支持 Windows |
