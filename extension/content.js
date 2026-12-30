/*  AMS-SMA content script — runs on ams.nust.edu.pk/*
    Full auto-login with visual feedback.
    Supports both old (single image) and new (two-layer visual crypto) captchas. */

(function () {
  "use strict";
  if (window.__amsSMA) return;
  window.__amsSMA = true;

  const RETRY_KEY = "sma_cycle";
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let cfg = {};
  let seq = 0;
  const waits = new Map();
  let card = null;

  // ── Message routing ─────────────────────────────────────────

  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg || !msg.id) return;
    if (msg.type !== "solve-result" && !/^trusted(Click|Type)-done$/.test(msg.type)) return;
    const w = waits.get(msg.id);
    if (!w) return;
    waits.delete(msg.id);
    const ok = msg.type === "solve-result" ? msg.ok : !msg.error;
    if (ok) w.res(msg.type === "solve-result" ? msg.text : true);
    else w.rej(new Error(msg.error || "Solver failed"));
  });

  function rpc(message, timeoutMs) {
    const id = "r" + ++seq + "-" + Date.now();
    return new Promise((res, rej) => {
      waits.set(id, { res, rej });
      setTimeout(() => {
        if (waits.has(id)) { waits.delete(id); rej(new Error("Request timed out")); }
      }, timeoutMs);
      chrome.runtime.sendMessage({ ...message, id }, () => void chrome.runtime.lastError);
    });
  }

  function solveCaptcha(dataUrl) {
    const id = "r" + ++seq + "-" + Date.now();
    return new Promise((res, rej) => {
      waits.set(id, { res, rej });
      setTimeout(() => {
        if (waits.has(id)) { waits.delete(id); rej(new Error("Solver timed out")); }
      }, 70_000);
      chrome.runtime.sendMessage(
        { type: "solve", id, data: dataUrl },
        () => void chrome.runtime.lastError
      );
    });
  }

  // ── UI Card ─────────────────────────────────────────────────

  function createCard() {
    if (card) return;
    const el = document.createElement("div");
    el.id = "ams-sma-card";
    el.innerHTML = `
      <div class="sma-hd">
        <span class="sma-dot"></span>
        AMS-SMA
      </div>
      <div class="sma-bd">
        <div class="sma-steps">
          <div class="sma-step" data-step="detect">
            <span class="sma-icon">1</span>
            <span>Detecting CAPTCHA</span>
          </div>
          <div class="sma-step" data-step="scan">
            <span class="sma-icon">2</span>
            <span>Scanning image</span>
          </div>
          <div class="sma-step" data-step="solve">
            <span class="sma-icon">3</span>
            <span>Running OCR model</span>
          </div>
          <div class="sma-step" data-step="fill">
            <span class="sma-icon">4</span>
            <span>Filling answer</span>
          </div>
          <div class="sma-step" data-step="submit">
            <span class="sma-icon">5</span>
            <span>Submitting</span>
          </div>
        </div>
        <div class="sma-preview" style="display:none">
          <img>
          <div class="sma-scanner"></div>
        </div>
        <div class="sma-code"></div>
      </div>
      <div class="sma-ft">
        <span class="sma-attempt"></span>
        <span>Runs locally</span>
      </div>`;
    document.body.appendChild(el);
    card = el;
  }

  function setStep(name, state) {
    if (!card) return;
    const el = card.querySelector(`[data-step="${name}"]`);
    if (!el) return;
    el.className = "sma-step " + state;
    const icon = el.querySelector(".sma-icon");
    if (state === "done") icon.textContent = "✓";
    else if (state === "fail") icon.textContent = "✗";
  }

  function showPreview(src) {
    if (!card) return;
    const wrap = card.querySelector(".sma-preview");
    wrap.querySelector("img").src = src;
    wrap.style.display = "block";
  }

  function startScanner() {
    if (!card) return;
    card.querySelector(".sma-preview").classList.add("scanning");
  }

  function stopScanner() {
    if (!card) return;
    card.querySelector(".sma-preview").classList.remove("scanning");
  }

  async function typeCode(text) {
    if (!card) return;
    const el = card.querySelector(".sma-code");
    el.className = "sma-code typing";
    el.textContent = "";
    for (const ch of text) {
      el.textContent += ch;
      await sleep(60 + Math.random() * 80);
    }
    await sleep(200);
    el.className = "sma-code";
  }

  function setAttempt(n, max) {
    if (!card) return;
    card.querySelector(".sma-attempt").textContent = `Attempt ${n}/${max}`;
  }

  // ── Captcha detection (supports old + new format) ───────────

  function findCaptchaElements() {
    // New format: div.cg-stack with two <img> children
    const stack = document.querySelector(".cg-stack, .sx-captcha-img.cg-stack, [class*='cg-stack']");
    if (stack) {
      const imgs = stack.querySelectorAll("img");
      if (imgs.length >= 2) {
        return { type: "layered", layer1: imgs[0], layer2: imgs[1], container: stack };
      }
    }

    // Also try finding by captcha.php URL with layer params
    const allImgs = Array.from(document.images);
    const captchaImgs = allImgs.filter((img) => /captcha\.php/.test(img.src || ""));
    if (captchaImgs.length >= 2) {
      return { type: "layered", layer1: captchaImgs[0], layer2: captchaImgs[1], container: captchaImgs[0].parentElement };
    }

    // Old format: single captcha image
    if (captchaImgs.length === 1) {
      return { type: "single", img: captchaImgs[0] };
    }

    const singleImg = document.querySelector("img.sx-captcha-img");
    if (singleImg) {
      return { type: "single", img: singleImg };
    }

    return null;
  }

  function allImagesLoaded(elements) {
    if (elements.type === "single") {
      return elements.img.naturalWidth > 0;
    }
    return elements.layer1.naturalWidth > 0 && elements.layer2.naturalWidth > 0;
  }

  function waitForCaptcha(ms) {
    return new Promise((resolve) => {
      const els = findCaptchaElements();
      if (els && allImagesLoaded(els)) return resolve(els);

      let settled = false;
      const done = (r) => {
        if (settled) return;
        settled = true;
        obs.disconnect();
        clearTimeout(t);
        resolve(r);
      };

      const obs = new MutationObserver(() => {
        const els = findCaptchaElements();
        if (els && allImagesLoaded(els)) done(els);
      });
      obs.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["src"],
      });
      const t = setTimeout(() => done(null), ms);
    });
  }

  // ── Grab captcha (composite if layered) ─────────────────────

  function grab(elements) {
    if (elements.type === "single") {
      return grabSingle(elements.img);
    }
    return grabLayered(elements.layer1, elements.layer2);
  }

  function grabSingle(img) {
    const w0 = img.naturalWidth || img.width;
    const h0 = img.naturalHeight || img.height;
    if (!w0 || !h0) throw new Error("Image not loaded");
    const scale = Math.min(4, Math.max(1, 480 / w0));
    const c = document.createElement("canvas");
    c.width = Math.round(w0 * scale);
    c.height = Math.round(h0 * scale);
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL("image/png");
  }

  function grabLayered(img1, img2) {
    const w = img1.naturalWidth || img1.width;
    const h = img1.naturalHeight || img1.height;
    if (!w || !h) throw new Error("Layer images not loaded");

    // Draw layer 1
    const c1 = document.createElement("canvas");
    c1.width = w;
    c1.height = h;
    const ctx1 = c1.getContext("2d", { willReadFrequently: true });
    ctx1.drawImage(img1, 0, 0);
    const d1 = ctx1.getImageData(0, 0, w, h);

    // Draw layer 2
    const c2 = document.createElement("canvas");
    c2.width = w;
    c2.height = h;
    const ctx2 = c2.getContext("2d", { willReadFrequently: true });
    ctx2.drawImage(img2, 0, 0);
    const d2 = ctx2.getImageData(0, 0, w, h);

    // Composite: pixel-wise difference (reveals the hidden text).
    // The diff has a gray background (~121) with dark text (~7). The OCR model
    // was trained on dark text on a light background, so stretch contrast using
    // percentiles: background becomes white, text black, noise lines fade.
    const n = w * h;
    const lum = new Uint8Array(n);
    const hist = new Uint32Array(256);
    for (let p = 0, i = 0; p < n; p++, i += 4) {
      const v = Math.round(
        (Math.abs(d1.data[i] - d2.data[i]) +
          Math.abs(d1.data[i + 1] - d2.data[i + 1]) +
          Math.abs(d1.data[i + 2] - d2.data[i + 2])) / 3
      );
      lum[p] = v;
      hist[v]++;
    }
    const percentile = (frac) => {
      const target = frac * n;
      let acc = 0;
      for (let v = 0; v < 256; v++) {
        acc += hist[v];
        if (acc >= target) return v;
      }
      return 255;
    };
    const lo = percentile(0.005);
    const bg = Math.max(lo + 1, percentile(0.8));
    const span = bg - lo;

    const out = ctx1.createImageData(w, h);
    for (let p = 0, i = 0; p < n; p++, i += 4) {
      let v = Math.round(((lum[p] - lo) / span) * 255);
      v = v < 0 ? 0 : v > 255 ? 255 : v;
      out.data[i] = v;
      out.data[i + 1] = v;
      out.data[i + 2] = v;
      out.data[i + 3] = 255;
    }

    // Scale up for better OCR
    const scale = Math.min(4, Math.max(1, 480 / w));
    const result = document.createElement("canvas");
    result.width = Math.round(w * scale);
    result.height = Math.round(h * scale);
    const rctx = result.getContext("2d", { willReadFrequently: true });

    // Put the diff pixels on a temp canvas, then scale up
    const tmp = document.createElement("canvas");
    tmp.width = w;
    tmp.height = h;
    tmp.getContext("2d").putImageData(out, 0, 0);

    rctx.imageSmoothingEnabled = true;
    rctx.imageSmoothingQuality = "high";
    rctx.drawImage(tmp, 0, 0, result.width, result.height);

    return result.toDataURL("image/png");
  }

  // ── Input helpers ───────────────────────────────────────────

  function isDecoy(el) {
    if (el.type === "hidden" || el.tabIndex === -1) return true;
    return /hp_field|honeypot|(^|\s)hp(\s|$)/.test(
      ((el.name || "") + " " + (el.id || "") + " " + (el.className || "")).toLowerCase()
    );
  }

  function findCaptchaInput() {
    const direct = document.querySelector('#captcha, input[name="captcha"]');
    if (direct && !isDecoy(direct)) return direct;

    // Walk up from captcha area
    const captchaDiv = document.querySelector(".sx-captcha");
    if (captchaDiv) {
      let p = captchaDiv;
      for (let i = 0; i < 5 && p; i++, p = p.parentElement) {
        const inp = Array.from(p.querySelectorAll('input[type="text"],input:not([type])'))
          .find((el) => !isDecoy(el) && el.offsetWidth > 0);
        if (inp) return inp;
      }
    }

    for (const inp of document.querySelectorAll('input[type="text"]')) {
      if (isDecoy(inp)) continue;
      const s = (inp.name + inp.id + inp.placeholder).toLowerCase();
      if (s.includes("captcha") || s.includes("code") || s.includes("character")) return inp;
    }
    return null;
  }

  function findSubmitBtn(input) {
    const scope = (input && input.form) || document;
    const btns = Array.from(
      scope.querySelectorAll('button[type="submit"],button,input[type="submit"]')
    ).filter((b) => b.offsetWidth > 0);
    return (
      btns.find((b) =>
        /verify|submit|continue|confirm|sign/i.test(b.innerText || b.value || "")
      ) || btns[0]
    );
  }

  function fillNative(el, value) {
    el.focus();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    el.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true }));
  }

  // Real trusted input via chrome.debugger (CDP). AMS ignores synthetic events.
  async function trustedClick(el) {
    el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    await sleep(120);
    const r = el.getBoundingClientRect();
    const x = Math.round(r.left + r.width / 2);
    const y = Math.round(r.top + r.height / 2);
    return rpc({ type: "trustedClick", x, y }, 20_000);
  }

  async function trustedType(text) {
    return rpc({ type: "trustedType", text }, 60_000);
  }

  async function fillWithTrustedInput(el, text) {
    await trustedClick(el);
    await sleep(200 + Math.random() * 150);
    if (document.activeElement !== el) el.focus();
    await trustedType(text);
  }

  // ── Retry tracking ─────────────────────────────────────────

  function getCycle() {
    try { return JSON.parse(sessionStorage.getItem(RETRY_KEY) || "null"); } catch { return null; }
  }
  function setCycle(o) {
    try { sessionStorage.setItem(RETRY_KEY, JSON.stringify(o)); } catch {}
  }

  // ── Login page ──────────────────────────────────────────────

  async function handleLogin() {
    const form =
      document.querySelector('form[action*="login"]') ||
      document.querySelector("form.sx-form");
    if (!form) return;
    const userInput = form.querySelector('#username, input[name="username"]');
    const passInput = form.querySelector('#password, input[name="password"]');
    if (!userInput || !passInput) return;
    if (userInput.value && passInput.value) return;

    fillNative(userInput, cfg.username);
    fillNative(passInput, cfg.password);
    const hp = form.querySelector('#nx_hp_field, input[name="nx_hp_field"]');
    if (hp) fillNative(hp, "");

    await sleep(400);
    form.submit();
  }

  // ── Verify page ─────────────────────────────────────────────

  async function handleVerify(captchaEls) {
    const captchaInput = findCaptchaInput();
    if (!captchaInput) return;

    const c = getCycle() || { attempts: 0, ts: Date.now() };
    const maxRetries = cfg.retries || 3;

    if (c.attempts >= maxRetries && Date.now() - c.ts < 180_000) {
      createCard();
      setStep("detect", "fail");
      card.querySelector(".sma-code").textContent = "Max retries — solve manually";
      setCycle({ attempts: 0, ts: Date.now() });
      return;
    }

    const attempt = c.attempts + 1;
    createCard();
    setAttempt(attempt, maxRetries);

    // Step 1: Detect
    setStep("detect", "active");
    await sleep(400);
    setStep("detect", "done");

    // Step 2: Scan
    setStep("scan", "active");
    if (captchaEls.container) captchaEls.container.classList.add("sma-img-scanning");
    else if (captchaEls.img) captchaEls.img.classList.add("sma-img-scanning");

    const dataUrl = grab(captchaEls);
    showPreview(dataUrl);
    startScanner();
    await sleep(800);

    chrome.runtime.sendMessage({ type: "warm" }, () => void chrome.runtime.lastError);
    setStep("scan", "done");

    // Step 3: Solve
    setStep("solve", "active");

    let answer;
    try {
      answer = await solveCaptcha(dataUrl);
    } catch (err) {
      stopScanner();
      setStep("solve", "fail");
      card.querySelector(".sma-code").textContent = err.message;
      return;
    }

    stopScanner();
    if (captchaEls.container) captchaEls.container.classList.remove("sma-img-scanning");
    else if (captchaEls.img) captchaEls.img.classList.remove("sma-img-scanning");

    if (!answer || answer.length < 4 || answer.length > 9) {
      setStep("solve", "fail");
      card.querySelector(".sma-code").textContent = "Bad read — retrying";
      return;
    }

    setStep("solve", "done");

    // Step 4: Fill — real trusted keystrokes via chrome.debugger.
    // Never touch captchaInput.value from JS: the page flags synthetic input.
    setStep("fill", "active");
    await typeCode(answer);
    try {
      await fillWithTrustedInput(captchaInput, answer);
    } catch (err) {
      setStep("fill", "fail");
      card.querySelector(".sma-code").textContent = err.message;
      return;
    }

    if (captchaInput.value !== answer) {
      setStep("fill", "fail");
      card.querySelector(".sma-code").textContent = "Typed " + (captchaInput.value || "nothing") + " — expected " + answer;
      return;
    }
    setStep("fill", "done");

    setCycle({ attempts: attempt, ts: Date.now(), text: answer });

    // Step 5: Submit
    if (cfg.autoSubmit) {
      setStep("submit", "active");
      await sleep(400 + Math.random() * 400);
      const btn = findSubmitBtn(captchaInput);
      try {
        if (btn) await trustedClick(btn);
        else if (captchaInput.form) captchaInput.form.requestSubmit();
      } catch {
        if (btn) btn.click();
        else if (captchaInput.form) captchaInput.form.submit();
      }
      setStep("submit", "done");
    }
  }

  // ── Boot ────────────────────────────────────────────────────

  async function boot() {
    cfg = await chrome.runtime.sendMessage({ type: "getSettings" });
    if (!cfg.enabled || !cfg.username) return;

    const body = document.body;
    if (!body) return;

    const isLogin = body.classList.contains("page-login") || location.pathname.includes("login");
    const isVerify = body.classList.contains("page-verify") || location.pathname.includes("verify");

    if (!isLogin && !isVerify) {
      setCycle(null);
      sessionStorage.removeItem(RETRY_KEY);
      return;
    }

    if (isLogin) {
      await handleLogin();
      return;
    }

    if (isVerify) {
      const captchaEls = await waitForCaptcha(20_000);
      if (!captchaEls) return;

      const c = getCycle();
      if (c && c.attempts > 0) await sleep(600);

      await handleVerify(captchaEls);
    }
  }

  boot();
})();
