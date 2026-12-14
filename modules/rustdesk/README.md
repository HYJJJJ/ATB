# RustDesk 模块

本目录是 ATB 的完整 RustDesk 接入模块，包含页面、API、桌面启动适配和测试。远控由 RustDesk 原生客户端执行。源码仓库和 full 包都携带 `runtime/ATB-RustDesk.exe`，点击“打开客户端”或“连接设备”会校验并启动固定的 ATB 修订版，无需另装官方版或首次联网下载。

2026-12-01实机：另提供1.5.3-atb.p2p1便携测试客户端，配合既有hbbs候选补丁，已验证真实IPv6 UDP/KCP媒体直连持续超过6分钟，TCP中继媒体连接消失。H265被控端编码采样42–58FPS；未测量控制端显示FPS、最终延迟、音频或IPv4UDP。继续使用便携启动器才能应用该客户端修复，原官方安装保持可回退；包和证据见docs/2026-12-01-udp-p2p-design.md，不等于已发布ATB新版。

从项目根目录使用 `Start-ATB.cmd` 或 `Start-ATB-Desktop.cmd` 启动平台，再从工作台进入本模块。

## 配置

平台 `SharedSettings` 的 `server` 分组提供 `publicHost` 和 `rustdesk: {idPort,relayPort,natPort,publicKey,deployedVersion}`。所有端口均指向用户实际配置的公网映射，不假设连续端口。`publicHost` 由平台通用设置维护，RustDesk 页面管理端口和公钥。保存只更新上述三个端口及公钥，保留部署版本与其他共享字段，不会修改服务器防火墙、NAT 或进程。

`GET /api/rustdesk/config`、`GET /api/rustdesk/status`、`GET /api/rustdesk/export` 复用平台会话。`POST /api/rustdesk/config` 额外要求管理员、相同来源、JSON，验证整数端口与 Ed25519 公钥，并拒绝其他字段。公开资源完全由 manifest 白名单提供；本模块不提供文件浏览、任意下载路径或执行命令接口。

三项连接字段齐全时，「复制全部字段」生成 RustDesk「导入服务器配置」支持的 JSON，导入后 API 服务器字段留空。单项「复制」提供字段原值。下载的公开配置 JSON 用于留存。两端需在 RustDesk 中配置 ID 服务器、中继服务器和 Key。SSH 密码及私钥不进入模块。永久访问密码在 RustDesk 的安全设置中管理。

在登录 Windows 桌面版后，如果 ATB 共享配置未填齐，独立模块页和嵌入 DSH 的远控页都会显示当前 Windows 用户的 RustDesk 配置，并标出来源。ATB 只读本机 ID 服务器、中继服务器、公钥和接收远控开关。共享编辑、JSON 下载与健康检查使用平台共享配置。

## NAT 与健康检查限制

RustDesk 1.5.3 官方源码 `src/common.rs` 的 `test_nat_type_` 从 ID 服务地址派生 NAT 测试地址：`increase_port(&server1, -1)`。因此标准客户端使用 `idPort - 1`，不能通过三个连接字段单独指定另一个 NAT 测试端口。模块将已配置的 `natPort` 与派生端口比较，在不一致时给出提示。该提示只说明 NAT 检测端口不兼容，不将其作为远控不可用的判定；可先使用已配置的 ID 与中继服务进行实际远控验证。若需恢复 NAT 检测，应在服务器网络面板提供相应公网映射；只改 ATB 的端口数值不会创建实际映射。

健康检查仅从运行 ATB 的主机向共享设置中的固定公开主机、端口发起 TCP 连接，超时 1.8 秒，缓存 10 秒。NAT 检测字段缺失会显示未连通；没有完整配置不会探测。检查不验证 UDP、注册协议、密钥握手或完整远控。服务器不支持公网回环时，检查可能失败而外部网络可达，须在另一网络的两台客户端实际验证。`remoteSessionVerified` 与 `udpVerified` 固定为 false。

## Windows 桌面

