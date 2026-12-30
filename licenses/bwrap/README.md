# Bubblewrap 的对应源代码

Linux 运行时包含上游发布的独立 Bubblewrap 可执行文件。原版 C 源码、头文件、Rust 入口和构建脚本来自 [OpenAI Codex 的同一次提交](https://github.com/openai/codex/tree/cc8ab2ea5654c15673ca3095fee461c88429a0c3/codex-rs/bwrap)。逐项摘要见 sources.json。许可正文见运行时的 vendor/licenses/bubblewrap-LICENSE 和 vendor/licenses/LICENSE。libcap 2.75 依 BSD 三条款分发，另附 musl 的声明。

发行包中的 bwrap-source/codex-rs 目录保留上游 bwrap 和 vendor/bubblewrap 两棵源树中参与构建的文件。外层 Cargo.toml 和 Cargo.lock 是为独立重建整理的最小工作区，保留上游的版本、编译版次和所用依赖版本。完整的上游构建环境见 [工具链脚本](https://github.com/openai/codex/blob/cc8ab2ea5654c15673ca3095fee461c88429a0c3/.github/scripts/install-musl-build-tools.sh)。

在 Linux x64 准备 Rust 2024 工具链、C 编译器、pkg-config 和 libcap 开发文件。在 bwrap-source/codex-rs 下执行 `cargo build --locked --release -p codex-bwrap`，所得文件在 target/release/bwrap。要使用 musl 目标时需要对应的编译工具链及该目标的 libcap。独立重建允许更换源码和重新链接，不保证构建出的字节与上游相同。SPS 正式运行时校验原发布文件的摘要。研究者正常安装和使用 SPS 不需要构建这些文件。
