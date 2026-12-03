# 原生助手升级后连接失败修复

日期：2026-11-16。本次源码在 `dsh-native` 工作树，主 checkout 同步本说明与上下文。

## 实际问题及修复

账户 profile 的 pnpm 安装树仍带有 `dsh-base` / `dsh-web-app` rc.1，优先于宿主 rc.3。官方兼容检查禁用旧网页插件，所需服务没有激活。修改依赖清单不足以更新这些已安装入口。隔离链接实际旧包后复现同样启动错误。

`native/managed-bundles.js` 在启动时将两项受管核心包链接到宿主安装，旧入口移至 profile 的 `.atb-managed-backups/`。保留原 pnpm 树、用户插件和聊天。两种入口（实体目录、junction）有先失败后通过的回归，重复启动不重复备份，且实际 DSH 网页可以启动。

`public/native.js` 另外修复首次连接失败后永久停在错误页：身份有效且尚无运行时地址时自动重连，同一时间只允许一个连接。桌面桥与网页路径均覆盖；真实浏览器首次 502 后无需刷新恢复，原会话及运行时不变。

## 现用实例

已定向修复当前账户的两个核心包入口，保留 ATB 主进程，仅刷新助手窗口加载网页代码。直接检查实际 Electron：窗口可见、服务已连接、iframe 已显示、错误提示隐藏；子页面 complete、有 ATB 入口和一个可编辑输入框。证据 `test-results/dsh-upgrade/connection-live-result.json` 的 passed=true。临时本机诊断端口已关闭。

没有向私人会话发送测试消息或手动调用付费 API；上述界面检查不代替真实模型回复与实体音频验收。未修改服务器、生成 EXE、提交或上传。

## 验证

| 范围 | 结果及证据（工作树 test-results/dsh-upgrade） |
| --- | --- |
| 核心包与网页重连定向测试 | 11/11，connection-final-targeted.log |
| 真实 Chromium 首次失败重连 | 1/1，reconnect-browser.log |
| profile / 市场 / 创造模式 / 恢复 / 实际运行时 | 19/19，connection-regression.log |
| JavaScript 检查 / git diff 检查 | 通过，connection-check.log；仅既有 CRLF 提示 |
| 完整 npm test | 808 项，801 通过、4 失败、1 取消、2 可选跳过，connection-full.log |
| 完整回归中的助手失败文件原样限定复查 | 12/12，connection-full-recheck.log；未确认全量并发时序的根因 |

完整回归未通过项名称：

- `shipped creator has full tools and writes outside workspace without an approval prompt`：no adapter registered for provider atb。
- `reset and restart exclude interrupted native work before another provider request`：45 秒超时，计入取消。
- `archive burns upright rotating frames and clock into pixels, retaining late microphone audio`：缺少成品文件。
- `real WebRTC short receiver makes independent audio/video clips and reconnects`：录像条件超时。
- `real WebRTC hour-aligned receiver makes independent audio/video clips and reconnects`：录像条件超时。

后三项录像使用本机默认 FFmpeg；WinGet 链接目标已不存在，这是先前记录过的环境问题。本次未更改录像源码、系统 PATH 或安装 FFmpeg，也未把原样复查通过当作全量全绿。首次新增测试曾先删活跃 workspace 导致 EBUSY，已改成先关闭运行时再清理；仅终止该次泄漏测试进程，保留失败日志。
