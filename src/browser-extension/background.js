// Biny Browser: Biny on this computer hands this extension what its agents do
// in the browser, and it carries that out in tabs of their own (agent.js),
// signed in to whatever the user is.
//
// The connection follows Alma's (https://github.com/yetone/alma, MIT),
// electron/chrome-extension/background.js.

import { cancel, glance, listed, run } from "./agent.js";

const PROTOCOL = 3;
const manifest = chrome.runtime.getManifest();

let ws = null;
let connecting = false;
let timer = 0;
let delay = 1000;
let lastHeard = 0;
let calls = 0;

const saved = (keys) => chrome.storage.local.get(keys).catch(() => ({}));

// instance names this copy of the extension, one for each browser profile:
// Biny knows it again when it comes back
async function instance() {
  const had = (await saved("instance")).instance;
  if (had) return had;
  const id = crypto.randomUUID();
  await chrome.storage.local.set({ instance: id });
  return id;
}

// the address Biny keeps beside this file, read anew each time since Biny may
// have written it again; else the one pasted in the popup
async function address() {
  try {
    const { port, token } = await (await fetch(chrome.runtime.getURL("config.json"), { cache: "no-store" })).json();
    if (Number.isInteger(port) && /^[a-f0-9]{64}$/.test(token)) return `ws://127.0.0.1:${port}/relay?token=${token}`;
  } catch {}
  const { pairingUrl } = await saved("pairingUrl");
  return typeof pairingUrl === "string" ? pairingUrl : "";
}

// browser is what to call this browser: the user's own name for it, else its
// maker's
async function browser() {
  const { browserName } = await saved("browserName");
  if (browserName && browserName !== "Chrome") return String(browserName).slice(0, 80);
  const brands = (navigator.userAgentData?.brands || []).map((b) => b.brand).filter((b) => !/not.*brand/i.test(b));
  return (brands.find((b) => b !== "Chromium") || brands[0] || "Chrome").slice(0, 80);
}

async function connect() {
  if (connecting || (ws && ws.readyState <= WebSocket.OPEN)) return;
  connecting = true;
  clearTimeout(timer);
  let s;
  try {
    const url = await address();
    if (!url) {
      setStatus("unpaired");
      return later();
    }
    const hello = { type: "hello", version: PROTOCOL, browserName: await browser(), extensionVersion: manifest.version_name || manifest.version, instance: await instance() };
    s = new WebSocket(url);
    s.onopen = () => s.send(JSON.stringify(hello));
  } catch {
    setStatus("off");
    return later();
  } finally {
    connecting = false;
  }
  ws = s;
  // a socket that never opens is given up, so the next try can start
  const slow = setTimeout(() => { if (s.readyState === WebSocket.CONNECTING) s.close(); }, 20000);
  s.onmessage = ({ data }) => {
    if (s !== ws) return;
    lastHeard = Date.now();
    let m;
    try { m = JSON.parse(data); } catch { return; }
    if (m.type === "ready") {
      delay = 1000;
      setStatus("on");
      void updateSelf(m.extensionVersion);
    } else if (m.type === "cancel") cancel(m.id);
    else if (m.id && m.method) void answer(s, m);
  };
  s.onclose = () => {
    clearTimeout(slow);
    if (s !== ws) return;
    ws = null;
    setStatus("off");
    later();
  };
}

async function answer(s, m) {
  calls++;
  let reply;
  try {
    reply = { ok: true, result: await command(m) };
  } catch (e) {
    reply = { ok: false, error: String((e && e.message) || e).slice(0, 1000) };
  } finally {
    calls--;
  }
  if (s.readyState === WebSocket.OPEN) s.send(JSON.stringify({ id: m.id, ...reply }));
}

function command({ id, method, params: p = {} }) {
  switch (method) {
    case "agent.call": return run({ id, session: p.session, tool: p.tool, args: p.args });
    case "tabs.list": return listed(p.session || "default");
    case "tab.glance": return glance(p.tabId);
  }
  throw new Error(`Unknown method: ${method}`);
}

function later() {
  clearTimeout(timer);
  timer = setTimeout(connect, delay);
  delay = Math.min(delay * 2, 15000);
}

function again() {
  const was = ws;
  ws = null;
  delay = 1000;
  if (was) was.close();
  void connect();
}

function setStatus(status) {
  chrome.storage.session.set({ status }).catch(() => {});
  chrome.action.setBadgeText({ text: status === "on" ? "" : "off" }).catch(() => {});
  chrome.action.setBadgeBackgroundColor({ color: "#8a8a8a" }).catch(() => {});
}

// updateSelf reads the folder again when Biny has put a newer extension there.
// Each version is tried once: a copy loaded from another folder stays as it
// is. A plain Chromium may have it from --load-extension, where a reload turns
// it off; it reads the folder at its next start.
async function updateSelf(latest) {
  if (!latest || latest === manifest.version_name) return;
  const brands = (navigator.userAgentData?.brands || []).map((b) => b.brand);
  if (!brands.some((b) => !/^(Chromium|HeadlessChrome|Google Chrome for Testing)$|not.*brand/i.test(b))) return;
  if ((await saved("reloadedFor")).reloadedFor === latest) return;
  if (calls) return void setTimeout(() => updateSelf(latest), 5000);
  await chrome.storage.local.set({ reloadedFor: latest });
  chrome.runtime.reload();
}

// Biny's heartbeat every 20s keeps this worker alive while connected; a
// server that went silent is let go for a new socket. The alarm brings the
// worker back to connect when Chrome stopped it.
setInterval(() => {
  if (ws && ws.readyState === WebSocket.OPEN && Date.now() - lastHeard > 60000) again();
}, 20000);
chrome.alarms.create("biny-relay", { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(() => void connect());
chrome.runtime.onStartup.addListener(() => void connect());
chrome.runtime.onInstalled.addListener(() => void connect());
chrome.runtime.onMessage.addListener((m, _sender, reply) => {
  if (m?.type !== "reconnect") return;
  again();
  reply({ ok: true });
});
void connect();
