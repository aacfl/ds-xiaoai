# PadDesk 框架能力说明与后续扩展清单

## 当前基线（0.6.0，commit `2a08549`）

框架已经内置：

- 主页小部件模式：`ui.defaultMode="widget"` + `ui.widget { w, h, expandable, refresh }`（仅 `web` 模块，最多 4 个）
- 模块隔离来源、权限弹窗、`PadDesk.config`、`PadDesk.capability.invoke`
- 网络白名单与 CSP（`core.net.lan` 授权后放行 manifest `network` 声明的主机/端口）
- 麦克风/录音、音频播放、传感器、亮度等设备能力
- 局域网发现/配对/RPC/流通道

`ai-widget` 0.1.0 只依赖上述已有能力，**不需要修改框架**即可运行。

## 后续需要框架补充的通用能力（P1/P2）

以下能力由 `ai-widget` 通过 Bridge 调用，框架保持通用、不包含业务逻辑：

| 能力 | 用途 | 建议权限 |
|---|---|---|
| 音量读取/设置 | 语音播报、音乐播放、小爱式“大声点/静音” | `core.media.volume`（新增） |
| 悬浮窗/胶囊 | 悬浮聊天窗、“正在播放/思考”胶囊 | `core.ui.overlay`（已有） |
| 精确闹钟/定时调度 | 闹钟、倒计时、提醒准时触发 | `core.system.alarm`（新增） |
| 通知监听 | 通知触发自动化 | `core.notify.listen`（新增） |
| 电量/位置/设备状态 | “电量多少”“我在哪”等查询 | `core.sensors.device` / `core.sensors.location`（已有） |
| 打开浏览器/网页 | 查资料、打开登录页 | `core.apps.launch` 或新增 `core.system.browser` |
| 后台保活/前台服务 | 语音常驻、音乐后台播放 | `core.system.foreground`（已有） |
| 唤醒词/音频管线 | 常驻唤醒、AEC、连续对话 | 原生能力插件（AIDL）或框架系统服务 |

新增权限时按框架规范更新 `spec/permissions.json`、`spec/manifest.schema.json` 与 `docs/FRAMEWORK_SPEC.md`，并保持向后兼容。
