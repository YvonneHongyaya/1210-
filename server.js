"use strict";
/**
 * 匿名茶水間：All You Can Ask —— 即時多人版後端
 * Express（靜態網頁）＋ ws（WebSocket 即時同步）
 * 狀態存在記憶體，並定時寫入 JSON 檔（Render 免費方案的磁碟是暫時性的，詳見 README）。
 */
const express = require("express");
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { WebSocketServer } = require("ws");

const PORT = process.env.PORT || 3000;
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, "data.json");
const MAX_QUESTIONS = 500;
const MAX_ASK_PER_CLIENT = 10;
const ASK_COOLDOWN_MS = 3000;

/* ---------- 主持人金鑰 ---------- */
let HOST_KEY = (process.env.HOST_KEY || "").trim();
let keyWasRandom = false;
if (!HOST_KEY) {
  HOST_KEY = crypto.randomBytes(5).toString("hex");
  keyWasRandom = true;
} else if (!/^[A-Za-z0-9_-]+$/.test(HOST_KEY)) {
  console.warn("[warn] HOST_KEY 建議只用英數字、底線與連字號，否則主持人網址可能無法使用。");
}
const sha = (s) => crypto.createHash("sha256").update(String(s)).digest();
const keyOk = (k) => typeof k === "string" && crypto.timingSafeEqual(sha(k), sha(HOST_KEY));

/* ---------- 資料 ---------- */
const TAGS = ["#跨單位敲門磚", "#業務與數位實戰", "#職場心法與吐槽", "#茶水間許願池"];
const SEED = [
  ["#跨單位敲門磚", "想請教數位部門，業務單位要提需求時，第一步該找誰才不會被踢皮球？", 24],
  ["#跨單位敲門磚", "不同單位對「優先順序」認知不一樣時，大家怎麼溝通協調？", 17],
  ["#業務與數位實戰", "AI 工具可以怎麼幫理專整理客戶資料，又不踩資安紅線？", 31],
  ["#業務與數位實戰", "數位轉型常聽到，但前線同仁實際上能做什麼？", 12],
  ["#業務與數位實戰", "App 的客戶行為數據，業務單位可以怎麼申請來用？", 19],
  ["#職場心法與吐槽", "專案卡在法遵審核很久，怎麼在合規前提下加快進度？", 22],
  ["#職場心法與吐槽", "最近加班很多壓力大，主管也很忙不好意思開口，怎麼辦？", 15],
  ["#茶水間許願池", "希望茶水間多一台好喝的咖啡機，順便辦跨單位下午茶！", 28],
];
const BAD = ["靠北", "白痴", "他媽的", "機掰", "三小", "智障", "廢物", "幹你", "王八蛋"];
const clean = (s) => BAD.reduce((r, w) => r.split(w).join("＊".repeat(w.length)), s);

const state = { seq: 0, questions: [], result: null, revealed: 0, phase: "idle" };

function seedAll() {
  state.questions = SEED.map((a, i) => ({
    id: "s" + (i + 1), tag: a[0], text: a[1], base: a[2], voters: new Set(), ts: i + 1,
  }));
  state.seq = 0;
  state.result = null;
  state.revealed = 0;
  state.phase = "idle";
}

function load() {
  try {
    const j = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
    state.seq = j.seq || 0;
    state.questions = (j.questions || []).map((q) => ({ ...q, voters: new Set(q.voters || []) }));
    state.result = j.result || null;
    state.revealed = j.revealed || 0;
    state.phase = state.result ? "ready" : "idle";
    return true;
  } catch (e) {
    return false;
  }
}

function serialize() {
  return JSON.stringify({
    seq: state.seq,
    questions: state.questions.map((q) => ({ ...q, voters: [...q.voters] })),
    result: state.result,
    revealed: state.revealed,
  });
}
let saveTimer = null;
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    const tmp = DATA_FILE + ".tmp";
    fs.writeFile(tmp, serialize(), (err) => {
      if (err) return console.error("[save]", err.message);
      fs.rename(tmp, DATA_FILE, (e) => e && console.error("[save]", e.message));
    });
  }, 1000);
}
function saveNow() {
  try { fs.writeFileSync(DATA_FILE, serialize()); } catch (e) { console.error("[save]", e.message); }
}

if (!load()) seedAll();

