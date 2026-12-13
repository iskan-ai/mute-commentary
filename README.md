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

Commentators are mixed dead-center (identical in Left & Right ears). Punches, corners, and the crowd are stereo (different in Left & Right). Subtracting **Left − Right** cancels the commentators out and leaves the cage audio — zero lag, no AI.

![How Mute Commentary works](assets/how-it-works.gif)

---

## Quick notes

- **Works best on HD stereo streams** (UFC, boxing, NFL, NBA, etc.). Mono or heavily compressed streams won't cancel as cleanly.
- **Volume too quiet or loud?** Use the **Cage & Crowd Boost** slider in the popup.
- **Safe?** Zero tracking, zero internet requests. The entire extension is ~150 lines of code in [`extension/`](extension/).
