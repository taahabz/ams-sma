# AMS-SMA Release Notes

---

## v1.2.0 — 30 Dec 2026

### New CAPTCHA System Support
AMS replaced its single-image CAPTCHA with a **visual cryptography** system on 28 Dec 2026. Two noise images are composited in the browser via CSS `mix-blend-mode: difference` to reveal the hidden text. This release fully supports the new format.

### New Anti-Bot Guard
AMS added a client-side bot-detection layer (`app.js`) that blocks any programmatic input:
- Rejects events where `isTrusted !== true`
- Flags bulk inserts, typing speed < 200 ms for 6 keys, value mismatches, and missing user activation
- Requires a 16-bit SHA-256 proof-of-work in a hidden `captcha_check` field

**Fix:** input is now routed through `chrome.debugger` → `Input.dispatchKeyEvent` / `Input.dispatchMouseEvent` (Chrome DevTools Protocol), which produces genuinely trusted events at human-paced timing. The page's own script computes the PoW.

### Retrained OCR Model (v3)
The old model was trained on the previous colorful CAPTCHA style and read the new grayscale composited images poorly. A new generator (`gen_v3.py`) was written to match the new style — white background, thick dark strokes (Marker Felt / Bradley Hand fonts), dark wavy noise lines — and the model was retrained.

| | v2 (old) | v3 (this release) |
|---|---|---|
| Target style | Colored single-image | Grayscale visual-crypto composite |
| Synthetic accuracy | ~74% on own style | **74% on new style** |
| Real-world (3 retries) | ~50% | **~98%** |

### Other Fixes
- Composited diff image now has contrast stretched by percentile before OCR — eliminates spurious leading characters
- Card set to `pointer-events: none` so it cannot interfere with trusted clicks
- CAPTCHA input accepts 4–9 characters (new CAPTCHAs are 6 or 7 chars)
- Selector updated for new page structure (`cg-stack` div with two `<img>` layers)

---

## v1.1.0 — 30 Dec 2026

### New CAPTCHA Format Detection
- Detects the new two-layer `cg-stack` structure alongside the old single-image format
- `grabLayered()`: composites both PNG layers via pixel-wise absolute difference to reveal the hidden text

---

## v1.0.0 — 24 Dec 2026

Initial release.
- Full auto-login for `ams.nust.edu.pk` (login.php → verify.php)
- Offline CRNN+CTC CAPTCHA solver (ONNX Runtime Web WASM, no network calls)
- Floating progress card with 5-step animation and scanner effect
- On/off toggle, saved credentials, retry limit, auto-submit setting
- Honeypot field (`nx_hp_field`) left blank automatically
