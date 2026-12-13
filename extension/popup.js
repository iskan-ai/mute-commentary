const $ = id => document.getElementById(id);

const MODE_META = {
  natural: {
    label: "Natural",
    hint: "Maximum bass & stereo fidelity for HD streams",
  },
  balanced: {
    label: "Balanced",
    hint: "Full bass, true stereo & clean voice mute",
  },
  strict: {
    label: "Strict",
    hint: "Strongest mute for compressed or loud commentary",
  },
};

let tab = null;
let active = false;
let currentMode = "balanced";
let meterTimer = 0;

function showError(msg) {
  const el = $("err");
  if (!msg) {
    el.hidden = true;
    el.textContent = "";
    return;
  }
  el.textContent = msg;
  el.hidden = false;
}

function render(isOn) {
  active = !!isOn;
  $("toggle").setAttribute("aria-pressed", String(active));
  $("toggle").textContent = active ? "Commentary Muted — Click to Restore" : "Mute Commentary";
  $("pill").textContent = active ? "ON" : "OFF";
  $("pill").className = active ? "pill on" : "pill";
  $("meters").hidden = !active;

  clearInterval(meterTimer);
  if (active) {
    meterTimer = setInterval(pollLevels, 100);
  } else {
    $("bar-mid").style.width = "0%";
    $("bar-side").style.width = "0%";
  }
}

function renderMode(mode) {
  const m = MODE_META[mode] ? mode : "balanced";
  currentMode = m;
  $("mode-val").textContent = MODE_META[m].label;
  $("mode-hint").textContent = MODE_META[m].hint;
  for (const btn of $("mode-seg").querySelectorAll("button[data-mode]")) {
    btn.setAttribute("aria-checked", String(btn.dataset.mode === m));
  }
}

async function pollLevels() {
  if (!tab?.id || !active) return;
  const res = await chrome.runtime.sendMessage({ cmd: "levels", tabId: tab.id }).catch(() => null);
  if (!res?.ok || !res.active) {
    render(false);
    return;
  }
  $("bar-mid").style.width = `${Math.round(res.mid * 100)}%`;
  $("bar-side").style.width = `${Math.round(res.side * 100)}%`;
}

function setBoostLabel(v) {
  $("boost-val").textContent = `${Number(v).toFixed(1)}×`;
}

(async () => {
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  if (!tab?.id || !tab.url || /^(chrome|edge|brave|about|chrome-extension):/.test(tab.url)) {
    $("toggle").disabled = true;
    showError("Open a tab playing a fight or video first.");
    return;
  }

  const st = await chrome.runtime.sendMessage({ cmd: "status", tabId: tab.id }).catch(() => null);
  if (st?.boost) {
    $("boost").value = String(st.boost);
    setBoostLabel(st.boost);
  }
  if (st?.mode) {
    renderMode(st.mode);
  }
  render(!!st?.active);

  $("boost").oninput = () => {
    const val = parseFloat($("boost").value);
    setBoostLabel(val);
    chrome.runtime.sendMessage({ cmd: "boost", tabId: tab.id, boost: val }).catch(() => {});
  };

  for (const btn of $("mode-seg").querySelectorAll("button[data-mode]")) {
    btn.onclick = () => {
      const m = btn.dataset.mode;
      renderMode(m);
      chrome.runtime.sendMessage({ cmd: "mode", tabId: tab.id, mode: m }).catch(() => {});
    };
  }

  $("toggle").onclick = async () => {
    showError("");
    $("toggle").disabled = true;
    try {
      if (active) {
        const res = await chrome.runtime.sendMessage({ cmd: "stop", tabId: tab.id });
        if (!res?.ok) throw new Error(res?.error || "Failed to stop");
        render(false);
      } else {
        const streamId = await new Promise((resolve, reject) => {
          chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id }, id => {
            if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
            else if (!id) reject(new Error("Could not capture audio on this tab."));
            else resolve(id);
          });
        });
        const boost = parseFloat($("boost").value);
        const res = await chrome.runtime.sendMessage({
          cmd: "start",
          tabId: tab.id,
          streamId,
          boost,
          mode: currentMode,
        });
        if (!res?.ok) throw new Error(res?.error || "Failed to start");
        render(true);
      }
    } catch (e) {
      showError(String(e?.message || e));
      render(false);
    } finally {
      $("toggle").disabled = false;
    }
  };
})();
