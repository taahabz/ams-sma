# AMS Auto Login

A Chrome extension that **automatically logs into the NUST AMS portal** (`ams.nust.edu.pk`), including solving the CAPTCHA — entirely offline, no API keys, no server.

## What it does

1. **Fills your username and password** on the login page
2. **Solves the CAPTCHA** using a trained CRNN neural network (runs locally via ONNX Runtime WASM)
3. **Submits the form** automatically
4. **Retries** if the CAPTCHA answer is wrong (up to 3 times by default)

Everything runs in your browser. Your credentials are stored locally in Chrome's extension storage and never leave your machine.

## Install

1. Download or clone this repo
2. Open `chrome://extensions` in Chrome (or Edge/Brave)
3. Enable **Developer mode** (top right)
4. Click **Load unpacked** → select the `extension/` folder
5. Click the extension icon → enter your AD username and password → **Save**
6. Toggle **Auto Login** on
7. Navigate to `ams.nust.edu.pk` — the extension takes over

## Usage

| Setting | What it does |
|---------|-------------|
| **Auto Login toggle** | Master on/off switch |
| **Username** | Your AD (Active Directory) username |
| **Password** | Your AD password |
| **Max retries** | How many CAPTCHA attempts before giving up (default: 3) |
| **Auto-submit** | Submit automatically after solving, or just fill the answer |

## How it works

- **Content script** (`content.js`) detects whether you're on the login page or the CAPTCHA verification page
- On **login.php**: fills credentials and submits
- On **verify.php**: grabs the CAPTCHA image from the DOM, sends it to the solver
- **Offscreen document** (`solver.js`) runs ONNX Runtime WASM to execute the CRNN+CTC model
- The model was trained on ~2 million synthetic CAPTCHAs that imitate the AMS style
- If the answer is wrong (AMS redirects back to login), the extension retries automatically

## Privacy

- Credentials stored in `chrome.storage.local` — never transmitted anywhere
- CAPTCHA solving is 100% local (ONNX Runtime WASM, no network calls)
- The extension only runs on `ams.nust.edu.pk`
- No analytics, no telemetry, no external requests

## Model

| | |
|---|---|
| **Architecture** | CNN + bidirectional GRU + CTC loss |
| **Parameters** | 1.6 million |
| **Model size** | 6.4 MB ONNX |
| **Input** | RGB 200×64, normalized to [-1, 1] |
| **Output** | 50 timesteps × 63 classes (a-z, A-Z, 0-9 + blank) |
| **Trained on** | Synthetic CAPTCHAs with 7 fonts, variable augmentation |

## License

MIT
