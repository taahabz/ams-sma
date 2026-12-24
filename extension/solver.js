/*  CAPTCHA solver — runs in an offscreen document (isolated from page CSP).
    Loads the ONNX model, receives base64 captcha images, returns predicted text. */

const CH = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const MODEL_W = 200, MODEL_H = 64;

let session = null;

async function ensureSession() {
  if (session) return session;
  ort.env.wasm.wasmPaths = "vendor/";
  session = await ort.InferenceSession.create("vendor/captcha.onnx", {
    executionProviders: ["wasm"],
  });
  return session;
}

function decode(logits) {
  // logits: Float32Array, shape [1, 50, 63]
  const T = 50, C = 63;
  let text = "", prev = 0;
  for (let t = 0; t < T; t++) {
    let best = 0, bestVal = -Infinity;
    for (let c = 0; c < C; c++) {
      const v = logits[t * C + c];
      if (v > bestVal) { bestVal = v; best = c; }
    }
    if (best !== 0 && best !== prev) {
      text += CH[best - 1];
    }
    prev = best;
  }
  return text;
}

async function solve(base64) {
  const sess = await ensureSession();

  // Decode base64 to ImageData
  const blob = await (await fetch(base64)).blob();
  const bmp = await createImageBitmap(blob, { resizeWidth: MODEL_W, resizeHeight: MODEL_H });
  const cv = new OffscreenCanvas(MODEL_W, MODEL_H);
  const ctx = cv.getContext("2d");
  ctx.drawImage(bmp, 0, 0);
  const { data } = ctx.getImageData(0, 0, MODEL_W, MODEL_H);

  // Build tensor: RGB, [-1, 1], shape [1, 3, 64, 200]
  const float = new Float32Array(3 * MODEL_H * MODEL_W);
  for (let i = 0; i < MODEL_H * MODEL_W; i++) {
    float[i]                          = (data[i * 4]     / 255 - 0.5) * 2; // R
    float[MODEL_H * MODEL_W + i]     = (data[i * 4 + 1] / 255 - 0.5) * 2; // G
    float[2 * MODEL_H * MODEL_W + i] = (data[i * 4 + 2] / 255 - 0.5) * 2; // B
  }

  const input = new ort.Tensor("float32", float, [1, 3, MODEL_H, MODEL_W]);
  const out = await sess.run({ x: input });
  const logits = out.y.data; // Float32Array [1, 50, 63]

  return decode(logits);
}

// Listen for messages from the background service worker
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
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
});
