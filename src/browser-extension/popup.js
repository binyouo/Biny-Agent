// Adapted from Alma (https://github.com/yetone/alma, MIT),
// electron/chrome-extension/popup.js.

const words = {
  en: { on: "Connected to Biny", off: "Not connected to Biny", unpaired: "Not paired with Biny", onHint: "Biny works in tabs of its own, in a “Biny” group. Your tabs stay as they are.", offHint: "Check that Biny is running. This connects by itself.", unpairedHint: "In Biny, open Settings → Browser and connect the extension.", more: "Advanced", name: "Name of this browser (optional)", pairing: "Pairing address (only when it can't connect by itself)", save: "Save and reconnect", bad: "This isn't a pairing address from Biny." },
  zh: { on: "已连接 Biny", off: "未连接 Biny", unpaired: "未与 Biny 配对", onHint: "Biny 只在自己的“Biny”标签页组里操作，不会动你的标签页。", offHint: "请确认 Biny 正在运行，扩展会自动连接。", unpairedHint: "请在 Biny 的设置 → 浏览器中连接扩展。", more: "高级", name: "这个浏览器的名称（可选）", pairing: "配对地址（无法自动连接时填写）", save: "保存并重连", bad: "这不是 Biny 的配对地址。" },
};
const say = navigator.language.toLowerCase().startsWith("zh") ? words.zh : words.en;
const el = (id) => document.getElementById(id);

async function show() {
  const { status = "off" } = await chrome.storage.session.get("status");
  el("dot").classList.toggle("on", status === "on");
  el("state").textContent = say[status];
  el("hint").textContent = say[`${status}Hint`];
}

el("more").textContent = say.more;
el("nameLabel").textContent = say.name;
el("pairingLabel").textContent = say.pairing;
el("save").textContent = say.save;
chrome.storage.local.get(["browserName", "pairingUrl"]).then(({ browserName, pairingUrl }) => {
  el("name").value = browserName || "";
  el("pairing").value = pairingUrl || "";
});
el("save").addEventListener("click", async () => {
  const pairingUrl = el("pairing").value.trim();
  if (pairingUrl && !/^ws:\/\/127\.0\.0\.1:\d+\/relay\?token=[a-f0-9]{64}$/.test(pairingUrl)) {
    el("error").textContent = say.bad;
    return;
  }
  el("error").textContent = "";
  await chrome.storage.local.set({ browserName: el("name").value.trim(), pairingUrl });
  await chrome.runtime.sendMessage({ type: "reconnect" }).catch(() => {});
});
chrome.storage.onChanged.addListener((changes, area) => { if (area === "session" && changes.status) void show(); });
void show();