适配通过 `atbDesktop.invokeModule('rustdesk', action, options)` 提供 `status`、`open`、`connect`。核心负责受信窗口、主 frame 与来源校验。内置 Windows 客户端 `1.5.3-atb.p2p1-udp-only` 使用 launcher3，在当前用户 LocalAppData 的独立目录展开并校验运行文件，读取现有用户配置。冷启动走 RustDesk 原生流程，有需要时会启动用户态后台组件。并发的「打开客户端」和「连接设备」共用一次启动，连接命令在主窗口打开后交给客户端。ID 注册和设备在线状态由 RustDesk 客户端显示。

ATB 的「打开客户端」优先恢复当前桌面已有的 RustDesk 主窗口，适用于托盘隐藏、最小化或从其他路径运行的客户端。仅在找不到主窗口时进入启动流程。

点击「打开 RustDesk 客户端」时，ATB 会检查本机的接收远控状态。若已停止，ATB 会通过客户端的「启动服务」操作开启接收，读取状态确认后显示结果。冷启动和恢复已有窗口都适用。「就绪」由 RustDesk 在注册网络后显示。自动开启失败时，仍可在 RustDesk 底部点击「启动服务」。

只有内置文件丢失且未发现已安装版本时，desktop/prepare-client.cjs 才下载 client-release.cjs 固定的 ATB 发行文件恢复到 runtime/。公开备用下载仍提供支持 TCP 回退的 `1.5.3-atb.p2p1`（launcher2）。ATB 根据启动器的 SHA256 校验结果找到对应版本的展开目录。构建完整包需要源码附带的 UDP-only 文件。直接下载失败后尝试 GitHub API 的同名发行资产；两次尝试各有 90 秒期限，采用固定的 SHA256、64 MiB 上限和临时文件校验后原子就位。失败可再次点击重试，模块关闭取消下载。状态查询不下载或启动客户端。

没有内嵌客户端时，适配也查找系统 Program Files、Program Files (x86) 或 LOCALAPPDATA 下固定 RustDesk 安装路径，不接受网页指定的可执行文件路径。使用 `execFile`、`shell:false`，连接 ID 限制为 6–20 位数字（允许显示用空格），参数独立传入。模块关闭不终止由用户继续使用的官方客户端。

使用已安装的官方客户端时，点击“打开客户端”和“连接设备”会先检查本机 Windows `RustDesk` 服务。已运行时直接打开窗口，不重启、不重新注册；停止或暂停时启动/恢复并等待运行，启动类型设为自动；服务缺失时调用已发现官方客户端的 `--install-service`（与官方“运行服务”相同），确认服务运行后再打开窗口。只有缺失时才执行注册，不能在活动服务上重复安装。进入模块/查询客户端状态不会启动服务。

Windows 权限不足时，仅固定的服务启动操作通过系统 UAC 请求管理员授权；整个 ATB 不提权。官方注册服务流程也可能显示其自身授权提示。取消、失败或超时会显示启动失败并恢复按钮，不冒充已启动。服务准备有85秒总超时，同一模块的并发点击共用一项准备任务；客户端窗口和用户远控会话没有此超时。页面路径、参数和服务名称不可自定义。所有实现都在本模块 `desktop/windows-service.cjs` 与 `desktop/index.cjs`，既有模块运行时代码复制规则会包含新CJS文件。

官方 `--config` 路径在 1.5.3 `src/core_main.rs` 中要求已安装并具有 root/管理员权限；模块仍不自动导入服务器/密码配置，提供手动配置及复制功能。服务启动与配置导入分别处理。

## 验证

### 控制端流畅度配置

`deploy/Optimize-Windows-Client.ps1` 是独立 Windows PowerShell 5.1 脚本，默认 `-Action Inspect` 只读取五个显示字段；`-Action Apply` 设置当前 Windows 用户的官方 `RustDesk_default.toml`：custom、画质40、FPS上限60、H265偏好、i444=N。可用 `-Codec auto` 或 `h264` 兼容其他控制端。只适用于新设备的默认值；已保存设备的覆盖设置须在实际远控窗口修改，不把修改全局默认宣称为已修改现有远控会话。脚本不启停进程、不改网络/凭据/peer文件。H265是否实际协商、硬件是否启用与FPS均需真实会话确认。

