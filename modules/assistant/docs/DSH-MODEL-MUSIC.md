# 原生 DSH 默认模型与音乐接口

2026-11-16，本地实现，尚未发布。源码位于 `dsh-native` 工作树，运行该目录的 `Start-ATB-Native.cmd` 加载；已有桌面进程需要从托盘退出后重新启动。

## 默认模型

设置 → 模型的每个供应商行，在“编辑”左边显示默认模型操作。有多个型号时先选择型号，再点击“设为默认模型”；当前选中的全局默认项显示灰色的“已是默认模型”。未配置可用型号的供应商无法设置。

- 全局默认通过原生配置编辑器持久化，适用于没有显式会话选择的对话，包括已经发送过消息的对话。
- 对话内选择模型只覆盖该对话，保留到重启之后，不改全局默认。明确选中与上次请求相同的型号，也会保存为会话选择。
- 清空对话会创建空会话并保留旧记录；继承默认的会话继续继承，显式选择的会话保留选择。
- 正在进行的模型请求不会被切断，新请求使用当时的有效选择。
- 旧会话中已保存的显式选择继续保留，不批量删除用户选择。

已知显示限制：原生会话选择器仍采用上游的“最后使用”投影。已用过、但未显式选模型的会话，在更换全局默认后，型号标签可能到下一轮请求才更新；实际请求选择已按新默认执行。此次没有改写上游投影或历史日志。

后端 `native/model-default.js` 在 DSH `AgentModel` 和 `AgentDefaultModelConfig` 边界部署此策略，保留原生验证、会话日志与配置编辑器；原生模型设置 UI 通过 `settings.models.provider-card` 扩展槽添加操作，保留原有编辑器。

“ATB 已有模型”与“ATB · fushengyunsuan.cn”已核实分别指向 DeepSeek 官方 Chat API 和第三方 Responses API，并非同一配置。不合并供应商或密钥，只将默认旧导入名称明确为“DeepSeek 官方（ATB 导入）”；用户自定义名称不覆盖。

## 桌面音乐控制

原生音乐插件播放歌曲后，Windows 任务栏右键的任务列表、窗口缩略图及系统托盘提供上一首、暂停/继续播放、下一首。右键任务通过固定 `--atb-music=previous|toggle|next` 参数进入现有单实例，转发给原生音乐播放器，不创建另一套播放队列。

状态每约两秒更新。插件停用、页面释放、退出或超过八秒没有心跳后，快捷控制撤销。暂停后保留“继续播放”。网页仍可查询音乐状态，Windows 快捷项只在 Electron 桌面壳提供。

`native/music-adapter.js` 对本机已安装的 `dsh-music-panel` 0.35.0 生成独立 `atb-client.js`，保留原始 `client.js`、界面和音频引擎。适配以明确的唯一源码接点校验；上游结构不兼容时恢复原 client 导出，原音乐插件继续工作。未自动安装音乐插件或升级其版本。许可和来源见 `licenses/dsh-music-panel/`。

2026-11-17 补充：上游把 `control/pending` 轮询放在音乐页面组件的 `useEffect` 里，只在音乐页被选中时执行，因此页面没打开时 `music_control` 的指令只会排队、永远没人领取。适配补丁把这处轮询搬到插件生命周期 `apply(ctx)` 的 `ctx.effect` 中：只有主播放器（`isLeader()`）领取，请求不重叠，首次领取前先加载曲库/配置/在线提供方，卸载时清掉定时器；页面内原来的轮询已删除，避免两处重复消费。音频宿主本来就是全局 `shell.overlay`，无需另开页面或跳转。回归见 `test/native-music-adapter.test.js` 首项（不渲染页面的真实上游执行）。

## 小鲸鱼可调用的状态接口

原生工具 `music_status({after?: number})` 已注册到同一 DSH 工具循环。它返回实时播放状态、当前歌曲、进度、时长及结束事件，不自动创建对话，也不额外调用大模型。

已登录 ATB 的账号可调用：

```text
GET /api/assistant/native/music/status?after=0
```

示例结构（歌曲为合成示例）：

```json
{
  "available": true,
  "playing": true,
  "track": {"id": "track-b", "title": "下一首", "artist": "示例", "provider": "local"},
  "position": 2,
  "duration": 180,
  "completionSupported": true,
  "updatedAt": 1794820000000,
  "streamId": "本次运行时标识",
  "cursor": 1,
  "missed": false,
  "lastEnded": {"id": "播放次数标识", "track": {"id": "track-a", "title": "上一首", "artist": "示例", "provider": "local"}, "reason": "natural", "cursor": 1, "endedAt": 1794820000000},
  "events": []
}
```

调用方保存 `streamId` 与 `cursor`，下次把 `cursor` 作为 `after`。`streamId` 变化表示运行时重启，应将游标归零；`missed=true` 表示已超出保留窗口，需要重新读取当前状态。缓存只保留最近 64 条结束事件，不是永久历史。`lastEnded` 供读取最近一次完成，`events` 只返回游标之后的事件。

插件内可订阅 `ctx.on('atb/music-ended', event => { ... })`。事件包含 `streamId`、`cursor`、`track`、`endedAt` 和 `reason`。普通自然结束为 `natural`；双音轨淡入淡出完成、上一首已退出混合时为 `crossfade`。暂停、手动切歌、播放失败、页面断开均不算播放结束；同一次播放完成通知去重。单曲循环每次自然完成可以单独通知。

`available=false` 表示没有近期播放器心跳；`completionSupported=false` 表示当前插件版本未支持精确结束通知，调用方不可凭进度猜测完成。当前歌曲可能已经是下一首，上一首完成必须读取事件里的 `track`。

## 验证边界

真实隔离 DSH、原生设置浏览器、音乐插件分发代码及 Electron Windows API 均有回归；测试使用合成模型与模拟音频设备，没有调用付费 API。Electron 接受任务列表和缩略图按钮更新，不等同于人工点击实体任务栏或实际听音验收。详细本轮结果见项目 `CONTEXT.md` 和 `test-results/dsh-model-music/`。
