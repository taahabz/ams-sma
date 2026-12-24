/*  Background service worker.
    - Creates and manages the offscreen document for ONNX inference.
    - Relays solve requests: content script → offscreen → content script.
    - Provides settings to content scripts. */

const OFFSCREEN_URL = "solver.html";
let creatingOffscreen = null;

async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument()) return;
  if (creatingOffscreen) return creatingOffscreen;
  creatingOffscreen = chrome.offscreen.createDocument({
    url: OFFSCREEN_URL,
    reasons: ["DOM_PARSER"],
    justification: "ONNX Runtime WASM needs a document context",
  });
  await creatingOffscreen;
  creatingOffscreen = null;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  // Settings request from content script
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

  // Pre-warm: create the offscreen doc early
  if (msg.type === "warm") {
    ensureOffscreen().catch(() => {});
    return false;
  }

  // Solve request from content script → relay to offscreen
  if (msg.type === "solve") {
    // Don't relay if the sender is the offscreen document itself
    if (!sender.tab) return false;

    ensureOffscreen()
      .then(() => chrome.runtime.sendMessage({ type: "solve", data: msg.data }))
      .then((resp) => sendResponse(resp))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  return false;
});
