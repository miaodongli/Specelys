# SPS 插件协议 v1

## 安装和声明

完整插件通过独立 tar.gz 交付。包根是 `sps.json`、自包含 `index.html`、可执行 `run` 及插件资源。仅普通文件和目录。标识由小写英文字母开头，可用数字、连字符和下划线。操作名还可含点。版本使用三个十进制整数。`protocol.min` 为 1，`protocol.max` 至少为 1。`permissions` 从 `compute`（使用隔离工作进程）、`input`（用户所选或委托的文件）和 `output`（按委托写入选定目标）中选取。插件没有项目根目录、模型凭据、网络或任意主机路径访问权。安装前核实发布者及来源，目录中的 SHA-256 校验内容完整性，不代替来源验证。

市场使用外部 `catalog.json` 数组。每项含 `id, name, version, description, size, sha256` 和可选 `author`。同目录包名为 `<id>-<version>.tar.gz`。默认 `~/.specelys/market/catalog.json`，也可用 `SPS_PLUGIN_CATALOG` 选择目录文件。离线导入无需目录。安装包先在临时目录解包并检查清单和入口，通过后才启用。安装、启停、更新都更换 generation，旧页面和旧请求失效。原版能兼容就继续运行，不自动升级。

## 平台入口与更新

0.20 继续使用 `sps/1`。发布者为每个平台分别交付归档。根目录入口统一命名为 `run`，保留 tar 可执行位。要让本机软件源按固定文件名找到归档，可以为每个目标使用自己的下载目录和 `catalog.json`。

| 目标 | 计算入口 | 运行方式 |
|---|---|---|
| Linux x64 | ELF64 x86-64 或绝对解释器的 LF 脚本 | 只读挂载 `/plugin`，当前目录是 `/job` |
| Windows x64 | PE32+ AMD64 可执行程序，不能是 DLL | 只在一次性副本里将 `run` 改名为 `run.exe`。压缩包内不要再放同名 `run.exe`。在独立 AppContainer 与作业对象中执行 |
| macOS arm64 | 原生 arm64 Mach-O 可执行程序或具有可用绝对解释器的 LF 脚本 | 系统沙箱只允许所需的系统资源、插件只读目录和本次作业目录 |

以当前目录为作业根，按相对路径读写约定文件。用可执行文件的实际位置确定插件资源目录。Windows 和 macOS 不提供 Linux 挂载名。专业依赖、资源定位以及原生库兼容性由插件验证。不要假定可运行用户安装的 Python、任意系统命令或其他插件。能通过包头检查也要实测本地计算、超时、取消与异常退出。独立应用包不满足插件协议。

用户选择离线包后，宿主核对解包上限、清单、权限、入口与 SHA-256。已安装同 ID 时需要更高版本、摘要和原 `generation`。确认后仍要核验当前代次与锁。失败保留原安装，停用状态与项目限制不扩大。Agent 只能从当轮获准的单文件、指定目录的有限候选或已配置本机目录中选择。没有全盘发现、后台下载或自动更新。

## 兼容范围与资源限制

严格的 `sps.json` 和 `sps/1` 消息保持兼容。声明是能力上限，授权由宿主在每次实际交付时核查。清单不增加权限白名单、用户路径或自报可信字段。新作者可直接参考[开发者接入说明](../../sdk/README.md)。[宿主调度](tool-dispatch.md)解释如何检查、安装、启用和撤销。

- 允许在包根放可选的 `icon.png`。最大 128 KiB，宽高各 1 至 512 像素。只按本机图片响应提供，禁止向宿主注入第三方标记。读取失败、格式不识别或超限时使用宿主的兼容图标。资产不计入 GUI 单页额度。
- 继续限制压缩包 512 MiB、解包普通文件合计 1 GiB、条目最多 100,000、清单 512 KiB。拒绝绝对路径、上跳、链接和安装记录占位。计算插件保留可执行 `run`，安装时核对入口格式，启动前复核入口内容。无计算能力的旧包继续保留 v1 规定的占位入口。
- SPS 0.19.2 将 UTF-8 自含页面 `index.html` 的上限由 16 MiB 调整到 32 MiB（33,554,432 字节，含边界）。只计算解包后的页面字节数。预检、安装与更新、重新发现、启用和读取共用同一上限。超出上限拒绝安装或更新，原安装保持可用。需要兼容 0.19.1 的插件仍应按 16 MiB 构建。此变更不增加插件权限，不改变沙箱、内容校验、项目文件预览或草稿限额。
- 新安装的插件在本机统一启用。旧记录有项目白名单时先保留，再由研究者主动扩大。工程按工作范围分别管理。更新不扩大原范围。安装代次变化后要重新发现，调用不能跨代重放。对话可以申请安装并立即调用，用户也可手动预览后导入。

