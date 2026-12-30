# 维护 SPS 包内的 Codex Core

## 0.20 的三平台约束

本版固定 0.180.0。Linux 继续使用原有的切换与回退工具。桌面资产在 [archives.json](../../agent/platform/archives.json) 中补齐两个目标归档及逐文件摘要，`npm run prepare:runtime` 和 `npm run verify:runtime` 都要核对同版、同提交。上游升级必须同时更新三个目标，并在三个原生运行器上完成 CLI、动态工具、打断与恢复验证。单独通过 Linux 的采用检查不能发布新版主包。

Windows 和 macOS 在 `thread/start` 增加实验字段 `environments` 和 `isolatedDynamicTools`。必须检查回执中的隔离标记以及只读、无网络的工具策略。发现兼容性变化先拒绝发送，禁止降级为未隔离执行。适配器开关和实验字段见 [protocol.mjs](../../scripts/core/protocol.mjs)。

## 0.19 的兼容范围

沿用 0.180.0 的程序、上游提交和原有许可。将原生压缩的总量阈值、作用范围、轮末阈值和窗口用量字段纳入协议检查。只变更投影及其摘要。候选验证要检查 90% 工具安全点和 96% 轮末压缩、上下文压缩失败与取消、两次换模型和撤权后重建。用量事件的 `last` 用于窗口，`total` 只用于辨别累计报告。详见[窗口与研究记录](research-context.md)。

## 0.17 起的兼容范围

当前锁定 0.180.0，SPS 只扩展适配层和应用逻辑。新增的 `thread/compact/start`、`turn/started`、`thread/tokenUsage/updated`、内置记忆与外部记忆导入开关已写入[协议投影](../../scripts/core/protocol.mjs)和[快照](../../vendor/app-server-contract.json)。升级时要重跑[真实压缩、撤权和转接缓存回归](../../tests/research-core.test.mjs)。不要只以启动成功或收到压缩通知判定通过。检查用户侧连续性和模拟接收端实际收到的文本。

本次快照使用固定版的生成器与配置 Schema。对已锁定版本增加投影字段时，可在独立校验目录按 [candidate.mjs](../../scripts/core/candidate.mjs) 的流程先验证两个源文件长度和摘要，再用 `generateSchemas`、`readSchemas`、`projectContract` 重建。人工核对新依赖，检查旧投影无漂移且没有缺失项，更新 `contractSha256` 并运行完整验证。正常升级仍走下方流程，不应手改校验值绕过差异。具体分工见[压缩与缓存](research-context.md)。

## 下一个正式版发布后

