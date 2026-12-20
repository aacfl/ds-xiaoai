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
    asrBaseUrl: "",
    asrApiKey: "",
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
    miUser: "",
    miPass: "",
    miCountry: "cn",
    miAuth: null,
    toolsEnabled: true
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
    rec: { active: false, sessionId: null, streamId: null, pcm: [], sampleRate: 16000, timer: null, busy: false }
  };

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

  /* ---------- 米家直连（小米账号 + 米家云端 API） ---------- */
  const STORE_MI = "dsxiaoai.mihome.v1";
  const MI_UA_TMPL = "Android-7.1.1-1.0.0-ONEPLUS A3010-136-%s APP/xiaomi.smarthome APPV/62830";

  function utf8Bytes(str) {
    if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(String(str));
    const s = unescape(encodeURIComponent(String(str)));
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }
  function bytesToUtf8(bytes) {
    if (typeof TextDecoder !== "undefined") return new TextDecoder().decode(bytes);
    let s = "";
    for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return decodeURIComponent(escape(s));
  }
  function md5Hex(str) {
    const bytes = utf8Bytes(str);
    const S = [7,12,17,22,7,12,17,22,7,12,17,22,7,12,17,22,5,9,14,20,5,9,14,20,5,9,14,20,5,9,14,20,4,11,16,23,4,11,16,23,4,11,16,23,4,11,16,23,6,10,15,21,6,10,15,21,6,10,15,21,6,10,15,21];
    const K = new Uint32Array(64);
    for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) >>> 0;
    const len = bytes.length;
    const padded = new Uint8Array((((len + 8) >> 6) + 1) << 6);
    padded.set(bytes);
    padded[len] = 0x80;
    const view = new DataView(padded.buffer);
    const bitLen = len * 8;
    view.setUint32(padded.length - 8, bitLen >>> 0, true);
    view.setUint32(padded.length - 4, Math.floor(bitLen / 4294967296), true);
    let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
    const M = new Uint32Array(16);
    for (let off = 0; off < padded.length; off += 64) {
      for (let i = 0; i < 16; i++) M[i] = view.getUint32(off + i * 4, true);
      let A = a0, B = b0, C = c0, D = d0;
      for (let i = 0; i < 64; i++) {
        let F, g;
        if (i < 16) { F = (B & C) | (~B & D); g = i; }
        else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; }
        else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; }
        else { F = C ^ (B | ~D); g = (7 * i) % 16; }
        F = (F + A + K[i] + M[g]) >>> 0;
        A = D; D = C; C = B;
        B = (B + ((F << S[i]) | (F >>> (32 - S[i])))) >>> 0;
      }
      a0 = (a0 + A) >>> 0; b0 = (b0 + B) >>> 0; c0 = (c0 + C) >>> 0; d0 = (d0 + D) >>> 0;
    }
    const out = new Uint8Array(16);
    const ov = new DataView(out.buffer);
    ov.setUint32(0, a0, true); ov.setUint32(4, b0, true); ov.setUint32(8, c0, true); ov.setUint32(12, d0, true);
    let hex = "";
    for (let i = 0; i < 16; i++) hex += out[i].toString(16).padStart(2, "0");
    return hex;
  }
  function sha1Bytes(bytes) {
    const len = bytes.length;
    const padded = new Uint8Array((((len + 8) >> 6) + 1) << 6);
    padded.set(bytes);
    padded[len] = 0x80;
    const view = new DataView(padded.buffer);
    const bitLen = len * 8;
    view.setUint32(padded.length - 4, bitLen >>> 0, false);
    view.setUint32(padded.length - 8, Math.floor(bitLen / 4294967296), false);
    let h0 = 0x67452301, h1 = 0xefcdab89, h2 = 0x98badcfe, h3 = 0x10325476, h4 = 0xc3d2e1f0;
    for (let off = 0; off < padded.length; off += 64) {
      const W = new Uint32Array(80);
      for (let i = 0; i < 16; i++) W[i] = view.getUint32(off + i * 4, false);
      for (let i = 16; i < 80; i++) {
        const x = W[i - 3] ^ W[i - 8] ^ W[i - 14] ^ W[i - 16];
        W[i] = (x << 1) | (x >>> 31);
      }
      let a = h0, b = h1, c = h2, d = h3, e = h4;
      for (let i = 0; i < 80; i++) {
        let f, k;
        if (i < 20) { f = (b & c) | (~b & d); k = 0x5a827999; }
        else if (i < 40) { f = b ^ c ^ d; k = 0x6ed9eba1; }
        else if (i < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8f1bbcdc; }
        else { f = b ^ c ^ d; k = 0xca62c1d6; }
        const t = (((a << 5) | (a >>> 27)) + f + e + k + W[i]) >>> 0;
        e = d; d = c; c = (b << 30) | (b >>> 2); b = a; a = t;
      }
      h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0; h4 = (h4 + e) >>> 0;
    }
    const out = new Uint8Array(20);
    const ov = new DataView(out.buffer);
    ov.setUint32(0, h0, false); ov.setUint32(4, h1, false); ov.setUint32(8, h2, false); ov.setUint32(12, h3, false); ov.setUint32(16, h4, false);
    return out;
  }
  const SHA256_K = new Uint32Array([
    0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
    0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
    0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
    0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
    0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
    0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
    0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
    0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
  ]);
  function sha256Bytes(bytes) {
    const len = bytes.length;
    const padded = new Uint8Array((((len + 8) >> 6) + 1) << 6);
    padded.set(bytes);
    padded[len] = 0x80;
    const view = new DataView(padded.buffer);
    const bitLen = len * 8;
    view.setUint32(padded.length - 4, bitLen >>> 0, false);
    view.setUint32(padded.length - 8, Math.floor(bitLen / 4294967296), false);
    const H = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
    const W = new Uint32Array(64);
    for (let off = 0; off < padded.length; off += 64) {
      for (let i = 0; i < 16; i++) W[i] = view.getUint32(off + i * 4, false);
      for (let i = 16; i < 64; i++) {
        const s0 = ((W[i - 15] >>> 7) | (W[i - 15] << 25)) ^ ((W[i - 15] >>> 18) | (W[i - 15] << 14)) ^ (W[i - 15] >>> 3);
        const s1 = ((W[i - 2] >>> 17) | (W[i - 2] << 15)) ^ ((W[i - 2] >>> 19) | (W[i - 2] << 13)) ^ (W[i - 2] >>> 10);
        W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
      }
      let a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
      for (let i = 0; i < 64; i++) {
        const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        const ch = (e & f) ^ (~e & g);
        const t1 = (h + S1 + ch + SHA256_K[i] + W[i]) >>> 0;
        const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const t2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
      H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
    }
    const out = new Uint8Array(32);
    const ov = new DataView(out.buffer);
    for (let i = 0; i < 8; i++) ov.setUint32(i * 4, H[i], false);
    return out;
  }
  function rc4Crypt(keyBytes, dataBytes, drop) {
    const S = new Uint8Array(256);
    for (let i = 0; i < 256; i++) S[i] = i;
    let j = 0;
    for (let i = 0; i < 256; i++) {
      j = (j + S[i] + keyBytes[i % keyBytes.length]) & 255;
      const t = S[i]; S[i] = S[j]; S[j] = t;
    }
    let i = 0;
    j = 0;
    const skip = drop || 0;
    for (let n = 0; n < skip; n++) {
      i = (i + 1) & 255; j = (j + S[i]) & 255;
      const t = S[i]; S[i] = S[j]; S[j] = t;
    }
    const out = new Uint8Array(dataBytes.length);
    for (let n = 0; n < dataBytes.length; n++) {
      i = (i + 1) & 255; j = (j + S[i]) & 255;
      const t = S[i]; S[i] = S[j]; S[j] = t;
      out[n] = dataBytes[n] ^ S[(S[i] + S[j]) & 255];
    }
    return out;
  }
  function randBytes(n) {
    const out = new Uint8Array(n);
    try { crypto.getRandomValues(out); return out; } catch (e) {}
    for (let i = 0; i < n; i++) out[i] = Math.floor(Math.random() * 256);
    return out;
  }
  function randLower(n) {
    const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
    let s = "";
    for (let i = 0; i < n; i++) s += chars[Math.floor(Math.random() * chars.length)];
    return s;
  }
  function miSignedNonce(ssecurity, nonce) {
    const a = b64ToBytes(String(ssecurity));
    const b = b64ToBytes(String(nonce));
    const buf = new Uint8Array(a.length + b.length);
    buf.set(a);
    buf.set(b, a.length);
    return bytesToB64(sha256Bytes(buf));
  }
  function miNonce() {
    const rnd = randBytes(8);
    const minutes = Math.floor(Date.now() / 60000);
    const mb = [];
    let m = minutes;
    while (m > 0) { mb.unshift(m & 255); m = Math.floor(m / 256); }
    if (!mb.length) mb.push(0);
    const out = new Uint8Array(8 + mb.length);
    out.set(rnd);
    out.set(mb, 8);
    return bytesToB64(out);
  }
  function miSha1Sign(method, url, params, signedNonce) {
    let path = new URL(url).pathname;
    if (path.indexOf("/app/") === 0) path = path.slice(4);
    const arr = [String(method || "POST").toUpperCase(), path];
    Object.keys(params).forEach((k) => arr.push(k + "=" + params[k]));
    arr.push(signedNonce);
    return bytesToB64(sha1Bytes(utf8Bytes(arr.join("&"))));
  }
  function miEncrypt(signedNonce, data) {
    return bytesToB64(rc4Crypt(b64ToBytes(signedNonce), utf8Bytes(String(data)), 1024));
  }
  function miDecrypt(signedNonce, b64) {
    return bytesToUtf8(rc4Crypt(b64ToBytes(signedNonce), b64ToBytes(String(b64)), 1024));
  }
  function miParseJson(text) {
    const t = String(text || "").replace(/^&&&START&&&/, "").trim();
    try { return JSON.parse(t); } catch (e) { return null; }
  }
  function miAbsorbCookies(res, jar) {
    const list = (res && res.setCookie) || [];
    for (const raw of list) {
      const parts = String(raw).split(";");
      const head = parts[0];
      const eq = head.indexOf("=");
      if (eq <= 0) continue;
      const name = head.slice(0, eq).trim();
      let value = head.slice(eq + 1).trim();
      if (/^".*"$/.test(value)) value = value.slice(1, -1);
      const attrs = parts.slice(1).join(";").toLowerCase();
      if (!name) continue;
      if (value === "EXPIRED" || /max-age\s*=\s*0\b/.test(attrs) || /expires=thu, 01 jan 1970/.test(attrs)) {
        delete jar[name];
        continue;
      }
      jar[name] = value;
    }
  }
  function miCookieHeader(jar) {
    return Object.keys(jar).map((k) => k + "=" + jar[k]).join("; ");
  }
  function loadMiStore() {
    try { return JSON.parse(localStorage.getItem(STORE_MI) || "{}") || {}; } catch (e) { return {}; }
  }
  function saveMiStore(s) {
    try { localStorage.setItem(STORE_MI, JSON.stringify(s)); } catch (e) {}
  }

  let miCaptcha = null;

  async function miLoginAttempt(username, password, country, captchaCode) {
    const c = String(country || "cn").toLowerCase() || "cn";
    let ua, clientId, jar, j1;
    if (miCaptcha && captchaCode) {
      ua = miCaptcha.ua;
      clientId = miCaptcha.clientId;
      jar = Object.assign({}, miCaptcha.jar);
      j1 = miCaptcha.step1;
      if (miCaptcha.captchaIck) jar.ick = miCaptcha.captchaIck;
    } else {
      miCaptcha = null;
      clientId = randLower(16);
      ua = MI_UA_TMPL.replace("%s", clientId);
      jar = { sdkVersion: "3.8.6", deviceId: clientId };
      const r1 = await httpRequest({
        url: "https://account.xiaomi.com/pass/serviceLogin?sid=xiaomiio&_json=true",
        method: "GET",
        headers: { "User-Agent": ua, "Cookie": miCookieHeader(jar) },
        timeoutMs: 15000,
        maxBytes: 256 * 1024
      });
      miAbsorbCookies(r1, jar);
      if (r1.status >= 400) throw new Error("小米账号服务返回 HTTP " + r1.status);
      j1 = miParseJson(r1.body);
      if (!j1) throw new Error("小米账号服务返回内容无法解析");
    }
    const form = {
      user: username,
      hash: md5Hex(password).toUpperCase(),
      callback: j1.callback || "",
      sid: j1.sid || "xiaomiio",
      qs: j1.qs || "",
      _sign: j1._sign || ""
    };
    let authUrl = "https://account.xiaomi.com/pass/serviceLoginAuth2?_json=true";
    if (captchaCode) {
      form.captCode = String(captchaCode).trim();
      authUrl += "&_dc=" + Date.now();
    }
    const formBody = Object.keys(form).map((k) => encodeURIComponent(k) + "=" + encodeURIComponent(form[k])).join("&");
    const r2 = await httpRequest({
      url: authUrl,
      method: "POST",
      headers: { "User-Agent": ua, "Cookie": miCookieHeader(jar), "Content-Type": "application/x-www-form-urlencoded" },
      body: formBody,
      timeoutMs: 15000,
      maxBytes: 256 * 1024
    });
    miAbsorbCookies(r2, jar);
    const j2 = miParseJson(r2.body) || {};
    if (!j2.location) {
      const cap = j2.captchaUrl;
      if (cap) {
        const capUrl = /^https?:/i.test(cap) ? cap : ("https://account.xiaomi.com" + (cap.charAt(0) === "/" ? "" : "/") + cap);
        const rImg = await httpRequest({
          url: capUrl,
          method: "GET",
          headers: { "User-Agent": ua, "Cookie": miCookieHeader(jar) },
          timeoutMs: 15000,
          maxBytes: 256 * 1024,
          noFollow: true
        });
        const tmp = {};
        miAbsorbCookies(rImg, tmp);
        const ick = tmp.ick || jar.ick || "";
        let image = "";
        if (rImg.bodyBase64) {
          image = "data:" + (rImg.contentType || "image/png") + ";base64," + rImg.bodyBase64;
        }
        miCaptcha = { ua: ua, clientId: clientId, jar: jar, step1: j1, captchaIck: ick };
        return { needCaptcha: true, image: image, message: j2.description || j2.desc || "需要图形验证码" };
      }
      if (j2.notificationUrl) {
        miCaptcha = null;
        return await miStartVerify(ua, clientId, jar, j1, username, password, c, j2.notificationUrl);
      }
      miCaptcha = null;
      throw new Error("小米账号登录失败：" + (j2.description || j2.desc || ("错误码 " + j2.code)));
    }
    miCaptcha = null;
    const ssecurity = j2.ssecurity || "";
    const userId = String(j2.userId || "");
    let loc = j2.location;
    const jar2 = Object.assign({}, jar);
    for (let hop = 0; hop < 5; hop++) {
      const r3 = await httpRequest({
        url: loc,
        method: "GET",
        headers: { "User-Agent": ua, "Cookie": miCookieHeader(jar2) },
        timeoutMs: 15000,
        maxBytes: 256 * 1024,
        noFollow: true
      });
      miAbsorbCookies(r3, jar2);
      if (jar2.serviceToken) break;
      if ([301, 302, 303, 307, 308].indexOf(r3.status) >= 0 && r3.headers && r3.headers.location) {
        loc = new URL(r3.headers.location, loc).toString();
        continue;
      }
      break;
    }
    if (!jar2.serviceToken) throw new Error("小米账号登录失败：未拿到 serviceToken");
    if (!ssecurity) throw new Error("小米账号登录失败：缺少 ssecurity");
    return {
      auth: {
        userId: userId || String(jar2.userId || ""),
        serviceToken: jar2.serviceToken,
        ssecurity: ssecurity,
        clientId: clientId,
        ua: ua,
        country: c,
        username: username
      }
    };
  }

  async function miLogin(username, password, country) {
    const out = await miLoginAttempt(username, password, country, null);
    if (out.needCaptcha) throw new Error("小米账号登录需要图形验证码，请打开设置点击“登录米家并测试”并输入验证码");
    if (out.needVerifyCode) throw new Error("小米账号需要" + (out.channel === "Email" ? "邮箱" : "手机") + "验证码，请打开设置点击“登录米家并测试”完成验证");
    if (out.needVerify) throw new Error("小米账号需要二次验证，请打开设置点击“登录米家并测试”完成验证");
    return out.auth;
  }

  let miVerify = null;

  function miAbsUrl(u) {
    const s = String(u || "");
    if (/^https?:/i.test(s)) return s;
    return "https://account.xiaomi.com" + (s.charAt(0) === "/" ? "" : "/") + s;
  }
  async function miAccountGet(url, ua, jar) {
    const r = await httpRequest({
      url: miAbsUrl(url),
      method: "GET",
      headers: { "User-Agent": ua, "Cookie": miCookieHeader(jar) },
      timeoutMs: 15000,
      maxBytes: 512 * 1024,
      noFollow: true
    });
    miAbsorbCookies(r, jar);
    return { res: r, json: miParseJson(r.body) || {} };
  }
  async function miAccountPost(url, ua, jar, form, extraCookies, query) {
    const ck = Object.assign({}, jar, extraCookies || {});
    const body = Object.keys(form).map((k) => encodeURIComponent(k) + "=" + encodeURIComponent(form[k])).join("&");
    let full = miAbsUrl(url);
    if (query) full += (full.indexOf("?") >= 0 ? "&" : "?") + query;
    const r = await httpRequest({
      url: full,
      method: "POST",
      headers: { "User-Agent": ua, "Cookie": miCookieHeader(ck), "Content-Type": "application/x-www-form-urlencoded" },
      body: body,
      timeoutMs: 15000,
      maxBytes: 512 * 1024,
      noFollow: true
    });
    miAbsorbCookies(r, jar);
    return { res: r, json: miParseJson(r.body) || {} };
  }
  async function miFollowForToken(url, ua, jar, maxHop) {
    let cur = miAbsUrl(url);
    for (let hop = 0; hop < (maxHop || 6); hop++) {
      const r = await httpRequest({
        url: cur,
        method: "GET",
        headers: { "User-Agent": ua, "Cookie": miCookieHeader(jar) },
        timeoutMs: 15000,
        maxBytes: 512 * 1024,
        noFollow: true
      });
      miAbsorbCookies(r, jar);
      if (jar.serviceToken) return true;
      if ([301, 302, 303, 307, 308].indexOf(r.status) >= 0 && r.headers && r.headers.location) {
        cur = new URL(r.headers.location, cur).toString();
        continue;
      }
      break;
    }
    return !!jar.serviceToken;
  }

  async function miStartVerify(ua, clientId, jar, step1, username, password, country, verifyUrl) {
    const abs = miAbsUrl(verifyUrl);
    let parsed;
    try { parsed = new URL(abs); } catch (e) { throw new Error("小米验证地址无效"); }
    if (parsed.protocol !== "https:" || parsed.hostname !== "account.xiaomi.com") {
      throw new Error("小米验证地址不受支持");
    }
    const listUrl = parsed.origin + "/identity/list" + parsed.search;
    const listRes = await miAccountGet(listUrl, ua, jar);
    const list = listRes.json || {};
    if (!jar.identity_session) throw new Error("小米验证会话获取失败");
    let options = Array.isArray(list.options) ? list.options.filter((x) => typeof x === "number") : [];
    if (!options.length && typeof list.flag === "number") options = [list.flag];
    const supported = options.filter((f) => f === 4 || f === 8);
    if (!supported.length) throw new Error("小米账号没有可用的验证方式");
    const flag = supported.indexOf(8) >= 0 ? 8 : 4;
    const channel = flag === 4 ? "Phone" : "Email";
    miVerify = {
      ua: ua, clientId: clientId, jar: jar, step1: step1,
      username: username, password: password, country: country,
      verifyUrl: abs, flag: flag, channel: channel, ticketSent: false, captchaPending: false
    };
    return await miSendVerifyTicket("");
  }

  async function miSendVerifyTicket(captcha) {
    if (!miVerify) throw new Error("验证会话已过期，请重新登录");
    const v = miVerify;
    const probe = await miAccountGet("/identity/auth/verify" + v.channel + "?_flag=" + v.flag + "&_json=true", v.ua, v.jar);
    if (!probe.json || probe.json.code !== 0) {
      throw new Error("小米验证通道不可用：" + ((probe.json && (probe.json.description || probe.json.desc)) || "请稍后重试"));
    }
    const form = { _flag: v.flag, retry: 0, _json: "true", icode: captcha || "" };
    const extra = {};
    if (v.captchaIck) extra.ick = v.captchaIck;
    const sendRes = await miAccountPost("/identity/auth/send" + v.channel + "Ticket?_dc=" + Date.now(), v.ua, v.jar, form, extra);
    const json = sendRes.json || {};
    if (json.code === 0) {
      v.ticketSent = true;
      v.captchaPending = false;
      v.captchaIck = "";
      return {
        needVerifyCode: true,
        channel: v.channel,
        hint: v.channel === "Email" ? "验证码已发送到邮箱" : "验证码已发送到手机"
      };
    }
    if (json.code === 87001 && json.captchaUrl) {
      const capUrl = miAbsUrl(json.captchaUrl);
      const rImg = await httpRequest({
        url: capUrl,
        method: "GET",
        headers: { "User-Agent": v.ua, "Cookie": miCookieHeader(v.jar) },
        timeoutMs: 15000,
        maxBytes: 256 * 1024,
        noFollow: true
      });
      const tmp = {};
      miAbsorbCookies(rImg, tmp);
      v.captchaIck = tmp.ick || "";
      v.captchaPending = true;
      let image = "";
      if (rImg.bodyBase64) image = "data:" + (rImg.contentType || "image/png") + ";base64," + rImg.bodyBase64;
      return { needCaptcha: true, stage: "verifySend", image: image, message: "发送验证码需要图形验证码" };
    }
    throw new Error("发送验证码失败：" + (json.description || json.desc || ("错误码 " + json.code)));
  }

  async function miSubmitVerifyCode(ticket) {
    const v = miVerify;
    if (!v) throw new Error("验证会话已过期，请重新登录");
    if (!v.ticketSent) throw new Error("请先获取验证码");
    const code = String(ticket || "").trim();
    if (!code) throw new Error("请输入验证码");
    const form = { _flag: v.flag, ticket: code, trust: "false", _json: "true" };
    const verifyRes = await miAccountPost("/identity/auth/verify" + v.channel + "?_dc=" + Date.now(), v.ua, v.jar, form);
    const json = verifyRes.json || {};
    if (json.code !== 0 || !json.location) {
      throw new Error("验证码验证失败：" + (json.description || json.desc || "验证码错误或已过期"));
    }
    await miFollowForToken(json.location, v.ua, v.jar, 6);
    let j1b = {};
    try {
      const r = await httpRequest({
        url: "https://account.xiaomi.com/pass/serviceLogin?sid=xiaomiio&_json=true",
        method: "GET",
        headers: { "User-Agent": v.ua, "Cookie": miCookieHeader(v.jar) },
        timeoutMs: 15000,
        maxBytes: 256 * 1024,
        noFollow: true
      });
      miAbsorbCookies(r, v.jar);
      j1b = miParseJson(r.body) || {};
    } catch (e) {}
    if (!v.jar.serviceToken && j1b.location) {
      await miFollowForToken(j1b.location, v.ua, v.jar, 5);
    }
    if (!v.jar.serviceToken) throw new Error("验证成功但未拿到登录令牌，请重试");
    if (!j1b.ssecurity) throw new Error("验证成功但缺少安全密钥，请重试");
    const auth = {
      userId: String(j1b.userId || v.jar.userId || ""),
      serviceToken: v.jar.serviceToken,
      ssecurity: j1b.ssecurity,
      clientId: v.clientId,
      ua: v.ua,
      country: v.country,
      username: v.username
    };
    miVerify = null;
    return { auth: auth };
  }

  function miAuthValid(a) { return !!(a && a.serviceToken && a.ssecurity && a.userId); }

  async function miEnsureAuth() {
    if (miAuthValid(config.miAuth)) return config.miAuth;
    if (!config.miUser || !config.miPass) {
      throw new Error("未配置米家：请在设置里填写小米账号和密码");
    }
    const a = await miLogin(config.miUser, config.miPass, config.miCountry || "cn");
    config.miAuth = a;
    await saveConfig();
    return a;
  }

  async function miApi(api, data, method) {
    const a = await miEnsureAuth();
    const m = String(method || "POST").toUpperCase();
    const srv = String(a.country || "cn").toLowerCase();
    const host = (!srv || srv === "cn") ? "api.io.mi.com" : (srv + ".api.io.mi.com");
    const url = "https://" + host + "/app/" + String(api).replace(/^\/+/, "");
    const params = {};
    if (data !== undefined && data !== null) params.data = JSON.stringify(data);
    const nonce = miNonce();
    const signed = miSignedNonce(a.ssecurity, nonce);
    params.rc4_hash__ = miSha1Sign(m, url, params, signed);
    Object.keys(params).forEach((k) => { params[k] = miEncrypt(signed, params[k]); });
    params.signature = miSha1Sign(m, url, params, signed);
    params.ssecurity = a.ssecurity;
    params._nonce = nonce;
    const body = Object.keys(params).map((k) => encodeURIComponent(k) + "=" + encodeURIComponent(params[k])).join("&");
    const cookies = [
      "userId=" + a.userId,
      "serviceToken=" + a.serviceToken,
      "yetAnotherServiceToken=" + a.serviceToken,
      "locale=zh_CN",
      "timezone=GMT%2B08:00",
      "is_daylight=0",
      "dst_offset=0",
      "channel=MI_APP_STORE"
    ].join("; ");
    const res = await httpRequest({
      url: url,
      method: m,
      headers: {
        "User-Agent": a.ua || MI_UA_TMPL.replace("%s", a.clientId || "abcdef0123456789"),
        "X-XIAOMI-PROTOCAL-FLAG-CLI": "PROTOCAL-HTTP2",
        "Content-Type": "application/x-www-form-urlencoded",
        "MIOT-ENCRYPT-ALGORITHM": "ENCRYPT-RC4",
        "Accept-Encoding": "identity",
        "Cookie": cookies
      },
      body: m === "GET" ? undefined : body,
      timeoutMs: 20000,
      maxBytes: 4 * 1024 * 1024
    });
    const text = res.body || "";
    if (res.status >= 400 && !text) throw new Error("小米云 HTTP " + res.status);
    const trimmed = text.trim();
    let parsed = null;
    if (trimmed.charAt(0) === "{" || trimmed.charAt(0) === "[") {
      parsed = miParseJson(trimmed);
    } else if (trimmed) {
      try { parsed = miParseJson(miDecrypt(signed, trimmed)); } catch (e) { parsed = null; }
    }
    if (!parsed) throw new Error("小米云返回无法解析（HTTP " + res.status + "）");
    if (parsed.code && parsed.code !== 0) {
      const msg = String(parsed.message || "");
      if (parsed.code === 3 || /auth|token|signature/i.test(msg)) {
        config.miAuth = null;
        await saveConfig();
        throw new Error("米家登录已失效，请重新登录：" + (msg || parsed.code));
      }
      throw new Error("小米云错误 " + parsed.code + "：" + msg);
    }
    return parsed.result !== undefined ? parsed.result : parsed;
  }

  async function miDeviceList(force) {
    const store = loadMiStore();
    const now = Date.now();
    if (!force && store.devices && store.devicesTs && now - store.devicesTs < 5 * 60 * 1000) return store.devices;
    const r = await miApi("home/device_list", { getVirtualModel: true, getHuamiDevices: 1, get_split_device: false, support_smart_home: true });
    const list = (r && r.list) || [];
    const devices = list.map((d) => ({
      did: String(d.did || ""),
      name: String(d.name || d.model || d.did || ""),
      model: String(d.model || ""),
      online: !!d.isOnline,
      room: String(d.room_name || d.roomName || ""),
      localip: String(d.localip || ""),
      token: String(d.token || "")
    }));
    store.devices = devices;
    store.devicesTs = now;
    saveMiStore(store);
    return devices;
  }

  async function miFetchSpec(model) {
    const store = loadMiStore();
    store.specs = store.specs || {};
    store.modelTypes = store.modelTypes || {};
    if (store.specs[model]) return store.specs[model];
    let type = store.modelTypes[model];
    if (!type) {
      const res = await httpRequest({
        url: "https://miot-spec.org/miot-spec-v2/instances?status=released",
        method: "GET",
        headers: { "Accept": "application/json" },
        timeoutMs: 30000,
        maxBytes: 4 * 1024 * 1024
      });
      if (res.status >= 400) throw new Error("获取米家设备规格列表失败 HTTP " + res.status);
      const j = miParseJson(res.body);
      const arr = (j && j.instances) || [];
      const wanted = {};
      (store.devices || []).forEach((d) => { if (d.model) wanted[d.model] = true; });
      wanted[model] = true;
      for (const it of arr) {
        if (it && it.model && wanted[it.model]) store.modelTypes[it.model] = it.type;
      }
      type = store.modelTypes[model];
      saveMiStore(store);
      if (!type) throw new Error("未找到设备型号 " + model + " 的米家规格");
    }
    const res2 = await httpRequest({
      url: "https://miot-spec.org/miot-spec-v2/instance?type=" + encodeURIComponent(type),
      method: "GET",
      headers: { "Accept": "application/json" },
      timeoutMs: 20000,
      maxBytes: 1024 * 1024
    });
    if (res2.status >= 400) throw new Error("获取米家设备规格失败 HTTP " + res2.status);
    const spec = miParseJson(res2.body);
    if (!spec || !spec.services) throw new Error("米家设备规格无法解析");
    store.specs[model] = spec;
    saveMiStore(store);
    return spec;
  }

  function miShortName(type, desc) {
    const parts = String(type || "").split(":");
    const key = parts.length >= 4 ? parts[3] : "";
    return key || String(desc || "");
  }
  function miSpecSummary(spec) {
    const out = [];
    for (const svc of (spec.services || [])) {
      const s = { siid: svc.iid, service: miShortName(svc.type, svc.description) };
      const props = (svc.properties || []).map((p) => {
        const o = { piid: p.iid, name: miShortName(p.type, p.description), format: p.format || "", access: p.access || [] };
        if (p["value-range"]) o.range = p["value-range"];
        if (p["value-list"]) o.values = (p["value-list"] || []).map((v) => ({ value: v.value, desc: v.description || "" }));
        if (p.unit) o.unit = p.unit;
        return o;
      });
      if (props.length) s.properties = props;
      const acts = (svc.actions || []).map((a) => {
        const o = { aiid: a.iid, name: miShortName(a.type, a.description) };
        if (a.in && a.in.length) o.in = a.in.map((x) => miShortName(x.type, x.description));
        if (a.out && a.out.length) o.out = a.out.map((x) => miShortName(x.type, x.description));
        return o;
      });
      if (acts.length) s.actions = acts;
      out.push(s);
    }
    return out;
  }
  async function miResolveDevice(query) {
    const q = String(query || "").trim();
    if (!q) throw new Error("需要指定设备名称或 did");
    const devices = await miDeviceList(false);
    let d = devices.find((x) => x.did === q);
    if (d) return d;
    const ql = q.toLowerCase();
    d = devices.find((x) => x.name.toLowerCase() === ql);
    if (d) return d;
    const partial = devices.filter((x) => {
      const full = (x.room ? x.room : "") + x.name;
      return x.name.toLowerCase().indexOf(ql) >= 0 || full.toLowerCase().indexOf(ql) >= 0;
    });
    if (partial.length === 1) return partial[0];
    if (partial.length > 1) {
      throw new Error("匹配到多个设备：" + partial.slice(0, 8).map((x) => x.name).join("、") + "，请说得更具体");
    }
    const names = devices.slice(0, 30).map((x) => x.name).join("、");
    throw new Error("没有找到设备“" + q + "”。当前设备：" + (names || "（无）"));
  }
  async function miGetProp(did, siid, piid) {
    const r = await miApi("miotspec/prop/get", { params: [{ did: did, siid: Number(siid), piid: Number(piid) }] });
    const item = Array.isArray(r) ? r[0] : r;
    if (!item) return null;
    if (item.code && item.code !== 0) throw new Error("米家属性读取失败 code " + item.code);
    return item.value;
  }
  async function miSetProp(did, siid, piid, value) {
    const r = await miApi("miotspec/prop/set", { params: [{ did: did, siid: Number(siid), piid: Number(piid), value: value }] });
    const item = Array.isArray(r) ? r[0] : r;
    if (item && item.code && item.code !== 0) throw new Error("米家属性设置失败 code " + item.code);
    return item;
  }
  async function miDoAction(did, siid, aiid, input) {
    const r = await miApi("miotspec/action", { params: { did: did, siid: Number(siid), aiid: Number(aiid), "in": input || [] } });
    if (r && r.code && r.code !== 0) throw new Error("米家动作执行失败 code " + r.code);
    return r;
  }
  function miFindProp(spec, key, needWrite) {
    const k = String(key || "").toLowerCase();
    for (const svc of (spec.services || [])) {
      for (const p of (svc.properties || [])) {
        const pkey = miShortName(p.type, p.description).toLowerCase();
        const pdesc = String(p.description || "").toLowerCase();
        if (pkey === k || pdesc === k) {
          if (needWrite && (p.access || []).indexOf("write") < 0) continue;
          return { siid: svc.iid, piid: p.iid, prop: p };
        }
      }
    }
    return null;
  }
  function miCoerceValue(prop, value) {
    const fmt = String(prop.format || "").toLowerCase();
    if (fmt === "bool") {
      if (typeof value === "boolean") return value;
      const s = String(value).toLowerCase();
      return ["1", "true", "on", "开", "打开", "yes"].indexOf(s) >= 0;
    }
    if (fmt === "uint" || fmt === "int" || fmt === "float") {
      const n = Number(value);
      if (!isFinite(n)) throw new Error("需要数字值");
      let v = fmt === "float" ? n : Math.round(n);
      const vr = prop["value-range"];
      if (Array.isArray(vr) && vr.length >= 2) {
        const min = Number(vr[0]);
        const max = Number(vr[1]);
        if (isFinite(min) && v < min) v = min;
        if (isFinite(max) && v > max) v = max;
      }
      return v;
    }
    return String(value);
  }
  async function miControl(args) {
    const device = await miResolveDevice(args.device);
    const spec = await miFetchSpec(device.model);
    const action = String(args.action || "status").toLowerCase();
    if (action === "status") {
      const targets = [];
      for (const svc of (spec.services || [])) {
        const svcKey = miShortName(svc.type, svc.description).toLowerCase();
        if (svcKey === "device-information") continue;
        for (const p of (svc.properties || [])) {
          if ((p.access || []).indexOf("read") < 0) continue;
          const key = miShortName(p.type, p.description).toLowerCase();
          if (["on", "brightness", "color-temperature", "mode", "target-temperature", "current-temperature", "fan-level", "speed-level", "temperature", "humidity", "heating", "cooking", "status", "battery-level", "charging-state"].indexOf(key) >= 0) {
            targets.push({ siid: svc.iid, piid: p.iid, key: key });
          }
        }
      }
      if (!targets.length) return okTool({ device: device.name, note: "没有常见可读状态属性，可用 mi_device_info 查看规格" }, device.name + " 无常用状态属性");
      const r = await miApi("miotspec/prop/get", { params: targets.map((t) => ({ did: device.did, siid: t.siid, piid: t.piid })) });
      const map = {};
      const arr = Array.isArray(r) ? r : [];
      targets.forEach((t, i) => {
        const item = arr.find((x) => x && x.siid === t.siid && x.piid === t.piid) || arr[i];
        if (item && item.code === 0) map[t.key] = item.value;
      });
      return okTool({ device: device.name, model: device.model, state: map }, device.name + "：" + Object.keys(map).map((k) => k + "=" + map[k]).join(" "));
    }
    if (action === "on" || action === "off" || action === "toggle") {
      const found = miFindProp(spec, "on", true);
      if (!found) throw new Error("该设备不支持开关控制");
      let target = action === "on";
      if (action === "toggle") {
        const cur = await miGetProp(device.did, found.siid, found.piid);
        target = !cur;
      }
      await miSetProp(device.did, found.siid, found.piid, target);
      return okTool({ device: device.name, on: target }, device.name + (target ? " 已打开" : " 已关闭"));
    }
    if (action === "set") {
      const key = String(args.property || "").toLowerCase();
      if (!key) throw new Error("set 需要 property（如 on / brightness / color-temperature / mode / target-temperature）");
      const found = miFindProp(spec, key, true);
      if (!found) throw new Error("设备没有可写的属性：" + key);
      const val = miCoerceValue(found.prop, args.value);
      await miSetProp(device.did, found.siid, found.piid, val);
      return okTool({ device: device.name, property: key, value: val }, device.name + " " + key + " 设为 " + val);
    }
    throw new Error("不支持的米家操作：" + action + "（支持 on/off/toggle/status/set）");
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
          const devices = await miDeviceList(!!args.refresh);
          const list = devices.map((d) => ({ did: d.did, name: d.name, model: d.model, online: d.online, room: d.room }));
          return okTool({ devices: list }, "共 " + list.length + " 个米家设备");
        }
        case "mi_device_info": {
          const device = await miResolveDevice(args.device);
          const spec = await miFetchSpec(device.model);
          return okTool({ device: device.name, did: device.did, model: device.model, services: miSpecSummary(spec) }, device.name + " 规格已获取");
        }
        case "mi_control":
          return await miControl(args);
        case "mi_get_prop": {
          const device = await miResolveDevice(args.device);
          const v = await miGetProp(device.did, args.siid, args.piid);
          return okTool({ device: device.name, siid: args.siid, piid: args.piid, value: v }, device.name + " = " + JSON.stringify(v));
        }
        case "mi_set_prop": {
          const device = await miResolveDevice(args.device);
          const r = await miSetProp(device.did, args.siid, args.piid, args.value);
          return okTool({ device: device.name, siid: args.siid, piid: args.piid, value: args.value, result: r }, "已设置");
        }
        case "mi_action": {
          const device = await miResolveDevice(args.device);
          const r = await miDoAction(device.did, args.siid, args.aiid, args.input || []);
          return okTool({ device: device.name, result: r }, "已执行");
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
        if (rec.active && r && r.data) rec.pcm.push(b64ToBytes(r.data));
      } catch (e) {}
      if (rec.active) scheduleMicPoll();
    }, 50);
  }

  async function toggleRecording() {
    if (recording) {
      stopRecording();
      return;
    }
    const rec = toolState.rec;
    if (window.PadDesk && PadDesk.capability) {
      try {
        const r = await cap("media.microphone.start", { sampleRate: 16000, channels: 1, frameMs: 100 });
        rec.active = true; rec.sessionId = r.sessionId; rec.streamId = r.streamId;
        rec.sampleRate = r.sampleRate || 16000; rec.pcm = [];
        recording = true;
        setMicState(true);
        setStatus("speaking");
        toast("正在录音，再点一次结束");
        scheduleMicPoll();
        return;
      } catch (e) {
        if (e && e.code === "PAD-PRM-001") {
          toast("麦克风权限未授予");
          return;
        }
        /* 框架麦克风不可用时尝试网页录音 */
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
      rec.sessionId = null; rec.streamId = null; rec.pcm = [];
      let total = 0;
      pcmChunks.forEach((c) => { total += c.length; });
      if (total < 3200) {
        toast("录音太短");
        setStatus("idle");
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

  function releaseMedia() {
    try { if (mediaStream) mediaStream.getTracks().forEach((t) => t.stop()); } catch (e) {}
    mediaStream = null;
    mediaRecorder = null;
  }

  function setMicState(on) {
    ["w-mic", "f-mic"].forEach((id) => { const b = $(id); if (b) b.classList.toggle("recording", !!on); });
  }

  async function transcribe(blob, filename) {
    const base = String(config.asrBaseUrl || config.baseUrl || "").replace(/\/+$/, "");
    const key = config.asrApiKey || config.apiKey;
    if (!base || !key) { toast("请先配置语音识别服务与 API Key"); setStatus("idle"); return; }
    try {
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
        let detail = "";
        try { detail = await res.text(); } catch (e) {}
        throw new Error("HTTP " + res.status + (detail ? " · " + detail.slice(0, 120) : ""));
      }
      const data = await res.json();
      const text = (data && data.text ? data.text : "").trim();
      if (!text) throw new Error("没有识别到内容");
      setStatus("idle");
      const input = document.body.classList.contains("compact") ? $("w-input") : $("f-input");
      if (input) input.value = "";
      sendMessage(text);
    } catch (e) {
      setStatus("idle");
      toast("语音识别失败：" + capMsg(e));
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
      body.appendChild(field("语音识别 BaseURL（留空同 BaseURL）", "m-asrbase", config.asrBaseUrl, { placeholder: "https://api.openai.com/v1" }));
      body.appendChild(field("语音识别 API Key（留空同 API Key）", "m-asrkey", config.asrApiKey, { password: true }));
      body.appendChild(field("语音识别模型", "m-asr", config.asrModel, { placeholder: "whisper-1" }));
      body.appendChild(field("自动朗读回复", "m-tts", config.tts ? "开启" : "关闭", { row: true, select: ["关闭", "开启"] }));
      body.appendChild(field("朗读 BaseURL（可选，OpenAI 兼容 /audio/speech）", "m-ttsbase", config.ttsBaseUrl, { placeholder: "https://api.openai.com/v1" }));
      body.appendChild(field("朗读 API Key", "m-ttskey", config.ttsApiKey, { password: true }));
      body.appendChild(field("朗读模型", "m-ttsmodel", config.ttsModel, { placeholder: "tts-1" }));
      body.appendChild(field("朗读音色", "m-ttsvoice", config.ttsVoice, { placeholder: "alloy" }));
      body.appendChild(field("音乐 API 地址（可选，NeteaseCloudMusicApi）", "m-musicapi", config.musicApiBase, { placeholder: "留空使用公共接口" }));
      body.appendChild(field("智能家居 Home Assistant 地址（可选）", "m-haurl", config.haUrl, { placeholder: "http://192.168.1.x:8123" }));
      body.appendChild(field("智能家居 Home Assistant Token（可选）", "m-hatoken", config.haToken, { password: true }));
      body.appendChild(field("米家直连 · 小米账号（手机号/邮箱/ID）", "m-miuser", config.miUser, { placeholder: "小米账号，用于直连米家" }));
      body.appendChild(field("米家直连 · 小米账号密码", "m-mipass", config.miPass, { password: true }));
      body.appendChild(field("米家直连 · 账号地区", "m-micountry", config.miCountry || "cn", { placeholder: "cn（中国大陆）/ de / us / sg / ru / i2" }));
      const miBtn = document.createElement("button");
      miBtn.type = "button";
      miBtn.id = "m-milogin";
      miBtn.className = "ghost";
      miBtn.textContent = "登录米家并测试";
      miBtn.style.marginTop = "4px";
      body.appendChild(miBtn);
      const miStatus = document.createElement("div");
      miStatus.id = "m-mistatus";
      miStatus.className = "hint";
      miStatus.textContent = config.miAuth ? "已登录（小米账号 " + (config.miAuth.username || config.miUser || "") + "）" : "未登录";
      body.appendChild(miStatus);
      const capWrap = document.createElement("div");
      capWrap.id = "m-micap-wrap";
      capWrap.className = "hidden";
      const capImg = document.createElement("img");
      capImg.id = "m-micap-img";
      capImg.style.cssText = "display:block;max-width:180px;margin:6px 0;border-radius:6px;background:#fff";
      capWrap.appendChild(capImg);
      const capInput = document.createElement("input");
      capInput.id = "m-micap-code";
      capInput.type = "text";
      capInput.placeholder = "输入图片中的验证码";
      capInput.style.cssText = "width:100%;margin-bottom:6px";
      capWrap.appendChild(capInput);
      const capBtn = document.createElement("button");
      capBtn.id = "m-micap-submit";
      capBtn.type = "button";
      capBtn.className = "send-btn";
      capBtn.textContent = "提交验证码";
      capWrap.appendChild(capBtn);
      const resendBtn = document.createElement("button");
      resendBtn.id = "m-miresend";
      resendBtn.type = "button";
      resendBtn.className = "ghost";
      resendBtn.textContent = "重新发送验证码";
      resendBtn.style.marginTop = "6px";
      resendBtn.classList.add("hidden");
      capWrap.appendChild(resendBtn);
      body.appendChild(capWrap);

      let capMode = "login";
      const showCap = (mode, image, text) => {
        capMode = mode;
        if (image) { capImg.src = image; capImg.style.display = "block"; }
        else { capImg.style.display = "none"; capImg.removeAttribute("src"); }
        capInput.value = "";
        capInput.placeholder = mode === "verifyCode" ? "输入邮箱/手机验证码" : "输入图片中的验证码";
        capBtn.textContent = mode === "verifyCode" ? "提交验证码" : "提交";
        resendBtn.classList.toggle("hidden", mode !== "verifyCode");
        capWrap.classList.remove("hidden");
        miStatus.textContent = text;
        setTimeout(() => {
          const mb = document.querySelector(".modal-body");
          if (mb) mb.scrollTop = mb.scrollHeight;
        }, 60);
      };
      const saveMiAuthAndTest = async (auth) => {
        const user = ($("m-miuser").value || "").trim();
        const pass = ($("m-mipass").value || "").trim();
        const country = ($("m-micountry").value || "").trim().toLowerCase() || "cn";
        config.miUser = user;
        config.miPass = pass;
        config.miCountry = country;
        config.miAuth = auth;
        await saveConfig();
        capWrap.classList.add("hidden");
        const store = loadMiStore();
        delete store.devices;
        delete store.devicesTs;
        saveMiStore(store);
        miStatus.textContent = "登录成功，正在获取米家设备…";
        const devices = await miDeviceList(true);
        miStatus.textContent = "登录成功，发现 " + devices.length + " 个米家设备" + (devices.length ? "：" + devices.slice(0, 6).map((d) => d.name).join("、") + (devices.length > 6 ? " 等" : "") : "");
      };
      const handleMiOut = async (out) => {
        if (!out) return;
        if (out.needCaptcha) {
          if (out.stage === "verifySend") showCap("verifySend", out.image, "发送验证码需要图形验证码，请输入图片中的字符后点提交");
          else showCap("login", out.image, "需要图形验证码，请输入图片中的字符后点提交");
          return;
        }
        if (out.needVerifyCode) {
          showCap("verifyCode", "", out.hint + "，请输入验证码后点提交");
          return;
        }
        if (out.needVerify) {
          miStatus.textContent = "小米账号需要二次验证，请重新登录并按提示完成验证";
          return;
        }
        if (out.auth) await saveMiAuthAndTest(out.auth);
      };
      const runMiLoginFlow = async (code) => {
        const user = ($("m-miuser").value || "").trim();
        const pass = ($("m-mipass").value || "").trim();
        const country = ($("m-micountry").value || "").trim().toLowerCase() || "cn";
        if (!user || !pass) { miStatus.textContent = "请先填写小米账号和密码"; return; }
        miBtn.disabled = true;
        miStatus.textContent = code ? "正在提交验证码…" : "正在登录小米账号…";
        try {
          const out = await miLoginAttempt(user, pass, country, code || null);
          await handleMiOut(out);
        } catch (e) {
          miStatus.textContent = "登录失败：" + capMsg(e);
        } finally {
          miBtn.disabled = false;
        }
      };
      miBtn.addEventListener("click", () => runMiLoginFlow(null));
      capBtn.addEventListener("click", async () => {
        const code = (capInput.value || "").trim();
        if (capMode === "login") { await runMiLoginFlow(code); return; }
        if (!code) { miStatus.textContent = "请输入验证码"; return; }
        capBtn.disabled = true;
        try {
          if (capMode === "verifySend") {
            miStatus.textContent = "正在发送验证码…";
            const out = await miSendVerifyTicket(code);
            await handleMiOut(out);
          } else {
            miStatus.textContent = "正在验证验证码…";
            const out = await miSubmitVerifyCode(code);
            await handleMiOut(out);
          }
        } catch (e) {
          miStatus.textContent = "验证失败：" + capMsg(e);
        } finally {
          capBtn.disabled = false;
        }
      });
      resendBtn.addEventListener("click", async () => {
        resendBtn.disabled = true;
        miStatus.textContent = "正在重新发送验证码…";
        try {
          const out = await miSendVerifyTicket("");
          await handleMiOut(out);
        } catch (e) {
          miStatus.textContent = "发送失败：" + capMsg(e);
        } finally {
          resendBtn.disabled = false;
        }
      });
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
      config.asrBaseUrl = ($("m-asrbase").value || "").trim();
      config.asrApiKey = ($("m-asrkey").value || "").trim();
      config.asrModel = ($("m-asr").value || "").trim() || "whisper-1";
      config.tts = $("m-tts").value === "开启";
      config.ttsBaseUrl = ($("m-ttsbase").value || "").trim();
      config.ttsApiKey = ($("m-ttskey").value || "").trim();
      config.ttsModel = ($("m-ttsmodel").value || "").trim() || "tts-1";
      config.ttsVoice = ($("m-ttsvoice").value || "").trim() || "alloy";
      config.musicApiBase = ($("m-musicapi").value || "").trim();
      config.haUrl = ($("m-haurl").value || "").trim();
      config.haToken = ($("m-hatoken").value || "").trim();
      const newMiUser = ($("m-miuser").value || "").trim();
      const newMiPass = ($("m-mipass").value || "").trim();
      const newMiCountry = ($("m-micountry").value || "").trim().toLowerCase() || "cn";
      if (newMiUser !== config.miUser || newMiPass !== config.miPass || newMiCountry !== (config.miCountry || "cn")) {
        config.miAuth = null;
        const store = loadMiStore();
        delete store.devices;
        delete store.devicesTs;
        saveMiStore(store);
      }
      config.miUser = newMiUser;
      config.miPass = newMiPass;
      config.miCountry = newMiCountry;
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
    if (window.PadDesk && PadDesk.events && PadDesk.events.on) {
      try {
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