## 身份与协作

宿主依据工作范围和已安装插件分配工作台位置，每个位置仅有一个当前工程。一个窗口取得编辑权。每次挂载的 instance、插件安装 generation、工程 document、计算 job、工具调用 call 各自独立。插件决定哪些变化要增加 version 并更新 resultId，engineVersion 单独表示引擎。结果翻页时带原 resultId，发现过期立即拒绝，先取新结果再从头比较。

插件的 GUI 和 Agent 必须共享同一份内存状态、参数校验与执行函数。修改只在应用时生效。对计算有影响的人工变更使相关旧任务失效，并局部重算，通知正在用它的那一轮，其他任务继续。查看操作由插件判断是否影响输入。空闲状态绝不发送推理请求。工程切换先询问要继续计算还是停止切换，再处理保存、放弃或取消。停止只丢弃未提交的计算，保留已有修改。用户明确放弃后不再恢复该草稿。意外退出可按下述可选协议恢复最后成功保护的版本。

## 操作和回执

`plugin_discover({plugin?,operation?})` 获取当前启用目录、指定插件的操作清单或指定操作的参数说明。`plugin_call({plugin,operation,params?,files?,output?})` 仅允许已声明的操作。`files` 是相对当前项目的路径，按指定顺序本地交付。`output` 是明确委托的保存或导出相对路径。禁止目录穿越与链接，不能静默覆盖已有文件。专业格式由插件负责。

操作清单的 `id, title, description, mode, input, returns` 分别描述名称、可读标题、行为、影响范围、参数和结果。`mode` 可用 `action, read, open, save, export`。普通回执只带 `ok, code, summary` 和可选 `version, resultId`。仅 `read` 请求可带 `data`，每页限制大小，不在会话里自动附带完整数据。保存时插件提供字节，宿主在获准项目或一次性目标中写入文件并告知结果，成功后才可清除未保存标记。导出不等于保存工程。

## 本地回执和发送给模型的字段

从 0.15 起，上文的回执是插件与本机宿主之间的协议。发送给模型时再经过一层筛选。插件声明 read 不会自动授权上传数据。界面展示的 summary、snapshot.current、样品标签、说明、警告和人工变更正文不拼入模型消息。人工改参时只通知版本或参数改变，由 Agent 重新读取允许的字段。

- 项目原件由宿主按文件描述符固定，直接交给本机插件。plugin_discover 使用 inputs=true 可按页取得相对路径、文件大小和本机判断的类型。plugin_call 使用 files 传入这些相对路径，不要求它们在 Shell 的 /work 可见。
- 云端只接收受控的版本、标识、状态、计数、必要配置和用户明确请求的派生字段。原件字节、逐点曲线、自由文本、截图及未知的明细格式都不得发送。原始点、处理点和差值明细的请求返回 local_only。专业结果保留在插件内，GUI 仍可使用完整数据。
- 扩展模型可见字段前，要在宿主出站策略列明字段语义、值域、用户授权条件和测试。不得以插件自己标记安全为依据。处理方法、插件路由、领域 GUI 和 CLI 都由独立插件维护。详见 [项目文件隔离](project-privacy.md)。

## 隔离和释放

宿主在 sandbox 受限页面中加载插件，建立专属 MessagePort。工作台依据持有的端口绑定身份，忽略插件自报的项目与路径。插件使用 SDK 接收操作，发出工程状态、变更通知和计算请求。宿主只接收当前 generation、instance 和 document 下的结果。宿主禁止页面联网及访问上层 DOM。重计算使用独立进程，宿主按任务创建私有目录，具体路径和隔离机制见上表。入口读取当前目录中的 `request.json` 和 `input-0` 等，写出 `response.json`，由宿主校验后读回。工作进程不参与工具发现。停止、超时、失败和成功都释放子进程与临时文件。

## 外观同步

`appearance/1` 是通信层可选能力，独立于清单里的插件协议版本。保留原来的 `sps.json` 字段。SPS 只传递确定的外观值，插件自行决定组件、布局、技术栈和具体用色。一个浏览器来源内的用户设置适用于所有项目和已打开的插件。

### 连接顺序

