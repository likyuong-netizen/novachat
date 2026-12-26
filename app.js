"use strict";

/* NovaChat — static, browser-only chat client. No backend. */

const LS = {
  bots: "novachat.bots",
  chats: "novachat.chats",
  memory: "novachat.memory",
  settings: "novachat.settings",
};

const PROVIDERS = {
  openrouter: { id: "openrouter", label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", keyUrl: "https://openrouter.ai/keys", keyHint: "Get a free OpenRouter key" },
  groq: { id: "groq", label: "Groq", baseUrl: "https://api.groq.com/openai/v1", keyUrl: "https://console.groq.com/keys", keyHint: "Get a free Groq key" },
  gemini: { id: "gemini", label: "Google Gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", keyUrl: "https://aistudio.google.com/apikey", keyHint: "Get a free Gemini key" },
  custom: { id: "custom", label: "Custom", baseUrl: "", keyUrl: "", keyHint: "" },
};

const FALLBACK_MODELS = {
  groq: ["llama-3.3-70b-versatile", "llama-3.1-8b-instant", "openai/gpt-oss-120b", "openai/gpt-oss-20b", "qwen/qwen3-32b", "gemma2-9b-it"],
  openrouter: ["openrouter/free", "meta-llama/llama-3.3-70b-instruct:free", "deepseek/deepseek-chat-v3-0324:free", "qwen/qwen3-coder:free", "google/gemma-3-27b-it:free", "mistralai/mistral-small-3.2-24b-instruct:free"],
  gemini: ["gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-2.0-flash", "gemini-2.0-flash-lite"],
  custom: [],
};

const DEFAULT_BOTS = [
  { id: "bot-assistant", name: "Assistant", builtIn: true, instructions: "You are NovaChat Assistant, a friendly, helpful AI assistant. Give clear, accurate and well-structured answers." },
  { id: "bot-code", name: "Code", builtIn: true, instructions: "You are NovaChat Code, an expert software engineer. Write clean, correct, well-commented code in fenced code blocks with the language name, and explain briefly. Point out bugs and edge cases. When the user asks you to create a website or web app, output one complete, self-contained single-file HTML document in a single html code block, with CSS inside a style tag and JavaScript inside a script tag, so it can be previewed or deployed immediately." },
  { id: "bot-research", name: "Research", builtIn: true, instructions: "You are NovaChat Research, a careful research assistant. Give balanced, factual answers, separate facts from opinions, mention uncertainty, and say when information may be out of date." },
];

const SUGGESTIONS = [
  "Explain a hard topic simply",
  "Help me write a short email",
  "Debug this code",
  "Make a study plan",
];

const MAX_FILE_CHARS = 120000;
const MAX_HISTORY = 40;

function uid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return "id-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
}

function loadJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch (e) {
    return fallback;
  }
}

function saveJSON(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}

function $(id) { return document.getElementById(id); }

const state = {
  bots: [],
  chats: [],
  memories: [],
  settings: null,
  attachments: [],
  streaming: false,
  abort: null,
  editingBotId: null,
  stickToBottom: true,
};

function defaultSettings() {
  return {
    provider: "openrouter",
    customUrl: "",
    keys: { openrouter: "", groq: "", gemini: "", custom: "" },
    models: {},
    cachedModels: {},
    systemPrompt: "",
    githubToken: "",
    currentBotId: "bot-assistant",
    currentChatId: "",
  };
}

function normalizeSettings(raw) {
  const s = defaultSettings();
  if (!raw || typeof raw !== "object") return s;
  if (PROVIDERS[raw.provider]) s.provider = raw.provider;
  if (typeof raw.customUrl === "string") s.customUrl = raw.customUrl;
  if (raw.keys && typeof raw.keys === "object") {
    for (const k of Object.keys(s.keys)) if (typeof raw.keys[k] === "string") s.keys[k] = raw.keys[k];
  }
  if (raw.models && typeof raw.models === "object") s.models = raw.models;
  if (raw.cachedModels && typeof raw.cachedModels === "object") s.cachedModels = raw.cachedModels;
  if (typeof raw.systemPrompt === "string") s.systemPrompt = raw.systemPrompt;
  if (typeof raw.githubToken === "string") s.githubToken = raw.githubToken;
  if (typeof raw.currentBotId === "string") s.currentBotId = raw.currentBotId;
  if (typeof raw.currentChatId === "string") s.currentChatId = raw.currentChatId;
  return s;
}

function loadAll() {
  const bots = loadJSON(LS.bots, null);
  state.bots = Array.isArray(bots) && bots.length ? bots.filter(b => b && b.id && b.name) : DEFAULT_BOTS.map(b => ({ ...b }));
  if (!state.bots.length) state.bots = DEFAULT_BOTS.map(b => ({ ...b }));
  upgradeCodeBot();
  const chats = loadJSON(LS.chats, []);
  state.chats = Array.isArray(chats) ? chats.filter(c => c && c.id && c.botId) : [];
  for (const c of state.chats) {
    if (!Array.isArray(c.messages)) c.messages = [];
    if (!c.title) c.title = "New chat";
    if (!c.updatedAt) c.updatedAt = Date.now();
  }
  const mem = loadJSON(LS.memory, []);
  state.memories = Array.isArray(mem) ? mem.filter(m => m && m.id && typeof m.text === "string") : [];
  state.settings = normalizeSettings(loadJSON(LS.settings, null));
  if (!state.bots.some(b => b.id === state.settings.currentBotId)) state.settings.currentBotId = state.bots[0].id;
  const chat = state.chats.find(c => c.id === state.settings.currentChatId);
  if (!chat || chat.botId !== state.settings.currentBotId) {
    const latest = chatsFor(state.settings.currentBotId)[0];
    state.settings.currentChatId = latest ? latest.id : "";
  }
}

function persistBots() { saveJSON(LS.bots, state.bots); }
function persistChats() { saveJSON(LS.chats, state.chats); }
function persistMemory() { saveJSON(LS.memory, state.memories); }
function persistSettings() { saveJSON(LS.settings, state.settings); }

function currentBot() {
  return state.bots.find(b => b.id === state.settings.currentBotId) || state.bots[0];
}
function currentChat() {
  return state.chats.find(c => c.id === state.settings.currentChatId) || null;
}
function chatsFor(botId) {
  return state.chats.filter(c => c.botId === botId).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

function providerId() { return state.settings.provider; }
function baseUrl() {
  const p = providerId();
  if (p === "custom") return (state.settings.customUrl || "").trim().replace(/\/+$/, "");
  return PROVIDERS[p].baseUrl;
}
function apiKey() { return (state.settings.keys[providerId()] || "").trim(); }
function selectedModel() {
  const p = providerId();
  const m = (state.settings.models[p] || "").trim();
  if (m) return m;
  return (FALLBACK_MODELS[p] && FALLBACK_MODELS[p][0]) || "";
}
function modelChoices() {
  const p = providerId();
  const cached = Array.isArray(state.settings.cachedModels[p]) ? state.settings.cachedModels[p] : [];
  const list = cached.length ? cached.slice() : (FALLBACK_MODELS[p] || []).slice();
  const cur = selectedModel();
  if (cur && !list.includes(cur)) list.unshift(cur);
  return list;
}

function toast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.hidden = true; }, 2200);
}

function openModal(id) { $(id).hidden = false; }
function closeModal(id) { $(id).hidden = true; }

function isMobile() { return window.matchMedia("(max-width: 899px)").matches; }
function openSidebar() {
  $("sidebar").classList.add("open");
  $("scrim").hidden = false;
}
function closeSidebar() {
  $("sidebar").classList.remove("open");
  $("scrim").hidden = true;
}

/* ---------------- Markdown (safe) ---------------- */

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeUrl(url) {
  const u = String(url || "").trim();
  if (/^(https?:|mailto:)/i.test(u)) return u;
  return "";
}

