# ATB RustDesk · 开发接续

2026-12-28 Intel Mac 构建优先。上一轮 x86_64 Flutter 通过 173 项、跳过 1 项，Rust 的 FFmpeg VideoToolbox 链接缺少 Apple Clang 运行库符号。Intel 构建脚本增加本架构的 Clang 运行库和符号检查，保留硬件编解码和原 macOS 链接参数；修复待原生运行器与 DMG 校验。上轮 arm64 DMG 已通过原生架构、签名、版本和磁盘映像验证。现用旧界面、UDP-only 连接及默认 40 画质、60 FPS 目标、H.265 优先、I420 沿用。Mac ↔ Windows 远控待实机检验。

2026-12-15 修复 Windows UDP-only 便携版在新窗口启动后旧窗口挂起退出时，接收远控后台未接管的问题。复用后台的窗口持续监听原 IPC，断开后重新检查并沿用原有用户态后台启动逻辑。Windows 回归测试使用独立 IPC 和本机 UDP 注册服务器，验证旧后台退出后重新注册，收到注册回复才进入就绪。

2026-12-15 处理 UDP-only 重连在收到 RDP? 后仍未得到 RDP! 的问题。UDP socket 在打洞期间保持未连接，允许向相同 IP 下实际观察到的端口回复和探测。控制端收到对应随机事务 ID 的确认后锁定端口，被控端将首个 KCP SYN 交给 KCP。Windows IPv4/IPv6 实际端口与登记端口不一致的回环回归、打洞期限及 UDP-only 的 TCP/中继禁用测试通过。ATB 发布补丁包含本次改动。公网复连需要实机确认。

2026-12-01。该分支专门维护 ATB 的 RustDesk Windows 客户端。ATB 平台在同一 GitHub 仓库的 main 分支维护，两个产品单独打标签和发布。

当前核心版本：1.5.3-atb.p2p1。上游95cca3f、hbb_common fae47e0、生成桥来源及工具链详见 BUILDING.md。公共库已完整放在libs/hbb_common，生成桥已加入源码，不依赖本机未公开文件。

2026-12-10 增加可选构建功能 `atb-udp-only`。控制端只接受 UDP/KCP 数据通道，保留 ID 协商，UDP 失败时提示错误。带有效 UDP 候选的请求允许绕过基于 TCP 的对称 NAT 判断，保留代理和强制中继策略。常规构建使用原有行为。Windows 构建命令见 BUILDING.md。

2026-12-11 复查仅 UDP 构建的控制端路径，KCP 握手使用正常连接超时，避免基于 TCP 的 NAT 分类将其缩短到一秒。控制端有明确代理或强制中继设置时返回连接错误，避免直接 UDP 绕过策略。Windows 依赖编译已使用 Ninja 1.13.2 和本机 Git 提供的 Perl 5.42.2 越过下载故障。

2026-12-11 Windows UDP-only 候选版已构建，工具链为 Rust 1.90.0 MSVC、libclang 17.0.6、固定 vcpkg，release 配置使用 ThinLTO 和 8 个 codegen units。核心 DLL SHA256 `07a21c5b9c53469670b7112dec10d2b281bea422ac23f91ebf36591033a1b224`。复用 94 个已校验的 Windows 运行文件，346 个 DLL 导出对比和加载烟测通过。ATB 主项目 `exports/rustdesk/ATB-RustDesk-UDP-only-Windows-x64.exe` 使用独立 `1.5.3-atb.p2p1-udp-only` 展开目录，EXE SHA256 `2aa1c6a679d1d89d149e50cac376180fe5327ba186a928e7377ef1de0c49a325`。中文空格路径下 `/CHECKONLY`、95 项运行文件检查和 runner `--version` 通过。内置旧包和运行中的控制端未替换，实际两机公网连接待验收。

Windows release 的 `atb_udp_only_tests`（3 项）和 `kcp_stream::tests`（2 项）通过，日志在主项目 `test-results/rustdesk-windows-udp-only/cargo-test.log`。

2026-12-08 启动器修订 3 修正便携冷启动。旧版传入 `--no-server`，缺少已有 IPC 时一直等待，客户端无法向 ID 服务器注册。新版沿用 RustDesk 默认启动路径，并等待主窗口可见后再允许 ATB 派发连接命令。已有同路径窗口继续由原进程恢复。ATB 主仓库合并并发的打开和连接启动。此次本地构建重用原版 95 项运行文件，公开 launcher2 发行保留。修订 3 项目内置包使用 `package-one-click.py --local-build` 生成，元数据的 `packagingCommit` 为空并记录启动器 SHA256。