1. 宿主按原来的 `sps/1` 消息转移专属端口，同时在 `appearance` 字段附上当前快照。SDK 在 `ready` 前更新本页的 CSS 变量。无论先调用 `SPS.attach` 还是先收到握手，都可读取该快照。
2. 新版 SDK 在端口的 `ready` 里附带 `capabilities: ["appearance/1"]`。宿主只向声明该能力的实例推送后续变化。如果设置在握手完成前发生变化，宿主收到 `ready` 后补发最新值。
3. 后续消息为 `{type: "appearance", instance, appearance}`，仍走原来的专属端口。前台、后台和隐藏工程都接收完整快照。内容相同的设置不重复触发回调。插件销毁后停止投递。
4. 老插件可以忽略握手附加字段，继续独立显示。连接旧宿主时 `SPS.appearance` 为 `null`，插件使用本地后备样式。外观扩展不改变原有权限、计算、保存和 Agent 操作。

### 快照与 SDK

```json
{
  "version": 1,
  "theme": "light",
  "fontSize": 16,
  "uiSize": 14.56,
  "subSize": 13.56,
  "metaSize": 12.6,
  "codeSize": 14.8,
  "colors": {
    "surface": "#ffffff", "text": "#232427", "muted": "#68696e",
    "border": "#e9e9ec", "accent": "#18191c", "wash": "#f8f8f8", "onAccent": "#ffffff"
  }
}
```

字号单位是 CSS 像素。正文 `fontSize` 是 12 至 22 的整数，其他尺寸为 8 至 64 的有限数值。颜色使用六位十六进制。跟随系统时宿主发送已解析的 `light` 或 `dark`。按字段含义使用数值，插件无需复制宿主的计算公式。

| 快照字段 | SDK 在本页根元素设置的值 | 用途 |
|---|---|---|
| `theme` | `data-sps-theme` | 明暗模式、图形重绘 |
| `fontSize` | `--sps-font-size` | 正文 |
| `uiSize`, `subSize`, `metaSize`, `codeSize` | `--sps-ui-size`, `--sps-sub-size`, `--sps-meta-size`, `--sps-code-size` | 控件、辅助文字、注解、等宽数值 |
| `colors` | `--sps-color-` 后接 `surface`, `text`, `muted`, `border`, `accent`, `wash`, `on-accent` | 表面、正文、次要文字、分隔线、强调、次级背景、强调色上的文字 |

SDK 只写表中的已知变量。旧版本、错误实例、非法尺寸或色值都不会覆盖上次完整快照。需要 Canvas 或 SVG 重排的插件可以在原来唯一的 `SPS.attach` 中提供同步回调 `appearanceChanged(appearance)`。初次收到有效设置及后续变化时回调一次。也能随时读取只读的 `SPS.appearance`。初始回调可能早于页面挂载完成，隐藏页面要在可见后重新测量容器。

```css
:root {
  font-size: var(--sps-font-size, 16px);
  color: var(--sps-color-text, #232427);
  background: var(--sps-color-surface, #fff);
}
:root[data-sps-theme="dark"] { color-scheme: dark; }
button, input { font-size: var(--sps-ui-size, 14px); }
```

界面变化仅使控件、表格和图形重新布局。不要调用 `SPS.changed`、`SPS.action` 或计算入口。保持未保存的编辑、选区、视口、工程版本和任务不变。屏幕配色和字号不改变文件内容或论文导出的尺寸与颜色。图内标签按字体实际尺寸计算，颜色保留样品和选区含义。

## 两个领域的同一接口

执行 `node docs/architecture/examples.mjs` 校验示例。专业字段仅存在于插件的参数或数据中。实际交付以独立包清单和 SDK 为准。

## 先做一个能装的插件

以 [Arrow Lab](../../sdk/examples/arrows/README.md) 为例。在开发目录里改它的副本，换上独立的标识和版本，写自己的界面、操作清单和计算入口。每个插件发布时内联自己验证过的 [v1.js](../../sdk/v1.js)。安装到已启动的 SPS 即可，不用修改或重新构建 SPS。宿主中不登记任何专业名称、文件扩展名或操作。

