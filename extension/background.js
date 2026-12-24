/*  Background service worker.
    - Creates and manages the offscreen document for ONNX inference.
    - Relays solve requests: content script → offscreen → content script.
    - Provides settings to content scripts. */

const OFFSCREEN_URL = "solver.html";
let creatingOffscreen = null;
let offscreenReady = false;

async function ensureOffscreen() {
  if (offscreenReady && await chrome.offscreen.hasDocument()) return;
  if (creatingOffscreen) return creatingOffscreen;

  offscreenReady = false;
  creatingOffscreen = (async () => {
    const exists = await chrome.offscreen.hasDocument();
    if (!exists) {
      await chrome.offscreen.createDocument({
        url: OFFSCREEN_URL,
        reasons: ["DOM_PARSER"],
        justification: "ONNX Runtime WASM needs a document context",
      });
    }
    // Wait for the offscreen document's listener to register
    await waitForOffscreen();
    offscreenReady = true;
  })();

  await creatingOffscreen;
  creatingOffscreen = null;
}

function waitForOffscreen() {
  return new Promise((resolve) => {
    let attempts = 0;
    const ping = () => {
      attempts++;
      chrome.runtime.sendMessage({ type: "ping" }, (resp) => {
        if (chrome.runtime.lastError || !resp || resp.type !== "pong") {
          if (attempts < 30) setTimeout(ping, 100);
          else resolve(); // give up waiting, try anyway
        } else {
          resolve();
        }
      });
    };
    ping();
  });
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
      .then(() => {
        return new Promise((resolve, reject) => {
          chrome.runtime.sendMessage(
            { type: "solve", data: msg.data },
            (resp) => {
              if (chrome.runtime.lastError) {
                reject(new Error(chrome.runtime.lastError.message));
              } else {
                resolve(resp);
              }
            }
          );
        });
      })
      .then((resp) => sendResponse(resp))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  return false;
});
