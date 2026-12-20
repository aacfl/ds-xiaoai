# PadDesk 框架能力说明与后续扩展清单

## 当前基线（0.8.1，基于 0.8.0；0.6.0 `2a08549` / 标签 `v0.6.0-baseline`）

0.8.1 修复多个 web 模块同时作为小部件加载时的 Cookie 冲突：此前所有模块的本地服务都使用同名 Cookie `paddesk_mod_token`（Cookie 不区分端口，127.0.0.1 上后加载的模块会覆盖前者），导致其它模块的 `style.css`/`app.js` 请求被 403 拒绝（表现为小部件无样式、布局错乱）。现改为按模块端口区分 Cookie 名 `paddesk_mod_token_<port>` 并加 `SameSite=Lax`；框架版本 `0.8.1`，`versionCode 10`。

0.8.0 新增**模块服务机制**（不包含任何 AI/米家业务逻辑），让 web 模块之间可以互相提供和调用能力，已在平板（希沃 XP22A，Android 7.1.2）真机验证：

- 模块清单 `provides: [{ id, version, description }]` 声明自己提供的能力；`requires: [{ id, versionRange, optional }]` 声明依赖的能力（复用已有 schema 字段）。
- 注入的 `window.PadDesk` 新增：
  - `PadDesk.provide(capability, handler)`：注册服务处理函数（参数 `args`，返回结果或 Promise），返回注销函数；注册后向 Shell 发送 `paddesk-service-register`。
  - `PadDesk.invoke(capability, args)`：调用其它模块提供的能力（返回 Promise，85s 超时返回 `PAD-CAP-004`）。
- Shell 作为服务代理：收到 `paddesk-service-request` 后校验调用方 `requires` 声明（`PAD-PRM-001`）→ 在 `moduleList` 中查找 `provides` 该能力且已安装/兼容的 web 模块（`PAD-CAP-001`）→ 复用已加载的 widget/fullscreen iframe，或通过 `/api/open?id=<id>&mode=service` 加载隐藏 iframe（1px 不可见），等待 provider 注册（`PAD-CAP-003`）→ 转发 `paddesk-service-call`，用 `paddesk-service-result` 返回结果或错误。
- `LocalServer.handleOpen` 新增 `mode=service`（仅允许 `provides` 非空的模块，否则 `PAD-MOD-002`）；`/api/open` 的 mode 校验扩展为 `fullscreen|widget|service`。
- 框架版本：`ModuleStore.FRAMEWORK_VERSION = "0.8.0"`，`versionCode 9`；`MANIFEST_SCHEMA_VERSION=1`、`API_LEVEL=1` 不变，向后兼容。

`ai-widget` 0.4.0 与 `mi-home` 0.1.0 依赖 0.8.0 的模块服务，已在平板真机验证：mi-home 主页小部件显示设备列表（排插、空调插座），DS 小爱对话中 `mi_list_devices` 经 `PadDesk.invoke("mihome.devices.list")` 成功返回 2 个设备。

## 0.7.1 新增的通用系统能力

0.7.0 新增的通用系统能力（不包含任何 AI 业务逻辑），全部已在平板（希沃 XP22A，Android 7.1.2）实测：0.7.1 为 `system.http.request` 响应补充 `setCookie` 数组（保留全部 Set-Cookie 原始值），供米家账号登录等需要 Cookie 会话的接口使用。

| 能力 | 说明 | 权限 |
|---|---|---|
| `system.http.request` | 原生 HttpURLConnection 代理（method/headers/body/bodyBase64/followRedirects/timeoutMs/maxBytes），绕过 WebView CORS/CSP 限制，返回 status/finalUrl/headers/body 或 bodyBase64；错误 `PAD-NET-001` | `core.net.internet` |
| `system.device.status` | 电量/充电/温度、屏幕、网络、存储、内存、型号/分辨率、uptime、时间、时区 | `core.sensors.device` |
| `system.browser.open` | ACTION_VIEW 打开 http/https，无浏览器返回 `PAD-SYS-003` | `core.system.browser`（新增） |
| `system.location.get` | 系统定位（需 FINE/COARSE 权限，缺失返回 `PAD-SYS-001`；无定位数据返回 `PAD-SEN-001`；`fresh:true` 单次更新 5s） | `core.sensors.location` |
| `system.alarm.set/cancel/list` | AlarmManager 精确调度（`setExactAndAllowWhileIdle`），持久化 `frameworkDir/alarms.json`，支持 `at`/`delayMs`/`repeat: once\|daily\|weekdays`/`kind`；到点高优先级通知（channel `paddesk_alarm`，CATEGORY_ALARM），重复闹钟自动排下一次，开机 `BootReceiver` 重排 | `core.system.alarm`（新增） |
| `media.volume.get/set` | 读取/设置/静音系统音量，`stream: music\|ring\|alarm\|notification\|call\|system`，支持 `level`/`percent`/`muted` | `core.media.volume`（新增） |
| `media.playback.pause/resume/status` | 播放会话暂停/继续/状态查询；`media.playback.start` 新增 `dataBase64`+`extension` 支持内存音频（云端 TTS）；播放自然结束发布事件 `core.media.playback.completed` | `core.media.playback` |
| `media.tts.speak/stop` | 原生 `android.speech.tts.TextToSpeech`（`text/rate/pitch`）；无引擎返回 `PAD-CAP-003`/`PAD-MED-003` | `core.media.playback` |

权限表 `spec/permissions.json` 由 53 项扩到 56 项；`MANIFEST_SCHEMA_VERSION=1`、`API_LEVEL=1` 不变，向后兼容。
框架版本：`ModuleStore.FRAMEWORK_VERSION = "0.7.1"`，`versionCode 8`。

0.6.0 已有：主页小部件模式（`ui.defaultMode="widget"` + `ui.widget { w, h, expandable, refresh }`，最多 4 个）、模块隔离来源、权限弹窗、`PadDesk.config`、`PadDesk.capability.invoke`、网络白名单与 CSP、麦克风/录音、音频播放、传感器、亮度、局域网发现/配对/RPC/流通道。

`ai-widget` 0.3.2 依赖上述 0.7.0/0.7.1 能力，已在平板完成部署与真机验证（含米家账号登录、图形验证码与邮箱验证码二次验证）。

## 后续需要框架补充的通用能力（P1/P2）

| 能力 | 用途 | 建议权限 |
|---|---|---|
| 悬浮窗/胶囊 | 悬浮聊天窗、“正在播放/思考”胶囊 | `core.ui.overlay`（已有权限，能力未实现） |
| 通知监听 | 通知触发自动化 | `core.notify.listen`（新增） |
| 后台保活/前台服务 | 语音常驻、音乐后台播放 | `core.system.foreground`（已有） |
| 唤醒词/音频管线 | 常驻唤醒、AEC、连续对话 | 原生能力插件（AIDL）或框架系统服务 |
| 文件沙箱/附件读写 | 上传图片/文件、导出对话 | `core.storage.module` 扩展 |
| 内置浏览器/联网搜索 | 查资料、网页朗读 | 现有 `system.browser.open` 基础上扩展 |

新增权限时按框架规范更新 `spec/permissions.json`、`spec/manifest.schema.json` 与 `docs/FRAMEWORK_SPEC.md`，并保持向后兼容。
