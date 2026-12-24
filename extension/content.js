/*  Content script — runs on ams.nust.edu.pk/*
    Full auto-login flow:
    1. login.php  → fill username + password + empty honeypot, submit
    2. verify.php → wait for captcha to load, solve via ONNX, fill, submit
    3. On wrong answer → page reloads to login.php, retry from step 1  */

(function () {
  "use strict";
  if (window.__amsAutoLogin) return;
  window.__amsAutoLogin = true;

  const RETRY_KEY = "ams_al_cycle";

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let cfg = {};
  let seq = 0;
  const waits = new Map();

  // ── Message listener for solve results from background ──────

  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg || msg.type !== "solve-result") return;
    const w = waits.get(msg.id);
    if (!w) return;
    waits.delete(msg.id);
    if (msg.ok) w.res(msg.text);
    else w.rej(new Error(msg.error || "Solver failed"));
  });

  // ── Send captcha to solver and wait for result ──────────────

  function solveCaptcha(dataUrl) {
    const id = "r" + ++seq + "-" + Date.now();
    return new Promise((res, rej) => {
      waits.set(id, { res, rej });
      setTimeout(() => {
        if (waits.has(id)) {
          waits.delete(id);
          rej(new Error("Solver timed out"));
        }
      }, 70_000);
      chrome.runtime.sendMessage(
        { type: "solve", id, data: dataUrl },
        () => void chrome.runtime.lastError
      );
    });
  }

  // ── Wait for captcha image to appear and load ───────────────

  function findCaptchaImg() {
    for (const el of document.images) {
      const src = (el.src || "").toLowerCase();
      if (/captcha\.php/.test(src)) return el;
    }
    return document.querySelector("img.sx-captcha-img");
  }

  function waitForCaptcha(ms) {
    return new Promise((resolve) => {
      const img = findCaptchaImg();
      if (img && img.naturalWidth) return resolve(img);

      let settled = false;
      const done = (result) => {
        if (settled) return;
        settled = true;
        obs.disconnect();
        clearTimeout(timer);
        resolve(result);
      };

      const obs = new MutationObserver(() => {
        const img = findCaptchaImg();
        if (img && img.naturalWidth) done(img);
      });
      obs.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["src"],
      });

      const timer = setTimeout(() => done(null), ms);
    });
  }

  // ── Grab captcha image at high quality ──────────────────────

  function grab(img) {
    const w0 = img.naturalWidth || img.width;
    const h0 = img.naturalHeight || img.height;
    if (!w0 || !h0) throw new Error("Captcha image not loaded");

    // Scale up for better quality (original does 4x)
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

  // ── Find the captcha input field ────────────────────────────

  function isDecoy(el) {
    if (el.type === "hidden" || el.tabIndex === -1) return true;
    const sig = ((el.name || "") + " " + (el.id || "") + " " + (el.className || "")).toLowerCase();
    return /hp_field|honeypot|(^|\s)hp(\s|$)/.test(sig);
  }

  function findCaptchaInput(captchaImg) {
    const direct = document.querySelector('#captcha, input[name="captcha"]');
    if (direct && !isDecoy(direct)) return direct;

    // Walk up from the captcha image to find nearby inputs
    let p = captchaImg.parentElement;
    for (let i = 0; i < 4 && p; i++, p = p.parentElement) {
      const inp = Array.from(p.querySelectorAll('input[type="text"],input:not([type])'))
        .find((el) => !isDecoy(el) && el.offsetWidth > 0);
      if (inp) return inp;
    }

    // Fall back to any visible text input with captcha-related attributes
    for (const inp of document.querySelectorAll('input[type="text"]')) {
      if (isDecoy(inp)) continue;
      const s = (inp.name + inp.id + inp.placeholder).toLowerCase();
      if (s.includes("captcha") || s.includes("code") || s.includes("character")) return inp;
    }
    return null;
  }

  function findSubmitBtn(input) {
    const form = input && input.form;
    const scope = form || document;
    const btns = Array.from(scope.querySelectorAll('button[type="submit"],button,input[type="submit"]'))
      .filter((b) => b.offsetWidth > 0);
    return btns.find((b) =>
      /verify|submit|continue|confirm|sign\s*in/i.test((b.innerText || b.value || ""))
    ) || btns[0] || null;
  }

  // ── Native value fill ───────────────────────────────────────

  function fill(el, value) {
    el.focus();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    el.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true }));
  }

  // ── Retry cycle tracking ────────────────────────────────────

  function getCycle() {
    try { return JSON.parse(sessionStorage.getItem(RETRY_KEY) || "null"); } catch { return null; }
  }
  function setCycle(o) {
    try { sessionStorage.setItem(RETRY_KEY, JSON.stringify(o)); } catch {}
  }

  // ── Banner UI ───────────────────────────────────────────────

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

  // ── Login page handler ──────────────────────────────────────

  async function handleLogin() {
    const form = document.querySelector('form[action*="login"]') ||
                 document.querySelector("form.sx-form");
    if (!form) return;

    const userInput = form.querySelector('#username, input[name="username"]');
    const passInput = form.querySelector('#password, input[name="password"]');
    if (!userInput || !passInput) return;
    if (userInput.value && passInput.value) return;

    showBanner("Signing in…");
    fill(userInput, cfg.username);
    fill(passInput, cfg.password);

    const honeypot = form.querySelector('#nx_hp_field, input[name="nx_hp_field"]');
    if (honeypot) fill(honeypot, "");

    await sleep(400);
    form.submit();
  }

  // ── Verify page handler ─────────────────────────────────────

  async function handleVerify(captchaImg) {
    const captchaInput = findCaptchaInput(captchaImg);
    if (!captchaInput) {
      showBanner("Cannot find captcha input field", "err");
      return;
    }

    const c = getCycle() || { attempts: 0, ts: Date.now() };
    const maxRetries = cfg.retries || 3;

    if (c.attempts >= maxRetries && Date.now() - c.ts < 180_000) {
      showBanner(`Gave up after ${c.attempts} attempts — solve manually`, "warn");
      setCycle({ attempts: 0, ts: Date.now() });
      return;
    }

    const attempt = c.attempts + 1;
    showBanner(`Solving CAPTCHA… (attempt ${attempt}/${maxRetries})`);

    // Pre-warm the solver engine
    chrome.runtime.sendMessage({ type: "warm" }, () => void chrome.runtime.lastError);

    try {
      // Wait a moment for image to fully render
      await sleep(300);

      const dataUrl = grab(captchaImg);
      const answer = await solveCaptcha(dataUrl);

      if (!answer || answer.length < 4 || answer.length > 8) {
        throw new Error("Bad prediction: " + (answer || "(empty)"));
      }

      showBanner(`Got "${answer}" — filling…`, "ok");
      fill(captchaInput, answer);

      setCycle({ attempts: attempt, ts: Date.now(), text: answer });

      if (cfg.autoSubmit) {
        await sleep(350);
        showBanner(`Submitting "${answer}"…`, "ok");
        const btn = findSubmitBtn(captchaInput);
        if (btn) btn.click();
        else if (captchaInput.form) captchaInput.form.submit();
      } else {
        showBanner(`Filled "${answer}" — submit when ready`, "ok");
      }
    } catch (err) {
      console.error("[AMS Auto Login]", err);
      showBanner("Error: " + err.message, "err");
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
      // Success! Clear retry counter
      setCycle(null);
      sessionStorage.removeItem(RETRY_KEY);
      return;
    }

    if (isLogin) {
      await handleLogin();
      return;
    }

    if (isVerify) {
      // Wait up to 20 seconds for captcha image to appear and load
      showBanner("Waiting for CAPTCHA…");
      const captchaImg = await waitForCaptcha(20_000);
      if (!captchaImg) {
        showBanner("No captcha found on this page", "err");
        return;
      }

      // If retrying, wait a bit longer
      const c = getCycle();
      if (c && c.attempts > 0) {
        await sleep(600);
      }

      await handleVerify(captchaImg);
    }
  }

  boot();
})();
