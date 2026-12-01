# ATB RustDesk

**All The Best 的 Windows 远程桌面客户端 · IPv6 / UDP 直连优先**

基于 RustDesk 的社区修改版，针对“中继先就绪，导致已响应的 UDP / IPv6 直连尝试被过早取消”进行修复。保留原有认证、加密、硬件编解码与中继回退，适合使用自建 RustDesk 服务的个人远控场景。

**当前正式版：`1.5.3-atb.p2p1` · 启动器修订 2 · Windows 10 / 11 x64**

[下载正式版](https://github.com/HYJJJJ/ATB/releases/tag/rustdesk-v1.5.3-atb.p2p1-launcher2) · [使用说明](atb/USER-GUIDE.md) · [构建源码](atb/BUILDING.md) · [验证记录](atb/VALIDATION.md) · [上游 RustDesk](https://github.com/rustdesk/rustdesk)

## 改进了什么

| 能力 | 行为 |
| --- | --- |
| 直连优先 | 修复外层 TCP 回退与内层 IPv6 / 中继竞争，让可用直连有机会完成握手 |
| 有限等待 | 默认使用现有 2.5 秒优先窗口，直连失败后采用可用中继 |
| 硬件编码 | 保留 H.264 / H.265、硬件编解码与 VRAM 功能 |
| 便携运行 | 解压后启动，校验运行文件与实际加载的核心 |
| 配置沿用 | 支持同一 Windows 用户原有服务器及设备配置 |
| 开源交付 | 完整客户端源码、固定公共库、生成桥接文件与构建 / 打包说明 |

## 开始使用

1. 在 Release 中下载 `ATB-RustDesk-1.5.3-atb.p2p1-Windows-x64.exe`。
2. 在**发起远控的电脑**从托盘退出旧 RustDesk 窗口，然后双击 EXE，自动展开并启动，无需命令行。
3. 首次使用时填写自己的 ID 服务器、中继服务器和 Key；启用 UDP 打洞、IPv6 P2P，关闭强制中继。
4. 按原设备 ID 和密码连接。被控电脑保持原 RustDesk 服务运行。

EXE 无需管理员权限，运行文件放在当前用户的 `%LOCALAPPDATA%\ATB\RustDesk\1.5.3-atb.p2p1`，以后继续双击下载的 EXE 即可。也可下载原有 ZIP，解压后双击 `Start-ATB-RustDesk.cmd`。两种包使用相同的远控核心。

启动器修订 2 补齐便携版原生托盘启动，主窗口关闭后可从通知区恢复，也可再次双击 EXE 唤起原窗口。恢复时保留原进程和远控连接，不覆盖正在使用的运行文件；远控核心和用户的 UDP / IPv6 设置保持原样。

服务器配置不内置在公开包中。自建服务也需支持客户端的 UDP / IPv6 候选信令；本次实机使用的 OSS 服务端兼容补丁位于 `atb/server/`。客户端不能代替服务商 NAT 映射或让任意网络必然直连。

## 实机结果

2026-12-01，两台 Windows 使用本版核心建立了真实 IPv6 UDP / KCP 连接，持续超过六分钟，TCP 中继媒体连接消失。H.265 / 1920×1080 的被控端硬件编码采样为 **42–58 FPS**。

这是已验证网络中的结果；控制端实际显示帧率、端到端延迟、IPv4 UDP 与其他网络组合未据此宣称全部通过。详细方法和边界见 [验证记录](atb/VALIDATION.md)。

## 分支结构

```text
src/                  RustDesk 客户端与直连选择器修复
flutter/              Flutter 界面和原生运行器源码
libs/hbb_common/      固定公共库完整源码
atb/patches/          对固定上游的三份修改补丁
atb/server/           可选自建 OSS 信令兼容补丁与构建脚本
atb/tools/            构建核验、回归和 Windows 打包工具
atb/upstream-workflows/ 上游构建流程参考，未作为此分支自动发布任务启用
```

GitHub 的 `ATB_Rustdesk` 分支用于本客户端版本迭代，`main` 继续用于 ATB 管理平台。每个正式版本同时提供程序包、同提交源码 ZIP、校验摘要和发布清单。

## 许可

基于 [RustDesk](https://github.com/rustdesk/rustdesk)，遵循 [GNU AGPL-3.0](LICENCE)，保留原作者版权。该版本由 ATB 项目维护，**不是 RustDesk 官方发行版**。依赖和运行资产说明见 [第三方许可](atb/THIRD-PARTY-NOTICES.md)。
