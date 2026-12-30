# AMS-SMA Privacy Policy

**Last updated: 30 December 2026**

## Summary

AMS-SMA does not collect, transmit, or share any user data. Everything runs locally on your device.

## Data Storage

Your NUST AMS credentials (username and password) are stored exclusively in Chrome's `storage.local` API on your own device. They are never sent to any server, third party, or external service — not even to the developer.

## CAPTCHA Solving

The CAPTCHA-solving model is bundled inside the extension as an ONNX file and runs entirely offline in your browser using WebAssembly. No CAPTCHA image, screenshot, or any derived data is transmitted anywhere.

## Permissions

| Permission | Why it is needed |
|---|---|
| `storage` | Save your credentials and settings locally in Chrome |
| `debugger` | Simulate keyboard and mouse input on `ams.nust.edu.pk` so the site's anti-automation check accepts the typed answer. Only `Input.dispatchKeyEvent` and `Input.dispatchMouseEvent` commands are used. The debugger is detached immediately after each login attempt. |
| `offscreen` | Run the ONNX WebAssembly model in an isolated background document away from the page's Content Security Policy |
| Host permission (`ams.nust.edu.pk`) | Inject the auto-login script only on the NUST AMS portal |

The `debugger` permission is **not** used to inspect network traffic, read page content, intercept requests, or access any site other than `ams.nust.edu.pk`.

## No Analytics

This extension contains no analytics, telemetry, crash reporting, or any form of usage tracking.

## Contact

For questions, open an issue at [github.com/taahabz/ams-sma](https://github.com/taahabz/ams-sma).