function renderInline(text) {
  let s = escapeHtml(text);
  const codes = [];
  s = s.replace(/`([^`\n]+)`/g, (_, code) => {
    codes.push(code);
    return "\u0000C" + (codes.length - 1) + "\u0000";
  });

  const links = [];
  function stashLink(label, href) {
    const url = safeUrl(String(href || "").replace(/&amp;/g, "&"));
    if (!url) return label;
    links.push('<a href="' + escapeHtml(url) + '" target="_blank" rel="noopener noreferrer">' + label + "</a>");
    return "\u0000L" + (links.length - 1) + "\u0000";
  }

  let out = "";
  let i = 0;
  while (i < s.length) {
    const open = s.indexOf("[", i);
    if (open < 0) { out += s.slice(i); break; }
    const mid = s.indexOf("](", open + 1);
    if (mid < 0) { out += s.slice(i); break; }
    const label = s.slice(open + 1, mid);
    if (label.includes("]") || label.includes("\n")) {
      out += s.slice(i, open + 1);
      i = open + 1;
      continue;
    }
    let j = mid + 2;
    let depth = 1;
    while (j < s.length && depth > 0) {
      const ch = s[j];
      if (ch === "(") depth++;
      else if (ch === ")") depth--;
      else if (ch === "\n" || ch === " ") break;
      if (depth > 0) j++;
    }
    if (depth !== 0) {
      out += s.slice(i, open + 1);
      i = open + 1;
      continue;
    }
    const href = s.slice(mid + 2, j);
    out += s.slice(i, open) + stashLink(label, href);
    i = j + 1;
  }
  s = out;

  s = s.replace(/(^|[\s(])((?:https?:\/\/)[^\s<]+)/g, (m, pre, url) => {
    let clean = url;
    let trail = "";
    while (/[.,;:!?]$/.test(clean)) {
      trail = clean.slice(-1) + trail;
      clean = clean.slice(0, -1);
    }
    if (clean.endsWith(")") && (clean.split("(").length - 1) < (clean.split(")").length - 1)) {
      trail = ")" + trail;
      clean = clean.slice(0, -1);
    }
    const safe = safeUrl(clean.replace(/&amp;/g, "&"));
    if (!safe) return m;
    return pre + stashLink(clean, safe) + trail;
  });

  s = s.replace(/\*\*\*([^*]+)\*\*\*/g, "<strong><em>$1</em></strong>");
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/__([^_]+)__/g, "<strong>$1</strong>");
  s = s.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>");
  s = s.replace(/(^|[^_\w])_([^_\n]+)_(?![\w_])/g, "$1<em>$2</em>");
  s = s.replace(/~~([^~]+)~~/g, "<del>$1</del>");
  s = s.replace(/\u0000L(\d+)\u0000/g, (_, n) => links[Number(n)]);
  s = s.replace(/\u0000C(\d+)\u0000/g, (_, n) => "<code>" + codes[Number(n)] + "</code>");
  return s;
}

function splitTableRow(line) {
  let t = line.trim();
  if (t.startsWith("|")) t = t.slice(1);
  if (t.endsWith("|")) t = t.slice(0, -1);
  return t.split("|").map(c => c.trim());
}

function isTableSep(line) {
  return /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line);
}

function renderMarkdown(src) {
  const text = String(src || "").replace(/\r\n?/g, "\n");
  const lines = text.split("\n");
  const out = [];
  let i = 0;
  let para = [];

  function flushPara() {
    if (!para.length) return;
    out.push("<p>" + para.map(renderInline).join("<br>") + "</p>");
    para = [];
  }

  while (i < lines.length) {
    const line = lines[i];

    const fence = line.match(/^```(.*)$/);
    if (fence) {
      flushPara();
      const lang = fence[1].trim().split(/\s+/)[0] || "";
      const buf = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) {
        buf.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      const code = buf.join("\n");
      out.push(
        '<div class="codeblock"><div class="code-head"><span>' + escapeHtml(lang || "code") +
        '</span><button type="button" class="copy-code">Copy code</button></div><pre><code>' +
        escapeHtml(code) + "</code></pre></div>"
      );
      continue;
    }

    if (/^\s*$/.test(line)) {
      flushPara();
      i++;
      continue;
    }

    if (/^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
      flushPara();
      out.push("<hr>");
      i++;
      continue;
    }

    const h = line.match(/^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (h) {
      flushPara();
      const level = h[1].length;
      out.push("<h" + level + ">" + renderInline(h[2]) + "</h" + level + ">");
      i++;
      continue;
    }

    if (/^\s{0,3}>\s?/.test(line)) {
      flushPara();
      const buf = [];
      while (i < lines.length && /^\s{0,3}>\s?/.test(lines[i])) {
        buf.push(lines[i].replace(/^\s{0,3}>\s?/, ""));
        i++;
      }
      out.push("<blockquote>" + renderMarkdown(buf.join("\n")) + "</blockquote>");
      continue;
    }

    if (i + 1 < lines.length && line.includes("|") && isTableSep(lines[i + 1])) {
      flushPara();
      const header = splitTableRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes("|") && !/^\s*$/.test(lines[i])) {
        rows.push(splitTableRow(lines[i]));
        i++;
      }
      let html = "<table><thead><tr>" + header.map(c => "<th>" + renderInline(c) + "</th>").join("") + "</tr></thead><tbody>";
      for (const r of rows) {
        html += "<tr>" + header.map((_, idx) => "<td>" + renderInline(r[idx] || "") + "</td>").join("") + "</tr>";
      }
      html += "</tbody></table>";
      out.push(html);
      continue;
    }

    const ul = line.match(/^\s{0,3}[-*+]\s+(.+)$/);
    const ol = line.match(/^\s{0,3}\d+[.)]\s+(.+)$/);
    if (ul || ol) {
      flushPara();
      const ordered = !!ol;
      const items = [];
      while (i < lines.length) {
        const m = ordered ? lines[i].match(/^\s{0,3}\d+[.)]\s+(.+)$/) : lines[i].match(/^\s{0,3}[-*+]\s+(.+)$/);
        if (!m) break;
        items.push(m[1]);
        i++;
      }
      const tag = ordered ? "ol" : "ul";
      out.push("<" + tag + ">" + items.map(it => "<li>" + renderInline(it) + "</li>").join("") + "</" + tag + ">");
      continue;
    }

    para.push(line);
    i++;
  }
  flushPara();
  return out.join("\n");
}

/* ---------------- Rendering ---------------- */

function renderSidebar() {
  const botList = $("botList");
  botList.innerHTML = "";
  for (const bot of state.bots) {
    const row = document.createElement("div");
    row.className = "bot-item" + (bot.id === state.settings.currentBotId ? " active" : "");
    row.tabIndex = 0;
    row.setAttribute("role", "button");
    const initial = (bot.name || "?").trim().charAt(0).toUpperCase() || "?";
    const n = chatsFor(bot.id).length;
    row.innerHTML =
      '<div class="bot-avatar">' + escapeHtml(initial) + "</div>" +
      '<div class="bot-meta"><div class="bot-name">' + escapeHtml(bot.name) + "</div>" +
      '<div class="bot-sub">' + n + " chat" + (n === 1 ? "" : "s") + "</div></div>" +
      '<div class="mini-actions"><button class="mini-btn" data-edit-bot="' + escapeHtml(bot.id) + '" title="Edit bot" aria-label="Edit bot"><svg viewBox="0 0 24 24"><path d="M4 20h4l10-10-4-4L4 16v4z"/><path d="M13 7l4 4"/></svg></button></div>';
    row.addEventListener("click", (e) => {
      if (e.target.closest("[data-edit-bot]")) return;
      selectBot(bot.id);
    });
    row.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); selectBot(bot.id); }
    });
    botList.appendChild(row);
  }

  const bot = currentBot();
  $("chatListLabel").textContent = bot ? bot.name + " chats" : "Chats";
  const chatList = $("chatList");
  chatList.innerHTML = "";
  const chats = chatsFor(bot.id);
  if (!chats.length) {
    chatList.innerHTML = '<div class="empty-side">No chats yet</div>';
  }
  for (const chat of chats) {
    const row = document.createElement("div");
    row.className = "chat-item" + (chat.id === state.settings.currentChatId ? " active" : "");
    row.tabIndex = 0;
    row.setAttribute("role", "button");
    const preview = (chat.messages.find(m => m.role === "user") || {}).content || "";
    row.innerHTML =
      '<div class="chat-meta"><div class="chat-name">' + escapeHtml(chat.title || "New chat") + "</div>" +
      '<div class="chat-sub">' + escapeHtml(preview.replace(/\s+/g, " ").slice(0, 60)) + "</div></div>" +
      '<div class="mini-actions"><button class="mini-btn" data-del-chat="' + escapeHtml(chat.id) + '" title="Delete chat" aria-label="Delete chat"><svg viewBox="0 0 24 24"><path d="M5 7h14M10 7V5h4v2M8 7l1 12h6l1-12"/></svg></button></div>';
    row.addEventListener("click", (e) => {
      if (e.target.closest("[data-del-chat]")) return;
      selectChat(chat.id);
    });
    chatList.appendChild(row);
  }
}

