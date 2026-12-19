# DS 小爱 · ai-widget

PadDesk 的 AI 主页小部件模块（`web` 类型），目标是对标并逐步超越旧版小爱音箱。

## 当前版本 0.1.0

- 主页小部件（Shell 小部件模式，`ui.defaultMode="widget"`）+ 展开全屏聊天
- OpenAI 兼容流式对话（默认接本机 new-api）
- 模型配置：BaseURL / API Key / 模型名 / 系统提示词
- 长期记忆：手动编辑 + 对话中“记住……”自动写入
- 多会话：新建、切换、本地保存
- 用量统计：token / 速度 / 耗时
- 语音入口：浏览器录音 → OpenAI 兼容 ASR（`/audio/transcriptions`）；回复可自动朗读
- 权限与配置复用 PadDesk Bridge（`PadDesk.config` / `PadDesk.visibility`）

## 安装到平板

```sh
adb shell mkdir -p /sdcard/PadDesk/modules/ai-widget
adb push ai-widget/. /sdcard/PadDesk/modules/ai-widget/
```

重启 PadDesk 后主页会出现“DS 小爱”小部件；首次使用按提示允许权限，然后在设置里填入：

- BaseURL：`http://<主机IP>:3000/v1`
- API Key：new-api 令牌
- 模型：例如 `deepseek/deepseek-v4-flash`

## 后续规划

- 音乐播放（网易云/QQ/酷我）
- 米家设备控制
- 闹钟/提醒/倒计时/天气/百科
- 技能/快捷指令、定时任务
- 悬浮窗、精确闹钟、电量/位置/设备状态（需要框架扩展）
- 唤醒词与连续语音对话（需要框架原生能力）
