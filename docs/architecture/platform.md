# SPS 的平台边界

0.20 面向 Linux x64、原生 Windows x64 与 macOS arm64。系统和 Node 的架构必须同时匹配。WSL 中运行的 SPS 属于 Linux，即使它打开的是 Windows 的浏览器。Windows 原生实例使用单独的用户目录。

## 一次请求走过哪些边界

```mermaid
flowchart TD
  CLI["sps web / status / stop"] --> Desktop["Node 平台入口<br/>启动、服务发现、桌面"]
  Desktop --> Server["Rust HTTP 服务<br/>项目请求、活动页、任务"]
  UI["浏览器<br/>项目、对话、工作台"] <--> Server
  Server --> Bridge["Rust 平台能力<br/>启动与回收 Node 桥"]
  Bridge --> Session["SPS 会话<br/>选择上下文、工具和权限"]
  Session --> View["工作副本与文件交接"]
  View --> Files["Node 平台能力<br/>文件身份、原子提交、目录"]
  Session --> Codex["Codex 适配器<br/>线程、轮次、事件、模型与登录"]
  Codex --> Capsule["已验证的包 + 隔离进程"]
  Capsule --> Core["唯一的 Codex Core 循环"]
  Core -->|"动态工具调用"| Codex
  Codex -->|"SPS 工具事件"| Session
  Session -->|"获准的工具请求"| UI
  UI <--> Guest["独立插件界面<br/>当前未保存工程"]
  Guest -->|"本地任务"| Server
  Server --> Worker["Rust 平台能力<br/>独立计算沙箱、取消、清理"]
  UI -->|"本地回执"| Release["SPS 字段过滤"]
  Release -->|"有限结果"| Codex
```

图中跨进程的连线省略了 HTTP 和标准输入输出的转发。浏览器不直接访问 Node 桥。每项操作从当前项目找到插件实例，用户手动操作和 Agent 共享同一份内存状态。保存与导出需要单独的用户意图，插件计算结束不代表工程已保存。

## 用代码跟一遍“发送”

以“分析这两份合成文件，分别汇报峰数”为例。下面每一步都能在当前源码里找到。

1. 在 [main.tsx](../../web/src/main.tsx) 搜索 `aria-label="发送"`，点击和键盘提交都进入 `submit`。它选中当前会话和工作台、登记任务、先存本机消息，保存失败会停在本机。引导和排队也在这里区分。
2. [session.ts](../../web/src/session.ts) 的 `ask` 把本轮请求交给 `/api/agent`，随后读取事件流。浏览器保留聊天显示和项目现场，不会把全部历史工具输出重新塞回每次请求。
3. [agent.rs](../../backend/src/agent.rs) 的 `turn → stream_turn → run` 按会话租用 Node 桥进程。启动和清理进程由平台执行，是否复用、何时释放由 SPS 决定。
4. [bridge.mjs](../../agent/bridge.mjs) 调用 [library.mjs](../../agent/library.mjs) 的 `prepareContext` 校验项目、对话、模型和登录身份，再进入 [Session.turn](../../agent/session.mjs)。`ProjectView` 创建或刷新工作副本。若需要确认类型，就在进入模型前询问。
5. `Session.turn` 组合 [SPS 指令与工具](../../agent/contract.mjs)。[CodexThread.open](../../agent/codex/thread.mjs) 把它们转换为 `developerInstructions` 和 `dynamicTools`，核验模型和沙箱，按需注入匹配的历史问答。`start` 启动本轮，后续推理和工具循环由包内 Core 驱动。
6. Core 通过 `item/tool/call` 请求工具。SPS 在 `Session.event` 检查操作和文件权限，[desk.ts](../../web/src/desk.ts) 的 `call` 找到对应项目里的插件实例。计算任务进入 [jobs.rs](../../backend/src/jobs.rs) 和独立工作进程。人改动 B 时，插件负责取消或替换受影响的计算并同步变更。SPS 不推断专业参数。
7. `Session.report` 通过 [receipt](../../agent/contract.mjs) 和 [publicReceipt](../../agent/release.mjs) 裁剪回执，再交还适配器。用户请求峰数并不意味着允许返回原始列或峰表明细。`Session.finish` 把可恢复的问答交给 `remember`，浏览器结束本轮或处理下一条排队消息。

## 安装时怎样选包

```text
npm install -g specelys
  └─ specelys  主包提供 CLI、静态界面、Node 桥与权限策略
     ├─ linux + x64    → specelys-linux-x64
     ├─ win32 + x64    → specelys-win32-x64
     └─ darwin + arm64 → specelys-darwin-arm64
                          ↓ 按 os 与 cpu 匹配其中一个
                  Rust 服务、平台辅助程序、同版 Core、许可与校验清单
```