/* ---------- AI 統整（關鍵字語意歸類） ---------- */
const votesOf = (q) => q.base + q.voters.size;
const CL = [
  { t: "如何跟其他單位建立合作、找到對的窗口？", w: ["跨單位", "單位", "窗口", "協調", "溝通", "部門", "合作"] },
  { t: "數位與 AI 工具，怎麼真正落地到日常業務？", w: ["AI", "數位", "轉型", "自動化", "工具", "系統"] },
  { t: "如何善用客戶數據，讓業務更貼近客戶？", w: ["客戶", "數據", "業務", "行銷", "理財", "App"] },
  { t: "創新專案怎麼兼顧法遵與風控，又不拖慢進度？", w: ["法遵", "風控", "合規", "資安", "審核"] },
  { t: "遇到加班、壓力或主管溝通卡關，怎麼調適？", w: ["加班", "壓力", "主管", "職涯", "輪調", "心法"] },
  { t: "茶水間許願池：大家最想要的福利與環境？", w: ["許願", "希望", "福利", "下午茶", "咖啡"] },
];
const FB = { "#跨單位敲門磚": 0, "#業務與數位實戰": 1, "#職場心法與吐槽": 4, "#茶水間許願池": 5 };

function analyze() {
  const qs = state.questions.map((q) => ({ id: q.id, tag: q.tag, text: q.text, votes: votesOf(q) }));
  const warm = qs
    .filter((q) => q.tag === "#茶水間許願池" || /謝謝|感謝|暖|加油/.test(q.text))
    .sort((a, b) => b.votes - a.votes);
  const egg = warm[0] || null;
  const groups = {};
  qs.filter((q) => q !== egg).forEach((q) => {
    let best = -1, bs = 0;
    CL.forEach((c, i) => {
      const s = c.w.filter((w) => q.text.toLowerCase().includes(w.toLowerCase())).length;
      if (s > bs) { bs = s; best = i; }
    });
    if (best < 0) best = FB[q.tag] ?? 0;
    (groups[best] = groups[best] || []).push(q);
  });
  const top = Object.entries(groups)
    .map(([i, l]) => {
      const votes = l.reduce((a, q) => a + q.votes, 0);
      return {
        title: CL[i].t,
        count: l.length,
        votes,
        heat: l.length * 3 + votes,
        quotes: [...l].sort((a, b) => b.votes - a.votes).slice(0, 2).map((q) => ({ id: q.id, text: q.text, votes: q.votes })),
      };
    })
    .sort((a, b) => b.heat - a.heat)
    .slice(0, 5);
  return { top, egg: egg && { id: egg.id, text: egg.text, votes: egg.votes } };
}
const totalSteps = () => (state.result ? state.result.top.length + (state.result.egg ? 1 : 0) : 0);

/* ---------- HTTP ---------- */
const app = express();
app.disable("x-powered-by");
app.use((req, res, next) => {
  res.setHeader("Referrer-Policy", "no-referrer"); // 避免主持人網址（含金鑰）外洩到第三方
  res.setHeader("X-Content-Type-Options", "nosniff");
  next();
});
app.get("/healthz", (req, res) => res.type("text").send("ok"));
const INDEX = path.join(__dirname, "public", "index.html");
app.get(/^\/host=.+$/, (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.sendFile(INDEX);
});
app.use(express.static(path.join(__dirname, "public"), { maxAge: 0 }));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: "/ws", maxPayload: 4096 });

/* ---------- 廣播 ---------- */
const askCount = new Map(); // cid -> 已提問數（只存在記憶體）
const send = (ws, o) => { if (ws.readyState === 1) ws.send(JSON.stringify(o)); };
const err = (ws, msg) => send(ws, { t: "err", msg });
const online = () => { let n = 0; wss.clients.forEach((w) => { if (w.cid && w.readyState === 1) n++; }); return n; };

// 共用部分只序列化一次，再為每位連線補上個人欄位（mine / isHost），200 人廣播時省下大量 CPU
function stateJson(ws, sharedStr) {
  const mine = [];
  state.questions.forEach((q) => { if (q.voters.has(ws.cid)) mine.push(q.id); });
  return `{"t":"state","s":${sharedStr.slice(0, -1)},"mine":${JSON.stringify(mine)},"isHost":${ws.isHost ? "true" : "false"}}}`;
}
function sharedState() {
  return {
    qs: state.questions.map((q) => ({ id: q.id, tag: q.tag, text: q.text, votes: votesOf(q), ts: q.ts })),
    online: online(),
    phase: state.phase,
    result: state.result,
    revealed: state.revealed,
  };
}
function broadcast() {
  const sharedStr = JSON.stringify(sharedState());
  wss.clients.forEach((ws) => { if (ws.cid && ws.readyState === 1) ws.send(stateJson(ws, sharedStr)); });
}
let bTimer = null;
function scheduleBroadcast() {
  if (bTimer) return;
  bTimer = setTimeout(() => { bTimer = null; broadcast(); }, 200);
}
const changed = () => { scheduleSave(); scheduleBroadcast(); };

function startSummarize() {
  if (state.phase === "busy") return;
  state.phase = "busy";
  state.result = null;
  state.revealed = 0;
  scheduleBroadcast();
  setTimeout(() => {
    state.result = analyze();
    state.revealed = 0;
    state.phase = "ready";
    changed();
  }, 2000);
}