function renderHeader() {
  const bot = currentBot();
  const chat = currentChat();
  $("botTitle").textContent = bot ? bot.name : "NovaChat";
  $("chatTitle").textContent = chat ? (chat.title || "New chat") : "New chat";
  const model = selectedModel() || "Choose model";
  $("modelBadgeText").textContent = model;
  $("modelBadge").title = PROVIDERS[providerId()].label + " · " + model;
}

function nearBottom(el) {
  return el.scrollHeight - el.scrollTop - el.clientHeight < 80;
}

function renderMessages(opts) {
  const box = $("messages");
  const keep = opts && opts.keepScroll;
  const atBottom = nearBottom(box);
  const chat = currentChat();
  const bot = currentBot();

  if (!chat || !chat.messages.length) {
    const needsKey = providerId() !== "custom" && !apiKey();
    const needsUrl = providerId() === "custom" && !baseUrl();
    box.innerHTML =
      '<div class="welcome">' +
      '<img src="icon.svg" alt="">' +
      "<h1>" + escapeHtml(bot ? bot.name : "NovaChat") + "</h1>" +
      "<p>Ask anything. Replies stream in from your chosen free provider.</p>" +
      (bot && bot.id === "bot-code" ? "<p class=\"muted small\">Ask for a website or web app. Code replies with one HTML file you can Preview, Download, or Deploy.</p>" : "") +
      '<div class="chips">' + SUGGESTIONS.map(s => '<button class="chip" data-suggest="' + escapeHtml(s) + '">' + escapeHtml(s) + "</button>").join("") + "</div>" +
      ((needsKey || needsUrl)
        ? '<div class="setup-card"><strong>Add a free API key to start</strong><p>Open Settings, pick OpenRouter, Groq, or Google Gemini, and paste a free key. Keys stay in this browser.</p><button class="btn primary" data-open-settings>Open Settings</button></div>'
        : "") +
      "</div>";
    return;
  }

  const thread = document.createElement("div");
  thread.className = "thread";
  chat.messages.forEach((m, idx) => {
    const wrap = document.createElement("div");
    wrap.className = "msg " + (m.role === "user" ? "user" : "assistant");
    if (m.role === "user") {
      let files = "";
      if (Array.isArray(m.files) && m.files.length) {
        files = "<div>" + m.files.map(f => '<span class="file-chip">' + escapeHtml(f.name) + "</span>").join("") + "</div>";
      }
      wrap.innerHTML = '<div class="bubble-user">' + escapeHtml(m.content || "") + files + "</div>";
    } else {
      const body = document.createElement("div");
      body.className = "assistant-body md";
      if (m.error) {
        body.innerHTML = '<div class="error-text">' + escapeHtml(m.content || "Something went wrong.") + "</div>";
      } else if (!m.content && m.streaming) {
        body.innerHTML = '<div class="status cursor-blink">Thinking…</div>';
      } else {
        body.innerHTML = renderMarkdown(m.content || "");
        enhanceHtmlBlocks(body, idx, !!m.streaming);
        if (m.streaming) body.classList.add("cursor-blink");
      }
      wrap.appendChild(body);
      if (!m.streaming && m.content && !m.error) {
        const actions = document.createElement("div");
        actions.className = "msg-actions";
        actions.innerHTML =
          '<button type="button" data-copy-msg="' + idx + '">Copy</button>' +
          '<button type="button" data-mem-msg="' + idx + '">+ Memory</button>';
        wrap.appendChild(actions);
      }
      if (m.note) {
        const note = document.createElement("div");
        note.className = "note";
        note.textContent = m.note;
        wrap.appendChild(note);
      }
    }
    thread.appendChild(wrap);
  });
  box.innerHTML = "";
  box.appendChild(thread);
  if (!keep || atBottom || state.stickToBottom) box.scrollTop = box.scrollHeight;
}

function renderAttachments() {
  const bar = $("attachBar");
  if (!state.attachments.length) {
    bar.hidden = true;
    bar.innerHTML = "";
    return;
  }
  bar.hidden = false;
  bar.innerHTML = state.attachments.map((f, i) =>
    '<span class="attach-pill"><span>' + escapeHtml(f.name) + '</span><button type="button" data-rm-attach="' + i + '" aria-label="Remove attachment">×</button></span>'
  ).join("");
}

function renderAll() {
  renderSidebar();
  renderHeader();
  renderMessages();
  renderAttachments();
  updateSendButton();
}

function updateSendButton() {
  const btn = $("sendBtn");
  btn.classList.toggle("streaming", state.streaming);
  btn.setAttribute("aria-label", state.streaming ? "Stop" : "Send");
  btn.title = state.streaming ? "Stop" : "Send";
  if (!state.streaming) {
    const has = $("input").value.trim().length > 0 || state.attachments.length > 0;
    btn.disabled = !has;
  } else {
    btn.disabled = false;
  }
}

function autosize() {
  const el = $("input");
  el.style.height = "auto";
  el.style.height = Math.min(el.scrollHeight, 180) + "px";
}

/* ---------------- Bots & chats ---------------- */

function selectBot(id) {
  if (state.streaming) stopStreaming();
  state.settings.currentBotId = id;
  const latest = chatsFor(id)[0];
  state.settings.currentChatId = latest ? latest.id : "";
  persistSettings();
  renderAll();
  if (isMobile()) closeSidebar();
}

function selectChat(id) {
  if (state.streaming) stopStreaming();
  const chat = state.chats.find(c => c.id === id);
  if (!chat) return;
  state.settings.currentBotId = chat.botId;
  state.settings.currentChatId = chat.id;
  persistSettings();
  renderAll();
  if (isMobile()) closeSidebar();
}

function newChat() {
  if (state.streaming) stopStreaming();
  state.settings.currentChatId = "";
  persistSettings();
  renderAll();
  if (isMobile()) closeSidebar();
  $("input").focus();
}

function ensureChat() {
  let chat = currentChat();
  if (chat) return chat;
  chat = {
    id: uid(),
    botId: currentBot().id,
    title: "New chat",
    updatedAt: Date.now(),
    messages: [],
  };
  state.chats.push(chat);
  state.settings.currentChatId = chat.id;
  persistSettings();
  persistChats();
  return chat;
}

function deleteChat(id) {
  const chat = state.chats.find(c => c.id === id);
  if (!chat) return;
  if (!confirm('Delete chat "' + (chat.title || "New chat") + '"?')) return;
  state.chats = state.chats.filter(c => c.id !== id);
  if (state.settings.currentChatId === id) {
    const latest = chatsFor(state.settings.currentBotId)[0];
    state.settings.currentChatId = latest ? latest.id : "";
  }
  persistChats();
  persistSettings();
  renderAll();
}

function openBotEditor(id) {
  state.editingBotId = id || null;
  const bot = id ? state.bots.find(b => b.id === id) : null;
  $("botModalTitle").textContent = bot ? "Edit bot" : "New bot";
  $("botNameInput").value = bot ? bot.name : "";
  $("botInstrInput").value = bot ? (bot.instructions || "") : "";
  $("deleteBotBtn").hidden = !bot;
  openModal("botModal");
  setTimeout(() => $("botNameInput").focus(), 30);
}

function saveBot() {
  const name = $("botNameInput").value.trim();
  const instructions = $("botInstrInput").value.trim();
  if (!name) { toast("Enter a bot name"); return; }
  if (state.editingBotId) {
    const bot = state.bots.find(b => b.id === state.editingBotId);
    if (bot) {
      bot.name = name;
      bot.instructions = instructions;
    }
  } else {
    const bot = { id: uid(), name, instructions: instructions || ("You are " + name + ", a helpful assistant."), builtIn: false };
    state.bots.push(bot);
    state.settings.currentBotId = bot.id;
    state.settings.currentChatId = "";
    persistSettings();
  }
  persistBots();
  closeModal("botModal");
  renderAll();
}

