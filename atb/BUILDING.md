# 构建与来源

## 固定来源

| 组件 | 固定版本 / 提交 |
| --- | --- |
| RustDesk 客户端源码 | `95cca3f661f635b3cc85c04935fe8d96d8f432ef` |
| hbb_common | `fae47e024dd83cef6aaecde0aa7d11731df11649`，完整放入 `libs/hbb_common` |
| Rust / Cargo | 1.90.0，Windows x64 MSVC |
| vcpkg | `9e593bb18ea69cc5095e012465dcd675a822ed0d` |
| C++ 工具链 | Visual Studio 2022 C++、LLVM / libclang 17.0.3 |
| 功能 | `flutter,hwcodec,vram` |
| Flutter Rust Bridge | 1.80.1，生成源码已包含 |

RustDesk 原始源码 SHA256：`329aea9de707b3a8ed82167753997abc380b5fec45e3c11a338dbebfbdf484c6`。
hbb_common 原始源码 SHA256：`25dde1ec04632a88b91218d362d45e4bbc89c1bfb1fe235b0534d66e249fe2f5`。

桥接生成文件来自上游工作流 artifact `15352688211`，提交 `e401af41a13ea6da05cf7315816611059c4561e2`；归档 SHA256 `ba0ade77a8e3f7def0b1fa89e2c9325b0355293283d9cd344a7524159fc80446`。该生成物与固定客户端源码不是同一提交，已核对相关 FFI 接口并补回遗漏的同步 SELinux 查询导出。对应生成源码随本分支提供，不需要重新运行 codegen。

## 构建 Windows 核心

1. 安装 Rust 1.90.0、Visual Studio 2022 的 C++ 组件，以及 libclang 17.0.3。
2. 将 vcpkg 切到上表提交，按根目录 `vcpkg.json` 安装依赖；使用 `x64-windows-static` target / host triplet、`res/vcpkg` 中的 overlay ports / triplets。
3. 在 x64 Native Tools 开发终端中配置环境，路径按本机安装位置填写：

```powershell
$env:VCPKG_ROOT = 'D:\tools\vcpkg'
$env:VCPKG_INSTALLED_ROOT = "$env:VCPKG_ROOT\installed"
$env:LIBCLANG_PATH = 'D:\tools\LLVM\bin'
cargo build --locked --release --lib --features flutter,hwcodec,vram --target x86_64-pc-windows-msvc
```

产物为 `target/x86_64-pc-windows-msvc/release/librustdesk.dll`。完整 Flutter 界面构建方式见 `README.upstream.md` 和 `atb/upstream-workflows/` 的固定上游流程。

仅 UDP 的 Windows 核心使用同一命令，将功能列表改为 `flutter,hwcodec,vram,atb-udp-only`。通过设备 ID 发起会话时，仅接受 IPv4 或 IPv6 UDP/KCP 直连。设备注册和连接协商仍可使用 TCP。UDP 无法建立时，客户端提示连接失败。若旧被控端仍因自身的 TCP NAT 分类拒绝 IPv4 UDP，可在被控端使用同一构建再测试。普通构建使用原有功能列表。

本次 Windows 发行复用官方 `1.5.3+71` 的原生运行器和 Flutter 资源，仅重编 Rust 核心；并非本分支重新构建整个 Flutter UI。资源的逐文件摘要见 `atb/runtime-reference.json`。对应 Flutter UI、原生运行器源码均在本分支；运行时第三方许可见包中 `client/data/flutter_assets/NOTICES.Z`。

## 构建 macOS 测试版

使用 Mac 的原生架构终端和完整 Xcode。Apple Silicon 使用 Flutter 3.44.9 和 ScreenCaptureKit，Intel 使用 Flutter 3.24.5。两者用 Rust 1.90.0、固定 vcpkg 基线和原有 Flutter 界面。与 ATB 当前内置 Windows 客户端一样启用 `atb-udp-only`，通过设备 ID 发起的会话只接受 IPv4 或 IPv6 UDP/KCP 直连，设备注册和协商仍可使用 TCP 信令。新连接默认自定义画质 40、目标 60 FPS、H.265 优先和 I420。保存过的画面设置继续优先，实际编码取决于双方能力。

