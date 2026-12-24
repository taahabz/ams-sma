/*  AMS-SMA content script — runs on ams.nust.edu.pk/*
    Full auto-login with visual feedback:
    1. login.php  → fill creds, submit
    2. verify.php → scan captcha, solve, type answer, submit  */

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
    if (!msg || msg.type !== "solve-result") return;
    const w = waits.get(msg.id);
    if (!w) return;
    waits.delete(msg.id);
    if (msg.ok) w.res(msg.text);
    else w.rej(new Error(msg.error || "Solver failed"));
  });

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
    // Update icon content for done/fail
    const icon = el.querySelector(".sma-icon");
    if (state === "done") icon.textContent = "✓";
    else if (state === "fail") icon.textContent = "✗";
  }

  function showPreview(src) {
    if (!card) return;
    const wrap = card.querySelector(".sma-preview");
    const img = wrap.querySelector("img");
    img.src = src;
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

  // ── Captcha detection ───────────────────────────────────────

  function findCaptchaImg() {
    for (const el of document.images) {
      if (/captcha\.php/.test(el.src || "")) return el;
    }
    return document.querySelector("img.sx-captcha-img");
  }

  function waitForCaptcha(ms) {
    return new Promise((resolve) => {
      const img = findCaptchaImg();
      if (img && img.naturalWidth) return resolve(img);
      let settled = false;
      const done = (r) => { if (settled) return; settled = true; obs.disconnect(); clearTimeout(t); resolve(r); };
      const obs = new MutationObserver(() => {
        const img = findCaptchaImg();
        if (img && img.naturalWidth) done(img);
      });
      obs.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["src"] });
      const t = setTimeout(() => done(null), ms);
    });
  }

  function grab(img) {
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

  // ── Input helpers ───────────────────────────────────────────

  function isDecoy(el) {
    if (el.type === "hidden" || el.tabIndex === -1) return true;
    return /hp_field|honeypot|(^|\s)hp(\s|$)/.test(((el.name||"")+" "+(el.id||"")+" "+(el.className||"")).toLowerCase());
  }

  function findCaptchaInput(captchaImg) {
    const direct = document.querySelector('#captcha, input[name="captcha"]');
    if (direct && !isDecoy(direct)) return direct;
    let p = captchaImg.parentElement;
    for (let i = 0; i < 4 && p; i++, p = p.parentElement) {
      const inp = Array.from(p.querySelectorAll('input[type="text"],input:not([type])'))
        .find((el) => !isDecoy(el) && el.offsetWidth > 0);
      if (inp) return inp;
    }
    return null;
  }

  function findSubmitBtn(input) {
    const scope = (input && input.form) || document;
    const btns = Array.from(scope.querySelectorAll('button[type="submit"],button,input[type="submit"]'))
      .filter((b) => b.offsetWidth > 0);
    return btns.find((b) => /verify|submit|continue|confirm|sign/i.test(b.innerText || b.value || "")) || btns[0];
  }

  function fillNative(el, value) {
    el.focus();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    el.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true }));
  }

  async function typeIntoField(el, text) {
    el.focus();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    for (let i = 0; i < text.length; i++) {
      setter.call(el, text.slice(0, i + 1));
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new KeyboardEvent("keydown", { key: text[i], bubbles: true }));
      el.dispatchEvent(new KeyboardEvent("keyup", { key: text[i], bubbles: true }));
      await sleep(50 + Math.random() * 90);
    }
    el.dispatchEvent(new Event("change", { bubbles: true }));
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
    const form = document.querySelector('form[action*="login"]') || document.querySelector("form.sx-form");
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

  async function handleVerify(captchaImg) {
    const captchaInput = findCaptchaInput(captchaImg);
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
    captchaImg.classList.add("sma-img-scanning");
    const dataUrl = grab(captchaImg);
    showPreview(dataUrl);
    startScanner();
    await sleep(800);

    // Pre-warm solver
    chrome.runtime.sendMessage({ type: "warm" }, () => void chrome.runtime.lastError);

    setStep("scan", "done");

    // Step 3: Solve
    setStep("solve", "active");

    let answer;
    try {
      answer = await solveCaptcha(dataUrl);
    } catch (err) {
      stopScanner();
      captchaImg.classList.remove("sma-img-scanning");
      setStep("solve", "fail");
      card.querySelector(".sma-code").textContent = err.message;
      return;
    }

    stopScanner();
    captchaImg.classList.remove("sma-img-scanning");

    if (!answer || answer.length < 4 || answer.length > 8) {
      setStep("solve", "fail");
      card.querySelector(".sma-code").textContent = "Bad read — retrying";
      return;
    }

    setStep("solve", "done");

    // Step 4: Fill — type the answer character by character
    setStep("fill", "active");
    await typeCode(answer);
    await typeIntoField(captchaInput, answer);
    setStep("fill", "done");

    setCycle({ attempts: attempt, ts: Date.now(), text: answer });

    // Step 5: Submit
    if (cfg.autoSubmit) {
      setStep("submit", "active");
      await sleep(300);
      const btn = findSubmitBtn(captchaInput);
      if (btn) btn.click();
      else if (captchaInput.form) captchaInput.form.submit();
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
      const captchaImg = await waitForCaptcha(20_000);
      if (!captchaImg) return;

      const c = getCycle();
      if (c && c.attempts > 0) await sleep(600);

      await handleVerify(captchaImg);
    }
  }

  boot();
})();