function deleteBot() {
  const bot = state.bots.find(b => b.id === state.editingBotId);
  if (!bot) return;
  if (state.bots.length <= 1) { toast("Keep at least one bot"); return; }
  if (!confirm('Delete bot "' + bot.name + '" and its chats?')) return;
  state.bots = state.bots.filter(b => b.id !== bot.id);
  state.chats = state.chats.filter(c => c.botId !== bot.id);
  if (state.settings.currentBotId === bot.id) {
    state.settings.currentBotId = state.bots[0].id;
    const latest = chatsFor(state.settings.currentBotId)[0];
    state.settings.currentChatId = latest ? latest.id : "";
  }
  persistBots();
  persistChats();
  persistSettings();
  closeModal("botModal");
  renderAll();
}

/* ---------------- Memory ---------------- */

function renderMemory() {
  const list = $("memoryList");
  list.innerHTML = "";
  if (!state.memories.length) {
    list.innerHTML = '<div class="empty-side">No memories yet.</div>';
    return;
  }
  for (const m of state.memories) {
    const row = document.createElement("div");
    row.className = "memory-item";
    row.innerHTML =
      '<textarea aria-label="Memory"></textarea>' +
      '<button class="btn" data-save-mem="' + escapeHtml(m.id) + '">Save</button>' +
      '<button class="btn danger" data-del-mem="' + escapeHtml(m.id) + '">Delete</button>';
    row.querySelector("textarea").value = m.text;
    list.appendChild(row);
  }
}

function addMemory(text) {
  const t = String(text || "").trim();
  if (!t) return false;
  state.memories.push({ id: uid(), text: t.slice(0, 2000) });
  persistMemory();
  return true;
}

function openMemory(prefill) {
  renderMemory();
  $("memoryInput").value = prefill || "";
  openModal("memoryModal");
  if (prefill) setTimeout(() => $("memoryInput").focus(), 30);
}

/* ---------------- Settings ---------------- */

function fillProviderForm() {
  const p = $("providerSelect").value;
  $("customUrlWrap").hidden = p !== "custom";
  $("customUrlInput").value = state.settings.customUrl || "";
  $("apiKeyInput").value = state.settings.keys[p] || "";
  $("apiKeyInput").type = "password";
  $("toggleKeyBtn").textContent = "Show";
  $("apiKeyInput").dataset.provider = p;
  const info = PROVIDERS[p];
  const links = $("keyLinks");
  const allLinks = '<span class="key-links"><a href="https://console.groq.com/keys" target="_blank" rel="noopener noreferrer">Groq</a> · <a href="https://openrouter.ai/keys" target="_blank" rel="noopener noreferrer">OpenRouter</a> · <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener noreferrer">Google AI Studio</a></span>';
  if (info.keyUrl) {
    links.innerHTML = '<span class="key-links"><a href="' + info.keyUrl + '" target="_blank" rel="noopener noreferrer">' + escapeHtml(info.keyHint) + "</a></span> · also: " + allLinks;
  } else {
    links.innerHTML = "Optional, if your server requires one. Free keys: " + allLinks;
  }
  fillModelSelect(p);
  $("systemPromptInput").value = state.settings.systemPrompt || "";
  if ($("githubTokenInput")) {
    $("githubTokenInput").value = state.settings.githubToken || "";
    $("githubTokenInput").type = "password";
    $("toggleGithubTokenBtn").textContent = "Show";
  }
}

function fillModelSelect(p) {
  const sel = $("modelSelect");
  const cached = Array.isArray(state.settings.cachedModels[p]) ? state.settings.cachedModels[p] : [];
  const list = cached.length ? cached.slice() : (FALLBACK_MODELS[p] || []).slice();
  const cur = (state.settings.models[p] || "").trim() || (FALLBACK_MODELS[p] && FALLBACK_MODELS[p][0]) || "";
  if (cur && !list.includes(cur)) list.unshift(cur);
  sel.innerHTML = "";
  if (!list.length) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "No models loaded";
    sel.appendChild(opt);
  }
  for (const id of list) {
    const opt = document.createElement("option");
    opt.value = id;
    opt.textContent = id + ((id.endsWith(":free") || id === "openrouter/free") ? "  · free" : "");
    sel.appendChild(opt);
  }
  if (cur) sel.value = cur;
  $("modelManualInput").value = cur;
  $("modelStatus").textContent = cached.length ? cached.length + " models loaded" : "Showing built-in models. Tap Refresh Models to load the live list.";
}

function openSettings() {
  $("providerSelect").value = state.settings.provider;
  fillProviderForm();
  openModal("settingsModal");
  if (isMobile()) closeSidebar();
}

function stashShownProviderFields() {
  const shown = $("apiKeyInput").dataset.provider;
  if (shown && PROVIDERS[shown]) {
    state.settings.keys[shown] = $("apiKeyInput").value.trim();
    const manual = $("modelManualInput").value.trim();
    if (manual) state.settings.models[shown] = manual;
  }
  if ($("customUrlInput").value.trim()) state.settings.customUrl = $("customUrlInput").value.trim();
}

function readSettingsFormIntoState() {
  const p = $("providerSelect").value;
  state.settings.provider = PROVIDERS[p] ? p : "openrouter";
  state.settings.customUrl = $("customUrlInput").value.trim();
  state.settings.keys[p] = $("apiKeyInput").value.trim();
  const manual = $("modelManualInput").value.trim();
  const picked = $("modelSelect").value;
  const model = manual || picked;
  if (model) state.settings.models[p] = model;
  state.settings.systemPrompt = $("systemPromptInput").value.trim();
  if ($("githubTokenInput")) state.settings.githubToken = $("githubTokenInput").value.trim();
}

function saveSettings() {
  readSettingsFormIntoState();
  persistSettings();
  closeModal("settingsModal");
  renderAll();
  toast("Settings saved");
}

function authHeaders(base, key, extra) {
  const h = Object.assign({ "Content-Type": "application/json" }, extra || {});
  if (key) h.Authorization = "Bearer " + key;
  if (base.includes("openrouter.ai")) {
    h["HTTP-Referer"] = location.origin;
    h["X-Title"] = "NovaChat";
  }
  return h;
}

function errorText(code, body) {
  let msg = String(body || "").slice(0, 400);
  try {
    const o = JSON.parse(body);
    if (o && o.error) msg = typeof o.error === "string" ? o.error : (o.error.message || msg);
    else if (o && o.message) msg = o.message;
  } catch (e) {}
  let hint = "";
  if (code === 401 || code === 403) hint = " Check your API key in Settings.";
  else if (code === 404) hint = " Check the model name or base URL in Settings.";
  else if (code === 429) hint = " Rate limit reached, try again in a moment.";
  return "Error " + code + ": " + msg + hint;
}

function skipModel(id) {
  const low = id.toLowerCase();
  return ["whisper", "tts", "embed", "guard", "orpheus", "playai", "imagen", "veo", "aqa", "moderation"].some(x => low.includes(x));
}

async function fetchModels(provider, base, key) {
  if (!base) throw new Error("Base URL is empty.");
  const headers = authHeaders(base, key);
  delete headers["Content-Type"];
  const res = await fetch(base + "/models", { headers });
  const body = await res.text();
  if (!res.ok) throw new Error(errorText(res.status, body));
  let root;
  try { root = JSON.parse(body); } catch (e) { throw new Error("Unexpected models response."); }
  const arr = Array.isArray(root.data) ? root.data : (Array.isArray(root.models) ? root.models : []);
  const ids = [];
  for (const m of arr) {
    if (!m || typeof m !== "object") continue;
    let id = m.id || m.name || "";
    if (typeof id !== "string") continue;
    if (id.startsWith("models/")) id = id.slice(7);
    if (!id || skipModel(id)) continue;
    if (provider === "openrouter") {
      const out = m.architecture && m.architecture.output_modalities;
      if (Array.isArray(out) && !out.includes("text")) continue;
    }
    ids.push(id);
  }
  const distinct = Array.from(new Set(ids));
  if (provider === "openrouter") {
    const free = distinct.filter(id => id.endsWith(":free") || id === "openrouter/free").sort();
    const paid = distinct.filter(id => !(id.endsWith(":free") || id === "openrouter/free")).sort();
    return free.concat(paid);
  }
  return distinct.sort();
}

