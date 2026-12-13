// Background service worker for Mute Commentary.
// Manages the offscreen audio engine, per-tab state, toolbar badge, and Alt+C shortcut.

const DEFAULT_BOOST = 3.0;
const MIN_BOOST = 1.0;
const MAX_BOOST = 6.0;
const BOOST_SCHEMA_VERSION = 2;

const DEFAULT_MODE = "balanced";
const VALID_MODES = new Set(["natural", "balanced", "strict"]);

async function getActiveTabs() {
  try {
    const { activeTabs } = await chrome.storage.session.get({ activeTabs: [] });
    return new Set(activeTabs);
  } catch {
    return new Set();
  }
}

async function saveActiveTabs(set) {
  try {
    await chrome.storage.session.set({ activeTabs: [...set] });
  } catch {}
}

async function getBoost() {
  try {
    const { boost, boostSchemaVersion } = await chrome.storage.local.get({
      boost: DEFAULT_BOOST,
      boostSchemaVersion: 1,
    });
    // Migrate v1 users (who had old L - R 5.0x default) cleanly to calibrated v2 default
    if (boostSchemaVersion < BOOST_SCHEMA_VERSION) {
      await chrome.storage.local.set({
        boost: DEFAULT_BOOST,
        boostSchemaVersion: BOOST_SCHEMA_VERSION,
      });
      return DEFAULT_BOOST;
    }
    return typeof boost === "number" && boost >= MIN_BOOST && boost <= MAX_BOOST
      ? boost
      : DEFAULT_BOOST;
  } catch {
    return DEFAULT_BOOST;
  }
}

async function getMode() {
  try {
    const { mode } = await chrome.storage.local.get({ mode: DEFAULT_MODE });
    return VALID_MODES.has(mode) ? mode : DEFAULT_MODE;
  } catch {
    return DEFAULT_MODE;
  }
}

function setBadge(tabId, on) {
  chrome.action.setBadgeText({ tabId, text: on ? "ON" : "" }).catch(() => {});
  if (on) {
    chrome.action.setBadgeBackgroundColor({ tabId, color: "#22c55e" }).catch(() => {});
  }
}

async function hasOffscreen() {
  if (chrome.runtime.getContexts) {
    const ctxs = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
    return ctxs.length > 0;
  }
  return false;
}

async function ensureOffscreen() {
  if (await hasOffscreen()) return;
  try {
    await chrome.offscreen.createDocument({
      url: "offscreen.html",
      reasons: ["USER_MEDIA"],
      justification: "Process tab audio with Hi-Fi spectral center cancellation to mute commentary",
    });
  } catch (e) {
    if (!String(e?.message || e).includes("Only a single offscreen")) throw e;
  }
}

async function closeOffscreen() {
  try {
    await chrome.offscreen.closeDocument();
  } catch {}
}

async function startMute(tabId, streamId, boost, mode) {
  const b = typeof boost === "number" && boost >= MIN_BOOST && boost <= MAX_BOOST
    ? boost
    : await getBoost();
  const m = VALID_MODES.has(mode) ? mode : await getMode();
  await ensureOffscreen();
  const res = await chrome.runtime.sendMessage({
    target: "offscreen",
    cmd: "offscreen_start",
    tabId,
    streamId,
    boost: b,
    mode: m,
  });
  if (!res?.ok) {
    const tabs = await getActiveTabs();
    if (tabs.size === 0) await closeOffscreen();
    throw new Error(res?.error || "Could not capture tab audio");
  }
  const tabs = await getActiveTabs();
  tabs.add(tabId);
  await saveActiveTabs(tabs);
  setBadge(tabId, true);
  return { ok: true, active: true, boost: b, mode: m };
}