- `sps.json` 声明 `id, name, description, author, version, protocol, gui, worker, permissions, operations`。`gui` 和 `worker` 分别为 `index.html` 和 `run`。清单的 `input` 是给调用者读的参数说明对象，插件要在 `execute` 和计算入口按自身规则验证，不能依赖模型遵循说明。
- `index.html` 将脚本和样式内联。插件的按钮调用 `SPS.action(operation, params, files)`，`files` 是用户选择的 `File[]`。Agent 通过相同的操作标识进入同一个 `execute`。两边都要覆盖所有核心操作，包括人工应用的参数和未保存的选择。
- 每页只注册一次 `SPS.attach({snapshot, execute, saved, ready})`。必需的 `snapshot()` 返回 `{name, dirty, current, version}`。这里的 `current` 是简短工作状态，不能放结果数组。`version` 是工程版本整数。`ready` 和 `saved` 是可选回调。
- `execute(operation, params, ctx)` 可异步。`ctx.actor` 为 `human` 或 `agent`，其余字段有 `document, call, files, signal, run`。纯界面操作可直接执行。重计算调用 `await ctx.run(params, files, taskSignal)`，其中 `taskSignal` 可省略。每个子任务分别绑定取消信号。未经授权的文件、输出路径或模型配置不得塞入参数。
- `run` 在当前作业目录中读 `request.json`。`operation, params, files, instance, document, job` 分别是操作、参数、输入文件名列表和三种身份。列表中第 i 个文件的内容读 `input-i`，从零计数。写入 `response.json` 的顶层必须是 JSON 对象，随后进程退出。`ctx.run` 的结果仅供插件处理，插件自己生成给 Agent 的简短回执。当前计算单次上限 300 秒，工作进程返回文件最多 128 MiB，工作进程的临时文件随任务释放。
- `mode: "read"` 可以返回 `data`。每次 `JSON.stringify(data)` 最多 64,000 个 JavaScript 字符单元，表格和长数组分段交付。第一页给 `resultId`，后续页要求带上它。插件完成计算前再次检查工程、输入版本和取消信号。若结果过期，返回 `{ok:false, code:"stale", summary:"结果已更新，请从第一页重读"}`。SPS 不理解插件数据的依赖关系，版本有效性由插件验证。
- 用户确认新参数后调用 `SPS.changed(summary, true)`。只改变视区时可用 `SPS.state()` 或 `SPS.changed(summary, false)`。影响计算的修改必须作废过期任务，局部重算后更新依赖它的比较。宿主把有效变更发到运行中的同一轮 `turn/steer`。空闲时不发推理请求。下一轮从 `snapshot` 提供的最新状态继续。
- `open` 用于替换整个工程，`action` 用于在当前工程内修改。`save` 和 `export` 返回 `{ok:true, code:"ok", summary, version, name, output}`，`output` 是 `Blob`，`name` 是建议文件名。操作失败时不要先清除修改标记。只在 `saved(path, version)` 回调且版本仍相同时标记为已保存。导出不会触发该回调。用户不接受覆盖，或确认期间目标发生变化，原文件保持不变。

## 接入时必须验证什么

1. 检查清单、离线包、权限、操作编号与重启。先在空工作台安装，再在同一轮对话里查说明并调用。专业字段不得出现在宿主工具清单里。
2. 让人修改后不保存，再让 Agent 接手。在同一工程中用相同条件核对两条操作路径。取消、换工程、更新和卸载后禁止旧回执写回。
3. 注入迟到结果、跨版本翻页、进程异常、保存冲突和另一个窗口。检查数据不串、文件未误写、临时目录和进程释放。
4. 卸载后，工作台、旧对话和刷新页都不能重建专业视图。独立工程、原件和导出仍保留。重装后由插件校验文件协议和引擎兼容性。
5. 同一份安装包打开两个独立插件，验证初始字号、实时更新、隐藏工程、跨标签页、系统深浅色和旧版回退。字号 12、16、22 时检查窄窗、控件、表格、标注和滚动区。保留选区且不增加任务、文件写入或模型请求。

宿主只校验清单、身份、传输、权限和调用边界。清单通过不能证明图形界面和 Agent 具备等价的专业能力，需要上述真实操作验证。多个窗口的编辑互斥采用同源浏览器锁，覆盖同一浏览器配置内的标签页。不同浏览器配置之间不共享这把锁。上线前仍应核对包的来源和权限，目录校验值不能证明发布者身份。

## 可选的视图恢复

`view/1` 与外观握手独立，v1 旧插件无需更改。实现 `view()` 和 `restoreView(view)` 的插件可用新版 [SDK](../../sdk/v1.js) 请求协作。