async function refreshModels(fromSettings, silent) {
  const p = fromSettings ? $("providerSelect").value : providerId();
  const base = p === "custom"
    ? (fromSettings ? $("customUrlInput").value : state.settings.customUrl).trim().replace(/\/+$/, "")
    : PROVIDERS[p].baseUrl;
  const key = fromSettings ? $("apiKeyInput").value.trim() : apiKey();
  const status = $("modelStatus");
  if (fromSettings) status.textContent = "Loading models…";
  else if (!silent) toast("Loading models…");
  try {
    const ids = await fetchModels(p, base, key);
    if (!ids.length) throw new Error("No chat models returned.");
    state.settings.cachedModels[p] = ids;
    if (!state.settings.models[p]) {
      const preferred = ids.find(id => id === "openrouter/free" || id.endsWith(":free")) || ids[0];
      state.settings.models[p] = preferred;
    }
    persistSettings();
    if (!$("settingsModal").hidden) fillModelSelect($("providerSelect").value || p);
    renderHeader();
    if (!$("modelModal").hidden) renderModelPicker();
    if (fromSettings) status.textContent = ids.length + " models loaded";
    else if (!silent) toast(ids.length + " models loaded");
  } catch (e) {
    const msg = e && e.message ? e.message : String(e);
    if (fromSettings) status.textContent = "Could not refresh models. " + msg;
    else if (!silent) toast("Could not refresh models");
  }
}

function renderModelPicker() {
  const p = providerId();
  $("modelProviderLabel").textContent = PROVIDERS[p].label + (baseUrl() ? " · " + baseUrl() : "");
  const q = $("modelSearch").value.trim().toLowerCase();
  const list = modelChoices().filter(id => !q || id.toLowerCase().includes(q));
  const box = $("modelList");
  box.innerHTML = "";
  if (!list.length) {
    box.innerHTML = '<div class="empty-side">No matching models.</div>';
    return;
  }
  const cur = selectedModel();
  for (const id of list.slice(0, 400)) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "model-option" + (id === cur ? " active" : "");
    b.innerHTML = escapeHtml(id) + ((id.endsWith(":free") || id === "openrouter/free") ? '<span class="tag">free</span>' : "");
    b.addEventListener("click", () => {
      state.settings.models[p] = id;
      persistSettings();
      closeModal("modelModal");
      renderHeader();
    });
    box.appendChild(b);
  }
}

/* ---------------- Chat completion ---------------- */

function buildSystemPrompt(bot) {
  const parts = [];
  parts.push((bot && bot.instructions) ? bot.instructions : "You are NovaChat, a helpful AI assistant.");
  if (state.settings.systemPrompt) parts.push(state.settings.systemPrompt);
  if (state.memories.length) {
    parts.push("Durable facts about the user (memory):\n" + state.memories.map(m => "- " + m.text).join("\n"));
  }
  parts.push("Current date: " + new Date().toString());
  parts.push("Format answers in Markdown when it helps. Put code in fenced code blocks with a language name.");
  return parts.join("\n\n");
}

function messageForApi(m) {
  let content = m.content || "";
  const fence = String.fromCharCode(96, 96, 96);
  if (Array.isArray(m.files)) {
    for (const f of m.files) {
      content += "\n\nAttached file: " + f.name + "\n" + fence + "\n" + f.text + "\n" + fence;
    }
  }
  return content;
}

function titleFrom(text) {
  const t = String(text || "").replace(/\s+/g, " ").trim();
  if (!t) return "New chat";
  return t.length > 42 ? t.slice(0, 42) + "…" : t;
}

async function sendMessage() {
  if (state.streaming) { stopStreaming(); return; }
  const text = $("input").value.trim();
  if (!text && !state.attachments.length) return;

  const base = baseUrl();
  if (!base) {
    toast("Set a base URL in Settings");
    openSettings();
    return;
  }
  if (providerId() !== "custom" && !apiKey()) {
    toast("Add an API key in Settings");
    openSettings();
    return;
  }
  const model = selectedModel();
  if (!model) {
    toast("Choose a model in Settings");
    openSettings();
    return;
  }

  const chat = ensureChat();
  const files = state.attachments.map(f => ({ name: f.name, text: f.text }));
  const userMsg = { role: "user", content: text || (files.length ? "Please review the attached file(s)." : ""), files };
  chat.messages.push(userMsg);
  if (!chat.title || chat.title === "New chat") chat.title = titleFrom(text || (files[0] && files[0].name) || "New chat");
  chat.updatedAt = Date.now();
  const assistant = { role: "assistant", content: "", streaming: true };
  chat.messages.push(assistant);
  persistChats();

  $("input").value = "";
  state.attachments = [];
  autosize();
  renderAttachments();
  state.streaming = true;
  state.stickToBottom = true;
  updateSendButton();
  renderSidebar();
  renderHeader();
  renderMessages();

  const history = chat.messages.filter(m => m !== assistant && (m.role === "user" || (m.role === "assistant" && m.content && !m.error)));
  const sliced = history.slice(-MAX_HISTORY);
  const messages = [{ role: "system", content: buildSystemPrompt(currentBot()) }];
  for (const m of sliced) messages.push({ role: m.role, content: m.role === "user" ? messageForApi(m) : m.content });

  const controller = new AbortController();
  state.abort = controller;

  try {
    await streamChat(base, apiKey(), model, messages, controller.signal, (piece) => {
      assistant.content += piece;
      renderMessages({ keepScroll: true });
    });
    if (!assistant.content) assistant.content = "(No response)";
  } catch (e) {
    if (e && e.name === "AbortError") {
      assistant.note = assistant.content ? "Stopped" : "";
      if (!assistant.content) {
        chat.messages = chat.messages.filter(m => m !== assistant);
      }
    } else {
      const msg = e && e.message ? e.message : String(e);
      if (!assistant.content) {
        assistant.content = msg;
        assistant.error = true;
      } else {
        assistant.note = msg;
      }
    }
  } finally {
    assistant.streaming = false;
    state.streaming = false;
    state.abort = null;
    chat.updatedAt = Date.now();
    persistChats();
    updateSendButton();
    renderSidebar();
    renderMessages();
  }
}

function stopStreaming() {
  if (state.abort) state.abort.abort();
}

function extractDelta(obj) {
  if (!obj || typeof obj !== "object") return "";
  if (obj.error) {
    const e = obj.error;
    const m = typeof e === "string" ? e : (e.message || JSON.stringify(e));
    throw new Error("Error: " + m);
  }
  const choices = obj.choices;
  if (!Array.isArray(choices) || !choices.length) return "";
  const ch = choices[0] || {};
  const delta = ch.delta;
  if (delta && delta.content != null) {
    if (typeof delta.content === "string") return delta.content;
    if (Array.isArray(delta.content)) return delta.content.map(p => (p && p.text) || "").join("");
  }
  if (ch.message && typeof ch.message.content === "string") return ch.message.content;
  if (typeof ch.text === "string") return ch.text;
  return "";
}

