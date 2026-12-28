<div align="center">
  <img src="extension/icons/icon128.png" width="72" height="72" alt="Mute Commentary icon">
  <h1>Mute Commentary</h1>
  <p><strong>Mute UFC &amp; sports commentators while keeping full-bass punches, octagon mics, corners, and true stereo crowd.</strong></p>
  <p>
    Works in <strong>Chrome, Brave, Edge, Arc, and Opera</strong> on any site (ESPN+, UFC Fight Pass, Paramount+, YouTube, etc.).<br>
    Free, open-source, zero tracking, runs 100% locally in your browser.
  </p>
  <p>
    <a href="https://github.com/iskan-ai/mute-commentary/releases/latest/download/mute-commentary.zip"><strong>⬇️ Download Mute Commentary v2.0.0 (.zip)</strong></a>
    &nbsp;·&nbsp;
    <a href="#install-30-seconds">Install in 30s</a>
    &nbsp;·&nbsp;
    <a href="#how-it-works">How it works</a>
  </p>
</div>

<p align="center">
  <img src="assets/demo.gif" alt="Commentators talk over a fight. Turning on the Mute commentary switch strikes out their words, leaving the punches, the corner and the crowd." width="880">
</p>

---

## Why v2.0 sounds like you're cageside

Simple `L − R` vocal removers wipe out all bass, collapse stereo into hollow mono, and amplify codec hiss. Mute Commentary v2.0 runs a real-time **Hi-Fi Spectral AudioWorklet** directly in your browser:

- **Full sub-bass impact (20–95 Hz kept 100%)** — Punches, leg kicks, takedowns, and mat thuds stay heavy and visceral instead of sounding thin.
- **True stereo soundstage** — Corner coaches, octagon mics, and arena crowd stay wide in Left & Right ears (never collapsed to mono or out-of-phase).
- **No crowd pumping** — Constant-power ambience compensation keeps the crowd bed smooth when commentators start and stop speaking.
- **Handles real broadcast streams** — Adaptive L/R balance auto-trim nulls channel tilt leaks and cleans up lossy AAC/Opus swirl, finished with a punch-preserving mastering limiter.

---

## Install (30 seconds)

1. **[Download the ZIP](https://github.com/iskan-ai/mute-commentary/releases/latest/download/mute-commentary.zip)** and unzip it.
2. Open **`chrome://extensions`** in your browser.
3. Turn on **Developer mode** (top-right corner).
4. Click **Load unpacked** and select the unzipped **`mute-commentary`** folder.

> **Using it:** Play any fight, click the **Mute Commentary** icon in your toolbar (or press **`Alt + C`**), and click **Mute Commentary**.

---

## How it works

Commentators are mixed dead-center (identical in Left & Right ears), while punches, corners, and the crowd carry sub-bass weight and stereo width. A real-time **2048-point STFT AudioWorklet** isolates and carves out only dead-center vocal frequencies (110 Hz – 10.5 kHz) while keeping sub-bass and stereo ambience intact — zero AI bloat, ~42 ms latency, 100% local.

<p align="center">
  <img src="assets/how-it-works.gif" alt="Map of pitch against stereo position: commentators sit in the center strip, which is the only part removed" width="880">
</p>

---

## Audio Profiles & Controls

Switch profiles live inside the popup without restarting playback:

| Profile | Best for | Behavior |
| :--- | :--- | :--- |
| **Natural** | HD streams (UFC Fight Pass, ESPN+, YouTube HD) | Maximum bass & stereo width with clean center vocal mute |
| **Balanced** *(default)* | Everyday live fights & replays | Full sub-bass, true stereo, adaptive L/R balance lock |
| **Strict** | Heavily compressed streams or loud commentary | Strongest center & near-center suppression |

- **Cage & Crowd Boost (`1.0× – 6.0×`)** — Dial in the exact octagon & crowd loudness; a brickwall peak limiter prevents clipping during KO roars.
- **Keyboard shortcut** — Press **`Alt + C`** anytime to toggle on the active tab.
- **100% private** — Zero analytics, zero network requests. Every line of DSP runs locally in [`extension/`](extension/).