1. `ready.capabilities` 声明 `view/1`。宿主以 `document` 传递当前工程身份。插件通过 `SPS.view()` 或正常 `state` 发送 `{type:'view',document,view}`。只接收当前实例、当前工程的事件。
2. 可保存的视图只含 `zoom`、`x`、`y` 这三个有界数值和 `selection`（最多 64 个稳定 UUID）。禁止传业务数据、任意文本、路径或凭据。未实现稳定标识的插件可把选择和参数保存在自己的专业格式中。
3. 写入正式项目布局须明确保存进度且存在合格的专业工程引用。私有恢复草稿可独立记录受限视图。重开时校验身份、代次与文件版本，再向声明 `mode=open` 且 ID 为 `open` 的操作交付本机文件。完成后可接收 `restoreView`。插件负责校验选区仍存在，只更新视图，不能重算、改脏标记或通知模型。
4. 保存进度时，插件需对 `saved(path, version)` 更新相同版本的状态。未确认或有并发编辑时保留现场。只导出不清除工程修改。协议兼容与操作凭据见[工作台](workbench.md)。

## 可选的本机恢复草稿

协议仍为 `sps/1`，无需改清单的协议范围。插件具备 `input` 和 `output` 权限，在同一个 [SPS.attach](../../sdk/v1.js) 中提供两个函数。SDK 只在二者都存在时声明 `ready.capabilities` 中的 `draft/1`。宿主随后通过原端口发送当前 `document` 身份。该能力和 `view/1`、`appearance/1` 分别协商。插件的业务格式、字节版本和兼容校验由插件自己定义。

| 方向 | 字段 | 语义 |
| --- | --- | --- |
| 宿主 → 插件 | `{type:'draft',instance,document,call,action:'capture',version}` | 调用 `draft({signal})`，返回非空 Blob 或对应 Promise，最大 128 MiB |
| 宿主 → 插件 | `{type:'draft',instance,document,call,action:'restore',version,data}` | `data` 为 Blob，`version` 为当前接收工程版本。准备一个干净实例，调用 `restoreDraft(data,{signal})` |
| 插件 → 宿主 | `{type:'draftReply',instance,document,call,result:{ok:true,version,output?}}` | 抓取时 `output` 为 Blob。恢复先发送新状态，再返回恢复后的版本。恢复成功必须保持 `dirty:true` |
| 任一操作失败 | `result:{ok:false}` | 保留上次成功副本。宿主超时 20 秒发送 `cancel`。匹配工程、实例、请求和当前版本后才接受结果，不把插件异常原文送给 Agent |

把下面的两个方法加入已有插件对象即可。示例中的 `model`、`revision`、`dirty` 是插件本身的状态，`validateProject` 和 `redraw` 由专业插件提供。可以参考[可运行的 Arrow Lab](../../sdk/examples/arrows/editor.js)。

```js
draft({ signal }) {
  signal.throwIfAborted()
  return new Blob([JSON.stringify({ schema: 1, model, revision })])
},
async restoreDraft(data, { signal }) {
  const before = revision
  const next = JSON.parse(await data.text())
  if (next.schema !== 1 || !Number.isSafeInteger(next.revision) || next.revision < 0)
    throw Error('不兼容的草稿')
  validateProject(next.model)
  signal.throwIfAborted()
  if (dirty || revision !== before) throw Error('工程已修改')
  model = next.model
  revision = next.revision
  dirty = true
  redraw()
}
```

- 生成草稿不得写正式文件、导出、改选择、清空未保存状态或触发计算。草稿通道没有目标路径、计算任务句柄、模型凭据或 `saved` 回调。编辑时正常发送 `SPS.changed` 并更新 `snapshot().version`。独立视图变化可用 `SPS.view()`。
- 插件在临时结构中解析和校验，确认没有交错修改、取消或换工程后再一次性替换。只有能够稳定恢复的选区、参数、视野和撤销历史才应序列化。排除临时文件句柄、访问令牌和运行中的计算。SDK 会再检查版本、当前工程、取消信号和恢复后的未保存标记。
- 对没有声明 `draft/1` 的旧插件，仅当具备输入输出、没有计算权限、明确声明无必填参数的 `save` 和 `open` 同名模式操作时，允许在纯 GUI 通道使用原生 Blob 往返。宿主不给出写盘目标，不创建计算操作凭据，不发送正式保存通知。只在空白实例中重新打开原生副本，由宿主维持未保存标记。有写盘副作用的保存命令不能作为抓取接口。
- 未获支持、返回无效内容或当前版本无法核对时，保留现有离开保护和最后完好副本。插件包变更后，恢复要求原包摘要一致。重新安装同一个包可再次核验。详见[写入和清理规则](workbench.md#本机恢复草稿)。