async function streamChat(base, key, model, messages, signal, onDelta) {
  const res = await fetch(base + "/chat/completions", {
    method: "POST",
    headers: authHeaders(base, key, { Accept: "text/event-stream" }),
    body: JSON.stringify({ model, messages, stream: true }),
    signal,
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(errorText(res.status, body));
  }
  const ctype = res.headers.get("content-type") || "";
  if (!ctype.includes("text/event-stream") || !res.body) {
    const text = await res.text();
    let o;
    try { o = JSON.parse(text); } catch (e) { throw new Error("Unexpected response: " + text.slice(0, 300)); }
    const msg = o.choices && o.choices[0] && o.choices[0].message;
    const piece = msg && typeof msg.content === "string" ? msg.content : "";
    if (piece) onDelta(piece);
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    buf = buf.replace(/\r\n/g, "\n");
    let idx;
    while ((idx = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, idx);
      buf = buf.slice(idx + 1);
      const stop = handleSseLine(line, onDelta);
      if (stop) {
        try { await reader.cancel(); } catch (e) {}
        return;
      }
    }
  }
  if (buf.trim()) handleSseLine(buf, onDelta);
}

function handleSseLine(line, onDelta) {
  const t = line.trim();
  if (!t || t.startsWith(":")) return false;
  if (!t.startsWith("data:")) return false;
  const data = t.slice(5).trim();
  if (data === "[DONE]") return true;
  if (!data) return false;
  try {
    const obj = JSON.parse(data);
    const piece = extractDelta(obj);
    if (piece) onDelta(piece);
  } catch (e) {
    if (e && e.message && String(e.message).startsWith("Error:")) throw e;
  }
  return false;
}

/* ---------------- Attachments ---------------- */

function readFileAsText(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error || new Error("Could not read file"));
    reader.readAsText(file);
  });
}

async function onFilesChosen(fileList) {
  const files = Array.from(fileList || []);
  for (const file of files) {
    if (file.size > 2_000_000) {
      toast(file.name + " is too large (max 2 MB)");
      continue;
    }
    try {
      let text = await readFileAsText(file);
      if (text.includes("\u0000")) {
        toast(file.name + " is not a text file");
        continue;
      }
      if (text.length > MAX_FILE_CHARS) text = text.slice(0, MAX_FILE_CHARS) + "\n…[truncated]";
      state.attachments.push({ name: file.name, text });
    } catch (e) {
      toast("Could not read " + file.name);
    }
  }
  renderAttachments();
  updateSendButton();
}

/* ---------------- Backup ---------------- */

function exportBackup() {
  const data = {
    app: "NovaChat",
    version: 1,
    bots: state.bots,
    chats: state.chats,
    memory: state.memories,
    systemPrompt: state.settings.systemPrompt || "",
  };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "novachat-backup.json";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  toast("Backup exported");
}

async function importBackup(file) {
  try {
    const text = await readFileAsText(file);
    const o = JSON.parse(text);
    if (!o || typeof o !== "object") throw new Error("Invalid backup");
    if (Array.isArray(o.bots) && o.bots.length) {
      state.bots = o.bots.filter(b => b && b.id && b.name).map(b => ({
        id: String(b.id),
        name: String(b.name),
        instructions: String(b.instructions || ""),
        builtIn: !!b.builtIn,
      }));
    }
    if (Array.isArray(o.chats)) {
      state.chats = o.chats.filter(c => c && c.id && c.botId).map(c => ({
        id: String(c.id),
        botId: String(c.botId),
        title: String(c.title || "New chat"),
        updatedAt: Number(c.updatedAt) || Date.now(),
        messages: Array.isArray(c.messages) ? c.messages.filter(m => m && (m.role === "user" || m.role === "assistant")).map(m => ({
          role: m.role,
          content: String(m.content || ""),
          note: m.note ? String(m.note) : "",
          files: Array.isArray(m.files) ? m.files : undefined,
        })) : [],
      }));
    }
    if (Array.isArray(o.memory)) {
      state.memories = o.memory.filter(m => m && typeof m.text === "string").map(m => ({ id: String(m.id || uid()), text: m.text }));
    }
    if (typeof o.systemPrompt === "string") state.settings.systemPrompt = o.systemPrompt;
    if (!state.bots.length) state.bots = DEFAULT_BOTS.map(b => ({ ...b }));
    if (!state.bots.some(b => b.id === state.settings.currentBotId)) state.settings.currentBotId = state.bots[0].id;
    const latest = chatsFor(state.settings.currentBotId)[0];
    state.settings.currentChatId = latest ? latest.id : "";
    persistBots();
    persistChats();
    persistMemory();
    persistSettings();
    renderAll();
    toast("Backup imported");
  } catch (e) {
    toast("Could not import backup");
  }
}

/* ---------------- Events ---------------- */

function bind() {
  $("menuBtn").addEventListener("click", openSidebar);
  $("closeSidebar").addEventListener("click", closeSidebar);
  $("scrim").addEventListener("click", closeSidebar);
  $("newChatBtn").addEventListener("click", newChat);
  $("newBotBtn").addEventListener("click", () => openBotEditor(null));
  $("memoryBtn").addEventListener("click", () => { openMemory(""); if (isMobile()) closeSidebar(); });
  $("settingsBtn").addEventListener("click", openSettings);
  $("modelBadge").addEventListener("click", () => {
    $("modelSearch").value = "";
    renderModelPicker();
    openModal("modelModal");
  });

  $("botList").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-edit-bot]");
    if (!btn) return;
    e.stopPropagation();
    openBotEditor(btn.getAttribute("data-edit-bot"));
  });
  $("chatList").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-del-chat]");
    if (!btn) return;
    e.stopPropagation();
    deleteChat(btn.getAttribute("data-del-chat"));
  });

  $("saveBotBtn").addEventListener("click", saveBot);
  $("deleteBotBtn").addEventListener("click", deleteBot);

  $("addMemoryBtn").addEventListener("click", () => {
    if (addMemory($("memoryInput").value)) {
      $("memoryInput").value = "";
      renderMemory();
      toast("Memory saved");
    }
  });
  $("memoryList").addEventListener("click", (e) => {
    const save = e.target.closest("[data-save-mem]");
    const del = e.target.closest("[data-del-mem]");
    if (save) {
      const id = save.getAttribute("data-save-mem");
      const item = state.memories.find(m => m.id === id);
      const ta = save.parentElement.querySelector("textarea");
      if (item && ta) {
        item.text = ta.value.trim();
        if (!item.text) state.memories = state.memories.filter(m => m.id !== id);
        persistMemory();
        renderMemory();
        toast("Memory updated");
      }
    }
    if (del) {
      const id = del.getAttribute("data-del-mem");
      state.memories = state.memories.filter(m => m.id !== id);
      persistMemory();
      renderMemory();
    }
  });

  $("providerSelect").addEventListener("change", () => {
    stashShownProviderFields();
    fillProviderForm();
  });

  $("toggleKeyBtn").addEventListener("click", () => {
    const input = $("apiKeyInput");
    const show = input.type === "password";
    input.type = show ? "text" : "password";
    $("toggleKeyBtn").textContent = show ? "Hide" : "Show";
  });

  $("modelSelect").addEventListener("change", () => {
    $("modelManualInput").value = $("modelSelect").value;
  });

  $("refreshModelsBtn").addEventListener("click", () => refreshModels(true));
  $("refreshModelsQuick").addEventListener("click", () => refreshModels(false));
  $("saveSettingsBtn").addEventListener("click", saveSettings);
  $("exportBtn").addEventListener("click", exportBackup);
  $("importBtn").addEventListener("click", () => $("importFile").click());
  $("importFile").addEventListener("change", (e) => {
    const f = e.target.files && e.target.files[0];
    if (f) importBackup(f);
    e.target.value = "";
  });
  $("clearDataBtn").addEventListener("click", () => {
    if (!confirm("Clear all chats? Bots and memory will be kept.")) return;
    state.chats = [];
    state.settings.currentChatId = "";
    persistChats();
    persistSettings();
    renderAll();
    toast("Chats cleared");
  });

  $("modelSearch").addEventListener("input", renderModelPicker);

  document.addEventListener("click", (e) => {
    const closer = e.target.closest("[data-close]");
    if (closer) closeModal(closer.getAttribute("data-close"));
    if (e.target.closest("[data-open-settings]")) {
      closeModal("modelModal");
      openSettings();
    }
    const suggest = e.target.closest("[data-suggest]");
    if (suggest) {
      $("input").value = suggest.getAttribute("data-suggest");
      autosize();
      updateSendButton();
      $("input").focus();
    }
    const copyCode = e.target.closest(".copy-code");
    if (copyCode) {
      const pre = copyCode.closest(".codeblock").querySelector("code");
      navigator.clipboard.writeText(pre ? pre.textContent : "").then(() => {
        copyCode.textContent = "Copied";
        setTimeout(() => { copyCode.textContent = "Copy code"; }, 1200);
      }).catch(() => toast("Could not copy"));
    }
    const copyMsg = e.target.closest("[data-copy-msg]");
    if (copyMsg) {
      const chat = currentChat();
      const m = chat && chat.messages[Number(copyMsg.getAttribute("data-copy-msg"))];
      if (m) navigator.clipboard.writeText(m.content || "").then(() => toast("Copied")).catch(() => toast("Could not copy"));
    }
    const memMsg = e.target.closest("[data-mem-msg]");
    if (memMsg) {
      const chat = currentChat();
      const m = chat && chat.messages[Number(memMsg.getAttribute("data-mem-msg"))];
      if (m) openMemory((m.content || "").trim().slice(0, 500));
    }
    const rm = e.target.closest("[data-rm-attach]");
    if (rm) {
      state.attachments.splice(Number(rm.getAttribute("data-rm-attach")), 1);
      renderAttachments();
      updateSendButton();
    }
    if (e.target.classList && e.target.classList.contains("modal")) {
      e.target.hidden = true;
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      document.querySelectorAll(".modal").forEach(m => { m.hidden = true; });
      closeSidebar();
    }
  });

  $("attachBtn").addEventListener("click", () => $("fileInput").click());
  $("fileInput").addEventListener("change", (e) => {
    onFilesChosen(e.target.files);
    e.target.value = "";
  });

  $("input").addEventListener("input", () => { autosize(); updateSendButton(); });
  $("input").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !isMobile()) {
      e.preventDefault();
      if (!state.streaming) sendMessage();
    }
  });
  $("sendBtn").addEventListener("click", sendMessage);

  $("messages").addEventListener("scroll", () => {
    state.stickToBottom = nearBottom($("messages"));
  });
}

