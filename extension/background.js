/*  Background service worker.
    - Routes solve requests between content script and offscreen solver.
    - Provides trusted key input via chrome.debugger API (Input.dispatchKeyEvent).
    - Provides settings to content scripts. */

const OFFSCREEN_URL = "solver.html";
const TIMEOUT_MS = 60_000;
const pending = new Map();
let creating = null;

async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument()) return;
  if (creating) return creating;
  creating = chrome.offscreen
    .createDocument({
      url: OFFSCREEN_URL,
      reasons: ["WORKERS"],
      justification: "ONNX Runtime WASM for CAPTCHA solving",
    })
    .finally(() => { creating = null; });
  return creating;
}

function sendToTab(tabId, payload) {
  if (tabId == null) return;
  chrome.tabs.sendMessage(tabId, payload, () => void chrome.runtime.lastError);
}

// ── Debugger-based trusted typing ─────────────────────────────

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function keyInfo(char) {
  if (/[a-zA-Z]/.test(char)) {
    const up = char.toUpperCase();
    return { key: char, code: "Key" + up, vk: up.charCodeAt(0) };
  }
  if (/[0-9]/.test(char)) {
    return { key: char, code: "Digit" + char, vk: char.charCodeAt(0) };
  }
  return { key: char, code: "", vk: 0 };
}

async function typeWithDebugger(tabId, text) {
  const target = { tabId };

  try {
    await chrome.debugger.attach(target, "1.3");
  } catch (e) {
    if (!String(e.message || e).includes("Already attached")) throw e;
  }

  try {
    for (const char of text) {
      const k = keyInfo(char);

      // A single keyDown carrying `text` makes Chrome emit a real trusted
      // keydown + beforeinput + input(insertText) for that one character.
      await chrome.debugger.sendCommand(target, "Input.dispatchKeyEvent", {
        type: "keyDown",
        text: char,
        unmodifiedText: char,
        key: k.key,
        code: k.code,
        windowsVirtualKeyCode: k.vk,
        nativeVirtualKeyCode: k.vk,
      });

      await chrome.debugger.sendCommand(target, "Input.dispatchKeyEvent", {
        type: "keyUp",
        key: k.key,
        code: k.code,
        windowsVirtualKeyCode: k.vk,
        nativeVirtualKeyCode: k.vk,
      });

      // Human-like pause between keys (well above the page's speed check).
      await sleep(230 + Math.random() * 170);
    }
  } finally {
    try { await chrome.debugger.detach(target); } catch {}
  }
}

// Click via debugger so the page sees a trusted pointer event and activation.
async function clickWithDebugger(tabId, x, y) {
  const target = { tabId };
  try {
    await chrome.debugger.attach(target, "1.3");
  } catch (e) {
    if (!String(e.message || e).includes("Already attached")) throw e;
  }

  try {
    await chrome.debugger.sendCommand(target, "Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x, y,
      button: "none",
      buttons: 0,
    });
    await sleep(60 + Math.random() * 80);
    await chrome.debugger.sendCommand(target, "Input.dispatchMouseEvent", {
      type: "mousePressed",
      x, y,
      button: "left",
      buttons: 1,
      clickCount: 1,
    });
    await sleep(50 + Math.random() * 60);
    await chrome.debugger.sendCommand(target, "Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x, y,
      button: "left",
      buttons: 0,
      clickCount: 1,
    });
  } finally {
    try { await chrome.debugger.detach(target); } catch {}
  }
}

// ── Message handler ───────────────────────────────────────────

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return false;

  if (msg.type === "getSettings") {
    chrome.storage.local
      .get({
        enabled: false,
        username: "",
        password: "",
        retries: 3,
        autoSubmit: true,
      })
      .then(sendResponse);
    return true;
  }

  if (msg.type === "warm") {
    ensureOffscreen().catch(() => {});
    return false;
  }

  // Trusted typing via debugger
  if (msg.type === "trustedType" && sender.tab) {
    typeWithDebugger(sender.tab.id, msg.text)
      .then(() => sendToTab(sender.tab.id, { type: "trustedType-done", id: msg.id }))
      .catch((e) => sendToTab(sender.tab.id, { type: "trustedType-done", id: msg.id, error: e.message }));
    return false;
  }

  // Trusted click via debugger
  if (msg.type === "trustedClick" && sender.tab) {
    clickWithDebugger(sender.tab.id, msg.x, msg.y)
      .then(() => sendToTab(sender.tab.id, { type: "trustedClick-done", id: msg.id }))
      .catch((e) => sendToTab(sender.tab.id, { type: "trustedClick-done", id: msg.id, error: e.message }));
    return false;
  }

  // Solve request from content script → relay to offscreen
  if (msg.type === "solve" && sender.tab) {
    const id = msg.id;
    const tabId = sender.tab.id;
    pending.set(id, tabId);

    setTimeout(() => {
      if (!pending.has(id)) return;
      pending.delete(id);
      sendToTab(tabId, { type: "solve-result", id, ok: false, error: "Solver timed out" });
    }, TIMEOUT_MS);

    ensureOffscreen()
      .then(() => chrome.runtime.sendMessage({ type: "solve", id, data: msg.data }))
      .catch((e) => {
        if (!pending.has(id)) return;
        pending.delete(id);
        sendToTab(tabId, { type: "solve-result", id, ok: false, error: e.message });
      });
    return false;
  }

  // Solve result from offscreen → relay back to content tab
  if (msg.type === "solve-result" && !sender.tab) {
    const tabId = pending.get(msg.id);
    pending.delete(msg.id);
    sendToTab(tabId, msg);
    return false;
  }

  return false;
});
