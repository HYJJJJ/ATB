# 发布 RustDesk

ATB 通过 Git 仓库交付。克隆仓库后运行 `Start-ATB-Desktop.cmd`，脚本会检查当前分支的上游、更新源码并准备锁定依赖和 Electron。日常源码推送与 RustDesk 发行为两项操作。

手动运行 GitHub Actions 的 **RustDesk UDP-only release**，会从同一提交构建并发布两个独立资产：

- `ATB-RustDesk-<客户端版本>-udp-only-Windows-x64.exe`。双击运行。
- `ATB-RustDesk-<客户端版本>-udp-only-Linux-x64.deb`。在 x86_64、glibc 2.31 或更新的 Debian 系发行版上，用 `sudo apt install ./<文件名>.deb` 安装。

发行说明列出两个包的 SHA-256、对应源代码和补丁。GitHub 自动提供标签的源码压缩包。工作流使用包含客户端版本和源提交的 `rustdesk-v<客户端版本>-udp-only-<短提交>` 标签，历史发行继续可用。

客户端使用 Actions variables 中设定的 `ATB_RUSTDESK_ID_SERVER`、`ATB_RUSTDESK_RELAY_SERVER` 和 `ATB_RUSTDESK_PUBLIC_KEY` 作为公开连接默认值。Windows 在首次运行时初始化配置文件，Linux 从核心中的默认值读取，已有设置优先。远控会话使用 IPv4 或 IPv6 UDP/KCP 直连，设备注册和连接协商仍可使用 TCP。

## 本地验证

1. 在 Windows 使用 Node.js、Python 和 NSIS，运行 `python modules/rustdesk/tools/package-windows-client.py <makensis.exe> <输出目录>`。启动生成的 EXE 并传入 `/CHECKONLY`，校验 95 项运行文件及 UDP-only 构建标志。
2. 在 Ubuntu 20.04 x86_64 环境中准备工作流列出的依赖和 Rust 1.90.0。运行 `bash modules/rustdesk/tools/build-linux-client.sh <构建目录> <输出目录>`。脚本在固定的 RustDesk 核心上应用 `client-udp-only-1.5.3.patch.txt`，启用 `atb-udp-only`，并验证 Flutter 接口、运行时依赖及 glibc 兼容性。
3. 从干净的源码提交运行 `node scripts/release-atb.js manifest --output <输出目录>` 与 `node scripts/release-atb.js check --output <输出目录>`。清单和校验文件用于发布验证，包摘要写入发行说明。
