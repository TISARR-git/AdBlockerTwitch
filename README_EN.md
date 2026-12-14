<div align="center">
  <img src="icons/icon128.png" alt="Twitch AdBlocker Logo" width="128">
  <h1>🛡️ Twitch AdBlocker + DVR & VOD Unlocker</h1>
  <p>An all-in-one browser extension to block Twitch ads, unlock sub-only VODs, and add a live DVR player.</p>
  <p><a href="README.md">FR Version française</a></p>

  [![Latest Version](https://img.shields.io/github/v/release/TISARR-git/AdBlockerTwitch?label=version)](https://github.com/TISARR-git/AdBlockerTwitch/releases)
  [![Platform](https://img.shields.io/badge/Chrome-orange?logo=googlechrome&logoColor=white)](https://www.google.com/chrome/)
  [![Platform](https://img.shields.io/badge/Chromium-blue?logo=brave&logoColor=white)](https://brave.com/)
  [![Ko-Fi](https://img.shields.io/badge/Ko--fi-Support%20the%20project-FF5E5B?style=flat&logo=ko-fi&logoColor=white)](https://ko-fi.com/tisarr)
</div>

---

## ✨ Main Features

* 🚫 **Ad Blocking (Zero-Ad)**: Intercepts live HLS streams, hides outstream ads, and blocks ad endpoints (`declarativeNetRequest`) seamlessly without loading screens or quality loss.
* 🔓 **VOD Unlocker (Sub-Only)**: Bypasses channel restrictions to let you watch subscriber-only replays for free.
* ⏪ **DVR Player (Live)**: Lets you rewind and fast-forward during a live broadcast using the active VOD via `HLS.js`. If you're already subscribed to the channel, it won't appear.
* 🌐 **Chromium Compatibility**: Fully compatible with **Google Chrome**, **Brave**, **Microsoft Edge**, **Opera**, and all Chromium-based browsers.
* 📥 **Auto Updates**: The extension automatically detects new versions on GitHub and prompts you for download.
* 💬 **Chat Undelete (Anti-Moderation)**: Displays messages deleted by moderation in the Twitch chat.

---

## 🚀 Installation

Because this extension uses advanced methods to counter the Twitch player, it can be installed in developer mode on all Chromium-based browsers (Chrome, Brave, Edge, etc.).

### 🛠️ For Google Chrome (and Chromium browsers)
1. **Download**: Download the `TwitchAdBlocker-Chrome.zip` file from the [latest Release](https://github.com/TISARR-git/AdBlockerTwitch/releases/latest) and extract it (or clone this repository).
2. **Extensions**: Open `chrome://extensions/` in your browser.
3. **Developer Mode**: Enable **"Developer mode"** in the top right.
4. **Load**: Click on **"Load unpacked"** and select the extracted folder.

---

## 🖥️ Development & Compilation

If you want to modify the code, run tests, or compile the extension:

1. Clone the repository.
2. The main source code is at the root (Chrome Manifest V3 format).
3. Run the unit test suite:
   ```bash
   npm test
   ```
4. Run the build script to compile the extension:
   ```bash
   node build.js
   ```
5. The ready-to-use files will be in the `dist/chrome/` folder.

---

## 🎮 How to Use

Once the extension is installed, it works silently in the background on all `*.twitch.tv/*` pages.

* **Popup Menu**: Click on the extension icon to open the control panel and toggle features.
* **DVR Feature**: During a live stream, hover over the player. A bar appears at the bottom. Click to rewind, click "GO LIVE" to return to the live broadcast.
* **Statistics**: The popup shows the number of ads blocked and VODs unlocked.

---

## 🛠️ Technical Details

The extension injects `MAIN`-world scripts at `document_start` (`scripts/twitch-interceptor.js` hooking `WebWorkers` and `fetch` for HLS playlists), blocks ad endpoints via `declarativeNetRequest` (`rules/twitch-ads.json`), and hides outstream ad units (`scripts/ad-surfaces.js`).

---

## ⚠️ Warnings

* **Twitch Updates**: Twitch occasionally updates its video player to counter ad blockers. If the extension stops working, check for updates on GitHub.
* The extension has been optimized to minimize CPU usage, but `DVR` opens a secondary `HLS.js` stream on the active VOD while rewinding, which may require extra resources on very low-performance devices.

## 📄 License

This project is provided for educational purposes.