/* ---------- WebSocket ---------- */
wss.on("connection", (ws, req) => {
  const origin = req.headers.origin;
  if (origin) {
    let ok = false;
    try { ok = new URL(origin).host === req.headers.host; } catch (e) { /* ignore */ }
    if (!ok) return ws.close(1008, "bad origin");
  }
  ws.isAlive = true;
  ws.cid = null;
  ws.isHost = false;
  ws.lastAsk = 0;
  ws.msgs = 0;
  ws.on("pong", () => { ws.isAlive = true; });
  ws.on("error", () => {});
  ws.on("close", () => { if (ws.cid) scheduleBroadcast(); });

  ws.on("message", (raw, isBinary) => {
    if (isBinary || ++ws.msgs > 60) return; // 每 10 秒最多 60 則
    let m;
    try { m = JSON.parse(raw.toString()); } catch (e) { return; }
    if (!m || typeof m !== "object") return;

    if (m.t === "hello") {
      if (typeof m.cid !== "string" || !/^[A-Za-z0-9-]{8,64}$/.test(m.cid)) return ws.close(1008, "bad cid");
      ws.cid = m.cid;
      if (m.key) {
        if (keyOk(m.key)) ws.isHost = true;
        else err(ws, "主持人金鑰不正確，目前以一般參與者身分進入");
      }
      if (ws.readyState === 1) ws.send(stateJson(ws, JSON.stringify(sharedState())));
      scheduleBroadcast(); // 更新在線人數
      return;
    }
    if (!ws.cid) return;

    switch (m.t) {
      case "ask": {
        const now = Date.now();
        if (now - ws.lastAsk < ASK_COOLDOWN_MS) return err(ws, "發問太快囉，休息 3 秒再丟～");
        if (!TAGS.includes(m.tag)) return err(ws, "請先選擇分類標籤");
        if (typeof m.text !== "string") return;
        const raw1 = m.text.replace(/\s+/g, " ").trim();
        const len = Array.from(raw1).length;
        if (len < 1 || len > 100) return err(ws, "問題需為 1～100 字");
        if (state.questions.length >= MAX_QUESTIONS) return err(ws, "問題牆已滿");
        const cnt = askCount.get(ws.cid) || 0;
        if (cnt >= MAX_ASK_PER_CLIENT && !ws.isHost) return err(ws, "每人最多提問 " + MAX_ASK_PER_CLIENT + " 題喔");
        ws.lastAsk = now;
        askCount.set(ws.cid, cnt + 1);
        state.questions.push({ id: "q" + ++state.seq, tag: m.tag, text: clean(raw1), base: 0, voters: new Set(), ts: now });
        send(ws, { t: "ok", what: "ask", msg: "已丟進茶水間 ☕" });
        return changed();
      }
      case "vote": {
        if (typeof m.id !== "string") return;
        const q = state.questions.find((x) => x.id === m.id);
        if (!q || q.voters.has(ws.cid)) return;
        q.voters.add(ws.cid);
        return changed();
      }
      /* ----- 以下僅主持人 ----- */
      case "del":
        if (!ws.isHost || typeof m.id !== "string") return;
        state.questions = state.questions.filter((x) => x.id !== m.id);
        return changed();
      case "summarize":
        if (!ws.isHost) return;
        return startSummarize();
      case "reveal": {
        if (!ws.isHost || state.phase !== "ready") return;
        const n = Math.max(0, Math.min(totalSteps(), parseInt(m.n, 10) || 0));
        state.revealed = n;
        return changed();
      }
      case "reset":
        if (!ws.isHost) return;
        state.result = null; state.revealed = 0; state.phase = "idle";
        return changed();
      case "wipe":
        if (!ws.isHost) return;
        state.questions = []; state.result = null; state.revealed = 0; state.phase = "idle";
        askCount.clear();
        return changed();
      default:
    }
  });
});

setInterval(() => wss.clients.forEach((w) => { w.msgs = 0; }), 10000);
setInterval(() => {
  wss.clients.forEach((ws) => {
    if (!ws.isAlive) return ws.terminate();
    ws.isAlive = false;
    ws.ping();
  });
}, 25000);

server.listen(PORT, "0.0.0.0", () => {
  console.log(`匿名茶水間已啟動：port ${PORT}`);
  if (keyWasRandom) {
    console.log(`[warn] 未設定 HOST_KEY，本次使用隨機金鑰（重啟會改變）。主持人網址路徑：/host=${HOST_KEY}`);
  } else {
    console.log("主持人網址路徑：/host=<你設定的 HOST_KEY>");
  }
});

function shutdown() { saveNow(); process.exit(0); }
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
