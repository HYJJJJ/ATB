# 本机硬件

独立 ATB 模块。通过本机运行的 I-Menu 2.8.0 SignalR 接口读取/设置显示器输入源，不需要额外依赖或鼠标自动操作。Windows 上需保持 I-Menu 运行、显示器开启 DDC/CI。

- 主屏 Q27G2G3R4B：DP1（PC）、HDMI1、HDMI2（Xbox）。
- 副屏 GQ27B36H：DP1（PC）、HDMI1。
- 按型号后缀匹配，I-Menu 枚举序号改变不会交换主副屏；同型号重复时拒绝模糊操作。

工作区进入“本机硬件”，可点击主屏 PC / Xbox 快捷按钮，或逐屏选择输入。小金鱼可使用 `monitor_status`、`monitor_input`；例如“把主屏幕切到 Xbox”“切回电脑”“副屏切到 HDMI1”。默认 PC / Xbox 只切主屏。语音沿用全局先播放行动说明、再执行的门闩；“助手能力 → 本机硬件”可停用工具。

`GET /api/hardware/monitors`、`POST /api/hardware/input` 需要平台管理员登录和本机请求，写入须同源 JSON。嵌入页面额外绑定创建该页面的原生运行时身份。输入只允许 `{target:"pc"|"xbox"}` 或 `{monitor:"main"|"secondary",input:"DP1"|"HDMI1"|"HDMI2"}`；指定副屏切PC也可用 `{target:"pc",monitor:"secondary"}`。无任意I-Menu方法入口。

控制串行执行，保留原I-Menu目标选择。每次请求20秒、事务60秒上限，不自动重试写入；接受指令不代表已核实实际画面。接口不报告其他端口的插线/有效信号状态。切至HDMI后若显示器不再接受PC侧DDC，切回可能失败，需要使用显示器自身菜单；本机实际DP→HDMI→DP仍待用户画面验收。

移出 `modules/hardware` 并重启后撤下页面、API及助手工具；不改变显示器上次输入。`node --test modules/hardware/test/*.test.js` 验证协议、本机API、模块发现、隔离原生浏览器及合成供应商语音门闩。测试不切换真实HDMI、不请求用户付费模型或实体音频。
