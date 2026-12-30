# Specelys 使用与开发

SPS 在本机运行科研工作台。选择一个文件夹作为项目，打开对话后即可处理普通文档和代码。专业界面、计算和工程格式由独立插件提供。人和 Agent 可以接手同一份未保存的工程。

## 安装与排错

先安装 [Node.js LTS](https://nodejs.org/)。推荐原生 Node 24，最低 22.18。用 `node -p "process.platform + '-' + process.arch"` 检查架构。本版面向 `linux-x64`、`win32-x64`、`darwin-arm64`。Intel Mac、Rosetta 下的 x64 Node、Windows ARM64 Node、Linux ARM64 和 musl 系统未纳入本版。

```sh
npm install -g specelys
sps web
```

保留启动终端。另开终端运行 `sps --version`、`sps doctor` 和 `sps status`。安装版无需自行编译。专业插件另行导入，对话需要自己的模型连接。

| 现象 | 处理 |
|---|---|
| 找不到 `sps` | 重新打开终端，检查 `npm prefix -g`。Windows 的命令入口在该目录，Unix 在其 `bin` 子目录。若 PowerShell 限制脚本，使用 `npm.cmd`、`sps.cmd`。 |
| 提示运行时缺失、摘要或版本错误 | 核实 Node 架构、npm 源以及可选依赖。退出工作台后执行 `npm install -g specelys@latest --include=optional`，再运行 `sps doctor`。不要手动混装不同版本。 |
| Linux 无法启动 | 后端要求 glibc 2.34 及以上、libgcc 与 procfs。系统要允许非特权用户、挂载和网络命名空间。某些受限主机即使能安装也不能计算。保留内核和系统防护，不以 root 运行。 |
| Windows 目录无法授权 | 选本机固定磁盘的普通文件夹。UNC、设备路径、映射盘、WSL 路径、系统目录和重解析点不作为项目根。系统需支持 AppContainer、作业对象和私有 ACL。 |
| macOS 无法启动或保存连接 | 核对 Apple Silicon 原生 Node、登录钥匙串以及本机沙箱是否可用。没有独立的开发者签名安装器或公证流程。保留 Gatekeeper 和本机安全策略。 |
| 端口被占用 | 用 `sps web --port 0` 启动临时端口，在 `status` 和 `stop` 后传 `--port 实际端口`。 |
| 页面无法自动打开 | 手动访问终端显示的回环地址。可用 `sps web --no-open` 只打印地址。 |

### 升级、回退和卸载

先保存工程、处理未完成的任务，在另一个终端运行 `sps stop`。再运行 `npm install -g specelys@latest`。如果已经替换 CLI，`sps status` 可以查询兼容的 0.19 和 0.20 实例，`sps stop` 仍会检查是否空闲。新 CLI 不会直接接管不同版本的工作台。未知控制协议请保留原启动器，使用对应版本正常停止。

`npm uninstall -g specelys` 只移除安装文件。项目根目录、用户目录下的 `.specelys`、研究记录、对话、连接、插件、草稿和偏好独立保存。Windows 原生、WSL 和不同操作系统用户各用自己的用户目录。不要把旧版私有数据复制到新系统以代替凭据迁移。

回退前关闭所有实例，分别备份项目和整个 `.specelys`，保持原有访问权限。用 `npm install -g specelys@已核验版本` 指定已发布的兼容版本，早期本机版使用保留的原安装。0.19.1 至 0.20.0 共用库结构 20。跨库结构升级会创建 `library.before-版本.随机编号.sqlite`，回退到不兼容的旧版需要使用对应备份的副本。先保留升级后的新库与相关文件，恢复旧库看不到升级后新增的记录。不要覆盖唯一副本。

## 从源码构建

开发环境使用 Node.js 24、npm、支持 Rust 2024 的稳定工具链和本机编译器。Windows 使用 x64 MSVC，macOS 使用原生 ARM64 工具链，两者用 curl 下载锁定资产。Linux 另需 C 编译器、Python 3.11+、curl、GNU tar、Bubblewrap、util-linux 和 iproute2 运行维护与隔离探针。WSL 建议在 Linux 文件系统中构建。

```bash
git clone https://github.com/miaodongli/Specelys.git
cd Specelys
npm ci
npm run prepare:runtime
npm run build
node bin/sps.mjs web
```

`prepare:runtime` 从上游获取固定版本的 Codex App Server，校验归档、程序和许可。已下载相同归档时也可用 `npm run prepare:runtime -- /path/to/runtime.tar.zst`。版本、下载地址和 SHA-256 见[运行时清单](../vendor/runtime-lock.json)，上游许可见 [vendor/licenses](../vendor/licenses/)。SPS 代码采用 [Apache License 2.0](../LICENSE)。

在源码目录用 `node bin/sps.mjs status` 查看状态，用 `node bin/sps.mjs stop` 停止空闲服务。下文中的 `sps` 指安装后的命令。直接从源码运行时用 `node bin/sps.mjs` 代替。

## 运行

使用 `sps web`，默认入口为 `http://127.0.0.1:6060/`。`sps status` 查看本机服务，`sps stop` 在空闲时关闭。使用[清单](../vendor/runtime-lock.json)锁定的包内 Codex App Server。不读取或调用全局 Codex。首次启动不带专业插件。

从 0.17.1 开始，默认端口由 `17836` 改为 `6060`。旧书签请更新端口，保留原有的 `#chat=...` 部分。项目、对话、插件和模型连接沿用本机库。浏览器按站点保存的主题、字号等偏好可能需要重新选择。需要指定端口时，可用 `sps web --port 17836`，查看和停止时也带上相同的 `--port`。同端口已有其他服务时不会接管它。

最后一个工作台标签页断开且任务结束后，启动器和本机服务会留约 3 秒等页面重连，随后自动退出。刷新或保留其他工作台标签页会保留服务。还没打开过页面的服务会等待首次访问。即使看不到启动终端，也可以在另一个终端用 `sps status` 检查，用 `sps stop` 停止空闲服务。有任务时请先让它完成或在界面上停止。

在「设置 → 模型」中登录账号或添加 API 密钥。GLM、Kimi 和 Qwen 均使用常规按量 API，Qwen 默认使用北京地域。三家的候选型号随 SPS 安装，保存时不发推理请求，首条消息才会验证密钥和所选模型的访问权限。Windows 原生及支持互操作的 WSL 使用 Windows 当前用户的 DPAPI 保存 API 密钥。macOS 使用登录钥匙串保护加密密钥。没有 DPAPI 的 Linux 使用私有目录中的 0600 明文文件，保存前请核对提示。

## 科研原件与普通文件

- 项目浏览器和专业插件在本机操作文件。命令只操作本次会话的独立工作副本。Linux 中挂载为 `/work`，Windows 和 macOS 应使用相对路径。可以读写普通代码、文档和部分配置。新增和编辑在任务正常完成或交给本机插件前写回项目，检测到并发修改就保护原文件。不把副本中的删除同步到项目。
- 已识别的科研原件、未知格式、插件写出的专业成果、链接和隐藏文件不进入副本。输入按格式、名称及表头中的单位和已声明范围识别，不用首尾读数猜测。看不出类型时会询问。确认类型不会给模型开放原件。
- 消息、命令输出、项目相对文件名、字节数、类型提示、状态和处理参数可能送到云端模型。原始点、逐点处理结果、自由备注和原始回执留在本机，按本轮需求返回受限的派生字段。请勿把科研原件、原始读数或密钥嵌入普通脚本、文档或对话。
- 单个普通文件最多 100 MB，副本每次同步最多 512 MiB。依赖和编译缓存目录不复制。需要查阅原件时请使用本机项目文件或专业工作台。

首次发送时会准备项目副本。准备超过 450 毫秒后显示「正在准备项目文件」，可点输入框旁的停止按钮。重复发送时，同一会话会核对文件版本并复用未变化的内容。隐藏目录、带 `pyvenv.cfg` 或 `conda-meta` 标记的环境和常见依赖目录不会复制，详见[项目文件隔离](architecture/project-privacy.md)。

| 如果出现 | 优先检查 |
| --- | --- |
| 项目文件准备失败 | 项目文件夹身份、读写权限、剩余空间。不要把虚拟环境本身作为项目根目录。 |
| 与 SPS 本机服务的连接中断 | 在当前系统运行 `sps status`。若服务已停，运行 `sps web`。 |
| 连接模型服务失败或响应中断 | 检查模型网络连接、代理与服务可用性。 |
| 模型供应商返回错误 | 按明确返回的错误类型或 HTTP 状态检查凭据、额度、模型权限或服务状态。 |

## 研究记录与课题

可以直接说“甲是对照，乙是处理组，两组都在 23 °C。我猜乙更易褪色，尚未实测”。模型按研究价值决定是否调用研究工具。展开答复上方的「研究记录操作」可看实际成功或失败。答复中复述了条件，不一定已经写入。

从左侧「研究记录」创建课题，没选项目、没登录模型也能写。可以写长笔记、添加子页面、插入表格和数学公式，按 Ctrl+S 保存。编辑时输入 `## ` 或 `- ` 可创建二级标题或列表。在「课题管理」关联多个项目与对话，按研究目标选择工作课题。右侧可展开 Agent，发送前检查写入目标。笔记原文和本机引用不会因为展开 Agent 自动发给模型。对话中可以从输入框下方或右侧的笔记图标打开同一套记录的快捷面板。

- **本对话**。展开条目看研究者原话、模型整理、插件依据、消息出处和前版。可以确认、纠正、否决、撤销、删除或授权。模型自行写的解释默认待验证。条件改变后请检查关联判断，尤其是一句话中同时提到组别、时间和温度的情况。
- **课题与任务**。多条对话可以归在同一课题下，不要求改变项目目录。也可把独立对话归入项目。课题名只用于本机整理。暂停、结束或归档会停止自动使用相应记录，重新激活后仍有效的授权可以恢复。「清空模型近期问答」保留本机显示和长期记录。停用长期记忆后仍可接续普通交流和临时任务。
- **获准引用**。在来源对话展开单条记录，选择目标项目或对话、访问范围和期限。只发现时提供编号与类别，引用时仅提供选中的原文，读取时可使用该条内容。接收方还要使用授权所指的账号和型号。不同账号、不同模型与其他对话没有默认读取权。
- **本机保留**。补充记录可选择只存本机。单项派生字段按“名称 = 数值 单位”录入，默认只存本机，需要时单独授权。不要录入原始读数、曲线、截图或密钥。撤回授权会停止相关运行实例，并清除可重用的旧问答。已完成的历史传输无法撤回。

助手会按需用工具检索记录。一次工具往返可能增加付费请求。支持用量上报的模型可在「研究记录 → 课题与任务」展开「上轮用量」查看数字，实际费用以服务商为准。更多原理与边界见[科研会话与上下文](architecture/research-context.md)。

## 对话与文件

左上角的项目名可切换工作区，右上角的文件夹可浏览当前项目。新对话会沿用当前项目，也可以从侧栏新建独立对话。点对话标题即可改名或恢复自动标题。编辑消息和重新生成回复都会先确认，然后从选定的问题开新分支，原对话留在本机。分支使用项目文件和工作台的当前状态。

回复中的项目链接可以直接打开。普通文本、Markdown、图片和自包含 HTML 支持本机预览。点「定位」会打开所在文件夹并选中文件，点「下载」将文件交给浏览器。目录导航只读取名称和文件属性，不随对话加载文件内容。本机预览限 16 MB，下载限 100 MB。隐藏文件、软硬链接、凭据和项目外路径不可用。专业工程仍需在对应插件中打开。

输入框左下角的加号可以浏览项目文件和插件市场。右下角选供应商和型号，直接接续允许共享的普通问答。工作台和聊天共用当前对话窗口的进度条。悬停或键盘聚焦查看已用比例、剩余比例和标记数估算，按 Esc 收起。超过 30% 变黄，超过 60% 变红，达到 90% 后在本轮安全提交时整理窗口历史。新型号没有原先档位时改用它支持的最高档，未声明档位时采用服务默认。点「数据与权限」核对本机和云端的处理范围。

回复过程中可以切到其他对话，或在新对话中发起并行任务。每条对话独立保留草稿、排队内容、停止按钮和回复。已打开的专业工程仍由同一项目内的对话共享。命令及插件操作默认收起，点击摘要查看明细。只展示服务提供的公开摘要和进度信息。

「设置 → 通用设置」可选浅色、深色或跟随系统，并调整 12 至 22 px 字号。默认浅色、16 px，沿用已有字号。支持[外观同步](architecture/protocol-v1.md#外观同步)的插件会跟随设置，包含已打开的后台工程。旧插件沿用自己的外观。设置只保存在当前浏览器来源中。

## 插件

在「插件」里从本机软件源安装或导入独立离线包。只安装来源可信的文件。市场来自 `~/.specelys/market/catalog.json`，也可以通过 `SPS_PLUGIN_CATALOG` 指向其他目录文件。停用、升级和卸载由用户发起。

优先下载发布者明确标注为 SPS 兼容、匹配本机架构的 `.tar.gz`。独立应用、整个代码仓库、传统安装器均不能直接导入。通过「导入离线包」选择一个文件，查看声明、权限与完整摘要，和发布渠道交叉核对。同一 ID 的更高版本需要单独确认更新。更新保留原有的停用状态和范围。正在使用时先保存工程、关闭对应页面和结束计算。插件不自动更新。

也可以让 Agent 检查指定文件。把完整本机路径放在引号里，例如 `仅检查并安装 “/path/to/example-1.0.0.tar.gz”`。明确选中单个文件时不列出同目录其他文件。指定目录只在该层查找，最多返回 32 个符合命名和大小限制的包。外部路径转换为本轮随机引用。检查来源和安装属于两项授权，拒绝检查后不会安装。安装后不会自动获得项目或科研文件权限。

从左侧「工作台」进入。左边独立开始，右边选择或添加项目。安装并启用的工具在各处可见。若插件保留旧版限制，可以在「插件」详情中主动改成在所有工作台启用。不同工具可以并行，每个工具在同一工作范围一次打开一份工程。专业文件由对应插件打开。需要保留的内容请在插件内主动保存、导出或委托 Agent 保存。切换聊天不会关闭工程，独立工作台可选择本机目录，或把成果归入某个项目。关闭工作台时可逐项选择保存，保留项目布局。关闭 Chrome 前请先完成保存，浏览器只能提示未保存工作。卸载不会删除项目中的文件。

## 测试与打包

完成构建后，在仓库根目录执行以下命令。显式指定本次构建的启动器，确保生命周期测试不会选到其他安装版本。

```bash
npm run check:boundaries
npm run verify:runtime
npm run core:verify
SPS_CLI="$PWD/bin/sps.mjs" npm test
cargo fmt --manifest-path backend/Cargo.toml --check
cargo clippy --manifest-path backend/Cargo.toml --locked --all-targets -- -D warnings
cargo test --manifest-path backend/Cargo.toml --locked
```

自动化测试使用临时项目、合成输入和本机模拟模型，不需要个人 API 密钥。浏览器专项用例单独运行，配置示例见 [Arrow Lab](../sdk/examples/arrows/README.md)。模拟响应可以检验工具调用与权限控制，模型自主判断需单独验证。

## 独立安装与回归

根目录保留 `private`，用于开发与防止误发。正式包由 [native.yml](../.github/workflows/native.yml) 从同一提交的三份原生构建结果生成。先在各自系统运行 `npm run pack:platform`，将三个归档和对应 JSON 记录放到 `dist/`，再在构建网页后生成主包。

```sh
npm run pack:main
node scripts/registry.mjs audit dist
node tests/platform/npm-loopback.mjs dist
```

测试启动临时回环 npm 源、独立前缀和空用户目录，实际调用安装后的 `sps`。设置 `SPS_TEST_BROWSER=1`、`SPS_TEST_PLUGINS` 并提供 Playwright 及浏览器，可追加真实浏览器和双插件用例。CI 在无源码检出的独立运行器上执行。标准安装模式只下载当前平台的运行时。使用 `npm publish --dry-run --access public --tag next ./dist/实际文件.tgz` 预演时务必使用明确路径。

[可信发布](../.github/workflows/npm-release.yml)只允许所有者在主分支手动触发，核对通过的构建记录、提交和四个成品摘要。首次注册需 npm 账号的写入认证。后续可在 npm 为每个包绑定本仓库的 `npm-release.yml` 并分别授予发布与标签权限。[公开复验](../.github/workflows/public-npm.yml)从公共源安装 `next`、精确正式版本或无标签主包。普通构建和复验没有 npm 写权限。

Linux 单一私有开发包仍可用 `npm pack` 生成。以下命令使用独立安装前缀，便于对照旧版。

```bash
pkg="$PWD/$(npm pack --silent | tail -n 1)"
prefix="$(mktemp -d)"
npm install --offline --no-audit --no-fund -g --prefix "$prefix" "$pkg"
"$prefix/bin/sps" --version
SPS_CLI="$prefix/bin/sps" npm test
SPS_CLI="$prefix/bin/sps" bash tests/isolated-runtime.sh
node tests/platform/npm-loopback.mjs "$pkg"
node tests/platform/linux-benchmark.mjs "$prefix/bin/sps" --research-idle
```

单一私有包测试在环回地址提供刚打出的唯一包，分别以空缓存验证 `npm install -g specelys` 与 `npx specelys web --no-open`。需将环境与公共 npm 上可能存在的同名包区分。手上只有归档时可以直接执行 `npx --offline --yes --package="$pkg" sps web`。需要隔离账号和项目时另设空的 `HOME` 并指定临时端口。基准默认五轮，`--idle` 再等一次真实空闲释放，`--detail` 分阶段记录被测进程名和 PSS 峰值。

`node tests/platform/linux-preparation-benchmark.mjs` 使用合成项目测首次准备、无变化和单个文件原地改写。Windows Chrome 下，`tests/preparation-browser.mjs` 用隔离项目和环回服务测试慢准备、停止、各类断线、供应商错误及恢复。`tests/lifecycle-browser.mjs` 在默认端口空闲时测试刷新、多个标签、关闭最后一页和整个浏览器后的进程退出。两者均使用 Windows 的 `SPS_PLAYWRIGHT` 和 Linux 的 `SPS_CLI`。

Windows Chrome 混合文件测试用 `tests/project-privacy-browser.mjs`。按 Arrow Lab 说明配置 Playwright 和 Linux 的 `SPS_CLI`，不设置 `SPS_CATALOG`。该用例用隔离项目与模拟接收端检验科研文件保护、普通文本、Markdown、Python、实际请求和写回。交互验收还需在可见浏览器核对真实模型、双插件、手动改参、取消与恢复。只使用授权的合成副本。

系统实现和后续移植见[平台边界](architecture/platform.md)。查询、检查候选、验收、采用及回退见[Codex Core 维护](architecture/core-upgrade.md)。运行 `npm run core:status` 可离线核对开发目录，附加 `-- --online` 才查官方最新版本。

另有双插件回执回归 `tests/plugin-privacy-browser.mjs`。提供带有 GhostFTIR 1.0.1、GhostXPS 0.1.0 的受信任本机测试目录，令 `SPS_CATALOG` 指向其 Linux 目录文件。用例在独立 HOME 安装两种插件，生成两份合成输入，验证只返回授权计数、拒绝原始点、下一轮明确拒绝后不再提供计数。

Windows Chrome 研究会话验收使用 `tests/research-browser.mjs` 和 `tests/revocation-browser.mjs`，由安装版和独立模拟服务完成。前者覆盖课题、多对话隔离、指定选段、撤回、重启和独立对话归入项目。后者在第二个窗口已经读取临时授权时撤回，核对连接中断以及下一轮实际请求。双插件用例还在真实 GUI 中只修改 B，核对 A 继续有效、旧比较失效、未保存关闭后无法复核，并检验工作台主动通知不会成为下一轮指令。
