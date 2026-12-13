# Mute Commentary

**Mute UFC / MMA commentators while keeping the punches, octagon mics, corners, and crowd.**

Works in **Chrome, Brave, Edge, Arc, and Opera** on any site (ESPN+, UFC Fight Pass, Paramount+, YouTube, etc.). Free, open-source, no account, runs 100% in your browser.

### [⬇️ Download Mute Commentary (.zip)](https://github.com/iskan-ai/mute-commentary/releases/latest/download/mute-commentary.zip)

---

## Install (30 seconds)

1. **[Download the ZIP](https://github.com/iskan-ai/mute-commentary/releases/latest/download/mute-commentary.zip)** and unzip it.
2. Open **`chrome://extensions`** in your browser.
3. Turn on **Developer mode** (toggle in the top-right corner).
4. Click **Load unpacked** and select the unzipped **`mute-commentary`** folder.

> **Using it:** Play any fight, click the **Mute Commentary** icon in your toolbar (or press **`Alt + C`**), and click **Mute Commentary**.

![Mute Commentary 1-click demo](assets/demo.gif)

---

## How it works

Commentators are mixed dead-center (identical in Left & Right ears), while punches, corners, and the crowd have rich stereo depth and sub-bass impact. A real-time **Hi-Fi Spectral AudioWorklet** removes only the dead-center vocal frequencies while preserving full sub-bass (< 80–110 Hz), true stereo imaging, constant-power crowd ambience, and adaptive L/R balance — zero AI bloat, 100% local in your browser.

![How Mute Commentary works](assets/how-it-works.gif)

---

## Quick notes

- **Works best on HD stereo streams** (UFC, boxing, NFL, NBA, etc.). Mono streams won't cancel as cleanly.
- **Audio Profile:** Switch live between **Natural** (max bass & stereo for HD streams), **Balanced** (default), and **Strict** (strongest mute for heavily compressed or loud commentary).
- **Volume too quiet or loud?** Use the **Cage & Crowd Boost** slider in the popup.
- **Safe?** Zero tracking, zero internet requests — all audio DSP runs locally in [`extension/`](extension/).
