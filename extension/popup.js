const $ = id => document.getElementById(id);
const MODES = new Set(["natural", "balanced", "strict"]);
const CANT_CAPTURE = "Can't capture this tab";

let tab = null;
let active = false;

// ---------- Night mode (theme.js applies the saved choice before first paint)

function setNightButton() {
  $("night").setAttribute("aria-pressed", String(document.documentElement.dataset.theme === "dark"));
}
$("night").onclick = () => {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem("theme", next); } catch {}
  setNightButton();
  readColors();
};
setNightButton();

// ---------- Live wave
// While muting is on, the strip scrolls with the tab's real sound: what you hear in
// the ink colour, the commentary being taken out in red behind it. When muting is
// off the extension isn't capturing the tab, so the strip settles to a flat line.

const wave = $("wave");
const STEP = 3;                        // px per sample column
const SAMPLE_MS = 33;                  // ~30 samples a second
let W = 0, H = 0, cols = 0, g = null;
let hist = [];                         // [heard, removed] pairs, newest last
let colors = {};
let polling = false;

function sizeWave() {
  const dpr = devicePixelRatio || 1;
  W = wave.clientWidth; H = wave.clientHeight;
  wave.width = Math.round(W * dpr); wave.height = Math.round(H * dpr);
  g = wave.getContext("2d");
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  cols = Math.ceil(W / STEP);
  hist = hist.slice(-cols);
  while (hist.length < cols) hist.unshift([0, 0]);
}

function readColors() {
  const cs = getComputedStyle(document.documentElement);
  colors = { ink: cs.getPropertyValue("--ink").trim(), cut: cs.getPropertyValue("--cut").trim(), line: cs.getPropertyValue("--line").trim() };
}

function draw() {
  if (!g) return;
  const mid = H / 2, amp = H / 2 - 1;
  g.clearRect(0, 0, W, H);
  g.fillStyle = colors.line;
  g.fillRect(0, mid - 0.5, W, 1);
  hist.forEach(([heard, removed], i) => {
    const x = W - (hist.length - i) * STEP;
    const hr = removed * amp, hh = heard * amp;
    if (hr > 0.5) { g.fillStyle = colors.cut; g.fillRect(x, mid - hr, STEP - 1, hr * 2); }
    if (hh > 0.5) { g.fillStyle = colors.ink; g.fillRect(x, mid - hh, STEP - 1, hh * 2); }
  });
}

function push(heard, removed) {
  hist.push([heard, removed]);
  if (hist.length > cols) hist.splice(0, hist.length - cols);
}

async function sample() {
  if (!active || !tab?.id) { push(0, 0); return; }
  if (polling) return;
  polling = true;
  // Ask the audio engine directly; it only exists while a tab is being processed.
  const res = await chrome.runtime.sendMessage({ target: "offscreen", cmd: "offscreen_levels", tabId: tab.id }).catch(() => null);
  if (!res?.ok || !res.active) {
    // Capture ended elsewhere (tab closed, Alt+C, stream stopped): confirm before flipping.
    const st = await chrome.runtime.sendMessage({ cmd: "status", tabId: tab.id }).catch(() => null);
    if (!st?.active) render(false);
  } else {
    push(res.side, res.mid);
  }
  polling = false;
}

function loop() { draw(); requestAnimationFrame(loop); }

// ---------- Switch, strength, boost

function showError(msg) {
  $("err").textContent = msg || "";
  $("err").hidden = !msg;
}

function render(isOn) {
  active = !!isOn;
  $("toggle").setAttribute("aria-checked", String(active));
}

function renderMode(mode) {
  const m = MODES.has(mode) ? mode : "balanced";
  for (const btn of $("mode-seg").querySelectorAll("button[data-mode]")) {
    btn.setAttribute("aria-checked", String(btn.dataset.mode === m));
  }
  return m;
}

function setBoostLabel(v) {
  $("boost-val").textContent = `${Number(v).toFixed(1)}×`;
}

(async () => {
  readColors();
  sizeWave();
  requestAnimationFrame(loop);
  setInterval(sample, SAMPLE_MS);

  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  if (!tab?.id || !tab.url || /^(chrome|edge|brave|about|chrome-extension):/.test(tab.url)) {
    $("toggle").disabled = true;
    document.body.classList.add("blocked");
    showError(CANT_CAPTURE);
    return;
  }

  let currentMode = "balanced";
  const st = await chrome.runtime.sendMessage({ cmd: "status", tabId: tab.id }).catch(() => null);
  if (st?.boost) {
    $("boost").value = String(st.boost);
    setBoostLabel(st.boost);
  }
  if (st?.mode) currentMode = renderMode(st.mode);
  render(!!st?.active);

  $("boost").oninput = () => {
    const val = parseFloat($("boost").value);
    setBoostLabel(val);
    chrome.runtime.sendMessage({ cmd: "boost", tabId: tab.id, boost: val }).catch(() => {});
  };

  for (const btn of $("mode-seg").querySelectorAll("button[data-mode]")) {
    btn.onclick = () => {
      currentMode = renderMode(btn.dataset.mode);
      chrome.runtime.sendMessage({ cmd: "mode", tabId: tab.id, mode: currentMode }).catch(() => {});
    };
  }

  $("toggle").onclick = async () => {
    showError("");
    const turningOn = !active;
    $("toggle").disabled = true;
    $("toggle").setAttribute("aria-checked", String(turningOn));   // move the knob right away
    try {
      if (!turningOn) {
        const res = await chrome.runtime.sendMessage({ cmd: "stop", tabId: tab.id });
        if (!res?.ok) throw new Error(res?.error || "Failed to stop");
        render(false);
      } else {
        const streamId = await new Promise((resolve, reject) => {
          chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id }, id => {
            if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
            else if (!id) reject(new Error("No stream id"));
            else resolve(id);
          });
        });
        const res = await chrome.runtime.sendMessage({
          cmd: "start",
          tabId: tab.id,
          streamId,
          boost: parseFloat($("boost").value),
          mode: currentMode,
        });
        if (!res?.ok) throw new Error(res?.error || "Failed to start");
        render(true);
      }
    } catch (e) {
      console.warn("[Mute Commentary]", e);
      showError(turningOn ? CANT_CAPTURE : "Couldn't stop. Try again.");
      render(!turningOn);
    } finally {
      $("toggle").disabled = false;
    }
  };
})();
