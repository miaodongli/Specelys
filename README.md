# Specelys · SPS 本机科研工作台

保护你的源数据安全，把你的时间还给真正的判断。

SPS 把项目、对话、研究记录和专业工作台放在同一个本机界面里。研究者可以直接操作插件，也可以委托 Agent 接着做。首次安装不包含专业插件、模型密钥或样例项目。

## 安装与启动

先安装对应架构的 [Node.js LTS](https://nodejs.org/)，推荐 24 LTS，最低 22.18。使用普通用户可写的 npm 全局目录。在终端运行下面两条命令。

```sh
npm install -g specelys
sps web
```

工作台只监听本机回环地址。浏览器没有自动打开时，用终端打印的地址访问，默认是 `http://127.0.0.1:6060/`。Windows 可以使用命令提示符，在限制 PowerShell 脚本的电脑上使用 `npm.cmd` 和 `sps.cmd`。安装版无需 Rust、Python、WSL、Docker、源码或全局 Codex。

| 系统和 Node 架构 | npm 自动安装的运行时 | 本机条件 |
|---|---|---|
| Windows x64 | `specelys-win32-x64` | 使用本机固定磁盘和可用的 Windows 访问控制、AppContainer、作业对象与 DPAPI。请勿将 WSL 或共享盘当作本机项目。 |
| Linux x64 | `specelys-linux-x64` | glibc ≥ 2.34、libgcc、procfs、允许非特权用户及挂载、网络命名空间。Ubuntu WSL 也走这条路径。 |
| macOS Apple Silicon | `specelys-darwin-arm64` | 使用原生 arm64 Node、可用的系统沙箱、登录钥匙串和本机文件系统。 |

主包固定三个可选依赖的精确版本，npm 按系统和 Node 架构取其中一个。安装时保留可选依赖。遇到报错先运行 `sps doctor`，检查文件完整性和本机计算隔离。系统限制阻止隔离时请换用满足条件的环境，保留系统防护设置。

## 第一次使用

1. 在「设置 → 模型」中添加自己的模型连接。SPS 自带锁定的 Codex Core 0.180.0，不会复用个人 Codex 登录。调用外部模型可能产生费用。
2. 从「工作台」独立开始，或选择项目。创建项目只需选择一个本机文件夹。工作台和研究记录也可以独立使用。
3. 从发布者下载对应系统的 **SPS 插件包**。在「插件 → 导入离线包」中选择文件，核实来源、版本、权限和 SHA-256 后安装。独立应用压缩包不能直接作为插件使用。也可以在对话中指定一个本机插件包，让 Agent 申请检查和安装。更新由用户发起。
4. 需要保留工程时主动保存。本机恢复草稿只用于意外关闭后的恢复。切换模型会接续本对话的有效上下文，文件、研究记录与派生字段仍分别核验。

科研原件、原始读数和可还原表示留在本机。模型能收到你输入的消息、授权的普通文件内容和符合规则的结果。不要将原始数据或密钥粘贴到消息、普通代码和说明文件里。

## 升级与卸载

先保存工作、结束任务，再操作安装包。在另一个终端运行 `sps status` 查看状态。升级前运行 `sps stop`，然后运行 `npm install -g specelys@latest`。卸载使用 `npm uninstall -g specelys`。项目文件、用户目录下的 `.specelys`、已安装插件和本机记录独立于 npm 包。Windows 与 WSL 各用自己的用户目录，不自动迁移。

[安装与排错](https://github.com/miaodongli/Specelys/blob/main/docs/usage.md) · [平台架构](https://github.com/miaodongli/Specelys/blob/main/docs/architecture/platform.md) · [数据保护](https://github.com/miaodongli/Specelys/blob/main/docs/architecture/project-privacy.md) · [插件 SDK](https://github.com/miaodongli/Specelys/tree/main/sdk) · [Apache-2.0](https://github.com/miaodongli/Specelys/blob/main/LICENSE)
