/*  Content script — runs on ams.nust.edu.pk/*
    Full auto-login flow:
    1. login.php  → fill username + password + empty honeypot, submit
    2. verify.php → solve CAPTCHA via offscreen ONNX, fill answer, submit
    3. On wrong answer the page redirects to login.php — retry from step 1
    4. On success → redirected to dashboard (session established)             */

(async function () {
  "use strict";

  const RETRY_KEY = "ams_autologin_retries";
  const RETRY_TS_KEY = "ams_autologin_ts";
  const RETRY_WINDOW = 180_000; // 3 minutes

  const settings = await chrome.runtime.sendMessage({ type: "getSettings" });
  if (!settings.enabled || !settings.username) return;

  const body = document.body;
  if (!body) return;

  const isLogin = body.classList.contains("page-login") || location.pathname.includes("login");
  const isVerify = body.classList.contains("page-verify") || location.pathname.includes("verify");

  // Clear retry counter if we landed somewhere other than login/verify (success!)
  if (!isLogin && !isVerify) {
    sessionStorage.removeItem(RETRY_KEY);
    sessionStorage.removeItem(RETRY_TS_KEY);
    return;
  }

  // Check retry budget
  const retries = parseInt(sessionStorage.getItem(RETRY_KEY) || "0");
  const retryTs = parseInt(sessionStorage.getItem(RETRY_TS_KEY) || "0");
  if (retries >= settings.retries) {
    if (Date.now() - retryTs < RETRY_WINDOW) {
      showBanner("Max retries reached — solve manually", "warn");
      sessionStorage.removeItem(RETRY_KEY);
      sessionStorage.removeItem(RETRY_TS_KEY);
      return;
    }
    // Window expired, reset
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

    // Don't interfere if user already filled both fields
    if (userInput.value && passInput.value) return;

    showBanner("Signing in…");

    setNativeValue(userInput, cfg.username);
    setNativeValue(passInput, cfg.password);

    // Ensure honeypot stays empty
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

    // Pre-warm the solver
    chrome.runtime.sendMessage({ type: "warm" });

    try {
      // Wait for image to load
      if (!captchaImg.complete) {
        await new Promise((resolve, reject) => {
          captchaImg.onload = resolve;
          captchaImg.onerror = reject;
          setTimeout(reject, 10_000);
        });
      }

      // Grab captcha as base64 (draw from the DOM element, don't re-fetch)
      const base64 = await imgToBase64(captchaImg);

      const result = await chrome.runtime.sendMessage({
        type: "solve",
        data: base64,
      });

      if (!result || !result.ok) {
        throw new Error(result?.error || "Solver returned no result");
      }

      const answer = result.text;
      if (!answer || answer.length < 4 || answer.length > 8) {
        throw new Error("Bad prediction length: " + (answer || "(empty)"));
      }

      showBanner(`Got "${answer}" — submitting…`);

      // Fill the input
      captchaInput.focus();
      setNativeValue(captchaInput, answer);

      // Track retry
      sessionStorage.setItem(RETRY_KEY, String(attempt));
      sessionStorage.setItem(RETRY_TS_KEY, String(Date.now()));

      if (cfg.autoSubmit) {
        await sleep(350);
        // Try the submit button first, fall back to form.submit()
        const submitBtn = form.querySelector('button[type="submit"]');
        if (submitBtn) {
          submitBtn.click();
        } else {
          form.submit();
        }
      } else {
        showBanner(`Filled "${answer}" — submit when ready`, "ok");
      }
    } catch (err) {
      console.error("[AMS Auto Login]", err);
      showBanner("Error: " + err.message, "err");
    }
  }

  // ── Finders ─────────────────────────────────────────────────

  function findCaptchaInput() {
    // Direct match
    const direct = document.querySelector('#captcha, input[name="captcha"]');
    if (direct && !isDecoy(direct)) return direct;

    // Find by label/placeholder
    const inputs = document.querySelectorAll('input[type="text"]');
    for (const inp of inputs) {
      if (isDecoy(inp)) continue;
      const ml = inp.maxLength;
      const name = (inp.name + inp.id + inp.placeholder).toLowerCase();
      if (name.includes("captcha") || name.includes("code") || name.includes("character")) {
        return inp;
      }
      if (ml >= 4 && ml <= 8) return inp;
    }
    return null;
  }

  function findCaptchaForm() {
    return document.querySelector('form[action*="verify"]') ||
           document.querySelector("form.sx-form");
  }

  function isDecoy(el) {
    if (el.type === "hidden" || el.tabIndex === -1) return true;
    const id = (el.name + el.id + el.className).toLowerCase();
    return /hp_field|honeypot|(^|\s)hp(\s|$)/.test(id);
  }

  // ── Utilities ───────────────────────────────────────────────

  function setNativeValue(el, value) {
    const desc = Object.getOwnPropertyDescriptor(
      el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype,
      "value"
    );
    if (desc && desc.set) {
      desc.set.call(el, value);
    } else {
      el.value = value;
    }
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    el.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true }));
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  async function imgToBase64(img) {
    // Draw from the live DOM element (don't re-fetch, that generates a new captcha)
    const c = document.createElement("canvas");
    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d");
    ctx.drawImage(img, 0, 0, w, h);
    return c.toDataURL("image/png");
  }

  // ── Banner ──────────────────────────────────────────────────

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