在控制端以运行RustDesk的同一Windows账户执行：`powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\Optimize-Windows-Client.ps1 -Action Apply`。相同命令用 `Restore` 可恢复首次应用前的原始字节；原文件不存在则恢复为不存在。备份在用户的RustDesk配置目录 `RustDesk_default.atb-backup.json`，不进入项目源码。原子写入，备份保留首次原状态；后续用户改动会阻止覆盖/回滚。只接受官方平面 `[options]` 字符串表，遇未知TOML格式拒绝重写。模块页面提供公开脚本下载，不包含任何用户配置。

降低分辨率、画质可减少拥塞；60是上限，不是固定帧率。与其他产品对比需相同场景/分辨率/两端网络。原始OSS hbbs 1.1.16不转发新版UDP/IPv6候选，开放ID端口UDP不等于媒体已走UDP P2P。ATB兼容补丁补齐这一信令缺口，实际能否穿透仍受两端网络影响。先前IPv6直接访问TCP端口超时不能证明所有IPv6 UDP P2P都不可能。

### UDP / IPv6 直连兼容补丁

`deploy/udp-p2p-1.1.16.patch.txt` 是针对官方server提交`73523b31cfd25d77dee862e6fc9f5e1fb5e485ef`及hbb_common提交`83419b6549636ee39dacef7776c473f5802e08d6`的可审计补丁；字段编号对应客户端1.5.3协议。仅hbbs改为`1.1.16-atb.udp1`，不是官方原版。增加UDP观测地址探测、UDP/IPv6候选转发及UDP回答回到原TCP请求，保持旧TCP、局域网和中继回退。新增UDP回答要求30秒内待决请求及目标ID/注册来源IP匹配，最多4096项；强制中继不转发直连候选。IPv6仅转发有效公网单播编码。未新增匿名媒体中继、未修改端到端认证/密码/加密。

本地Linux构建需Rust1.90.0、C/C++编译器、pkg-config、OpenSSL开发库、curl/tar/patch。运行`bash modules/rustdesk/deploy/build-udp-server.sh /absolute/new-build-directory`，固定源tar摘要、Cargo.lock与补丁，产出带版本/摘要/许可证的独立hbbs；不会自动部署、连接生产或修改systemd。来源遵守RustDesk服务端AGPL-3.0（补丁修改亦遵守其许可），分发修改服务端时应提供相应完整源码/补丁与构建材料。本模块不捆绑该二进制。

隔离协议测试：`python3 modules/rustdesk/test/udp_rendezvous.py --binary /absolute/path/hbbs -v`，自动在临时目录启动实例，只用回环/合成数据，不接触生产ID或画面。覆盖UDP地址、候选、过期/非法来源回复、旧TCP/局域网、错误公钥及IPv4对称NAT保留IPv6。信令通过不是媒体P2P成功。

客户端使用自建服务器时默认关闭UDP/IPv6打洞。发起控制的设备在官方设置中启用“Enable UDP hole punching”和“Enable IPv6 P2P connection”（常见路径为设置→通用→连接），按原ID新建会话，保持“强制中继”关闭。Windows亦可先从托盘退出控制端，再以同一用户执行`deploy/Enable-UDP-P2P.ps1 -Action Apply`；只设置其`RustDesk_local.toml`两项，不改默认画质/服务器/设备凭据/服务，不终止进程。默认Inspect只读，Restore恢复原始字节/不存在状态；运行中或有后续用户编辑时拒绝覆盖。脚本备份留在用户配置目录，不发布。页面认证下载为`/api/rustdesk/udp-profile`。

服务端部署与真实UDP会话是不同验收阶段；模块的TCP健康检查仍不宣称已验证UDP媒体，既有中继会话不会自动迁移。应以新会话的传输类型、两端日志/实际流量及观看端质量监视器验证。

上传优先的关联限制：现有Windows端点心跳仅检测TCP媒体连接，纯UDP会话的活动检测仍待适配。云端认证中继配对/socket仍能暂停中继会话期间的上传；不能据此承诺UDP直连时同样暂停，也不能把UDP登记socket的存在视为远控正在使用。

在项目根目录运行 `node --test modules/rustdesk/test/*.test.js`。浏览器测试使用项目的 Playwright，生成桌面、手机截图到忽略的 `test-results/atb/`，并覆盖原生入口等待/失败/重试提示。服务端测试使用真实 AccountStore、HTTP 请求与本机临时 TCP 服务；原生启动测试在进程创建边界替换 execFile，避免启动用户客户端；`windows-service.test.js` 使用真实PowerShell解释器与进程内替代服务命令，检查运行/停止/暂停/缺失/取消，不操作真实Windows服务。测试不连接生产服务器。

