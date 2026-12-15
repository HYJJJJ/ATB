# 使用 ATB RustDesk

适用 Windows 10 / 11 x64。版本：`1.5.3-atb.p2p1`。

1. 下载 Windows x64 EXE；也可下载 ZIP 并完整解压到一个独立文件夹。
2. 在**发起远控的电脑**从托盘退出原 RustDesk 窗口。被控电脑保持原服务运行。
3. 双击 EXE，自动展开并打开客户端；ZIP 用户双击 `Start-ATB-RustDesk.cmd`。启动器校验运行文件并确认加载了本版核心。
4. 首次使用时，在 RustDesk 的网络设置中填写自己的 ID 服务器、中继服务器和 Key。已有同一 Windows 用户的 RustDesk 配置通常会继续使用。
5. 设置 → 通用 → 连接，启用 UDP 打洞、IPv6 P2P；需要优先直连时关闭“强制中继”。
6. 输入原设备 ID 和访问密码连接。

连接采用有限的直连优先窗口。直连失败会回退到可用中继，不能保证所有网络条件都可打通。

## 画质设置

在**控制端的远控窗口**设置 H.265、自定义 FPS 60、画质约 40–50。设备不支持时使用自动或 H.264。静止桌面的编码帧率可以降低，以质量监视器中的实际画面、延迟和带宽为准。

不要将被控端编码采样当作控制端显示帧率。直连解决服务器中继路径限制，屏幕刷新、采集、编码、解码和两端网络仍影响体验。

## 启动与回退

以后继续双击 EXE（ZIP 用户使用 `Start-ATB-RustDesk.cmd`）。启动器会恢复本包已经运行的主窗口，并保留原进程和远控连接。遇到其他目录的 RustDesk 窗口会提示退出。修订 3 冷启动采用 RustDesk 默认流程，已有后台服务时会尝试连接，无服务时会启动用户态后台组件。升级时如果旧窗口仍在运行，待远控结束后从托盘彻底退出，再打开新版。

EXE 不显示命令窗口，失败时通过弹窗提示。它将运行文件展开到 `%LOCALAPPDATA%\ATB\RustDesk\1.5.3-atb.p2p1`，不需要管理员权限，不添加自启、桌面快捷方式或新的 Windows 服务。版本、启动记录及许可文件均可在该文件夹查看；`one-click-build.json` 另外记录 EXE 打包源码提交及原始 ZIP 摘要。

主窗口的关闭按钮沿用原生 RustDesk 行为：隐藏窗口并在后台保留客户端；最小化按钮将窗口缩到任务栏。启动器会请求启动原生托盘（已有托盘时不重复创建），关闭后可从系统通知区域重新打开，也可再次双击 EXE。Windows 可能将通知图标收在右下角的折叠区。远控会话窗口的关闭与确认逻辑保留原生实现。

本包是便携客户端，不安装或替换 Windows 服务。被控电脑当前仍由原 RustDesk 服务承载；不要为更换控制端而卸载被控端服务。退出本版后可重新打开原安装版回退。

## 校验与诊断

下载文件摘要见同一 Release 的 `SHA256SUMS.txt`。本地校验解压内容：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\Start-ATB-RustDesk.ps1 -CheckOnly
```

只读诊断会把版本摘要、近期连接事件和选项写到指定路径，不包含原始日志、设备 ID、IP、密码或私钥：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\Inspect-P2P.ps1 -OutputPath .\ATB-RustDesk-report.json
```

`P2P-build.json` 记录本包的版本、源码提交和运行文件摘要。`ATB-P2P-startup.json` 只说明本次成功加载核心；其 `realP2PVerified=false` 表示启动器不能证明本次网络会话已直连，实际传输仍需会话日志或质量监视器确认。