2026-12-01启动器修订2已按用户“重新上传”要求正式发布：源码/打包提交8d9e7ac790379f548547cffe1bf19572a179e841，独立标签rustdesk-v1.5.3-atb.p2p1-launcher2，发布地址https://github.com/HYJJJJ/ATB/releases/tag/rustdesk-v1.5.3-atb.p2p1-launcher2。五项公开资产为EXE、程序ZIP、同提交完整source.zip、SHA256SUMS.txt和release-manifest.json；EXE 23,440,352字节/SHA256 5a571ff2e0420e1837fae30203cd969f63319e94cf42b30f5d2a7e9a19d9ebd5。正式EXE中文空格路径/CHECKONLY、95项运行文件/原版一致性、DLL同步烟测、版本及1165项源码Git blob校验通过，三项恢复及四项包校验重新通过。发布前草稿和发布后GitHub五资产大小/摘要、分支及标签提交均核对，主项目证据test-results/rustdesk-client-build/{launcher2-release-validation,github-launcher2-draft,github-launcher2-published}.json。旧发行/旧标签保留，平台latest仍v0.8.0。实际另一台控制端托盘点击/公网媒体验收未重做；现用远控、服务、配置、服务器未动。后续本段接续文档提交不改变发行资产对应的8d9e7ac。

2026-12-01启动器修订2已实现并验证：用户报告关闭后无托盘、再次双击EXE只提示运行中。根因是便携运行不满足上游自动托盘条件，而NSIS和PS双层FindWindow直接拒绝隐藏窗口。Start-ATB-RustDesk.ps1恢复同路径且校验过核心的窗口、请求原生--tray；NSIS在展开前使用临时启动器ResumeOnly探测，保留不同目录旧版拒绝。隔离真实Win32隐藏窗口先RED复现旧错误，最终PS恢复/托盘请求、完整NSIS EXE恢复且运行文件未覆盖、不同客户端保护三项通过，原4项包校验通过。测试途中发现NSIS插件目录native System.dll干扰PS5 C#编译，已将预检工作目录移至TEMP；诊断插桩已移除。托盘请求使用夹具记录，不冒称另一台控制端真实图标点击/公网验收。仅启动器、封装及使用说明变动；本地程序/完整工作区源码快照及摘要位于ATB主项目exports/ATB-RustDesk-launcher2-20261201，以该目录清单和独立成品校验证据为准，该工作区快照不是正式发行。随后已从干净公开提交生成正式包并上传，以顶部修订2正式发布记录为准。核心/配置/现用远控/服务器未改。

2026-12-01 EXE延迟反馈已定位：用户确认控制端须重新开启UDP打洞和IPv6 P2P；开启并重连后，被控端实测8秒IPv6 UDP持续双向传输、TCP中继媒体消失。原测试包与正式ZIP的95个运行文件摘要完全一致，不能归因压缩封装或核心降级。尚未查明对端开关需要重新设置的具体来源，未修改产品或启动默认值，不应每次启动覆盖用户显式关闭选项。最终显示延迟/FPS仍需实测；本轮无提交、打包、上传或服务器变更。

2026-12-01用户追加的单文件EXE已补充发布到原正式Release：新增atb/windows/one-click.nsi与tools/package-one-click.py，严格核验原公开ZIP再封装；普通双击在用户LocalAppData展开、隐藏调用既有校验启动器，失败弹窗，旧窗口存在时提示退出，保留原服务。打包提交3467784b81a7e64a3a8634542fd1009f733107e7，EXE 23,439,829字节/SHA256 10068f4b5087ab0cebce4ccf7a244851d218e4e7a742b2dcb59a82410a4748e7。正式EXE在中文/空格路径实际/CHECKONLY、95运行文件摘要、版本及展开DLL实载通过；完整-exe-source.zip的1164项源码与打包提交逐字节匹配。Release六项资产大小/服务器SHA256均核对通过，清单单独标明packagingCommit；原核心、原ZIP及既有标签保持，平台latest仍v0.8.0。未重新做GUI/公网验收，具体资产以Release为准。

用户要求保留原生关闭行为：本次不修改Flutter/核心/窗口生命周期；核对tabbar_widget.dart的主窗口onWindowClose调用windowManager.hide()，客户端后台保留，最小化另调用原生逻辑。既有托盘和远控会话窗口行为保持；没有为本次验收关闭现用远控窗口。

核心变化只有两层选择器直连优先、补齐既有同步桥导出、区分修改版版本号；三份完整补丁在patches/。源码与已构建的核心逐项比对，无实质差异（生成桥文件仅换行不同）。不把官方运行器和Flutter资产误称为本分支完整重建。

源码选择器19/19、Windows KCP回环2/2、启动器4项、346导出及实际DLL同步调用/版本通过。2026-12-01真实IPv6 UDP媒体连接超过六分钟，中继媒体消失，H265编码采样42–58FPS；控制端显示FPS/端到端延迟/音频/IPv4UDP未专项验收。详见VALIDATION.md，不把模拟测试替代公网验收。

程序包采用已验证的DLL e9415bc16610ee26fc7905677c675dcdd8319149238c61ecd3c91be25a46d24f，便携启动器不覆盖安装、不重启服务；继续原Windows用户配置，公开包不内置私人服务地址或Key。仅作为控制端使用时无需更换被控端服务。

迭代前读取本文件和根AGENTS.md，检查git状态；每次实质修改同步本文件及相关验证。未经用户明确要求不提交/上传/发布；发布按RELEASING.md同时交付程序、同提交源码、校验和、清单。不要上传用户配置、日志、凭据、证书或项目私有维护记录。

后续重点：更多网络/重连验收、质量监视器的真实延迟与显示FPS；ATB平台纯UDP会话上传暂停联动另行实现。保持有限直连优先与可用中继回退，不擅自改成强制直连。