function init() {
  loadAll();
  bind();
  bindPreviewDeploy();
  renderAll();
  autosize();
  if (providerId() === "openrouter" || apiKey()) {
    refreshModels(false, true).catch(() => {});
  }
}

document.addEventListener("DOMContentLoaded", init);

/* ---------------- HTML preview, download, GitHub Pages deploy ---------------- */

const OLD_CODE_INSTRUCTIONS = "You are NovaChat Code, an expert software engineer. Write clean, correct, well-commented code in fenced code blocks with the language name, and explain briefly. Point out bugs and edge cases.";

function upgradeCodeBot() {
  const bot = state.bots.find(b => b.id === "bot-code");
  const fresh = DEFAULT_BOTS.find(b => b.id === "bot-code");
  if (bot && fresh && bot.instructions === OLD_CODE_INSTRUCTIONS) {
    bot.instructions = fresh.instructions;
    persistBots();
  }
}

function extractFences(src) {
  const fenceMark = String.fromCharCode(96, 96, 96);
  const lines = String(src || "").replace(/\r\n?/g, "\n").split("\n");
  const fences = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.startsWith(fenceMark)) {
      const lang = (line.slice(3).trim().split(/\s+/)[0] || "").toLowerCase();
      const buf = [];
      i++;
      while (i < lines.length && lines[i].trim() !== fenceMark) {
        buf.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      fences.push({ lang, code: buf.join("\n") });
      continue;
    }
    i++;
  }
  return fences;
}

function looksLikeHtml(lang, code) {
  const l = String(lang || "").toLowerCase();
  if (l === "html" || l === "htm") return true;
  const t = String(code || "").trim().toLowerCase();
  return t.startsWith("<!doctype html") || t.startsWith("<html");
}

function isCompleteDoctype(code) {
  return /^\s*<!doctype html/i.test(String(code || ""));
}

function bundleHtml(messageContent, blockIndex) {
  const fences = extractFences(messageContent);
  const target = fences[blockIndex];
  if (!target) return "";
  const html = target.code;
  if (isCompleteDoctype(html)) return html;

  const css = fences.filter((f, i) => i !== blockIndex && f.lang === "css").map(f => f.code).join("\n\n");
  const js = fences.filter((f, i) => i !== blockIndex && (f.lang === "js" || f.lang === "javascript")).map(f => f.code).join("\n\n");
  const hasHtmlTag = /<html[\s>]/i.test(html);
  if (!css && !js) return html;

  let doc = html;
  const hasStyle = /<style[\s>]/i.test(doc);
  const hasScript = /<script[\s>]/i.test(doc);
  const styleTag = css && !hasStyle ? "<style>\n" + css + "\n</style>\n" : "";
  const scriptTag = js && !hasScript ? "<script>\n" + js + "\n<\/script>\n" : "";

  if (hasHtmlTag) {
    if (styleTag) {
      if (/<\/head>/i.test(doc)) doc = doc.replace(/<\/head>/i, styleTag + "</head>");
      else doc = styleTag + doc;
    }
    if (scriptTag) {
      if (/<\/body>/i.test(doc)) doc = doc.replace(/<\/body>/i, scriptTag + "</body>");
      else doc += "\n" + scriptTag;
    }
    if (!/^\s*<!doctype html/i.test(doc)) doc = "<!DOCTYPE html>\n" + doc;
    return doc;
  }

  return "<!DOCTYPE html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n<title>NovaChat preview</title>\n" +
    styleTag + "</head>\n<body>\n" + doc + "\n" + scriptTag + "</body>\n</html>\n";
}

function htmlFromBlock(msgIdx, blockIndex) {
  const chat = currentChat();
  const m = chat && chat.messages[Number(msgIdx)];
  if (!m) return "";
  return bundleHtml(m.content || "", Number(blockIndex));
}

function enhanceHtmlBlocks(body, msgIdx, streaming) {
  if (streaming) return;
  const blocks = Array.from(body.querySelectorAll(".codeblock"));
  blocks.forEach((block, bi) => {
    const langEl = block.querySelector(".code-head span");
    const lang = langEl ? langEl.textContent : "";
    const codeEl = block.querySelector("pre code");
    const code = codeEl ? codeEl.textContent : "";
    if (!looksLikeHtml(lang, code)) return;
    const head = block.querySelector(".code-head");
    if (!head || head.querySelector("[data-html-action]")) return;
    const copy = head.querySelector(".copy-code");
    if (copy) copy.textContent = "Copy";
    const actions = document.createElement("div");
    actions.className = "code-actions";
    const mk = (action, label) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "html-action";
      b.dataset.htmlAction = action;
      b.dataset.msgIdx = String(msgIdx);
      b.dataset.blockIndex = String(bi);
      b.textContent = label;
      return b;
    };
    actions.appendChild(mk("preview", "Preview"));
    actions.appendChild(mk("download", "Download"));
    actions.appendChild(mk("deploy", "Deploy"));
    if (copy) actions.appendChild(copy);
    head.appendChild(actions);
  });
}

function pageTitle(html) {
  const m = String(html || "").match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m ? m[1].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim() : "";
}

function slugifySite(name) {
  let s = String(name || "").toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "");
  if (!s) {
    s = "novachat-site-" + Math.random().toString(36).slice(2, 6);
  }
  return s.slice(0, 100);
}