## 客户端连接竞争修补（2026-12-01，本机测试包）

固定1.5.3源码的`deploy/client-p2p-preference-1.5.3.patch.txt`修复两层中继抢先取消UDP/IPv6的选择器；保留有限2.5秒等待及中继回退。附带`client-bridge-selinux-1.5.3.patch.txt`补官方生成桥遗漏的既有同步接口，`client-version-1.5.3.patch.txt`标记修改版`1.5.3-atb.p2p1`。隔离Windows release已构建，346导出一致、DLL功能开关和runner版本命令通过；原源码选择器19/19通过。完整两机公网P2P/媒体尚未验收，不能据此承诺速度提升。

`deploy/client-udp-only-1.5.3.patch.txt` 以 ATB RustDesk 源码提交 `9bf4fe809e8b7dbee512edabdbf9fd0554ef4646` 为基线。Windows 构建使用 Cargo 功能 `flutter,hwcodec,vram,atb-udp-only`。通过设备 ID 发起会话时，尝试 IPv4 和 IPv6 的 UDP/KCP 直连，保留设备注册与连接协商所需的 TCP 信令。UDP 失败时直接报错，禁用 TCP 直连和中继回退。KCP 握手使用完整的连接超时，代理和强制中继设置会报告冲突。旧被控端可能仍根据自身 TCP NAT 分类跳过 IPv4 UDP。

独立测试版 `exports/rustdesk/ATB-RustDesk-UDP-only-Windows-x64.exe` 已于 2026-12-11 实测通过 Windows 到 Windows 的 IPv4 UDP/KCP 直连。ATB 内置同一个 EXE。该构建还通过 3 项 TCP 打洞与中继拦截测试、2 项 UDP/KCP 回环测试、DLL 加载、346 个导出符号对比、版本查询及 95 个运行文件的独立展开校验。

本机exports下有独立便携测试包，未包含于平台发行版或更改安装程序。`deploy/Start-P2P-Test.ps1`与便携包manifest配套，验证文件/新进程DLL，遇现有窗口拒绝而不强杀；`-CheckOnly`仅校验。`deploy/Inspect-P2P.ps1`读取选定客户端目录的摘要和当前用户脱敏日志，支持Windows PowerShell5.1。具体版本/来源/验证/待办见`docs/2026-12-01-udp-p2p-design.md`。

## 独立客户端

正式发行提供两个独立的 UDP-only 客户端，分别是 Windows x64 EXE 和 Linux x86_64 DEB。独立客户端的默认 ID 服务器、中继服务器和公钥使用发布时的连接配置。Linux 构建复用官方 1.5.3 的 Flutter 运行文件并编译启用 `atb-udp-only` 的 Rust 核心。ATB 桌面通过仓库根目录的一键脚本启动。

Linux x86_64 DEB 以 glibc 2.31 为兼容基线。从下载目录运行 `sudo apt install ./ATB-RustDesk-1.5.3-atb.p2p1-udp-only-Linux-x64.deb`，随后在应用菜单打开 RustDesk。安装包可升级较早版本的官方或 ATB RustDesk DEB，并读取已有用户设置。打包与配置变量见 [发布 RustDesk](../../docs/RELEASING.md)。

## 官方参考

- 客户端配置：https://rustdesk.com/docs/en/self-host/client-configuration/
- 客户端 NAT 检测源码：https://github.com/rustdesk/rustdesk/blob/1.5.3/src/common.rs#L693-L710
- 客户端命令行配置导入：https://github.com/rustdesk/rustdesk/blob/1.5.3/src/core_main.rs#L480-L503
- ATB 客户端备用下载：https://github.com/HYJJJJ/ATB/releases/tag/rustdesk-v1.5.3-atb.p2p1-launcher2
- RustDesk 服务端：https://github.com/rustdesk/rustdesk-server

ATB 模块使用项目主许可证。RustDesk 客户端与服务端的许可见各自项目；ATB 修订客户端的对应源码、修改和许可说明保存在本仓库 `ATB_Rustdesk` 分支及对应发行中。仓库与 full 包携带同一固定发行文件。
