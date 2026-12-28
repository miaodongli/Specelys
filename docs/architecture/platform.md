# SPS 的平台边界

目前可运行的组合是 Linux x64、Node.js、包内 Rust 服务与包内 Codex App Server。Ubuntu WSL 可以把浏览器开在 Windows 上。这里的进程、权限和插件都仍由 Linux 管理。macOS 和原生 Windows 尚未通过构建与真机验收。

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

### 容易混淆的四件事

| 关注点 | 当前实现 | 后续科研工作应放的位置 |
|---|---|---|
| 系统提示词 | SPS 提供产品指令、工具约定、项目边界和本轮输入，Core 负责上游基础行为、提示拼装和模型调用 | 可复用规则由 SPS 维护。专业提示与判断由插件声明。权限必须由代码执行 |
| 上下文压缩 | 长线程由 Core 管理。SPS 可展示 `contextCompaction` 进度。SPS 另在 `remember` 中按约 24,000 个字符串长度单位向前保留成对问答，至少留最近一对 | 若需跨轮保真，另存获准的证据和版本引用。恢复窗口的裁剪是本地存储规则，不是模型 token 预算 |
| 缓存 | 模型目录缓存、运行时文件校验缓存、工作副本版本比对各自独立。模型侧提示词缓存命中率没有在这里测量 | 将来的计算缓存要校验输入身份、参数、版本与权限，历史命中不能代替本轮授权 |
| 记忆 | 本地聊天记录供人查看，`contexts` 仅在作用域匹配时恢复问答。Core 使用临时线程，SPS 不接入用户的个人 Codex 记忆 | 证据库、长期记忆、RAG 与知识维护需要单独设计来源、撤销、版本和字段许可，本轮没有启用 |

## 依赖迁移表

| 能力 | 0.15 的调用位置 | 0.16 的实现与保留原因 |
|---|---|---|
| 本机服务与桌面 | `bin/sps.mjs` 处理用户号、套接字、信号、浏览器启动，`lifecycle.rs` 创建监听端 | [desktop.mjs](../../agent/platform/linux/desktop.mjs) 负责当前用户控制通道、启动器管道、WSL 转发就绪探测、桌面打开和终止。[control.rs](../../backend/src/platform/linux/control.rs) 负责 Unix socket、目录所有者、信号与父进程退出。命令解析、版本匹配、标签页及任务计数仍由 CLI 和生命周期模块决定 |
| 桥进程 | `backend/src/agent.rs` 直接准备临时目录、环境、进程与回收 | [bridge.rs](../../backend/src/platform/linux/bridge.rs) 管理子进程、管道、最小环境、无项目临时目录和超时回收。会话隔离、空闲策略和消息调度仍在 `agent.rs` |
| 项目路径与凭据 | `library.mjs`、`connections.mjs`、`runtime.mjs` 各自处理本机路径、模式位和 WSL | [locations.mjs](../../agent/platform/linux/locations.mjs) 校验数据库与目录身份，从挂载表识别真实映射并提供浏览器显示标签。[vault.mjs](../../agent/platform/linux/vault.mjs) 处理 SPS 专用账号目录、密钥和本机保存方式。WSL 可用时走当前 Windows 用户的 DPAPI，普通 Linux 的文件方式仍是 0600 明文 |
| 项目文件 | `artifacts.mjs`、`project-view.mjs`、`identify.mjs` 直接打开、比对和写回文件 | [files.mjs](../../agent/platform/linux/files.mjs) 固定根目录和文件身份，逐段拒绝链接，经 `/proc/self/fd` 访问。读取、遍历、版本核验、写入准备、冲突复查、提交与临时副本回收集中于此。识别规则、可见范围、同步时机和容量限制由业务决定 |
| Agent 沙箱 | `agent/runtime.mjs` 同时包含 App Server 参数与 bwrap 挂载 | [sandbox.mjs](../../agent/platform/linux/sandbox.mjs) 启动隔离进程，仅挂载工作副本。外层允许模型通信，Core 命令层另行限制网络、环境和私有目录。适配器只选择已核验的运行时、配置和逻辑工作路径 |
| 插件安装与升级 | `plugins.rs` 直接使用 Unix 元数据、私有模式和 `renameat2` | [files.rs](../../backend/src/platform/linux/files.rs) 处理身份、锁、私有目录、可执行权限与原子目录交换。[scratch.rs](../../backend/src/platform/linux/scratch.rs) 负责登记和清理。`plugins.rs` 保留清单、归档白名单、版本、安装状态与占用检查 |
| 计算与取消 | `isolation.rs`、`scratch.rs`、`jobs.rs` 混合系统调用和作业处理 | [worker.rs](../../backend/src/platform/linux/worker.rs) 负责只读依赖、隔离命名空间、断网、资源限制、输出文件校验、进程结束与等待。`jobs.rs` 保留请求解析、限额、任务归属、取消及回执。插件的单次任务目录只给该任务使用 |
| 构建与发行 | `scripts/runtime.mjs` 和 npm 命令直接组合平台与版本 | [target.mjs](../../agent/platform/target.mjs) 选择可用目标，[package.mjs](../../agent/platform/package.mjs) 核对发行清单和包内程序。[Linux 构建实现](../../scripts/platform/linux.mjs) 负责 Rust 构建、隔离解包、Schema 生成、维护锁与回环测试。[Core 升级工具](core-upgrade.md) 负责版本判断与采用 |
| SDK、前端与测试 | 项目弹窗直接写系统名称，路径显示识别特定盘符 | 服务端返回地点名称、说明和显示路径，浏览器保留相对路径和显示分隔符。[SDK 目录工具](../../sdk/catalog.py) 使用显式 tar.gz 归档、本地相邻目录、摘要及同目录替换。Windows Chrome 驱动、Linux 基准、示例打包脚本仍按各自的测试或构建系统运行 |

