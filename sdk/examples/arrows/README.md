# Arrow Lab · SPS 插件范例

这个独立示例用于检验完整的 GUI 和 Agent 接口。可以用鼠标绘制、移动、选中、反转和测量箭头，保存后也能重开。反转选区的用例参考 GhostPen，示例不依赖它。该目录不在 SPS 安装包内。

在 Ubuntu 的 SPS 源码根目录执行下面的命令。需要 Bash、C 编译器、GNU tar 和 gzip。

```sh
bash sdk/examples/arrows/build.sh dist
python3 sdk/catalog.py --output sdk/examples/arrows/dist/catalog.json sdk/examples/arrows/dist/arrows-1.0.0.tar.gz
```

在「插件」中用「导入离线包」选择 `dist/arrows-1.0.0.tar.gz`，或将 `SPS_PLUGIN_CATALOG` 指向刚生成的目录文件后从新启动的服务中安装。目录里的安装包与目录文件放在一起。示例不写入日常插件市场。

先读 `sps.json` 中的操作，再看 `editor.js` 里调用 `SPS.attach` 的位置。`geometry.c` 演示把计算移到隔离进程。浏览器端与工作进程通过宿主传递数据。

## 外观

本示例把已验证的 SDK 随页面打包。见 `layout.html` 中的 `--sps-ui-size`、`--sps-color-surface` 和 `data-sps-theme`。本地后备值兼容只支持基础 v1 的宿主。箭头坐标、选区和保存内容独立于当前字号。完整契约见[外观同步](../../../docs/architecture/protocol-v1.md#外观同步)。

## 验收

手动画两支箭头，移动并选中第一支，不保存。让 Agent 反转当前选中项，检查只交换其首尾，第二支不动。切换对话后仍有同一个选区。另一个标签页不允许重复编辑。卸载后旧调用返回 `plugin_missing`。

`browser.mjs` 自动执行上述场景。Windows 端用 Node 和 Chrome，将 `SPS_PLAYWRIGHT` 指到本机 Playwright 模块目录，`SPS_CLI` 指到 Ubuntu 中已安装的 sps 绝对路径。执行 `node.exe sdk/examples/arrows/browser.mjs --installed`。可通过 `SPS_ARROW_ARCHIVE` 指定其他 Windows 可读的归档路径。测试使用临时 HOME 和回环模型替身。
