# ds-xiaoai · PadDesk 小爱式语音助手

> 在旧平板上对标并逐步超越旧版小爱音箱：主页小部件 + 大模型对话 + 长期记忆 + 音乐 + 米家 + 提醒/天气/百科 + 语音。

## 两个入口

- **项目展示页（含完整功能对比表）**：[`docs/index.html`](docs/index.html)（开启 GitHub Pages 后为 `https://aacfl.github.io/ds-xiaoai/`）
- **插件项目（ai-widget 模块）**：[`ai-widget/`](ai-widget/)

## 仓库结构

```text
ds-xiaoai/
├─ docs/index.html        # 展示页：定位、功能对比表（小爱音箱 / Baicodex / ds-xiaoai）、路线图
├─ ai-widget/             # PadDesk web 模块（主页小部件 + 全屏聊天）
│  ├─ manifest.json
│  ├─ index.html
│  ├─ app.js
│  ├─ style.css
│  └─ README.md
└─ README.md
```

## 架构

- **PadDesk 框架**：保持稳定内核，只提供通用能力（主页小部件模式、权限、配置、麦克风、播放、网络等）。
- **ai-widget 主模块**：承载对话、人格、记忆、语音、音乐、米家、提醒等业务。
- **原生能力插件（按需）**：唤醒词/音频管线等硬需求再单独做一个原生插件。

## 与 PadDesk 框架的关系

- 框架仓库：[`aacfl/PadDesk`](https://github.com/aacfl/PadDesk)（当前基线 `2a08549`，0.6.0 已包含 `ui.defaultMode="widget"` 主页小部件模式；0.7.1 新增音量、精确闹钟、设备状态、打开浏览器、位置、HTTP 代理（含 setCookie 透传）、TTS/播放控制等通用能力，见 [`docs/FRAMEWORK_CHANGES.md`](docs/FRAMEWORK_CHANGES.md)）。
- 本仓库只包含 AI 助手模块与展示页；框架扩展记录在 `docs/FRAMEWORK_CHANGES.md`，回退点见 PadDesk 标签 `v0.6.0-baseline`。

## 快速安装

```sh
adb shell mkdir -p /sdcard/PadDesk/modules/ai-widget
adb push ai-widget/. /sdcard/PadDesk/modules/ai-widget/
```

重启 PadDesk，在主页小部件里点设置，填写 BaseURL / API Key / 模型即可使用。