## 新功能应该放在哪

- 引用 [Node 平台入口](../../agent/platform/index.mjs)、[桌面入口](../../agent/platform/desktop.mjs) 或 [Rust 平台入口](../../backend/src/platform/mod.rs)。当前只有一个合格实现。Node 在目标检查后使用静态导出，Rust 在编译期选择。后续增加平台需同时接上对应实现。
- 项目策略由 SPS 决定。`ProjectView` 筛选普通文件，`Workspace` 决定本地交接，`identify` 只取允许的格式和结构线索，`release` 决定本轮可见字段。平台负责把这些决定可靠地执行。项目根句柄绝不能传给模型命令，只有副本句柄可传给沙箱。
- 普通文件通过独立副本读写。写回前核验原件版本和目录身份，冲突时保护原文件。副本中的删除不传播到项目。科研文件不能通过普通读写路径进入模型，文件类型确认也不扩大权限。详见[项目文件与原件保护](project-privacy.md)。
- `/work`、`/private` 及 `sandbox:/work/` 是当前沙箱和链接协议里的逻辑位置。宿主的项目绝对路径由平台处理。其他平台如果无法提供相同的客体路径，需在运行时和平台边界翻译，保留项目相对路径和对外链接语义。
- 科研证据、任务状态、结果核验和将来的上下文策略应使用 SPS 会话事件、受限工具回执与本地存储。改模型配置请看 [Codex 入口](../../agent/codex/index.mjs)。专业判断和计算放在独立插件，详见[插件协议 v1](protocol-v1.md)。本轮未启用科研长期记忆、RAG 或自动知识库。

## 仍需单独验证的依赖

Linux 实现仍依赖用户命名空间、Bubblewrap、procfs、Unix socket、权限位、文件身份、锁和安全的同文件系统目录操作。针对安装包的 Agent 与插件使用包内校验过的程序。开发命令另用系统 `bwrap` 解包和运行不含个人目录的探针。沙箱程序身份未变时，插件侧可复用已通过的校验结果，文件身份或清单摘要变化时重新核验。没有缓存模型授权、业务回执或科研原件。

Rust 业务仍使用可移植的 `std::fs` 操作管理私有工作目录里的文件，Node 业务传递由平台解释的文件句柄、版本和权限信息。SQLite、HTTP、标准输入输出、归档格式、项目相对路径属于共同依赖。能编译这些调用不代表各系统的文件锁、大小写和链接行为相同。

| 后续目标 | 需要补齐的能力 | 放行前的验证 |
|---|---|---|
| macOS Apple Silicon | 原生 Rust 与同版 Core 资产，安全文件句柄、同卷交换、进程树回收、凭据存储、系统浏览器以及可强制执行的进程与网络隔离 | 在真机验证本机权限、符号链接、大小写与 Unicode 路径、文件替换冲突、插件原生依赖、断网和取消。需要时评估签名与分发要求 |
| Windows 原生 | 原生服务和 Core 组件，受限本机控制通道，进程树约束，ACL、凭据、盘符、UNC、重解析点和文件共享模式，以及等效的读写与网络隔离 | 在 Windows 直接运行同一套安装、对话、命令、插件、异常退出与恢复用例，额外覆盖路径别名、文件占用和用户边界。WSL 下的 Chrome 结果只证明浏览器一侧 |

Node.js 是运行前提。当前私有 npm 包仅面向 Linux x64，先在构建环境编译 `sps-server`，再打入静态界面、Node 桥、锁定的 App Server 和许可。用户安装无需 Cargo。将来可由不同构建机从同一份源码产出各自的原生组件，再由同一 npm 入口选择。尚未发布公共 npm 包，也没有其他系统的原生包。未知目标、缺少安全组件或摘要异常时必须拒绝运行。

## 日常自查

```bash
npm run check:boundaries
node --test tests/platform.test.mjs
npm run verify:runtime
```

[边界检查](../../scripts/boundaries.mjs) 用源码规则识别越层导入、明显的原生调用、散落的 RPC 和版本号，测试中包含故意违规的反例。它不能证明动态拼接、第三方代码或目标系统安全。改了进程、文件或隔离逻辑后，还要运行 [完整构建和安装验收](../usage.md#测试与打包)。
