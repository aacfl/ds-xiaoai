# DS 小爱 · ai-widget

PadDesk 的 AI 主页小部件模块（`web` 类型），目标是对标并逐步超越旧版小爱音箱。

## 当前版本 0.5.1（需要 PadDesk 0.14.0+）

> 0.4.0 起米家能力拆分为独立模块 **mi-home**（仓库 [`aacfl/ds-mihome`](https://github.com/aacfl/ds-mihome)），与本模块分开更新；本模块通过 PadDesk 0.8.0 的模块服务（`PadDesk.invoke`）调用它，`manifest.json` 中以 `requires`（optional）声明依赖。未安装 mi-home 时其它功能不受影响。

- 主页小部件（`ui.defaultMode="widget"`）+ 展开全屏聊天
- OpenAI 兼容流式对话（默认接本机 new-api），最多 6 轮 Function Calling 工具循环
- 模型配置：BaseURL / API Key / 模型名 / 系统提示词（人格）
- 长期记忆：设置里编辑 + 对话中 `remember` / `forget_memory` 工具自动写入
- 多会话：新建、切换、本地保存；用量统计（工具 / tokens / 耗时）
- 语音：
  - 离线语音唤醒（PadDesk 0.14.0+）：框架前台服务用 sherpa-onnx 中文 KWS 离线监听唤醒词“小爱同学”，命中后推送 `core.voice.wakeword.detected`；本模块收到后先随机播放内置应答语音（在呢 / 我在 / 我在呢 / 怎么啦 / 请讲 / 你说吧，文件在 `sounds/`），播完再自动录音，静音约 1 秒自动结束并识别，回复完成后调用 `voice.wakeword.resume` 恢复监听。设置中可开关并选低/中/高灵敏度（默认关闭；首次开启时需允许 `core.voice.wakeword` 权限）
  - 录音：PadDesk 框架麦克风采集（16k 单声道 PCM → WAV）；框架不可用时回退浏览器录音
  - 语音识别服务可选：
    - OpenAI 兼容 `/audio/transcriptions`（默认，可配 BaseURL / API Key / 模型）
    - AssemblyAI 预录识别（设置中选「AssemblyAI」，填 API Key，模型可选 `assemblyai-stt-3-7` $0.21/小时 或 `universal-2` $0.15/小时）：上传录音 → 创建 transcript → 轮询结果；$50 新账户赠金不过期
  - 朗读：云端 TTS（OpenAI 兼容 `/audio/speech`，可配模型/音色/语速）→ `media.playback.start` 播放；未配置时回退框架 `media.tts.speak` / 浏览器 `speechSynthesis`
- 工具（由模型自动调用）：
  - 时间/天气：`get_time`、`get_weather`（Open-Meteo，免 Key，当前天气 + 未来三天）
  - 设备：`get_device_status`、`get_location`、`get_volume`、`set_volume`
  - 闹钟/提醒：`set_alarm`、`set_timer`、`list_alarms`、`cancel_alarm`（框架精确闹钟，到点系统通知）
  - 音乐：`music_search`、`music_play`、`music_control`（播放/暂停/继续/停止/下一首/上一首/状态）
    - 默认走网易云公共搜索 + 外链播放（免登录，VIP 歌曲可能 404）
    - 可在设置中填自建 NeteaseCloudMusicApi 地址（`/search`、`/song/url/v1`）
  - 米家（独立模块 mi-home 提供）：`mi_list_devices`、`mi_device_info`、`mi_control`（on/off/toggle/status/set）、`mi_get_prop`、`mi_set_prop`、`mi_action`
    - 调用 `PadDesk.invoke("mihome.*")` → 米家模块 mi-home；账号登录、验证码与设备控制界面都在 mi-home 里（本模块设置页只显示提示）
    - mi-home 走米家云端 API（`api.io.mi.com`，RC4 + SHA1 签名），按 `miot-spec.org` 规格自动解析 siid/piid/aiid 控制设备（开关/亮度/色温/模式/温度等）
    - 暂未实现局域网 miIO 直连（UDP 54321），当前走云端
  - 智能家居（备用）：`smart_home`（Home Assistant REST：list / call，需在设置填 HA 地址与长期访问令牌）
  - 网页：`open_url`（框架 `system.browser.open`）
  - 记忆：`remember`、`forget_memory`
- 权限全部复用 PadDesk Bridge（`PadDesk.capability.invoke` / `PadDesk.config` / `PadDesk.visibility` / `PadDesk.events`）；0.5.1 新增 `core.voice.wakeword`（语音唤醒）

## 安装到平板

```sh
adb shell mkdir -p /sdcard/PadDesk/modules/ai-widget
adb push ai-widget/. /sdcard/PadDesk/modules/ai-widget/
```

重启 PadDesk 后主页会出现“DS 小爱”小部件；首次使用按提示允许权限，然后在设置里填入：

- BaseURL：`http://<主机IP>:3000/v1`
- API Key：new-api 令牌
- 模型：例如 `deepseek/deepseek-v4-flash`
- 可选：默认城市（天气）、ASR BaseURL/Key/模型、自动朗读 + 朗读 BaseURL/Key/模型/音色/语速、音乐 API 地址、Home Assistant 地址/Token

## 已知限制

- 平板（希沃 XP22A）没有系统 TTS 引擎，自动朗读需配置云端 TTS
- 米家依赖独立模块 mi-home（需要 PadDesk 0.8.0+ 的模块服务）：请另外安装 `mi-home` 并在 PadDesk 主页打开「米家」登录小米账号；已真机验证 mi-home 登录、邮箱验证码二次验证、设备列表（排插、空调插座 2 个设备）以及 DS 小爱通过 `PadDesk.invoke("mihome.devices.list")` 调用成功；设备控制尚未实测
- new-api 的 `pad` 令牌需开放 `whisper-1`（或其它 ASR 模型）才能识别语音
- 平板无定位提供者，`get_location` 返回不可用
- 网易云 VIP 歌曲外链可能 404，需自建 NeteaseCloudMusicApi

## 后续规划

- 配置可用的 TTS/ASR、米家局域网 miIO 直连（离线/低延迟）
- 备忘录/购物清单/日程、提醒列表管理
- 联网搜索、翻译/计算/单位换算专用工具、天气扩展
- 音乐进度/歌词/封面、定时关闭
- 数据统计汇总、导出/备份、角色卡、记忆自动整理
- 悬浮窗、通知监听、后台保活、自定义唤醒词设置（当前唤醒词由框架打包固定为“小爱同学”）