async function stopMute(tabId) {
  const tabs = await getActiveTabs();
  tabs.delete(tabId);
  await saveActiveTabs(tabs);
  setBadge(tabId, false);

  if (await hasOffscreen()) {
    const res = await chrome.runtime.sendMessage({
      target: "offscreen",
      cmd: "offscreen_stop",
      tabId,
    }).catch(() => ({ remaining: 0 }));
    if (!res?.remaining && tabs.size === 0) {
      await closeOffscreen();
    }
  }
  return { ok: true, active: false };
}

async function isTabActive(tabId) {
  const tabs = await getActiveTabs();
  if (!tabs.has(tabId)) return false;
  if (!(await hasOffscreen())) {
    tabs.delete(tabId);
    await saveActiveTabs(tabs);
    setBadge(tabId, false);
    return false;
  }
  const check = await chrome.runtime.sendMessage({
    target: "offscreen",
    cmd: "offscreen_has",
    tabId,
  }).catch(() => ({ active: false }));
  if (!check?.active) {
    tabs.delete(tabId);
    await saveActiveTabs(tabs);
    setBadge(tabId, false);
    return false;
  }
  return true;
}

// Clean up when a captured tab is closed
chrome.tabs.onRemoved.addListener(async tabId => {
  const tabs = await getActiveTabs();
  if (tabs.has(tabId)) {
    await stopMute(tabId);
  }
});

// Keyboard shortcut: Alt+C toggles Mute Commentary on the active tab
chrome.commands.onCommand.addListener(async command => {
  if (command !== "toggle-mute-commentary") return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return;

  if (await isTabActive(tab.id)) {
    await stopMute(tab.id);
    return;
  }

  try {
    const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
    if (streamId) {
      await startMute(tab.id, streamId);
    }
  } catch (e) {
    console.warn("[Mute Commentary] shortcut toggle failed:", e);
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg.target === "offscreen") return;

  if (msg.cmd === "status") {
    (async () => {
      const [active, boost, mode] = await Promise.all([
        isTabActive(msg.tabId),
        getBoost(),
        getMode(),
      ]);
      reply({ ok: true, active, boost, mode });
    })();
    return true;
  }

  if (msg.cmd === "start") {
    startMute(msg.tabId, msg.streamId, msg.boost, msg.mode)
      .then(reply)
      .catch(err => reply({ ok: false, error: String(err?.message || err) }));
    return true;
  }

  if (msg.cmd === "stop") {
    stopMute(msg.tabId)
      .then(reply)
      .catch(err => reply({ ok: false, error: String(err?.message || err) }));
    return true;
  }

  if (msg.cmd === "boost") {
    (async () => {
      const val = Math.max(MIN_BOOST, Math.min(MAX_BOOST, Number(msg.boost) || DEFAULT_BOOST));
      await chrome.storage.local.set({ boost: val, boostSchemaVersion: BOOST_SCHEMA_VERSION });
      if (await hasOffscreen()) {
        chrome.runtime.sendMessage({
          target: "offscreen",
          cmd: "offscreen_boost",
          tabId: msg.tabId,
          boost: val,
        }).catch(() => {});
      }
      reply({ ok: true });
    })();
    return true;
  }

  if (msg.cmd === "mode") {
    (async () => {
      const mode = VALID_MODES.has(msg.mode) ? msg.mode : DEFAULT_MODE;
      await chrome.storage.local.set({ mode });
      if (await hasOffscreen()) {
        chrome.runtime.sendMessage({
          target: "offscreen",
          cmd: "offscreen_mode",
          tabId: msg.tabId,
          mode,
        }).catch(() => {});
      }
      reply({ ok: true, mode });
    })();
    return true;
  }

  if (msg.cmd === "levels") {
    (async () => {
      if (!(await hasOffscreen())) {
        reply({ ok: false, active: false });
        return;
      }
      const res = await chrome.runtime.sendMessage({
        target: "offscreen",
        cmd: "offscreen_levels",
        tabId: msg.tabId,
      }).catch(() => ({ ok: false, active: false }));
      reply(res);
    })();
    return true;
  }

  if (msg.cmd === "offscreen_ended") {
    stopMute(msg.tabId).catch(() => {});
    return;
  }
});
