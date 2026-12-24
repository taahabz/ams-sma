/*  CAPTCHA solver — runs in an offscreen document.
    Loads ONNX Runtime via <script> tag, then loads the custom CRNN model.
    Input: base64 captcha image. Output: predicted text. */

const VENDOR = chrome.runtime.getURL("vendor/");
const CH = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const MODEL_W = 200, MODEL_H = 64;

let sessionPromise = null;

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error("Cannot load " + src));
    document.head.appendChild(s);
  });
}

function getSession() {
  if (!sessionPromise) {
    sessionPromise = (async () => {
      if (!window.ort) await loadScript(VENDOR + "ort.wasm.min.js");
      ort.env.wasm.wasmPaths = VENDOR;
      ort.env.wasm.numThreads = 1;
      const buf = await fetch(VENDOR + "captcha.onnx").then((r) => r.arrayBuffer());
      return ort.InferenceSession.create(new Uint8Array(buf), {
        executionProviders: ["wasm"],
      });
    })().catch((e) => {
      sessionPromise = null;
      throw e;
    });
  }
  return sessionPromise;
}

async function solve(dataUrl) {
  const sess = await getSession();

  // Decode the data URL into an ImageBitmap, then draw to canvas
  const img = new Image();
  await new Promise((res, rej) => {
    img.onload = res;
    img.onerror = () => rej(new Error("Cannot decode captcha image"));
    img.src = dataUrl;
  });

  const c = document.createElement("canvas");
  c.width = MODEL_W;
  c.height = MODEL_H;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, MODEL_W, MODEL_H);
  const px = ctx.getImageData(0, 0, MODEL_W, MODEL_H).data;

  // Build tensor: RGB planar, [-1, 1]
  const plane = MODEL_W * MODEL_H;
  const data = new Float32Array(3 * plane);
  for (let p = 0, i = 0; p < plane; p++, i += 4) {
    data[p] = (px[i] / 255 - 0.5) * 2;
    data[plane + p] = (px[i + 1] / 255 - 0.5) * 2;
    data[2 * plane + p] = (px[i + 2] / 255 - 0.5) * 2;
  }

  const input = new ort.Tensor("float32", data, [1, 3, MODEL_H, MODEL_W]);
  const out = await sess.run({ x: input });
  const t = out[sess.outputNames[0]];
  const [, T, C] = t.dims;
  const d = t.data;

  // CTC greedy decode
  let text = "", prev = 0;
  for (let i = 0; i < T; i++) {
    let best = 0, bestVal = -Infinity;
    for (let k = 0; k < C; k++) {
      const v = d[i * C + k];
      if (v > bestVal) {
        bestVal = v;
        best = k;
      }
    }
    if (best !== 0 && best !== prev) {
      text += CH[best - 1];
    }
    prev = best;
  }

  return text;
}

// Message handler
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg) return false;

  if (msg.type === "ping") {
    sendResponse({ type: "pong" });
    return false;
  }

  if (msg.type === "solve") {
    solve(msg.data)
      .then((text) => sendResponse({ ok: true, text }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  return false;
});

document.getElementById("state").textContent = "ready";
