/*  Content script — runs on ams.nust.edu.pk/*
    Full auto-login flow:
    1. login.php  → fill username + password + empty honeypot, submit
    2. verify.php → solve CAPTCHA via offscreen ONNX, fill answer, submit
    3. On wrong answer the page redirects to login.php — retry from step 1  */

(async function () {
  "use strict";

  const RETRY_KEY = "ams_autologin_retries";
  const RETRY_TS_KEY = "ams_autologin_ts";
  const RETRY_WINDOW = 180_000;

  const settings = await chrome.runtime.sendMessage({ type: "getSettings" });
  if (!settings.enabled || !settings.username) return;

  const body = document.body;
  if (!body) return;

  const isLogin = body.classList.contains("page-login") || location.pathname.includes("login");
  const isVerify = body.classList.contains("page-verify") || location.pathname.includes("verify");

  if (!isLogin && !isVerify) {
    sessionStorage.removeItem(RETRY_KEY);
    sessionStorage.removeItem(RETRY_TS_KEY);
    return;
  }

  const retries = parseInt(sessionStorage.getItem(RETRY_KEY) || "0");
  const retryTs = parseInt(sessionStorage.getItem(RETRY_TS_KEY) || "0");
  if (retries >= settings.retries) {
    if (Date.now() - retryTs < RETRY_WINDOW) {
      showBanner("Max retries reached — solve manually", "warn");
      sessionStorage.removeItem(RETRY_KEY);
      sessionStorage.removeItem(RETRY_TS_KEY);
      return;
    }
    sessionStorage.removeItem(RETRY_KEY);
    sessionStorage.removeItem(RETRY_TS_KEY);
  }

  if (isLogin) await handleLogin(settings);
  else if (isVerify) await handleVerify(settings);

  // ── Step 1: Login page ──────────────────────────────────────

  async function handleLogin(cfg) {
    const form = document.querySelector('form[action*="login"]') ||
                 document.querySelector("form.sx-form");
    if (!form) return;

    const userInput = form.querySelector('#username, input[name="username"]');
    const passInput = form.querySelector('#password, input[name="password"]');
    if (!userInput || !passInput) return;
    if (userInput.value && passInput.value) return;

    showBanner("Signing in…");

    setNativeValue(userInput, cfg.username);
    setNativeValue(passInput, cfg.password);

    const honeypot = form.querySelector('#nx_hp_field, input[name="nx_hp_field"]');
    if (honeypot) setNativeValue(honeypot, "");

    await sleep(400);
    form.submit();
  }

  // ── Step 2: Verify (CAPTCHA) page ───────────────────────────

  async function handleVerify(cfg) {
    const captchaImg = document.querySelector('img[src*="captcha.php"]') ||
                       document.querySelector("img.sx-captcha-img");
    const captchaInput = findCaptchaInput();
    const form = findCaptchaForm();
    if (!captchaImg || !captchaInput || !form) return;

    const attempt = retries + 1;
    showBanner(`Solving CAPTCHA… (attempt ${attempt}/${cfg.retries})`);

    try {
      if (!captchaImg.complete) {
        await new Promise((resolve, reject) => {
          captchaImg.onload = resolve;
          captchaImg.onerror = reject;
          setTimeout(reject, 10_000);
        });
      }

      const base64 = imgToBase64(captchaImg);
      const answer = await solveCaptcha(base64);

      if (!answer || answer.length < 4 || answer.length > 8) {
        throw new Error("Bad prediction: " + (answer || "(empty)"));
      }

      showBanner(`Got "${answer}" — submitting…`);

      captchaInput.focus();
      setNativeValue(captchaInput, answer);

      sessionStorage.setItem(RETRY_KEY, String(attempt));
      sessionStorage.setItem(RETRY_TS_KEY, String(Date.now()));

      if (cfg.autoSubmit) {
        await sleep(350);
        const submitBtn = form.querySelector('button[type="submit"]');
        if (submitBtn) submitBtn.click();
        else form.submit();
      } else {
        showBanner(`Filled "${answer}" — submit when ready`, "ok");
      }
    } catch (err) {
      console.error("[AMS Auto Login]", err);
      showBanner("Error: " + err.message, "err");
    }
  }

  // ── Solve via background → offscreen ────────────────────────

  function solveCaptcha(dataUrl) {
    return new Promise((resolve, reject) => {
      const id = Math.random().toString(36).slice(2);
      const timeout = setTimeout(() => {
        chrome.runtime.onMessage.removeListener(handler);
        reject(new Error("Solver timed out"));
      }, 70_000);

      function handler(msg) {
        if (msg.type !== "solve-result" || msg.id !== id) return;
        chrome.runtime.onMessage.removeListener(handler);
        clearTimeout(timeout);
        if (msg.ok) resolve(msg.text);
        else reject(new Error(msg.error || "Solver failed"));
      }

      chrome.runtime.onMessage.addListener(handler);
      chrome.runtime.sendMessage({ type: "solve", id, data: dataUrl });
    });
  }

  // ── Finders ─────────────────────────────────────────────────

  function findCaptchaInput() {
    const direct = document.querySelector('#captcha, input[name="captcha"]');
    if (direct && !isDecoy(direct)) return direct;
    for (const inp of document.querySelectorAll('input[type="text"]')) {
      if (isDecoy(inp)) continue;
      const s = (inp.name + inp.id + inp.placeholder).toLowerCase();
      if (s.includes("captcha") || s.includes("code") || s.includes("character")) return inp;
      if (inp.maxLength >= 4 && inp.maxLength <= 8) return inp;
    }
    return null;
  }

  function findCaptchaForm() {
    return document.querySelector('form[action*="verify"]') ||
           document.querySelector("form.sx-form");
  }

  function isDecoy(el) {
    if (el.type === "hidden" || el.tabIndex === -1) return true;
    return /hp_field|honeypot|(^|\s)hp(\s|$)/.test((el.name + el.id + el.className).toLowerCase());
  }

  // ── Utilities ───────────────────────────────────────────────

  function setNativeValue(el, value) {
    const desc = Object.getOwnPropertyDescriptor(
      el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype,
      "value"
    );
    if (desc && desc.set) desc.set.call(el, value);
    else el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    el.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true }));
  }

  function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

  function imgToBase64(img) {
    const c = document.createElement("canvas");
    c.width = img.naturalWidth || img.width;
    c.height = img.naturalHeight || img.height;
    c.getContext("2d").drawImage(img, 0, 0);
    return c.toDataURL("image/png");
  }

  function showBanner(text, type = "info") {
    let el = document.getElementById("ams-autologin-banner");
    if (!el) {
      el = document.createElement("div");
      el.id = "ams-autologin-banner";
      document.body.appendChild(el);
    }
    el.className = "ams-al-banner ams-al-" + type;
    el.textContent = "🔑 " + text;
  }
})();
