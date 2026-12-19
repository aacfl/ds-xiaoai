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
    asrModel: "whisper-1",
    tts: false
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

  function uid() {
    return "c" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  function toast(text) {
    const el = $("toast");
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

  /* ---------- 对话请求 ---------- */
  function buildApiMessages() {
    const conv = currentConv();
    const msgs = [];
    let sys = config.systemPrompt || DEFAULT_CONFIG.systemPrompt;
    if (config.memory && config.memory.length) {
      sys += "\n\n长期记忆（请记住并在合适时使用）：\n" + config.memory.map((x) => "- " + x).join("\n");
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

  async function sendMessage(text) {
    const content = String(text || "").trim();
    if (!content || generating) return;
    if (!config.apiKey) {
      toast("请先在设置里填写 API Key");
      openSettings(false);
      return;
    }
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
      const res = await fetch(chatUrl(), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": "Bearer " + config.apiKey
        },
        body: JSON.stringify({
          model: config.model,
          messages: apiMessages,
          stream: true
        }),
        signal: abortController.signal
      });

      if (!res.ok) {
        let detail = "";
        try { detail = await res.text(); } catch (e) {}
        throw new Error("HTTP " + res.status + (detail ? " · " + detail.slice(0, 180) : ""));
      }

      const ctype = (res.headers.get("content-type") || "").toLowerCase();
      let usage = null;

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
            if (!payload || payload === "[DONE]") { if (payload === "[DONE]") done = true; continue; }
            try {
              const obj = JSON.parse(payload);
              if (obj.usage) usage = obj.usage;
              const delta = obj.choices && obj.choices[0] && obj.choices[0].delta;
              const piece = delta && (delta.content || "");
              if (piece) {
                assistant.content += piece;
                updateStreamingMessage(assistant);
              }
            } catch (e) { /* 忽略无法解析的分片 */ }
          }
          if (done) break;
        }
      } else {
        const obj = await res.json();
        const msg = obj.choices && obj.choices[0] && obj.choices[0].message;
        assistant.content = (msg && msg.content) || "";
        usage = obj.usage || null;
        updateStreamingMessage(assistant);
      }

      if (!assistant.content) assistant.content = "（空回复）";
      const elapsed = (Date.now() - started) / 1000;
      let meta = "耗时 " + elapsed.toFixed(1) + "s";
      if (usage && usage.total_tokens) {
        meta = "tokens " + usage.total_tokens + " · " + meta;
      }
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
  function speak(text) {
    try {
      if (!window.speechSynthesis) return;
      const clean = String(text || "").replace(/[#*`>_~]/g, "").replace(/\s+/g, " ").trim().slice(0, 400);
      if (!clean) return;
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(clean);
      u.lang = "zh-CN";
      u.onstart = () => setStatus("speaking");
      u.onend = () => setStatus("idle");
      window.speechSynthesis.speak(u);
    } catch (e) {}
  }

  async function toggleRecording() {
    if (recording) {
      stopRecording();
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) {
      toast("当前环境不支持网页录音；语音将后续接入框架麦克风");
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
        await transcribe(blob);
      };
      mediaRecorder.start();
      recording = true;
      setMicState(true);
      setStatus("speaking");
      toast("正在录音，再点一次结束");
    } catch (e) {
      toast("无法使用麦克风：" + (e && e.message ? e.message : e));
    }
  }

  function stopRecording() {
    try { if (mediaRecorder && mediaRecorder.state !== "inactive") mediaRecorder.stop(); } catch (e) {}
    recording = false;
    setMicState(false);
    setStatus("idle");
  }

  function releaseMedia() {
    try { if (mediaStream) mediaStream.getTracks().forEach((t) => t.stop()); } catch (e) {}
    mediaStream = null;
    mediaRecorder = null;
  }

  function setMicState(on) {
    ["w-mic", "f-mic"].forEach((id) => { const b = $(id); if (b) b.classList.toggle("recording", !!on); });
  }

  async function transcribe(blob) {
    if (!config.apiKey) { toast("请先填写 API Key"); return; }
    setStatus("thinking");
    toast("正在识别语音…");
    try {
      const fd = new FormData();
      fd.append("file", blob, "voice.webm");
      fd.append("model", config.asrModel || "whisper-1");
      fd.append("language", "zh");
      const res = await fetch(String(config.baseUrl || "").replace(/\/+$/, "") + "/audio/transcriptions", {
        method: "POST",
        headers: { "Authorization": "Bearer " + config.apiKey },
        body: fd
      });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const data = await res.json();
      const text = (data && data.text ? data.text : "").trim();
      if (!text) throw new Error("没有识别到内容");
      setStatus("idle");
      const input = document.body.classList.contains("compact") ? $("w-input") : $("f-input");
      if (input) input.value = "";
      sendMessage(text);
    } catch (e) {
      setStatus("idle");
      toast("语音识别失败：" + (e && e.message ? e.message : e));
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
      body.appendChild(field("BaseURL", "m-baseurl", config.baseUrl, { placeholder: "http://192.168.1.148:3000/v1" }));
      body.appendChild(field("API Key", "m-apikey", config.apiKey, { password: true, placeholder: "sk-..." }));
      body.appendChild(field("模型", "m-model", config.model, { placeholder: "deepseek/deepseek-v4-flash" }));
      body.appendChild(field("系统提示词 / 人格", "m-system", config.systemPrompt, { multiline: true, rows: 4 }));
      body.appendChild(field("长期记忆（每条一行）", "m-memory", (config.memory || []).join("\n"), { multiline: true, rows: 4 }));
      body.appendChild(field("语音识别模型", "m-asr", config.asrModel, { placeholder: "whisper-1" }));
      body.appendChild(field("自动朗读回复", "m-tts", config.tts ? "开启" : "关闭", { row: true, select: ["关闭", "开启"] }));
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
      config.asrModel = ($("m-asr").value || "").trim() || "whisper-1";
      config.tts = $("m-tts").value === "开启";
      await saveConfig();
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