1. 准备独立源码目录及专用 Flutter SDK。脚本按原生架构应用上游的 Flutter 兼容补丁，Apple Silicon 构建还会选择 CocoaPods。
2. 确认 `xcodebuild -version` 可用，把对应 Flutter SDK 的 `bin` 加进 `PATH` 并安装 CocoaPods、NASM 2.16.03、Rustup 和以下 Homebrew 依赖。

   ```sh
   brew install llvm gnu-sed autoconf automake libtool pkg-config cmake ninja
   rustup toolchain install 1.90.0
   ```

3. 在源码根目录运行下面的命令。

   ```sh
   bash atb/tools/build-macos.sh "$HOME/Desktop/ATB-RustDesk-build"
   ```

脚本执行 Flutter 测试及原生 P2P 选择器、KCP 回环测试，构建完整 `.app`，检查架构和版本后输出 `.dmg` 及 SHA-256。DMG 内的应用使用临时签名，未经过 Developer ID 签名和 Apple 公证。自建 ID／中继地址和 Key 通过客户端的网络设置录入。

`.github/workflows/atb-macos-build.yml` 使用两个原生 GitHub Actions 运行器，可在专门的 `atb-macos-build/*` 分支构建。产物在对应 Actions 运行页保留 14 天。Mac 实机验收涵盖启动、连接 Windows、质量监视器的 UDP 直连状态和实际画面。Mac 作为被控端时再检查 macOS 的屏幕录制和辅助功能授权。

## 测试

运行实际源码内的选择器优先窗口和原生 UDP/KCP 回环测试：

```powershell
cargo test --locked --release --lib --features flutter,hwcodec,vram --target x86_64-pc-windows-msvc webrtc_race_tests
cargo test --locked --release --lib --features flutter,hwcodec,vram --target x86_64-pc-windows-msvc kcp_stream::tests
```

`atb/test/client-race.rs` 与 `atb/tools/verify-client-race.py` 保留提取真实两层选择器的七项缺陷回归。脚本需未修改的固定原始 `client.rs`、依赖锁文件、新输出目录，以及本分支 `atb/patches/client-p2p-preference-1.5.3.patch.txt`；使用 Rustup 1.90.0 和已缓存的依赖运行。补丁后三项原版失败均通过，连同上游优先窗口测试共 19 项。它是定时 future 回归，不能代替两台设备公网媒体验收。

## 打包

在干净的已提交源码目录中，把上述 DLL 和通过参考摘要校验的官方运行资源交给：

```powershell
python atb/tools/package-windows.py --runtime 'D:\official-runtime' --dll 'target\x86_64-pc-windows-msvc\release\librustdesk.dll' --output 'D:\releases\new-release'
```

输出目录必须不存在。脚本只复制公开参考清单中的运行文件，生成版本 / 源码提交 / 逐文件摘要；不会复制用户配置、服务凭据或日志。重新编译的 DLL 摘要可以因环境或构建时间变化，包会记录其实际摘要；本次正式资产使用已实机验证的原始补丁 DLL。

## 单文件一键 EXE

在已提交的干净源码中，用 NSIS 3（本次使用 3.04 / electron-builder 分发 3.0.4.1）的 `Bin/makensis.exe` 封装已核验的 Windows ZIP：

```powershell
python atb/tools/package-one-click.py --package 'D:\releases\ATB-RustDesk-1.5.3-atb.p2p1-Windows-x64.zip' --package-sha256 '9d1dec975f722d28ea4731250359930abc0f0141efeceef497d60dca6cf8db40' --makensis 'D:\tools\nsis\Bin\makensis.exe' --output 'D:\releases\ATB-RustDesk-1.5.3-atb.p2p1-Windows-x64.exe'
```

构建器检查 ZIP 整体摘要、完整的公开文件白名单及 95 项运行文件摘要，将原包与 NSIS 许可放进 EXE；不重编远控核心。双击后在当前用户 LocalAppData 展开，隐藏调用既有 PowerShell 校验启动器，错误弹窗显示。NSIS 封装源码在 `atb/windows/one-click.nsi`。

构建验证可运行 EXE 的 `/CHECKONLY` 模式：仅展开并运行原启动器的校验分支，不打开客户端。若指定 NSIS `/D=` 测试目录，它必须放在命令行末尾，路径不用引号。这是开发者验收选项，普通用户只需双击 EXE。

补充 EXE 的 `one-click-build.json` 分别记录打包提交与原核心源码提交。当前 Release 原标签和原 ZIP 保持；新增的完整 `-exe-source.zip` 提供该打包提交全部源码，清单分别标明两者，不能将打包提交误称为重编核心。