function downloadHtmlFile(html, filename) {
  const blob = new Blob([html], { type: "text/html;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename || "index.html";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1500);
}

function openPreview(html) {
  state.previewHtml = html || "";
  const title = pageTitle(state.previewHtml) || "Preview";
  $("previewTitle").textContent = title;
  const frame = $("previewFrame");
  frame.srcdoc = state.previewHtml;
  $("previewModal").hidden = false;
}

function closePreview() {
  $("previewModal").hidden = true;
  $("previewFrame").srcdoc = "";
}

function openPreviewTab() {
  const html = state.previewHtml || "";
  const blob = new Blob([html], { type: "text/html;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const win = window.open(url, "_blank");
  if (!win) toast("Allow pop-ups to open the preview in a tab");
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

function githubToken() {
  return (state.settings.githubToken || "").trim();
}

function requestDeploy(html) {
  state.deployHtml = html || "";
  if (!githubToken()) {
    toast("Add a GitHub token in Settings to deploy.");
    openSettings();
    setTimeout(() => {
      const field = $("githubTokenInput");
      if (field) {
        field.scrollIntoView({ block: "center", behavior: "smooth" });
        field.focus();
      }
    }, 80);
    return;
  }
  const title = pageTitle(state.deployHtml);
  $("deployRepoInput").value = (!title || title === "NovaChat preview") ? slugifySite("") : slugifySite(title);
  $("deployStatus").hidden = true;
  $("deployStatus").textContent = "";
  $("deployResult").hidden = true;
  $("deployResult").innerHTML = "";
  $("deployNowBtn").disabled = false;
  $("deployNowBtn").textContent = "Deploy Now";
  openModal("deployModal");
  setTimeout(() => $("deployRepoInput").focus(), 30);
}

function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(String(str));
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function setDeployStatus(lines) {
  const box = $("deployStatus");
  box.hidden = false;
  box.innerHTML = "";
  for (const line of lines) {
    const div = document.createElement("div");
    div.textContent = line.text;
    if (line.kind) div.className = line.kind;
    box.appendChild(div);
  }
}

async function ghApi(token, method, path, body) {
  const headers = {
    Accept: "application/vnd.github+json",
    Authorization: "Bearer " + token,
    "X-GitHub-Api-Version": "2022-11-28",
  };
  const opts = { method, headers };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(body);
  }
  const res = await fetch("https://api.github.com" + path, opts);
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (e) { json = null; }
  return { status: res.status, ok: res.ok, json, text };
}

function ghError(res) {
  const msg = res.json && res.json.message ? res.json.message : (res.text || "").slice(0, 240);
  return "GitHub error " + res.status + (msg ? ": " + msg : "");
}

async function putRepoFile(token, owner, repo, path, content, message, branch) {
  const encodedPath = path.split("/").map(encodeURIComponent).join("/");
  const existing = await ghApi(token, "GET", "/repos/" + owner + "/" + repo + "/contents/" + encodedPath + "?ref=" + encodeURIComponent(branch));
  const payload = {
    message,
    content: utf8ToBase64(content),
    branch,
  };
  if (existing.status === 200 && existing.json && existing.json.sha) payload.sha = existing.json.sha;
  else if (existing.status !== 404 && existing.status !== 200) throw new Error(ghError(existing));
  const put = await ghApi(token, "PUT", "/repos/" + owner + "/" + repo + "/contents/" + encodedPath, payload);
  if (!put.ok) throw new Error(ghError(put));
  return existing.status === 200 ? "updated" : "created";
}

async function deployNow() {
  const token = githubToken();
  if (!token) {
    closeModal("deployModal");
    requestDeploy(state.deployHtml || "");
    return;
  }
  const repo = slugifySite($("deployRepoInput").value);
  $("deployRepoInput").value = repo;
  if (!repo) { toast("Enter a repository name"); return; }
  const html = state.deployHtml || "";
  if (!html.trim()) { toast("Nothing to deploy"); return; }

  const lines = [];
  const add = (text, kind) => { lines.push({ text, kind: kind || "" }); setDeployStatus(lines); };
  $("deployNowBtn").disabled = true;
  $("deployResult").hidden = true;
  $("deployResult").innerHTML = "";

  try {
    add("1. Checking GitHub account…");
    const user = await ghApi(token, "GET", "/user");
    if (!user.ok || !user.json || !user.json.login) throw new Error(ghError(user) + " Check the GitHub token in Settings.");
    const owner = user.json.login;
    lines[lines.length - 1] = { text: "1. Signed in as " + owner, kind: "ok" };
    setDeployStatus(lines);

    add("2. Checking repository " + owner + "/" + repo + "…");
    let branch = "main";
    const repoRes = await ghApi(token, "GET", "/repos/" + owner + "/" + repo);
    if (repoRes.status === 404) {
      const created = await ghApi(token, "POST", "/user/repos", {
        name: repo,
        description: "Published from NovaChat",
        auto_init: false,
        private: false,
      });
      if (!created.ok) throw new Error(ghError(created));
      branch = (created.json && created.json.default_branch) || "main";
      lines[lines.length - 1] = { text: "2. Created public repository " + owner + "/" + repo, kind: "ok" };
    } else if (repoRes.ok) {
      branch = (repoRes.json && repoRes.json.default_branch) || "main";
      lines[lines.length - 1] = { text: "2. Using existing repository " + owner + "/" + repo, kind: "ok" };
    } else {
      throw new Error(ghError(repoRes));
    }
    setDeployStatus(lines);

    add("3. Uploading index.html…");
    const indexState = await putRepoFile(token, owner, repo, "index.html", html, "Publish index.html from NovaChat", branch);
    const nojekyll = await ghApi(token, "GET", "/repos/" + owner + "/" + repo + "/contents/.nojekyll?ref=" + encodeURIComponent(branch));
    if (nojekyll.status === 404) {
      const putNj = await ghApi(token, "PUT", "/repos/" + owner + "/" + repo + "/contents/.nojekyll", {
        message: "Add .nojekyll from NovaChat",
        content: utf8ToBase64(""),
        branch,
      });
      if (!putNj.ok) throw new Error(ghError(putNj));
    } else if (nojekyll.status !== 200) {
      throw new Error(ghError(nojekyll));
    }
    lines[lines.length - 1] = { text: "3. index.html " + indexState + ", .nojekyll ready", kind: "ok" };
    setDeployStatus(lines);

    add("4. Enabling GitHub Pages…");
    const pages = await ghApi(token, "POST", "/repos/" + owner + "/" + repo + "/pages", {
      source: { branch, path: "/" },
    });
    if (pages.ok || pages.status === 409) {
      lines[lines.length - 1] = { text: pages.status === 409 ? "4. GitHub Pages already enabled" : "4. GitHub Pages enabled", kind: "ok" };
    } else if (pages.status === 422) {
      const existingPages = await ghApi(token, "GET", "/repos/" + owner + "/" + repo + "/pages");
      if (existingPages.ok) {
        lines[lines.length - 1] = { text: "4. GitHub Pages already enabled", kind: "ok" };
      } else {
        throw new Error(ghError(pages));
      }
    } else {
      throw new Error(ghError(pages));
    }
    setDeployStatus(lines);

    const live = "https://" + owner + ".github.io/" + repo + "/";
    const repoUrl = "https://github.com/" + owner + "/" + repo;
    const result = $("deployResult");
    result.hidden = false;
    result.innerHTML = "";
    const note = document.createElement("p");
    note.className = "muted small";
    note.textContent = "GitHub Pages can take about 30–60 seconds on the first publish.";
    const a1 = document.createElement("a");
    a1.href = live;
    a1.target = "_blank";
    a1.rel = "noopener noreferrer";
    a1.textContent = live;
    const a2 = document.createElement("a");
    a2.href = repoUrl;
    a2.target = "_blank";
    a2.rel = "noopener noreferrer";
    a2.textContent = repoUrl;
    result.appendChild(a1);
    result.appendChild(a2);
    result.appendChild(note);
    $("deployNowBtn").textContent = "Deploy Again";
  } catch (e) {
    add(e && e.message ? e.message : String(e), "bad");
  } finally {
    $("deployNowBtn").disabled = false;
  }
}

function bindPreviewDeploy() {
  $("previewClose").addEventListener("click", closePreview);
  $("previewOpenTab").addEventListener("click", openPreviewTab);
  $("previewDownload").addEventListener("click", () => downloadHtmlFile(state.previewHtml || "", "index.html"));
  $("previewDeploy").addEventListener("click", () => requestDeploy(state.previewHtml || ""));
  $("deployNowBtn").addEventListener("click", () => { deployNow(); });
  $("toggleGithubTokenBtn").addEventListener("click", () => {
    const input = $("githubTokenInput");
    const show = input.type === "password";
    input.type = show ? "text" : "password";
    $("toggleGithubTokenBtn").textContent = show ? "Hide" : "Show";
  });
  $("githubTokenInput").addEventListener("change", () => {
    state.settings.githubToken = $("githubTokenInput").value.trim();
    persistSettings();
  });

  document.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-html-action]");
    if (!btn) return;
    const html = htmlFromBlock(btn.getAttribute("data-msg-idx"), btn.getAttribute("data-block-index"));
    if (!html) { toast("Could not read this HTML block"); return; }
    const action = btn.getAttribute("data-html-action");
    if (action === "preview") openPreview(html);
    else if (action === "download") downloadHtmlFile(html, "index.html");
    else if (action === "deploy") requestDeploy(html);
  });
}
