const $ = (s) => document.getElementById(s);

const DEFAULTS = {
  enabled: false,
  username: "",
  password: "",
  retries: 3,
  autoSubmit: true,
};

async function load() {
  const data = await chrome.storage.local.get(DEFAULTS);

  $("enabled").checked = data.enabled;
  $("username").value = data.username;
  $("password").value = data.password;
  $("retries").value = data.retries;
  $("auto-submit").checked = data.autoSubmit;

  updateStatus(data.enabled, data.username);
}

function updateStatus(enabled, username) {
  const dot = $("dot");
  const text = $("status-text");

  dot.className = "dot";

  if (!enabled) {
    dot.classList.add("dot-off");
    text.textContent = "Disabled";
  } else if (!username) {
    dot.classList.add("dot-err");
    text.textContent = "No credentials set";
  } else {
    dot.classList.add("dot-on");
    text.textContent = "Active — watching for AMS login";
  }
}

$("enabled").addEventListener("change", async () => {
  const enabled = $("enabled").checked;
  await chrome.storage.local.set({ enabled });
  const { username } = await chrome.storage.local.get("username");
  updateStatus(enabled, username);
});

$("save").addEventListener("click", async () => {
  const username = $("username").value.trim();
  const password = $("password").value;
  const retries = Math.max(1, Math.min(10, parseInt($("retries").value) || 3));
  const autoSubmit = $("auto-submit").checked;

  await chrome.storage.local.set({ username, password, retries, autoSubmit });

  $("retries").value = retries;
  const msg = $("save-msg");
  msg.textContent = "✓ Saved";
  msg.classList.add("show");
  setTimeout(() => msg.classList.remove("show"), 2000);

  updateStatus($("enabled").checked, username);
});

$("toggle-pw").addEventListener("click", () => {
  const pw = $("password");
  pw.type = pw.type === "password" ? "text" : "password";
});

load();
