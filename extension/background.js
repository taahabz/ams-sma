/*  Background service worker.
    Routes messages between content script and offscreen solver.

    Flow: content.js → background.js → solver.js (offscreen) → background.js → content.js
    Uses message IDs to match requests with responses, since sendResponse
    can't chain across two hops. */

const OFFSCREEN_URL = "solver.html";
const TIMEOUT_MS = 60_000;

const pending = new Map(); // id → tabId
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

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return false;

  // ── Settings request (uses sendResponse directly — single hop) ──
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

  // Pre-warm: create the offscreen doc and load the model early
  if (msg.type === "warm") {
    ensureOffscreen().catch(() => {});
    return false;
  }

  // ── Solve request from content script → relay to offscreen ──
  if (msg.type === "solve" && sender.tab) {
    const id = msg.id;
    const tabId = sender.tab.id;
    pending.set(id, tabId);

    // Timeout
    setTimeout(() => {
      if (!pending.has(id)) return;
      pending.delete(id);
      sendToTab(tabId, { type: "solve-result", id, ok: false, error: "Solver timed out" });
    }, TIMEOUT_MS);

    // Forward to offscreen
    ensureOffscreen()
      .then(() => chrome.runtime.sendMessage({ type: "solve", id, data: msg.data }))
      .catch((e) => {
        if (!pending.has(id)) return;
        pending.delete(id);
        sendToTab(tabId, { type: "solve-result", id, ok: false, error: e.message });
      });
    return false; // no sendResponse — result comes via sendToTab
  }

  // ── Solve result from offscreen → relay back to content tab ──
  if (msg.type === "solve-result" && !sender.tab) {
    const tabId = pending.get(msg.id);
    pending.delete(msg.id);
    sendToTab(tabId, msg);
    return false;
  }

  return false;
});
