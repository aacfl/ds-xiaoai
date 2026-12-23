(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const STORE_CONV = "dsxiaoai.conv.v1";
  const STORE_CFG = "dsxiaoai.config.v1";
  const DEFAULT_CONFIG = {
    baseUrl: "http://192.168.1.148:3000/v1",
    apiKey: "",
    model: "deepseek/deepseek-v4-flash",
    systemPrompt: "你是 DS 小爱，一个运行在旧平板上的中文语音助手。回答简洁、自然、先给结论；可以帮用户控制平板、播放音乐、控制智能设备。",
    memory: [],
    asrProvider: "openai",
    asrModel: "whisper-1",
    asrBaseUrl: "",
    asrApiKey: "",
    assemblyAiKey: "",
    assemblyAiModel: "assemblyai-stt-3-7",
    tts: false,
    ttsBaseUrl: "",
    ttsApiKey: "",
    ttsModel: "tts-1",
    ttsVoice: "alloy",
    ttsRate: 1,
    weatherCity: "北京",
    musicApiBase: "",
    haUrl: "",
    haToken: "",
    toolsEnabled: true,
    wakeEnabled: false,
    wakeSensitivity: 2
  };

  let config = Object.assign({}, DEFAULT_CONFIG);
  let conversations = [];
  let currentId = "";
  let generating = false;
  let abortController = null;
  let recording = false;
  let mediaRecorder = null;
  let mediaStream = null;
  let chunks = [];
  let toastTimer = null;

  const toolState = {
    music: { sessionId: null, song: null, playlist: [], index: -1, lastResults: [], query: "", playing: false, paused: false },
    ttsSessionId: null,
    systemTtsActive: false,
    rec: { active: false, sessionId: null, streamId: null, pcm: [], sampleRate: 16000, timer: null, busy: false, auto: false, vad: null, vadNoSpeech: false },
    wake: { lastTriggerAt: 0, applying: false, prompt: "" }
  };

  const WAKE_REPLIES = [
    { file: "sounds/zaile.mp3", label: "在呢" },
    { file: "sounds/wozai.mp3", label: "我在" },
    { file: "sounds/wozaine.mp3", label: "我在呢" },
    { file: "sounds/zenmele.mp3", label: "怎么啦" },
    { file: "sounds/qingjiang.mp3", label: "请讲" },
    { file: "sounds/ni_shuo.mp3", label: "你说吧" }
  ];
  let lastWakeReply = -1;

  function uid() {
    return "c" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  function toast(text) {
    const el = $("toast");
    if (!el) return;
    el.textContent = text;
    el.classList.remove("hidden");
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add("hidden"), 2600);
  }

  function setStatus(kind) {
    ["w-dot", "f-dot"].forEach((id) => {
      const el = $(id);
      if (!el) return;
      el.className = "dot " + kind;
    });
  }

  function updateCompact() {
    const compact = window.innerHeight < 380 || window.innerWidth < 580;
    document.body.classList.toggle("compact", compact);
  }

  function pad2(n) { return String(n).padStart(2, "0"); }
  function formatLocal(d) {
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()) + " " +
      pad2(d.getHours()) + ":" + pad2(d.getMinutes()) + ":" + pad2(d.getSeconds());
  }
  function weekdayName(d) { return "星期" + "日一二三四五六"[d.getDay()]; }
  function capMsg(e) {
    if (!e) return "未知错误";
    if (typeof e === "string") return e;
    return e.message || e.code || JSON.stringify(e);
  }

  async function cap(capability, args) {
    if (!window.PadDesk || !PadDesk.capability || !PadDesk.capability.invoke) {
      throw new Error("PadDesk 桥不可用");
    }
    return PadDesk.capability.invoke(capability, args || {});
  }

  function b64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function bytesToB64(bytes) {
    let bin = "";
    const step = 0x8000;
    for (let i = 0; i < bytes.length; i += step) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(bytes.length, i + step)));
    }
    return btoa(bin);
  }
  function buildWav(pcm, sampleRate) {
    const dataLen = pcm.length;
    const buf = new ArrayBuffer(44 + dataLen);
    const view = new DataView(buf);
    const writeStr = (off, s) => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); };
    writeStr(0, "RIFF");
    view.setUint32(4, 36 + dataLen, true);
    writeStr(8, "WAVE");
    writeStr(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, "data");
    view.setUint32(40, dataLen, true);
    new Uint8Array(buf, 44).set(pcm);
    return buf;
  }

  /* ---------- 米家模块服务（独立模块 mi-home 提供） ---------- */
  async function miService(capability, args) {
    if (!window.PadDesk || typeof PadDesk.invoke !== "function") {
      throw new Error("当前 PadDesk 框架不支持模块服务调用，请升级到 0.8.0+");
    }
    try {
      return await PadDesk.invoke(capability, args || {});
    } catch (e) {
      const code = e && e.code;
      const msg = capMsg(e);
      if (code === "PAD-CAP-001") throw new Error("米家模块（mi-home）未安装或未启用：" + msg);
      if (code === "PAD-CAP-003") throw new Error("米家模块（mi-home）未运行：" + msg);
      throw new Error("米家模块调用失败：" + msg);
    }
  }

  /* ---------- 配置 ---------- */
  async function loadConfig() {
    let stored = null;
    try {
      if (window.PadDesk && PadDesk.config) {
        const res = await PadDesk.config.get("settings");
        if (res && res.value && typeof res.value === "object") stored = res.value;
      }
    } catch (e) { /* 桥不可用时退回本地存储 */ }
    if (!stored) {
      try {
        const raw = localStorage.getItem(STORE_CFG);
        if (raw) stored = JSON.parse(raw);
      } catch (e) {}
    }
    config = Object.assign({}, DEFAULT_CONFIG, stored || {});
    if (!Array.isArray(config.memory)) config.memory = [];
    applyConfigToUi();
  }

  async function saveConfig() {
    try { localStorage.setItem(STORE_CFG, JSON.stringify(config)); } catch (e) {}
    try {
      if (window.PadDesk && PadDesk.config) {
        await PadDesk.config.set("settings", config);
      }
    } catch (e) { /* 本地已保存 */ }
    applyConfigToUi();
  }

  function applyConfigToUi() {
    const modelEl = $("f-model");
    if (modelEl) modelEl.textContent = config.model || "未配置模型";
  }

  /* ---------- 会话 ---------- */
  async function loadConversations() {
    let stored = null;
    try {
      if (window.PadDesk && PadDesk.config) {
        const res = await PadDesk.config.get("conversations");
        if (res && Array.isArray(res.value)) stored = res.value;
      }
    } catch (e) { /* 桥不可用时退回本地存储 */ }
    if (!stored) {
      try {
        const raw = localStorage.getItem(STORE_CONV);
        if (raw) stored = JSON.parse(raw);
      } catch (e) {}
    }
    conversations = Array.isArray(stored) ? stored : [];
    if (!conversations.length) conversations.push(newConversation());
    if (!conversations.some((c) => c.id === currentId)) currentId = conversations[0].id;
  }

  function saveConversations() {
    const data = conversations.slice(0, 20);
    try { localStorage.setItem(STORE_CONV, JSON.stringify(data)); } catch (e) {}
    try {
      if (window.PadDesk && PadDesk.config) {
        PadDesk.config.set("conversations", data).catch(() => {});
      }
    } catch (e) {}
  }

  function newConversation() {
    return { id: uid(), title: "新对话", messages: [], updatedAt: Date.now() };
  }

  function currentConv() {
    let c = conversations.find((x) => x.id === currentId);
    if (!c) {
      c = newConversation();
      conversations.unshift(c);
      currentId = c.id;
    }
    return c;
  }

  function switchConversation(id) {
    currentId = id;
    renderMessages();
    renderWidgetReply();
    renderConvSelect();
  }

  function createNewConversation() {
    const c = newConversation();
    conversations.unshift(c);
    currentId = c.id;
    saveConversations();
    renderMessages();
    renderWidgetReply();
    renderConvSelect();
    const input = $("f-input");
    if (input && !document.body.classList.contains("compact")) input.focus();
  }

  function renderConvSelect() {
    const sel = $("conv-select");
    if (!sel) return;
    sel.innerHTML = "";
    conversations.forEach((c) => {
      const opt = document.createElement("option");
      opt.value = c.id;
      opt.textContent = (c.title || "新对话").slice(0, 18);
      if (c.id === currentId) opt.selected = true;
      sel.appendChild(opt);
    });
  }

  /* ---------- 渲染 ---------- */
  function renderMessages() {
    const box = $("messages");
    if (!box) return;
    box.innerHTML = "";
    const conv = currentConv();
    if (!conv.messages.length) {
      const hint = document.createElement("div");
      hint.className = "empty-hint";
      hint.innerHTML = "<b>你好，我是 DS 小爱</b>可以直接文字聊天，点 🎤 说话，或在设置里填写模型与 API Key。";
      box.appendChild(hint);
      return;
    }
    conv.messages.forEach((m) => {
      const div = document.createElement("div");
      div.className = "msg " + (m.role === "system" ? "system" : m.role) + (m.error ? " error" : "");
      div.textContent = m.content;
      if (m.meta) {
        const meta = document.createElement("div");
        meta.className = "msg-meta";
        meta.textContent = m.meta;
        div.appendChild(meta);
      }
      box.appendChild(div);
    });
    box.scrollTop = box.scrollHeight;
  }

  function renderWidgetReply() {
    const el = $("w-reply");
    if (!el) return;
    const conv = currentConv();
    const last = conv.messages.filter((m) => m.role === "assistant" && !m.error).slice(-1)[0];
    if (last && last.content) {
      el.textContent = last.content.replace(/\s+/g, " ").trim();
      el.classList.add("active");
    } else {
      el.textContent = "点下面输入，或点麦克风说话";
      el.classList.remove("active");
    }
  }

  /* ---------- HTTP / 工具 ---------- */
  async function httpRequest(opts) {
    let url = opts.url;
    let method = String(opts.method || "GET").toUpperCase();
    const headers = Object.assign({}, opts.headers || {});
    let body = opts.body;
    let bodyBase64 = opts.bodyBase64;
    let redirects = 0;
    while (true) {
      const args = {
        url: url,
        method: method,
        headers: headers,
        timeoutMs: opts.timeoutMs || 15000,
        maxBytes: opts.maxBytes || 1024 * 1024,
        followRedirects: false
      };
      if (body !== undefined) args.body = body;
      if (bodyBase64 !== undefined) args.bodyBase64 = bodyBase64;
      const res = await cap("system.http.request", args);
      if (opts.noFollow) {
        res.finalUrl = url;
        return res;
      }
      const status = (res && res.status) || 0;
      const loc = res && res.headers && res.headers.location;
      if ([301, 302, 303, 307, 308].indexOf(status) >= 0 && loc && redirects < 5) {
        url = new URL(loc, url).toString();
        if (status === 303) { method = "GET"; body = undefined; bodyBase64 = undefined; }
        redirects++;
        continue;
      }
      res.finalUrl = url;
      return res;
    }
  }

  async function httpJson(url, opts) {
    const res = await httpRequest(Object.assign({ url: url, maxBytes: 512 * 1024, timeoutMs: 12000 }, opts || {}));
    if (res.status >= 400) throw new Error("HTTP " + res.status);
    const text = res.body || "";
    try { return JSON.parse(text); } catch (e) { throw new Error("返回内容不是合法 JSON"); }
  }

  const WMO = {
    0: "晴", 1: "晴间多云", 2: "多云", 3: "阴", 45: "雾", 48: "雾凇",
    51: "小毛毛雨", 53: "毛毛雨", 55: "大毛毛雨", 56: "冻毛毛雨", 57: "强冻毛毛雨",
    61: "小雨", 63: "中雨", 65: "大雨", 66: "冻雨", 67: "强冻雨",
    71: "小雪", 73: "中雪", 75: "大雪", 77: "雪粒",
    80: "小阵雨", 81: "阵雨", 82: "强阵雨", 85: "小阵雪", 86: "大阵雪",
    95: "雷阵雨", 96: "雷阵雨伴冰雹", 99: "强雷阵雨伴冰雹"
  };
  function weatherText(code) { return WMO[code] || ("天气码 " + code); }

  function okTool(result, summary) {
    return { ok: true, result: result, summary: summary || "" };
  }
  function errTool(message) {
    return { ok: false, result: { error: message }, summary: message };
  }

  const TOOL_DEFS = [
    { type: "function", function: { name: "get_time", description: "获取当前本地日期、时间、星期和时区", parameters: { type: "object", properties: {} } } },
    { type: "function", function: { name: "get_weather", description: "查询指定城市当前天气和未来三天预报（默认使用设置里的城市）", parameters: { type: "object", properties: { city: { type: "string", description: "城市名，例如 北京、上海" } } } } },
    { type: "function", function: { name: "get_device_status", description: "查询平板电量、充电、屏幕、网络、存储、内存、型号等状态", parameters: { type: "object", properties: {} } } },
    { type: "function", function: { name: "get_location", description: "获取平板当前位置（经纬度），可能触发系统定位权限", parameters: { type: "object", properties: {} } } },
    { type: "function", function: { name: "get_volume", description: "读取当前媒体音量百分比和静音状态", parameters: { type: "object", properties: {} } } },
    { type: "function", function: { name: "set_volume", description: "设置媒体音量或静音", parameters: { type: "object", properties: { percent: { type: "number", description: "音量百分比 0-100" }, muted: { type: "boolean", description: "是否静音" }, stream: { type: "string", enum: ["music", "ring", "alarm", "notification", "call", "system"] } } } } },
    { type: "function", function: { name: "set_alarm", description: "设置闹钟或提醒（精确调度）", parameters: { type: "object", properties: { at: { type: "number", description: "触发时间戳（毫秒，Unix epoch）" }, delay_seconds: { type: "number", description: "多少秒后触发（与 at 二选一）" }, title: { type: "string", description: "标题" }, message: { type: "string", description: "内容" }, repeat: { type: "string", enum: ["once", "daily", "weekdays"], description: "重复方式，默认 once" } } } } },
    { type: "function", function: { name: "set_timer", description: "设置倒计时器", parameters: { type: "object", properties: { seconds: { type: "number", description: "倒计时秒数" }, title: { type: "string", description: "计时器名称，默认 计时结束" } }, required: ["seconds"] } } },
    { type: "function", function: { name: "list_alarms", description: "列出所有未触发的闹钟、倒计时和提醒", parameters: { type: "object", properties: {} } } },
    { type: "function", function: { name: "cancel_alarm", description: "按 id 取消闹钟、倒计时或提醒", parameters: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } } },
    { type: "function", function: { name: "open_url", description: "在系统浏览器中打开网页", parameters: { type: "object", properties: { url: { type: "string" } }, required: ["url"] } } },
    { type: "function", function: { name: "remember", description: "把一条长期记忆写入记忆库", parameters: { type: "object", properties: { content: { type: "string" } }, required: ["content"] } } },
    { type: "function", function: { name: "forget_memory", description: "删除长期记忆（按内容或序号）", parameters: { type: "object", properties: { content: { type: "string" }, index: { type: "number", description: "从 1 开始的序号" } } } } },
    { type: "function", function: { name: "music_search", description: "搜索歌曲，返回候选列表（含序号）", parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } } },
    { type: "function", function: { name: "music_play", description: "播放歌曲：可传搜索词、歌曲 id 或上次搜索结果的序号", parameters: { type: "object", properties: { query: { type: "string" }, id: { type: "number" }, index: { type: "number", description: "上次 music_search 结果的序号（从 1 开始）" } } } } },
    { type: "function", function: { name: "music_control", description: "控制音乐播放：暂停/继续/停止/下一首/上一首/状态", parameters: { type: "object", properties: { action: { type: "string", enum: ["pause", "resume", "stop", "next", "prev", "status"] } }, required: ["action"] } } },
    { type: "function", function: { name: "smart_home", description: "控制 Home Assistant 智能家居（可选备用方案）：列出实体或调用服务；米家设备优先用 mi_* 工具", parameters: { type: "object", properties: { action: { type: "string", enum: ["list", "call"] }, domain: { type: "string", description: "如 light / switch / climate / cover / vacuum / media_player" }, service: { type: "string", description: "如 turn_on / turn_off / toggle" }, entity_id: { type: "string" }, data: { type: "object" } }, required: ["action"] } } },
    { type: "function", function: { name: "mi_list_devices", description: "列出米家账号下的所有设备（名称、did、型号、在线状态、房间）", parameters: { type: "object", properties: { refresh: { type: "boolean", description: "是否强制刷新列表" } } } } },
    { type: "function", function: { name: "mi_device_info", description: "查看米家设备的米家规格：服务 siid、属性 piid/名称/格式/取值范围、动作 aiid（用于 mi_get_prop/mi_set_prop/mi_action）", parameters: { type: "object", properties: { device: { type: "string", description: "设备名称（支持模糊匹配）或 did" } }, required: ["device"] } } },
    { type: "function", function: { name: "mi_control", description: "控制米家设备：开关(on/off/toggle)、查询状态(status)、设置属性(set)。例如“打开客厅灯”“把亮度调到 60”“空调温度调到 26 度”", parameters: { type: "object", properties: { device: { type: "string", description: "设备名称（支持模糊匹配）或 did" }, action: { type: "string", enum: ["on", "off", "toggle", "status", "set"] }, property: { type: "string", description: "set 时的属性名，如 on / brightness / color-temperature / mode / target-temperature / fan-level" }, value: { description: "set 时的目标值，布尔或数字或字符串" } }, required: ["device", "action"] } } },
    { type: "function", function: { name: "mi_get_prop", description: "读取米家设备的指定属性值", parameters: { type: "object", properties: { device: { type: "string" }, siid: { type: "number" }, piid: { type: "number" } }, required: ["device", "siid", "piid"] } } },
    { type: "function", function: { name: "mi_set_prop", description: "设置米家设备的指定属性值", parameters: { type: "object", properties: { device: { type: "string" }, siid: { type: "number" }, piid: { type: "number" }, value: {} }, required: ["device", "siid", "piid", "value"] } } },
    { type: "function", function: { name: "mi_action", description: "执行米家设备动作（如扫地机开始清扫、空调切换模式等）", parameters: { type: "object", properties: { device: { type: "string" }, siid: { type: "number" }, aiid: { type: "number" }, input: { type: "array", items: {} } }, required: ["device", "siid", "aiid"] } } }
  ];

  async function searchMusic(query) {
    if (!query) throw new Error("缺少搜索词");
    if (config.musicApiBase) {
      try {
        const base = String(config.musicApiBase).replace(/\/+$/, "");
        const j = await httpJson(base + "/search?keywords=" + encodeURIComponent(query) + "&limit=8");
        const songs = (j && j.result && j.result.songs) || [];
        if (songs.length) {
          return songs.map((s) => ({
            id: s.id, name: s.name,
            artists: (s.artists || (s.ar ? s.ar : [])).map((a) => a.name).join("/"),
            album: (s.album && s.album.name) || (s.al && s.al.name) || "",
            durationSec: Math.round((s.duration || s.dt || 0) / 1000),
            fee: s.fee || 0
          }));
        }
      } catch (e) { /* 回退到公共接口 */ }
    }
    const url = "https://music.163.com/api/search/get/web?s=" + encodeURIComponent(query) + "&type=1&limit=8";
    const res = await httpRequest({
      url: url,
      headers: { "User-Agent": "Mozilla/5.0", "Referer": "https://music.163.com/" },
      timeoutMs: 12000
    });
    if (res.status >= 400) throw new Error("音乐搜索失败 HTTP " + res.status);
    let j;
    try { j = JSON.parse(res.body || "{}"); } catch (e) { throw new Error("音乐搜索返回无法解析"); }
    const songs = (j.result && j.result.songs) || [];
    return songs.map((s) => ({
      id: s.id, name: s.name,
      artists: (s.artists || []).map((a) => a.name).join("/"),
      album: (s.album && s.album.name) || "",
      durationSec: Math.round((s.duration || 0) / 1000),
      fee: s.fee || 0
    }));
  }

  async function resolveSongUrl(song) {
    if (config.musicApiBase) {
      const base = String(config.musicApiBase).replace(/\/+$/, "");
      const paths = ["/song/url/v1?id=" + encodeURIComponent(song.id) + "&level=standard", "/song/url?id=" + encodeURIComponent(song.id)];
      for (const p of paths) {
        try {
          const j = await httpJson(base + p);
          const u = j && j.data && j.data[0] && j.data[0].url;
          if (u) return u;
        } catch (e) {}
      }
    }
    const outer = "https://music.163.com/song/media/outer/url?id=" + encodeURIComponent(song.id) + ".mp3";
    const res = await httpRequest({
      url: outer,
      headers: { "User-Agent": "Mozilla/5.0", "Referer": "https://music.163.com/", "Range": "bytes=0-1023" },
      timeoutMs: 12000,
      maxBytes: 4096
    });
    const finalUrl = res.finalUrl || outer;
    const ct = String((res.headers && res.headers["content-type"]) || res.contentType || "").toLowerCase();
    if (res.status >= 400 || /\/404(\?|$)/.test(finalUrl) || ct.indexOf("text/html") >= 0) return null;
    if (ct.indexOf("audio") >= 0 || ct.indexOf("octet-stream") >= 0 || res.byteLength > 0) return finalUrl;
    return null;
  }

  async function playSong(song) {
    const url = await resolveSongUrl(song);
    if (!url) throw new Error("这首歌没有可用音源（可能需要会员或受版权限制）");
    const res = await cap("media.playback.start", { uri: url, volume: 1.0 });
    const st = toolState.music;
    st.sessionId = res.sessionId;
    st.song = song;
    st.playing = true;
    st.paused = false;
    return { sessionId: res.sessionId, song: song, durationMs: res.durationMs };
  }

  async function playMusic(args) {
    const st = toolState.music;
    let candidates = [];
    let index = -1;
    if (args.id) {
      candidates = [{ id: Number(args.id), name: args.name || ("歌曲 " + args.id), artists: args.artists || "" }];
      index = 0;
    } else if (args.index && st.lastResults.length) {
      index = Math.max(0, Math.min(st.lastResults.length - 1, Math.round(Number(args.index)) - 1));
      candidates = st.lastResults;
    } else if (args.query) {
      const list = await searchMusic(String(args.query));
      st.lastResults = list;
      st.query = String(args.query);
      if (!list.length) throw new Error("没有搜索到相关歌曲");
      candidates = list;
      index = 0;
    } else if (st.playlist.length) {
      candidates = st.playlist;
      index = st.index >= 0 ? st.index : 0;
    } else {
      throw new Error("请提供歌曲名或先搜索歌曲");
    }
    const order = [];
    if (index >= 0) {
      for (let i = 0; i < candidates.length; i++) order.push((index + i) % candidates.length);
    }
    let lastErr = "";
    for (const i of order) {
      const song = candidates[i];
      try {
        const r = await playSong(song);
        st.playlist = candidates;
        st.index = i;
        return okTool({ playing: true, sessionId: r.sessionId, song: song, playlist: candidates.map((x, n) => ({ index: n + 1, id: x.id, name: x.name, artists: x.artists })) }, "正在播放：" + song.name);
      } catch (e) {
        lastErr = capMsg(e);
      }
    }
    throw new Error(lastErr || "没有可播放的音源");
  }

  async function controlMusic(action) {
    const st = toolState.music;
    if (action === "stop") {
      if (st.sessionId) {
        try { await cap("media.playback.stop", { sessionId: st.sessionId }); } catch (e) {}
      }
      st.sessionId = null; st.playing = false; st.paused = false;
      return okTool({ stopped: true }, "已停止播放");
    }
    if (action === "status") {
      if (!st.sessionId) return okTool({ playing: false, song: st.song }, "当前没有播放");
      let r = {};
      try { r = await cap("media.playback.status", { sessionId: st.sessionId }); } catch (e) {}
      return okTool({ song: st.song, status: r }, r.playing ? "正在播放" : "已暂停/结束");
    }
    if (!st.sessionId) throw new Error("当前没有正在播放的音乐");
    if (action === "pause") {
      await cap("media.playback.pause", { sessionId: st.sessionId });
      st.playing = false; st.paused = true;
      return okTool({ paused: true }, "已暂停");
    }
    if (action === "resume") {
      await cap("media.playback.resume", { sessionId: st.sessionId });
      st.playing = true; st.paused = false;
      return okTool({ playing: true }, "继续播放");
    }
    if (action === "next" || action === "prev") {
      const list = st.playlist.length ? st.playlist : (st.song ? [st.song] : []);
      if (!list.length) throw new Error("播放列表为空");
      const dir = action === "next" ? 1 : -1;
      let lastErr = "";
      for (let n = 1; n <= list.length; n++) {
        const i = ((st.index + dir * n) % list.length + list.length) % list.length;
        try {
          const r = await playSong(list[i]);
          st.playlist = list; st.index = i;
          return okTool({ playing: true, sessionId: r.sessionId, song: list[i] }, "正在播放：" + list[i].name);
        } catch (e) { lastErr = capMsg(e); }
      }
      throw new Error(lastErr || "切歌失败");
    }
    throw new Error("不支持的播放操作：" + action);
  }

  async function haRequest(method, path, body) {
    if (!config.haUrl || !config.haToken) {
      throw new Error("未配置智能家居桥接（Home Assistant 地址与令牌），请到设置里填写");
    }
    const base = String(config.haUrl).replace(/\/+$/, "");
    const headers = { "Authorization": "Bearer " + config.haToken, "Content-Type": "application/json" };
    const res = await httpRequest({
      url: base + path,
      method: method,
      headers: headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      timeoutMs: 12000,
      maxBytes: 512 * 1024
    });
    if (res.status >= 400) throw new Error("Home Assistant HTTP " + res.status);
    if (!res.body) return null;
    try { return JSON.parse(res.body); } catch (e) { return res.body; }
  }

  async function executeTool(name, args) {
    try {
      switch (name) {
        case "get_time": {
          const now = new Date();
          return okTool({
            local: formatLocal(now),
            weekday: weekdayName(now),
            iso: now.toISOString(),
            timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "",
            timestampMs: now.getTime()
          }, formatLocal(now));
        }
        case "get_weather": {
          const city = String(args.city || config.weatherCity || "北京").trim();
          const geo = await httpJson("https://geocoding-api.open-meteo.com/v1/search?name=" + encodeURIComponent(city) + "&count=1&language=zh&format=json");
          const place = geo && geo.results && geo.results[0];
          if (!place) throw new Error("没有找到城市：" + city);
          const lat = place.latitude, lon = place.longitude;
          const url = "https://api.open-meteo.com/v1/forecast?latitude=" + lat + "&longitude=" + lon +
            "&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m" +
            "&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max" +
            "&timezone=auto&forecast_days=3";
          const w = await httpJson(url);
          const cur = w.current || {};
          const daily = [];
          if (w.daily && w.daily.time) {
            for (let i = 0; i < w.daily.time.length; i++) {
              daily.push({
                date: w.daily.time[i],
                weather: weatherText(w.daily.weather_code ? w.daily.weather_code[i] : -1),
                maxC: w.daily.temperature_2m_max ? w.daily.temperature_2m_max[i] : null,
                minC: w.daily.temperature_2m_min ? w.daily.temperature_2m_min[i] : null,
                rainChance: w.daily.precipitation_probability_max ? w.daily.precipitation_probability_max[i] : null
              });
            }
          }
          const result = {
            city: (place.name || city) + (place.admin1 && place.admin1 !== place.name ? " " + place.admin1 : ""),
            current: {
              weather: weatherText(cur.weather_code),
              tempC: cur.temperature_2m,
              feelsLikeC: cur.apparent_temperature,
              humidity: cur.relative_humidity_2m,
              windKph: cur.wind_speed_10m
            },
            daily: daily
          };
          return okTool(result, result.city + " " + result.current.weather + " " + result.current.tempC + "℃");
        }
        case "get_device_status": {
          const r = await cap("system.device.status", {});
          return okTool(r, "电量 " + (r.battery ? r.battery.percent + "%" : "未知"));
        }
        case "get_location": {
          const r = await cap("system.location.get", { fresh: true });
          return okTool(r, "位置 " + r.latitude + "," + r.longitude);
        }
        case "get_volume": {
          const r = await cap("media.volume.get", { stream: "music" });
          return okTool(r, "音量 " + r.percent + "%" + (r.muted ? "（静音）" : ""));
        }
        case "set_volume": {
          const req = { stream: args.stream || "music" };
          if (args.percent !== undefined && args.percent !== null) req.percent = Number(args.percent);
          if (args.muted !== undefined && args.muted !== null) req.muted = !!args.muted;
          const r = await cap("media.volume.set", req);
          return okTool(r, "音量 " + r.percent + "%" + (r.muted ? "（静音）" : ""));
        }
        case "set_alarm": {
          const req = {
            title: args.title || "提醒",
            message: args.message || "",
            repeat: args.repeat || "once",
            kind: "alarm"
          };
          if (args.at) req.at = Number(args.at);
          else if (args.delay_seconds !== undefined) req.delayMs = Math.max(1, Number(args.delay_seconds)) * 1000;
          else throw new Error("需要 at 或 delay_seconds");
          const r = await cap("system.alarm.set", req);
          return okTool({ id: r.id, at: r.at, local: formatLocal(new Date(r.at)), title: r.title, repeat: r.repeat }, "已设置：" + formatLocal(new Date(r.at)));
        }
        case "set_timer": {
          const seconds = Number(args.seconds);
          if (!seconds || seconds <= 0) throw new Error("seconds 必须大于 0");
          const r = await cap("system.alarm.set", {
            delayMs: Math.round(seconds * 1000),
            title: args.title || "计时结束",
            message: "倒计时 " + seconds + " 秒结束",
            kind: "timer",
            repeat: "once"
          });
          return okTool({ id: r.id, at: r.at, local: formatLocal(new Date(r.at)), title: r.title }, "计时 " + seconds + " 秒");
        }
        case "list_alarms": {
          const r = await cap("system.alarm.list", {});
          const list = (r.alarms || []).map((a) => ({ id: a.id, local: formatLocal(new Date(a.at)), at: a.at, title: a.title, message: a.message, repeat: a.repeat }));
          return okTool({ alarms: list }, list.length + " 个闹钟/提醒");
        }
        case "cancel_alarm": {
          if (!args.id) throw new Error("缺少 id");
          await cap("system.alarm.cancel", { id: String(args.id) });
          return okTool({ cancelled: true, id: args.id }, "已取消");
        }
        case "open_url": {
          const r = await cap("system.browser.open", { url: String(args.url || "") });
          return okTool(r, "已打开网页");
        }
        case "remember": {
          const content = String(args.content || "").trim();
          if (!content) throw new Error("记忆内容为空");
          if (!config.memory.includes(content)) {
            config.memory.push(content);
            await saveConfig();
          }
          return okTool({ remembered: content, total: config.memory.length }, "已记住");
        }
        case "forget_memory": {
          let removed = [];
          if (args.index !== undefined && args.index !== null) {
            const i = Math.round(Number(args.index)) - 1;
            if (i >= 0 && i < config.memory.length) removed = config.memory.splice(i, 1);
          } else if (args.content) {
            const needle = String(args.content);
            const before = config.memory.length;
            config.memory = config.memory.filter((m) => m.indexOf(needle) < 0);
            if (config.memory.length !== before) removed = [needle];
          }
          await saveConfig();
          return okTool({ removed: removed, total: config.memory.length }, removed.length ? "已删除记忆" : "没有匹配的记忆");
        }
        case "music_search": {
          const list = await searchMusic(String(args.query || ""));
          toolState.music.lastResults = list;
          toolState.music.query = String(args.query || "");
          return okTool({ query: args.query, songs: list.map((s, i) => ({ index: i + 1, id: s.id, name: s.name, artists: s.artists, album: s.album, durationSec: s.durationSec })) }, "找到 " + list.length + " 首");
        }
        case "music_play":
          return await playMusic(args);
        case "music_control":
          return await controlMusic(String(args.action || "status"));
        case "mi_list_devices": {
          const r = await miService("mihome.devices.list", { refresh: !!args.refresh });
          return okTool(r.result, r.summary);
        }
        case "mi_device_info": {
          const r = await miService("mihome.devices.info", { device: args.device });
          return okTool(r.result, r.summary);
        }
        case "mi_control": {
          const r = await miService("mihome.devices.control", args);
          return okTool(r.result, r.summary);
        }
        case "mi_get_prop": {
          const r = await miService("mihome.prop.get", args);
          return okTool(r.result, r.summary);
        }
        case "mi_set_prop": {
          const r = await miService("mihome.prop.set", args);
          return okTool(r.result, r.summary);
        }
        case "mi_action": {
          const r = await miService("mihome.action", args);
          return okTool(r.result, r.summary);
        }
        case "smart_home": {
          if (args.action === "list") {
            const states = await haRequest("GET", "/api/states");
            const allow = ["light", "switch", "climate", "cover", "vacuum", "media_player", "sensor", "binary_sensor", "fan", "lock"];
            const list = (Array.isArray(states) ? states : []).filter((s) => {
              const domain = String(s.entity_id || "").split(".")[0];
              return allow.indexOf(domain) >= 0;
            }).slice(0, 80).map((s) => ({
              entity_id: s.entity_id,
              name: (s.attributes && s.attributes.friendly_name) || s.entity_id,
              state: s.state,
              unit: (s.attributes && s.attributes.unit_of_measurement) || ""
            }));
            return okTool({ entities: list }, "共 " + list.length + " 个实体");
          }
          if (args.action === "call") {
            if (!args.domain || !args.service) throw new Error("需要 domain 和 service");
            const body = Object.assign({}, args.data || {});
            if (args.entity_id) body.entity_id = args.entity_id;
            const r = await haRequest("POST", "/api/services/" + encodeURIComponent(args.domain) + "/" + encodeURIComponent(args.service), body);
            return okTool({ called: true, result: r }, "已执行 " + args.domain + "." + args.service);
          }
          throw new Error("不支持的操作：" + args.action);
        }
        default:
          return errTool("未知工具：" + name);
      }
    } catch (e) {
      return errTool(capMsg(e));
    }
  }

  /* ---------- 对话请求 ---------- */
  function buildApiMessages() {
    const conv = currentConv();
    const msgs = [];
    let sys = config.systemPrompt || DEFAULT_CONFIG.systemPrompt;
    const now = new Date();
    sys += "\n\n当前时间：" + formatLocal(now) + "（" + weekdayName(now) + "）。";
    sys += "\n你可以使用工具查询时间/天气、控制音量、设置闹钟倒计时提醒、查询设备状态与位置、搜索并播放音乐、打开网页、管理长期记忆、控制米家设备（若已配置小米账号：优先 mi_list_devices / mi_device_info / mi_control，必要时 mi_get_prop / mi_set_prop / mi_action）和 Home Assistant（若已配置：smart_home）。需要实时信息或操作设备时必须调用工具，不要编造结果。";
    if (config.memory && config.memory.length) {
      sys += "\n\n长期记忆（请记住并在合适时使用）：\n" + config.memory.map((x, i) => (i + 1) + ". " + x).join("\n");
    }
    msgs.push({ role: "system", content: sys });
    const history = conv.messages.filter((m) => !m.error && (m.role === "user" || m.role === "assistant")).slice(-16);
    history.forEach((m) => msgs.push({ role: m.role, content: m.content }));
    return msgs;
  }

  function chatUrl() {
    return String(config.baseUrl || "").replace(/\/+$/, "") + "/chat/completions";
  }

  function rememberFromUser(text) {
    const m = String(text || "").match(/^记住[：:，,\s]*(.+)$/s);
    if (!m) return;
    const item = m[1].trim();
    if (!item) return;
    if (!config.memory.includes(item)) {
      config.memory.push(item);
      saveConfig();
      toast("已记住：" + item.slice(0, 30));
    }
  }

  async function streamChat(messages, assistant, onContent, useTools) {
    const body = {
      model: config.model,
      messages: messages,
      stream: true
    };
    if (useTools) {
      body.tools = TOOL_DEFS;
      body.tool_choice = "auto";
    }
    let res = await fetch(chatUrl(), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": "Bearer " + config.apiKey
      },
      body: JSON.stringify(body),
      signal: abortController.signal
    });
    if (!res.ok && res.status === 400 && useTools) {
      let detail = "";
      try { detail = await res.text(); } catch (e) {}
      if (/tool|function/i.test(detail)) {
        body.tools = undefined;
        body.tool_choice = undefined;
        res = await fetch(chatUrl(), {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": "Bearer " + config.apiKey
          },
          body: JSON.stringify(body),
          signal: abortController.signal
        });
      } else {
        throw new Error("HTTP 400" + (detail ? " · " + detail.slice(0, 180) : ""));
      }
    }
    if (!res.ok) {
      let detail = "";
      try { detail = await res.text(); } catch (e) {}
      throw new Error("HTTP " + res.status + (detail ? " · " + detail.slice(0, 180) : ""));
    }
    const ctype = (res.headers.get("content-type") || "").toLowerCase();
    let usage = null;
    let content = "";
    let toolCalls = [];
    if (ctype.indexOf("text/event-stream") >= 0 && res.body && res.body.getReader) {
      const reader = res.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let buffer = "";
      let done = false;
      while (!done) {
        const part = await reader.read();
        if (part.done) break;
        buffer += decoder.decode(part.value, { stream: true });
        let idx;
        while ((idx = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, idx).replace(/\r$/, "");
          buffer = buffer.slice(idx + 1);
          if (!line.startsWith("data:")) continue;
          const payload = line.slice(5).trim();
          if (!payload) continue;
          if (payload === "[DONE]") { done = true; break; }
          let obj;
          try { obj = JSON.parse(payload); } catch (e) { continue; }
          if (obj.usage) usage = obj.usage;
          const choice = obj.choices && obj.choices[0];
          if (!choice) continue;
          const delta = choice.delta || {};
          if (delta.content) {
            content += delta.content;
            onContent(delta.content);
          }
          if (delta.tool_calls && delta.tool_calls.length) {
            delta.tool_calls.forEach((tc) => {
              const i = tc.index !== undefined ? tc.index : toolCalls.length;
              if (!toolCalls[i]) toolCalls[i] = { id: "", name: "", arguments: "" };
              if (tc.id) toolCalls[i].id = tc.id;
              if (tc.function) {
                if (tc.function.name) toolCalls[i].name += tc.function.name;
                if (tc.function.arguments) toolCalls[i].arguments += tc.function.arguments;
              }
            });
          }
        }
        if (done) break;
      }
    } else {
      const obj = await res.json();
      const msg = obj.choices && obj.choices[0] && obj.choices[0].message;
      content = (msg && msg.content) || "";
      usage = obj.usage || null;
      if (msg && msg.tool_calls && msg.tool_calls.length) {
        toolCalls = msg.tool_calls.map((tc) => ({
          id: tc.id || "",
          name: (tc.function && tc.function.name) || "",
          arguments: (tc.function && tc.function.arguments) || "{}"
        }));
      }
      if (content) onContent(content);
    }
    return { content: content, toolCalls: toolCalls.filter((x) => x && x.name), usage: usage };
  }

  async function sendMessage(text) {
    const content = String(text || "").trim();
    if (!content || generating) return;
    if (!config.apiKey) {
      toast("请先在设置里填写 API Key");
      openSettings(false);
      return;
    }
    if (config.tts || toolState.ttsSessionId || toolState.systemTtsActive) stopSpeaking();
    const conv = currentConv();
    conv.messages.push({ role: "user", content: content });
    if (conv.title === "新对话") conv.title = content.slice(0, 18);
    conv.updatedAt = Date.now();
    rememberFromUser(content);
    const apiMessages = buildApiMessages();

    const assistant = { role: "assistant", content: "", meta: "" };
    conv.messages.push(assistant);
    saveConversations();
    renderMessages();
    renderWidgetReply();
    renderConvSelect();

    generating = true;
    setStatus("thinking");
    setSendState(true);
    abortController = new AbortController();
    const started = Date.now();

    try {
      const messages = apiMessages.slice();
      let totalTokens = 0;
      const usedTools = [];
      const useTools = config.toolsEnabled !== false;
      for (let round = 0; round < 6; round++) {
        const result = await streamChat(messages, assistant, (piece) => {
          assistant.content += piece;
          updateStreamingMessage(assistant);
        }, useTools);
        if (result.usage && result.usage.total_tokens) totalTokens += result.usage.total_tokens;
        if (result.toolCalls.length) {
          const calls = result.toolCalls.map((tc, i) => ({
            id: tc.id || ("call_" + Date.now().toString(36) + "_" + i),
            type: "function",
            function: { name: tc.name, arguments: tc.arguments || "{}" }
          }));
          messages.push({ role: "assistant", content: result.content || null, tool_calls: calls });
          if (!assistant.content) {
            assistant.content = "（正在执行：" + calls.map((c) => c.function.name).join("、") + "…）";
            updateStreamingMessage(assistant);
          }
          for (const c of calls) {
            let toolArgs = {};
            try { toolArgs = JSON.parse(c.function.arguments || "{}"); } catch (e) { toolArgs = {}; }
            const out = await executeTool(c.function.name, toolArgs);
            usedTools.push(c.function.name + (out.ok ? "" : "✗"));
            messages.push({
              role: "tool",
              tool_call_id: c.id,
              content: JSON.stringify(out.result !== undefined ? out.result : { error: "failed" })
            });
          }
          if (assistant.content.indexOf("（正在执行：") === 0) {
            assistant.content = "";
            updateStreamingMessage(assistant);
          }
          saveConversations();
          continue;
        }
        break;
      }

      if (!assistant.content) assistant.content = "（空回复）";
      const elapsed = (Date.now() - started) / 1000;
      let meta = "耗时 " + elapsed.toFixed(1) + "s";
      if (totalTokens) meta = "tokens " + totalTokens + " · " + meta;
      if (usedTools.length) meta = "工具 " + usedTools.join("、") + " · " + meta;
      assistant.meta = meta;
      conv.updatedAt = Date.now();
      saveConversations();
      renderMessages();
      renderWidgetReply();
      const stats = $("f-stats");
      if (stats) stats.textContent = meta + " · " + (config.model || "");
      setStatus("idle");
      if (config.tts) speak(assistant.content);
    } catch (err) {
      if (err && err.name === "AbortError") {
        if (!assistant.content) {
          assistant.content = "（已停止）";
        }
        assistant.meta = "已停止";
        saveConversations();
        renderMessages();
        renderWidgetReply();
        setStatus("idle");
      } else {
        assistant.error = true;
        assistant.content = "请求失败：" + (err && err.message ? err.message : String(err));
        assistant.meta = "";
        saveConversations();
        renderMessages();
        renderWidgetReply();
        setStatus("error");
      }
    } finally {
      generating = false;
      abortController = null;
      setSendState(false);
    }
  }

  function updateStreamingMessage(assistant) {
    const box = $("messages");
    if (!box) return;
    const nodes = box.querySelectorAll(".msg.assistant");
    const last = nodes[nodes.length - 1];
    if (last) {
      last.textContent = assistant.content;
    } else {
      renderMessages();
      return;
    }
    box.scrollTop = box.scrollHeight;
    const w = $("w-reply");
    if (w) {
      w.textContent = assistant.content.replace(/\s+/g, " ").trim().slice(-160);
      w.classList.add("active");
    }
  }

  function setSendState(disabled) {
    ["w-send", "f-send"].forEach((id) => { const b = $(id); if (b) b.disabled = disabled; });
    const stop = $("f-stop");
    if (stop) stop.classList.toggle("hidden", !disabled);
  }

  function stopGenerating() {
    if (abortController) abortController.abort();
  }

  /* ---------- 语音 ---------- */
  function cleanForSpeech(text) {
    return String(text || "").replace(/```[\s\S]*?```/g, " ").replace(/[#*`>_~|]/g, "").replace(/\s+/g, " ").trim().slice(0, 400);
  }

  async function stopSpeaking() {
    try { if (window.speechSynthesis) window.speechSynthesis.cancel(); } catch (e) {}
    if (toolState.systemTtsActive) {
      toolState.systemTtsActive = false;
      try { await cap("media.tts.stop", {}); } catch (e) {}
    }
    if (toolState.ttsSessionId) {
      try { await cap("media.playback.stop", { sessionId: toolState.ttsSessionId }); } catch (e) {}
      toolState.ttsSessionId = null;
    }
  }

  async function speak(text) {
    const clean = cleanForSpeech(text);
    if (!clean) return;
    await stopSpeaking();
    if (config.ttsBaseUrl && config.ttsApiKey) {
      try {
        const base = String(config.ttsBaseUrl).replace(/\/+$/, "");
        const res = await httpRequest({
          url: base + "/audio/speech",
          method: "POST",
          headers: { "Authorization": "Bearer " + config.ttsApiKey, "Content-Type": "application/json" },
          body: JSON.stringify({
            model: config.ttsModel || "tts-1",
            input: clean,
            voice: config.ttsVoice || "alloy",
            response_format: "mp3"
          }),
          timeoutMs: 30000,
          maxBytes: 2 * 1024 * 1024
        });
        if (res.status >= 400) throw new Error("HTTP " + res.status);
        let b64 = res.bodyBase64;
        if (!b64 && res.body) b64 = bytesToB64(new TextEncoder().encode(res.body));
        if (!b64) throw new Error("没有返回音频");
        const r = await cap("media.playback.start", { dataBase64: b64, extension: "mp3", volume: 1.0 });
        toolState.ttsSessionId = r.sessionId;
        setStatus("speaking");
        return;
      } catch (e) {
        toast("云端朗读失败：" + capMsg(e));
      }
    }
    try {
      const r = await cap("media.tts.speak", { text: clean, rate: config.ttsRate || 1 });
      if (r && r.speaking) { toolState.systemTtsActive = true; setStatus("speaking"); return; }
    } catch (e) { /* 系统 TTS 不可用，尝试网页朗读 */ }
    try {
      if (!window.speechSynthesis) return;
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(clean);
      u.lang = "zh-CN";
      u.onstart = () => setStatus("speaking");
      u.onend = () => setStatus("idle");
      window.speechSynthesis.speak(u);
    } catch (e) {}
  }

  function scheduleMicPoll() {
    const rec = toolState.rec;
    if (!rec.active) return;
    rec.timer = setTimeout(async () => {
      if (!rec.active) return;
      try {
        const r = await PadDesk.stream.read(rec.streamId);
        if (rec.active && r && r.data) {
          const chunk = b64ToBytes(r.data);
          rec.pcm.push(chunk);
          if (rec.auto && rec.vad) processVad(chunk);
        }
      } catch (e) {}
      if (rec.active) scheduleMicPoll();
    }, 50);
  }

  function beginMicSession(rec, r, auto) {
    rec.active = true;
    rec.sessionId = r.sessionId;
    rec.lastSessionId = r.sessionId;
    rec.streamId = r.streamId;
    rec.sampleRate = r.sampleRate || 16000;
    rec.pcm = [];
    rec.auto = !!auto;
    rec.vadNoSpeech = false;
    rec.vad = auto ? { active: true, startAt: Date.now(), speechStarted: false, lastVoiceAt: 0, floor: 100000, loudFrames: 0 } : null;
    recording = true;
    setMicState(true);
    setStatus("speaking");
    toast(auto ? ((toolState.wake.prompt || "我在") + "，请说") : "正在录音，再点一次结束");
    scheduleMicPoll();
  }

  function pcmRms(bytes) {
    const n = Math.floor(bytes.length / 2);
    if (!n) return 0;
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const v = (bytes[2 * i] | (bytes[2 * i + 1] << 8)) << 16 >> 16;
      sum += v * v;
    }
    return Math.sqrt(sum / n);
  }

  function processVad(bytes) {
    const rec = toolState.rec;
    const v = rec.vad;
    if (!v || !v.active || !rec.active) return;
    const rms = pcmRms(bytes);
    if (rms < v.floor) v.floor = rms;
    const th = Math.max(350, v.floor * 2.2);
    const now = Date.now();
    if (rms > th) {
      v.loudFrames++;
      if (v.loudFrames >= 2) {
        v.speechStarted = true;
        v.lastVoiceAt = now;
      }
    } else {
      v.loudFrames = 0;
    }
    if (v.speechStarted && now - v.lastVoiceAt > 1200) {
      v.active = false;
      stopRecording();
      return;
    }
    if (!v.speechStarted && now - v.startAt > 5000) {
      v.active = false;
      rec.vadNoSpeech = true;
      stopRecording();
      return;
    }
    if (now - v.startAt > 12000) {
      v.active = false;
      stopRecording();
    }
  }

  async function toggleRecording() {
    if (recording) {
      stopRecording();
      return;
    }
    const rec = toolState.rec;
    if (window.PadDesk && PadDesk.capability) {
      const micArgs = { sampleRate: 16000, channels: 1, frameMs: 100 };
      try {
        const r = await cap("media.microphone.start", micArgs);
        beginMicSession(rec, r, false);
        return;
      } catch (e) {
        const code = e && e.code;
        if (code === "PAD-PRM-001") {
          toast("麦克风权限未授予");
          return;
        }
        if (code === "PAD-MED-002") {
          const stale = rec.sessionId || rec.lastSessionId;
          if (stale) {
            try { await cap("media.microphone.stop", { sessionId: stale }); } catch (e2) {}
            try {
              const r2 = await cap("media.microphone.start", micArgs);
              beginMicSession(rec, r2, false);
              return;
            } catch (e3) {
              toast("麦克风正被占用，请稍后重试");
              return;
            }
          }
          toast("麦克风正被占用，请稍后重试");
          return;
        }
        toast("麦克风启动失败：" + capMsg(e));
        return;
      }
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) {
      toast("当前环境不支持录音");
      return;
    }
    try {
      mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      chunks = [];
      mediaRecorder = new MediaRecorder(mediaStream);
      mediaRecorder.ondataavailable = (ev) => { if (ev.data && ev.data.size) chunks.push(ev.data); };
      mediaRecorder.onstop = async () => {
        const blob = new Blob(chunks, { type: mediaRecorder.mimeType || "audio/webm" });
        releaseMedia();
        await transcribe(blob, "voice.webm");
      };
      mediaRecorder.start();
      recording = true;
      setMicState(true);
      setStatus("speaking");
      toast("正在录音，再点一次结束");
    } catch (e) {
      toast("无法使用麦克风：" + capMsg(e));
    }
  }

  async function stopRecording() {
    const rec = toolState.rec;
    if (rec.active) {
      rec.active = false;
      recording = false;
      if (rec.timer) clearTimeout(rec.timer);
      rec.timer = null;
      setMicState(false);
      try { await cap("media.microphone.stop", { sessionId: rec.sessionId }); } catch (e) {}
      for (let i = 0; i < 12; i++) {
        let r = null;
        try { r = await PadDesk.stream.read(rec.streamId); } catch (e) { break; }
        if (r && r.data) {
          rec.pcm.push(b64ToBytes(r.data));
          continue;
        }
        if (!r || r.done || !r.data) break;
      }
      const pcmChunks = rec.pcm;
      const sampleRate = rec.sampleRate || 16000;
      const wasAuto = rec.auto;
      const noSpeech = rec.vadNoSpeech;
      rec.sessionId = null; rec.streamId = null; rec.pcm = [];
      rec.auto = false; rec.vad = null; rec.vadNoSpeech = false;
      let total = 0;
      pcmChunks.forEach((c) => { total += c.length; });
      if (wasAuto && noSpeech) {
        toast("没有听到说话");
        setStatus("idle");
        resumeWake();
        return;
      }
      if (total < 3200) {
        toast(wasAuto ? "没有听到说话" : "录音太短，请说完后再点结束");
        setStatus("idle");
        if (wasAuto) resumeWake();
        return;
      }
      const merged = new Uint8Array(total);
      let off = 0;
      pcmChunks.forEach((c) => { merged.set(c, off); off += c.length; });
      const wav = buildWav(merged, sampleRate);
      setStatus("thinking");
      toast("正在识别语音…");
      await transcribe(new Blob([wav], { type: "audio/wav" }), "voice.wav");
      return;
    }
    try { if (mediaRecorder && mediaRecorder.state !== "inactive") mediaRecorder.stop(); } catch (e) {}
    recording = false;
    setMicState(false);
    setStatus("idle");
  }

  function wakeThreshold() {
    const s = Number(config.wakeSensitivity || 2);
    if (s <= 1) return 0.35;
    if (s >= 3) return 0.15;
    return 0.25;
  }

  async function applyWakeConfig() {
    if (!window.PadDesk || !PadDesk.capability) return;
    try {
      if (config.wakeEnabled) {
        await cap("voice.wakeword.start", { threshold: wakeThreshold() });
      } else {
        await cap("voice.wakeword.stop", {});
      }
    } catch (e) {
      if (config.wakeEnabled) {
        const code = e && e.code;
        if (code === "PAD-PRM-001" || code === "PAD-PRM-002") toast("语音唤醒需要先授予「语音唤醒」权限");
        else if (code === "PAD-CAP-001") toast("当前框架不支持语音唤醒（需 0.14.0+）");
        else toast("语音唤醒启动失败：" + capMsg(e));
      }
    }
  }

  function resumeWake() {
    if (!config.wakeEnabled) return;
    if (!window.PadDesk || !PadDesk.capability) return;
    if (toolState.rec.active) return;
    cap("voice.wakeword.resume", {}).catch(() => {});
  }

  async function playWakeFeedback() {
    if (!WAKE_REPLIES.length) return;
    let idx = Math.floor(Math.random() * WAKE_REPLIES.length);
    if (WAKE_REPLIES.length > 1 && idx === lastWakeReply) idx = (idx + 1) % WAKE_REPLIES.length;
    lastWakeReply = idx;
    const item = WAKE_REPLIES[idx];
    toolState.wake.prompt = item.label;
    toast(item.label);
    let delayMs = 150;
    try {
      const res = await fetch(item.file, { cache: "force-cache" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const buf = await res.arrayBuffer();
      const b64 = bytesToB64(new Uint8Array(buf));
      const out = await cap("media.playback.start", { dataBase64: b64, extension: "mp3", volume: 1.0 });
      delayMs = (out && out.durationMs ? out.durationMs : 700) + 100;
    } catch (e) {
      delayMs = 150;
    }
    await new Promise((r) => setTimeout(r, delayMs));
  }

  async function onWakeDetected(payload) {
    if (!config.wakeEnabled) return;
    const now = Date.now();
    if (now - toolState.wake.lastTriggerAt < 1500) return;
    toolState.wake.lastTriggerAt = now;
    if (recording || toolState.rec.active) return;
    if (generating) {
      toast("正在回复中，请稍候");
      resumeWake();
      return;
    }
    const rec = toolState.rec;
    await playWakeFeedback();
    if (recording || toolState.rec.active) return;
    const micArgs = { sampleRate: 16000, channels: 1, frameMs: 100 };
    try {
      const r = await cap("media.microphone.start", micArgs);
      beginMicSession(rec, r, true);
    } catch (e) {
      const code = e && e.code;
      if (code === "PAD-PRM-001") toast("麦克风权限未授予");
      else if (code === "PAD-MED-002") {
        const stale = rec.sessionId || rec.lastSessionId;
        if (stale) {
          try { await cap("media.microphone.stop", { sessionId: stale }); } catch (e2) {}
          try {
            const r2 = await cap("media.microphone.start", micArgs);
            beginMicSession(rec, r2, true);
            return;
          } catch (e3) {}
        }
        toast("麦克风正被占用，请稍后重试");
      } else {
        toast("麦克风启动失败：" + capMsg(e));
      }
      resumeWake();
    }
  }

  function releaseMedia() {
    try { if (mediaStream) mediaStream.getTracks().forEach((t) => t.stop()); } catch (e) {}
    mediaStream = null;
    mediaRecorder = null;
  }

  function setMicState(on) {
    ["w-mic", "f-mic"].forEach((id) => { const b = $(id); if (b) b.classList.toggle("recording", !!on); });
  }

  async function readErrorDetail(res) {
    try {
      const text = await res.text();
      try {
        const j = JSON.parse(text);
        return j.error || j.message || text;
      } catch (e) { return text; }
    } catch (e) { return ""; }
  }

  async function transcribeAssemblyAI(blob) {
    const key = String(config.assemblyAiKey || "").trim();
    if (!key) throw new Error("请先在设置中填写 AssemblyAI API Key");
    const auth = { "Authorization": key };
    const upRes = await fetch("https://api.assemblyai.com/v2/upload", {
      method: "POST",
      headers: Object.assign({ "Content-Type": "application/octet-stream" }, auth),
      body: blob
    });
    if (!upRes.ok) {
      const detail = await readErrorDetail(upRes);
      throw new Error("上传失败 HTTP " + upRes.status + (detail ? " · " + String(detail).slice(0, 140) : ""));
    }
    const up = await upRes.json();
    if (!up || !up.upload_url) throw new Error("上传失败：未返回 upload_url");
    const model = String(config.assemblyAiModel || "assemblyai-stt-3-7").trim();
    const trRes = await fetch("https://api.assemblyai.com/v2/transcript", {
      method: "POST",
      headers: Object.assign({ "Content-Type": "application/json" }, auth),
      body: JSON.stringify({ audio_url: up.upload_url, speech_models: [model], language_code: "zh" })
    });
    if (!trRes.ok) {
      const detail = await readErrorDetail(trRes);
      throw new Error("创建转写失败 HTTP " + trRes.status + (detail ? " · " + String(detail).slice(0, 140) : ""));
    }
    const job = await trRes.json();
    if (!job || !job.id) throw new Error("创建转写失败：未返回任务 id");
    for (let i = 0; i < 80; i++) {
      await new Promise((r) => setTimeout(r, 1500));
      const pRes = await fetch("https://api.assemblyai.com/v2/transcript/" + encodeURIComponent(job.id), { headers: auth });
      if (!pRes.ok) {
        const detail = await readErrorDetail(pRes);
        throw new Error("查询转写失败 HTTP " + pRes.status + (detail ? " · " + String(detail).slice(0, 140) : ""));
      }
      const data = await pRes.json();
      if (data.status === "completed") return String(data.text || "").trim();
      if (data.status === "error") throw new Error(data.error || "AssemblyAI 转写失败");
    }
    throw new Error("AssemblyAI 识别超时");
  }

  async function transcribe(blob, filename) {
    try {
      let text = "";
      if (String(config.asrProvider || "openai") === "assemblyai") {
        toast("正在上传录音并识别…");
        text = await transcribeAssemblyAI(blob);
      } else {
        const base = String(config.asrBaseUrl || config.baseUrl || "").replace(/\/+$/, "");
        const key = config.asrApiKey || config.apiKey;
        if (!base || !key) throw new Error("请先配置语音识别服务与 API Key");
        const fd = new FormData();
        fd.append("file", blob, filename || "voice.wav");
        fd.append("model", config.asrModel || "whisper-1");
        fd.append("language", "zh");
        const res = await fetch(base + "/audio/transcriptions", {
          method: "POST",
          headers: { "Authorization": "Bearer " + key },
          body: fd
        });
        if (!res.ok) {
          const detail = await readErrorDetail(res);
          throw new Error("HTTP " + res.status + (detail ? " · " + String(detail).slice(0, 120) : ""));
        }
        const data = await res.json();
        text = (data && data.text ? data.text : "").trim();
      }
      if (!text) throw new Error("没有识别到内容");
      setStatus("idle");
      const input = document.body.classList.contains("compact") ? $("w-input") : $("f-input");
      if (input) input.value = "";
      sendMessage(text);
      setTimeout(resumeWake, 1500);
    } catch (e) {
      setStatus("idle");
      toast("语音识别失败：" + capMsg(e));
      resumeWake();
    }
  }

  /* ---------- 设置 / 记忆弹窗 ---------- */
  let modalMode = "settings";

  function field(label, id, value, opts) {
    const o = opts || {};
    const wrap = document.createElement("div");
    wrap.className = "field" + (o.row ? " row" : "");
    const lab = document.createElement("label");
    lab.textContent = label;
    lab.setAttribute("for", id);
    let input;
    if (o.multiline) {
      input = document.createElement("textarea");
      input.rows = o.rows || 3;
    } else if (o.select) {
      input = document.createElement("select");
      o.select.forEach((v) => {
        const opt = document.createElement("option");
        opt.value = v;
        opt.textContent = v;
        input.appendChild(opt);
      });
    } else {
      input = document.createElement("input");
      input.type = o.password ? "password" : "text";
    }
    input.id = id;
    input.value = value == null ? "" : value;
    if (o.placeholder) input.placeholder = o.placeholder;
    if (o.row) {
      wrap.appendChild(input);
      wrap.appendChild(lab);
    } else {
      wrap.appendChild(lab);
      wrap.appendChild(input);
    }
    if (o.hint) {
      const h = document.createElement("div");
      h.className = "hint";
      h.textContent = o.hint;
      wrap.appendChild(h);
    }
    return wrap;
  }

  function openSettings(focusMemory) {
    modalMode = focusMemory ? "memory" : "settings";
    $("modal-title").textContent = focusMemory ? "长期记忆" : "设置";
    const body = $("modal-body");
    body.innerHTML = "";
    if (focusMemory) {
      body.appendChild(field("每条记忆一行；聊天里说“记住……”也会自动加入", "m-memory", (config.memory || []).join("\n"), { multiline: true, rows: 8 }));
    } else {
      body.appendChild(field("BaseURL（对话模型，OpenAI 兼容）", "m-baseurl", config.baseUrl, { placeholder: "http://192.168.1.148:3000/v1" }));
      body.appendChild(field("API Key", "m-apikey", config.apiKey, { password: true, placeholder: "sk-..." }));
      body.appendChild(field("模型", "m-model", config.model, { placeholder: "deepseek/deepseek-v4-flash" }));
      body.appendChild(field("系统提示词 / 人格", "m-system", config.systemPrompt, { multiline: true, rows: 4 }));
      body.appendChild(field("长期记忆（每条一行）", "m-memory", (config.memory || []).join("\n"), { multiline: true, rows: 4 }));
      body.appendChild(field("默认城市（天气）", "m-city", config.weatherCity, { placeholder: "北京" }));
      body.appendChild(field("语音识别服务", "m-asrprovider", String(config.asrProvider || "openai") === "assemblyai" ? "AssemblyAI" : "OpenAI 兼容", { select: ["OpenAI 兼容", "AssemblyAI"], hint: "AssemblyAI 为预录转写：录完音后上传识别，按小时计费（$50 赠金约 238 小时 STT-3.7）" }));
      body.appendChild(field("AssemblyAI API Key", "m-aai-key", config.assemblyAiKey, { password: true, placeholder: "AssemblyAI API Key" }));
      body.appendChild(field("AssemblyAI 模型", "m-aai-model", config.assemblyAiModel || "assemblyai-stt-3-7", { select: ["assemblyai-stt-3-7", "universal-2"], hint: "assemblyai-stt-3-7 中文最准（$0.21/小时）；universal-2 更便宜（$0.15/小时）" }));
      body.appendChild(field("语音识别 BaseURL（OpenAI 兼容，留空同 BaseURL）", "m-asrbase", config.asrBaseUrl, { placeholder: "https://api.openai.com/v1" }));
      body.appendChild(field("语音识别 API Key（留空同 API Key）", "m-asrkey", config.asrApiKey, { password: true }));
      body.appendChild(field("语音识别模型", "m-asr", config.asrModel, { placeholder: "whisper-1" }));
      body.appendChild(field("语音唤醒（离线，说“小爱同学”）", "m-wake", config.wakeEnabled ? "开启" : "关闭", { select: ["关闭", "开启"], hint: "开启后由框架前台服务离线监听唤醒词；唤醒后自动录音，说完静音约 1 秒自动结束并识别。需要授予「语音唤醒」权限" }));
      body.appendChild(field("唤醒灵敏度", "m-wake-sens", ["低", "中", "高"][Math.max(0, Math.min(2, Number(config.wakeSensitivity || 2) - 1))], { select: ["低", "中", "高"], hint: "高灵敏度更容易唤醒，也更容易误唤醒" }));
      body.appendChild(field("自动朗读回复", "m-tts", config.tts ? "开启" : "关闭", { row: true, select: ["关闭", "开启"] }));
      body.appendChild(field("朗读 BaseURL（可选，OpenAI 兼容 /audio/speech）", "m-ttsbase", config.ttsBaseUrl, { placeholder: "https://api.openai.com/v1" }));
      body.appendChild(field("朗读 API Key", "m-ttskey", config.ttsApiKey, { password: true }));
      body.appendChild(field("朗读模型", "m-ttsmodel", config.ttsModel, { placeholder: "tts-1" }));
      body.appendChild(field("朗读音色", "m-ttsvoice", config.ttsVoice, { placeholder: "alloy" }));
      body.appendChild(field("音乐 API 地址（可选，NeteaseCloudMusicApi）", "m-musicapi", config.musicApiBase, { placeholder: "留空使用公共接口" }));
      body.appendChild(field("智能家居 Home Assistant 地址（可选）", "m-haurl", config.haUrl, { placeholder: "http://192.168.1.x:8123" }));
      body.appendChild(field("智能家居 Home Assistant Token（可选）", "m-hatoken", config.haToken, { password: true }));
      const miHint = document.createElement("div");
      miHint.id = "m-mihint";
      miHint.className = "hint";
      miHint.textContent = "米家账号登录与设备控制已拆分为独立模块「米家」（mi-home）：请在 PadDesk 主页打开「米家」模块登录小米账号；对话中的 mi_* 工具会自动调用该模块。";
      body.appendChild(miHint);
    }
    $("modal").classList.remove("hidden");
  }

  async function saveModal() {
    if (modalMode === "memory") {
      const text = $("m-memory") ? $("m-memory").value : "";
      config.memory = text.split("\n").map((s) => s.trim()).filter(Boolean);
      await saveConfig();
      toast("记忆已保存");
    } else {
      config.baseUrl = ($("m-baseurl").value || "").trim();
      config.apiKey = ($("m-apikey").value || "").trim();
      config.model = ($("m-model").value || "").trim();
      config.systemPrompt = ($("m-system").value || "").trim() || DEFAULT_CONFIG.systemPrompt;
      config.memory = ($("m-memory").value || "").split("\n").map((s) => s.trim()).filter(Boolean);
      config.weatherCity = ($("m-city").value || "").trim() || "北京";
      config.asrProvider = $("m-asrprovider").value === "AssemblyAI" ? "assemblyai" : "openai";
      config.assemblyAiKey = ($("m-aai-key").value || "").trim();
      config.assemblyAiModel = ($("m-aai-model").value || "").trim() || "assemblyai-stt-3-7";
      config.asrBaseUrl = ($("m-asrbase").value || "").trim();
      config.asrApiKey = ($("m-asrkey").value || "").trim();
      config.asrModel = ($("m-asr").value || "").trim() || "whisper-1";
      config.wakeEnabled = $("m-wake").value === "开启";
      config.wakeSensitivity = ["低", "中", "高"].indexOf($("m-wake-sens").value) + 1 || 2;
      config.tts = $("m-tts").value === "开启";
      config.ttsBaseUrl = ($("m-ttsbase").value || "").trim();
      config.ttsApiKey = ($("m-ttskey").value || "").trim();
      config.ttsModel = ($("m-ttsmodel").value || "").trim() || "tts-1";
      config.ttsVoice = ($("m-ttsvoice").value || "").trim() || "alloy";
      config.musicApiBase = ($("m-musicapi").value || "").trim();
      config.haUrl = ($("m-haurl").value || "").trim();
      config.haToken = ($("m-hatoken").value || "").trim();
      await saveConfig();
      await applyWakeConfig();
      toast("设置已保存");
    }
    $("modal").classList.add("hidden");
  }

  /* ---------- 事件绑定 ---------- */
  function bind() {
    $("w-send").addEventListener("click", () => {
      const input = $("w-input");
      const v = input.value;
      input.value = "";
      sendMessage(v);
    });
    $("w-input").addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        $("w-send").click();
      }
    });
    $("w-new").addEventListener("click", createNewConversation);
    $("w-settings").addEventListener("click", () => openSettings(false));
    $("w-mic").addEventListener("click", toggleRecording);

    $("f-send").addEventListener("click", () => {
      const input = $("f-input");
      const v = input.value;
      input.value = "";
      autoGrow(input);
      sendMessage(v);
    });
    $("f-input").addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        $("f-send").click();
      }
    });
    $("f-input").addEventListener("input", (e) => autoGrow(e.target));
    $("f-stop").addEventListener("click", stopGenerating);
    $("f-new").addEventListener("click", createNewConversation);
    $("f-memory").addEventListener("click", () => openSettings(true));
    $("f-settings").addEventListener("click", () => openSettings(false));
    $("f-mic").addEventListener("click", toggleRecording);
    $("conv-select").addEventListener("change", (e) => switchConversation(e.target.value));

    $("modal-close").addEventListener("click", () => $("modal").classList.add("hidden"));
    $("modal-cancel").addEventListener("click", () => $("modal").classList.add("hidden"));
    $("modal-save").addEventListener("click", saveModal);

    window.addEventListener("resize", updateCompact);
  }

  function autoGrow(el) {
    el.style.height = "auto";
    el.style.height = Math.min(110, el.scrollHeight) + "px";
  }

  async function ensurePermissions() {
    try {
      if (window.PadDesk && PadDesk.capability) {
        await PadDesk.capability.invoke("network.status", {});
      }
    } catch (e) { /* 用户拒绝时由后续请求报错提示 */ }
  }

  async function init() {
    updateCompact();
    bind();
    await loadConfig();
    await loadConversations();
    renderConvSelect();
    renderMessages();
    renderWidgetReply();
    setStatus("idle");
    ensurePermissions();
    if (config.wakeEnabled) applyWakeConfig();
    if (window.PadDesk && PadDesk.events && PadDesk.events.on) {
      try {
        PadDesk.events.on("core.voice.wakeword.detected", (payload) => { onWakeDetected(payload); });
        PadDesk.events.on("core.media.playback.completed", (payload) => {
          if (!payload) return;
          if (toolState.ttsSessionId && payload.sessionId === toolState.ttsSessionId) {
            toolState.ttsSessionId = null;
            setStatus("idle");
          }
          if (toolState.music.sessionId && payload.sessionId === toolState.music.sessionId) {
            toolState.music.playing = false;
            toolState.music.paused = false;
          }
        });
      } catch (e) {}
    }
    if (window.PadDesk && PadDesk.visibility && PadDesk.visibility.on) {
      PadDesk.visibility.on((visible) => {
        if (!visible) return;
        loadConversations().then(() => {
          renderConvSelect();
          renderMessages();
          renderWidgetReply();
        });
      });
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