先在 Linux x64 开发目录完成[源码构建](../usage.md#从源码构建)。目标版本使用三段数字，去掉 GitHub 标签里的 `rust-v`。把下面的 `V` 改成准备评估的版本。示例值是本次核对过的正式版，当前版本和目标相同时只需核对，无需采用。

```bash
npm run core:status
npm run core:status -- --online
V=0.180.0
npm run core:check -- "$V"
npm run core:prepare -- "$V"
npm run core:verify -- "$V"
```

看到 `verify` 通过后，先读差异和行为报告。拒绝候选时到此为止，当前目录的 `vendor` 和所有独立安装版保持原样。修正适配器或测试后重新验证。决定采用不同版本才执行下一组命令。

```bash
npm run core:adopt -- "$V"
npm run core:status
npm run core:verify
npm run build
SPS_CLI="$PWD/bin/sps.mjs" npm test
cargo test --manifest-path backend/Cargo.toml --locked
npm pack
```

采用只交换当前开发目录中的整套 `vendor`。停止使用这个开发目录的旧进程后再切换，避免进程跨版本继续工作。安装包需要新的独立安装目录和专门验收。日常命令入口的切换、提交、推送、发布分别决定。普通安装和启动路径没有下载、采用或自更新逻辑。

## 命令和证据

| 命令 | 读取与写入 | 能证明什么 |
|---|---|---|
| `npm run prepare:runtime` | 用本仓库清单恢复缺失的包内程序。可在 `--` 后给一个已下载的 App Server 归档文件 | 固定版本可恢复。已有损坏目录会报错，不静默覆盖 |
| `npm run verify:runtime` | 核对当前清单、受控路径、程序角色、权限、许可和协议快照 | 本地内容和锁一致。不能证明某个 API 的运行行为 |
| `npm run core:status` | 本地核验并报告正在使用的开发版本与回退版本。`-- --online` 额外查询 GitHub 最新正式版 | 可用来查新，不触发升级 |
| `npm run core:check -- "$V"` | 查正式发行、提交、校验值和许可，生成协议并比对，启动无账号本地探针。保留报告和下载缓存，释放临时候选 | 判断是否存在已知不兼容、许可变化或缺失能力 |
| `npm run core:prepare -- "$V"` | 重新核对来源，在 `.sps-core/stage-…/vendor` 生成完整候选，写入候选索引 | 资产就绪。仍需行为验证 |
| `npm run core:verify -- "$V"` | 启动候选本体，使用独立文件系统视图、空账号目录、仅回环网络和本地模型替身，运行选定测试 | 真实程序能处理受测的协议、请求、工具、配置、隔离和恢复。付费模型质量、实际登录与工作台交互仍需专门验证 |
| `npm run core:adopt -- "$V"` | 校验候选、原版和构建指纹，交换运行时、清单、许可与快照 | 仅已验证且未变化的候选可以进入开发目录，保留原版 |
| `npm run core:verify` | 对当前开发版执行隔离行为验证 | 用于构建后、切换后和回退后的复核 |
| `npm run core:rollback` | 核验双方后交换当前版与上一版 | 再执行一次可切回。保留的是上一次完整版本，不能用作任意版本库 |
| `npm run core:recover` | 根据中断记录核对两份清单和完整内容 | 交换前中断保留原版，交换后中断保留新版并补回退索引。遇到无法解释的组合保留现场、拒绝猜测 |

日常查看用中文报告。维护命令在 `.sps-core/reports/` 下按动作和版本生成 Markdown 及 JSON，同名报告会更新。自动化读取退出码和 `ok`，例如 `npm run --silent core:check -- "$V" --json`。失败时也应保留标准错误，参数错误或无法加载清单可早于报告生成。`diff.changes` 记录 `level`、`path`、`reason` 和差异详情，`behavior` 记录真实运行时、模型替身、网络、账号与实际通过数。

只有开发命令需要访问官方发行信息。已有三份归档时，`check` 与 `prepare` 支持再加 `--assets=/path/to/version-directory`。文件名必须与官方一致，校验规则不变。此选项不关闭对正式发行、标签提交和必要许可的联网核对。GitHub 限流或不可达时保留旧版，待网络恢复后重试。固定锁的 `prepare:runtime -- /path/to/runtime.tar.zst` 可直接使用本地文件。

## 一次升级核对哪些内容

1. [发行清单](../../vendor/runtime-lock.json) 是生产版本来源。它固定版本、上游提交、系统和架构、App Server 归档、程序角色、文件摘要、许可、登录限制、原生离线目录及协议快照摘要。`package.json` 的版本属于 SPS 自身。
2. [获取工具](../../scripts/core/upstream.mjs) 核对 GitHub 正式发行、标签对应的提交、官方文件名、HTTPS 地址、长度与 SHA-256，校验从下载缓存取出的文件。上游许可按提交固定，工具依赖的许可按内置程序版本对应提交核对。同提交同文件可复用已经校验的许可内容。新许可有变化时停止采用，先审查差异。信任起点是官方 HTTPS 发布元数据与受控源码清单，没有额外声称独立签名背书。
3. [隔离候选](../../scripts/core/candidate.mjs) 从官方 `codex-app-server-package-<target>.tar.zst` 提取实际程序。当前 standalone 程序不提供 Schema 生成命令。开发工具单独校验同一发行的 `codex-<target>.zst`，隔离执行 `app-server generate-json-schema` 及其 `--experimental` 形式，同时读取官方 `config-schema.json`。生成器不随 SPS 安装，也不会调用机器上的 Codex。
4. [协议投影](../../scripts/core/protocol.mjs) 只保留 SPS 用到的方法、消息方向、对象、联合分支、必填字段、限制、枚举、配置和实验标志，形成[开发快照](../../vendor/app-server-contract.json)。字段顺序、描述与本地引用名称不影响比较。新增 RPC、事件或开关时，同步更新投影和[覆盖测试](../../tests/core-protocol.test.mjs)。
5. [行为探针](../../scripts/core/offline-probe.mjs) 读实际生效的设置，确认登录限制、拒绝不匹配的认证方式、命令网络关闭、私有目录受限、功能开关与原生模型目录。[回归执行器](../../scripts/core/verify.mjs) 另跑会话、权限、模型接入和本地工具用例，失败、跳过、取消或验收期间构建变化都不能通过。重新验收时先撤销旧通过记录。
6. [切换与恢复](../../scripts/core/transactions.mjs) 持有本机维护锁，记录前后清单指纹，在同一文件系统上交换完整目录。`.sps-core` 中的事务记录和回退目录需要一同保留。不要在待恢复时手工删除它们。中断后优先运行 `core:recover`，再运行 `core:status` 与 `core:verify`。

## 适配器负责什么

SPS 保留 [Session](../../agent/session.mjs) 中的会话策略、当前任务、文件交接与回执过滤。它只通过 [Codex 入口](../../agent/codex/index.mjs) 连接同一套 Core。平台负责原生文件、进程和隔离，见[平台边界](platform.md)。

| 位置 | 职责 |
|---|---|
| [runtime.mjs](../../agent/codex/runtime.mjs) | 创建已验证的 App Server，初始化、标准输入输出 RPC、严格配置、登录限制、安全开关和错误映射 |
| [thread.mjs](../../agent/codex/thread.mjs) | 打开线程、历史注入、轮次启动、引导、中断、推理档位转换、动态工具声明和回执。按线程与轮次匹配事件，展示公开摘要，排除隐藏推理 |
| [account.mjs](../../agent/codex/account.mjs) 与 [catalog.mjs](../../agent/codex/catalog.mjs) | SPS 独立账号、登录通知、模型分页、默认档位和离线目录 |
| [chat-transport.mjs](../../agent/codex/chat-transport.mjs) | 为需要 Chat Completions 的接入转换请求与流式响应。任务循环仍归包内 Core |
| [contract.mjs](../../agent/contract.mjs) 与 [release.mjs](../../agent/release.mjs) | SPS 自有的工具说明、参数检查、当轮授权与本地回执裁剪。插件从不依赖上游 RPC |

## 什么能自动接受

- `compatible` 包括不影响已使用结构的新增可选字段、发送侧枚举扩展和实验标志移除。仍需通过行为验收并由开发者主动采用。
- `review` 包括接收侧可能出现的新枚举、SPS 新增依赖。先人工确认并补测试，检查器不会替开发者放行。
- `breaking` 包括依赖的方法、字段或联合分支消失，发送方新增必填参数，已依赖的返回值失去保证，类型、约束或消息方向变化，枚举丢失，稳定入口转为实验入口。缺少隔离能力、程序角色、许可、校验值或行为验证也会阻止采用。
- 语义改变但形状不变、模型行为与授权范围、目录型号或档位变化、登录页面、许可证含义、平台二进制布局和新工具的权限后果仍需人工判断。协议投影不覆盖全部 JSON Schema 语法，也不承诺未来所有行为。

## 版本演练与实验依赖

```bash
npm run core:rehearse -- 0.179.0 0.180.0
```

该命令复制最小开发目录到隔离位置，通过同一 CLI 准备起点、检查目标、验收、采用、回退并再次恢复目标，最后检查主目录清单指纹。可加 `--assets=/path/to/releases`，根目录下需分别放 `0.179.0/` 和 `0.180.0/`。报告写入 `.sps-core/rehearsal-0.179.0-0.180.0.json`。故障用例另见 [core-upgrade.test.mjs](../../tests/core-upgrade.test.mjs)，包括损坏归档、缺失沙箱、未通过验收及交换两侧的强制中断。

本次基线为 [0.180.0 官方发行](https://github.com/openai/codex/releases/tag/rust-v0.180.0)，提交为 [cc8ab2ea](https://github.com/openai/codex/tree/cc8ab2ea5654c15673ca3095fee461c88429a0c3)，对照 [0.179.0](https://github.com/openai/codex/releases/tag/rust-v0.179.0)。两个版本共用同一适配器。前者支持 `--forced-login-method`，后者通过 `forced_login_method` 配置实现，探针核实实际认证限制。固定检查集合有 307 项，正向差异为六处新增可选字段组。

在这版生成的稳定 Schema 中，`initialize.capabilities.experimentalApi` 是存在的协商开关。`thread/start`、`thread/inject_items`、`turn/start`、`turn/steer`、`turn/interrupt`、`item/tool/call` 以及用到的模型与账户方法都能找到。**注册插件工具所需的 `thread/start.dynamicTools` 和清除旧档位覆盖时用的 `turn/start.collaborationMode` 仍依赖实验接口**。即使方法本身存在，也要分别检查字段和实际工具往返。对照[上游协议源码](https://github.com/openai/codex/blob/cc8ab2ea5654c15673ca3095fee461c88429a0c3/codex-rs/app-server-protocol/src/protocol/common.rs)和[线程启动参数](https://github.com/openai/codex/blob/cc8ab2ea5654c15673ca3095fee461c88429a0c3/codex-rs/app-server-protocol/src/protocol/v2/thread.rs)。