1. [构建脚本](../../scripts/distribution.mjs)在本机运行器收集预编译程序、Core 固定归档中的指定文件及许可。主包从同一提交的三份测量记录生成精确版本的 `optionalDependencies`。npm 可以查询其他平台的元数据，正常安装只取本机平台的归档。没有安装脚本、运行时补下载或编译步骤。
2. [目标表](../../agent/platform/target.mjs)与 [Rust 编译选择](../../backend/src/platform/mod.rs)只接受上述三种组合。[解析器](../../agent/platform/distribution.mjs)只在主包下或 npm 提升后的相邻位置找组件。验证目标、版本、平台清单摘要、后端和本机扩展后才能加载。缺包或文件不符会拒绝启动。`sps --version` 可单独查看主包版本。
3. [基础锁](../../vendor/runtime-lock.json)和[桌面归档锁](../../agent/platform/archives.json)绑定同一上游版本和提交，各自记录平台归档和文件的 SHA-256。[校验器](../../agent/platform/package.mjs)检查角色、入口、可执行性与文件集合。诊断和首次启动 Agent 都会核对 Core。宿主没有全局 Codex 回退。下载者信任 npm 分发的主包，摘要不能替代发布者认证。

## 系统差异放在哪里

| 边界 | Linux x64 | Windows x64 | macOS arm64 |
|---|---|---|---|
| 控制通道 | 当前用户私有 Unix socket | 受 ACL 保护的随机命名管道 | 当前用户私有 Unix socket |
| 目录与保存 | 目录描述符、`/proc/self/fd`、同卷替换 | 固定本机盘、逐级固定目录、拒绝重解析点和网络共享 | `openat`、`F_GETPATH`、`renameatx_np` 与路径规范化 |
| 计算隔离 | 包内 Bubblewrap 和独立命名空间 | 每次任务独立受限 AppContainer、私有副本与 Job Object | 系统 `sandbox-exec` 默认拒绝策略和独立进程组 |
| API 凭据 | WSL 可用时使用当前 Windows 用户的 DPAPI，其他 Linux 为私有目录内的 0600 文件 | 当前 Windows 用户 DPAPI | 登录钥匙串保护封装密钥，加密内容与连接配置一起原子更新 |
| 打开网页 | `xdg-open`，WSL 可转给 Windows | 系统 URL 处理程序 | `/usr/bin/open` |

[CLI 平台入口](../../agent/platform/desktop.mjs)负责启动、就绪检查和控制。服务监听字面回环地址。旧进程返回版本冲突时，CLI 只对已知兼容的 0.19 和 0.20 协议重新核对状态和停止请求。`web` 拒绝复用版本不同的服务，忙碌实例不会因 `stop` 被强杀。未知端口上的服务不接受命令。

[Node 文件层](../../agent/platform/files.mjs)和[本机句柄](../../agent/platform/handles.mjs)负责文件身份与提交。SPS 业务层决定某个文件是否能交付。写回前重新核验目标，已有文件版本变化时保留它。计算和命令的隔离由 [Linux](../../backend/src/platform/linux/worker.rs)、[Windows](../../backend/src/platform/windows/worker.rs) 和 [macOS](../../backend/src/platform/darwin/worker.rs) 提供。`sps doctor` 用合成输入探测同一启动路径，并检查能否读到未交付文件、连接宿主回环端口。诊断不会读取项目或发起推理。

## 同一个 Core 如何处理不同系统的命令

所有模型共用包内 App Server 0.180.0。SPS 负责授权、工具回执和上下文恢复。Core 负责模型调用、线程、推理和工具往返。上游程序属于受信任的软件组件，第三方计算进程和模型要求执行的命令另行隔离。

- Linux 在外层命名空间运行 App Server，命令经其内层沙箱执行，只挂入普通文件副本。保持原有 `exec_command`、`write_stdin`、`apply_patch` 和 `view_image` 接口。
- Windows 与 macOS 使用空的启动目录、独立 SPS 账号目录和空环境列表。[协议适配器](../../agent/codex/thread.mjs)在发送用户输入之前检查只读、无网络的工具策略与 `isolatedDynamicTools` 回执。本机 [workspace_command](../../agent/permissions/commands.mjs) 只接收命令文本，Rust 对受限副本启动 `cmd.exe` 或 `/bin/sh`。这条路径暂不提供常驻终端、内置补丁或内置图像查看工具。模型服务自身仍需要连接用户选定的供应商。
- [对话窗口](window-recovery.md)按逻辑对话和当前接收方恢复，进度条使用 256,000 标记的窗口计量。Core 的单次用量、工作台工程、插件进程、模型选择均不能取代对话 ID。普通操作后保留原推理线程，停止和释放计算资源由[本机桥](../../backend/src/platform/bridge.rs)与[任务管理](../../backend/src/jobs.rs)处理。

## 插件、宿主与外部服务

插件提供专业界面、计算入口、工程格式、依赖与科学校验。GUI 和 Agent 使用同一个插件实例。宿主按[协议](protocol-v1.md)检查包、申请权限、约束进程和过滤回执。`run` 的平台格式校验不会执行未知程序。Windows 用独立回退目录处理安装替换，启动时恢复未完成的切换。Unix 在同一文件系统上原子交换。正在运行的插件有独立使用锁。

npm 和 GitHub Actions 只负责软件交付。用户自行下载插件再导入，不需要授予仓库访问权。连接器才负责对外部资料服务的授权和读取，此版本没有加入连接器。

## 日常自查

```bash
npm run check:boundaries
node --test tests/platform.test.mjs
npm run verify:runtime
```

[边界检查](../../scripts/boundaries.mjs) 用源码规则识别越层导入、明显的原生调用、散落的 RPC 和版本号，测试中包含故意违规的反例。它不能证明动态拼接、第三方代码或目标系统安全。改了进程、文件或隔离逻辑后，还要运行 [完整构建和安装验收](../usage.md#测试与打包)。
