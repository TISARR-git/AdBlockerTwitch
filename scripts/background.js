// Twitch AdBlocker - Background Service Worker
importScripts('debug-store.js');

const { DebugLogStore } = globalThis.TwitchAdBlockerDebugStore;
const debugStore = new DebugLogStore();

let debugEnabledCache = false;
let debugEnabledLoaded = false;

async function ensureDebugEnabledLoaded() {
  if (debugEnabledLoaded) return debugEnabledCache;
  try {
    const res = await chrome.storage.local.get(['debugEnabled']);
    debugEnabledCache = res.debugEnabled === true;
    debugEnabledLoaded = true;
  } catch {
    debugEnabledCache = false;
  }
  return debugEnabledCache;
}

function bgDebugLog(level, message, extra = {}) {
  ensureDebugEnabledLoaded().then((enabled) => {
    if (!enabled) return;
    debugStore.enqueue({
      ts: Date.now(),
      level: level || 'info',
      source: extra.source || 'background',
      msg: message
    }, extra);
  }).catch(() => {});
}

globalThis.__twitchBgDebugLog = bgDebugLog;

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.debugEnabled) {
    debugEnabledCache = changes.debugEnabled.newValue === true;
    debugEnabledLoaded = true;
  }
});

importScripts('network-rules.js');

const GITHUB_API_URL = 'https://api.github.com/repos/TISARR-git/AdBlockerTwitch/releases/latest';
const UPDATE_CHECK_INTERVAL_MS = 12 * 60 * 60 * 1000; // 12 hours
const STATE_KEYS = [
  'adBlockEnabled',
  'vodUnlockEnabled',
  'dvrEnabled',
  'donationIconEnabled',
  'debugEnabled',
  'lang',
  'adsBlocked',
  'vodsUnlocked'
];

// --- Update Check Logic ---

function compareVersions(remote, local) {
  const r = remote.replace(/^v/, '').split('.').map(Number);
  const l = local.split('.').map(Number);
  for (let i = 0; i < Math.max(r.length, l.length); i++) {
    const rv = r[i] || 0;
    const lv = l[i] || 0;
    if (rv > lv) return 1;
    if (rv < lv) return -1;
  }
  return 0;
}

async function checkForUpdate() {
  try {
    const { lastUpdateCheck } = await chrome.storage.local.get(['lastUpdateCheck']);
    const now = Date.now();

    // Throttle: don't check more than once per interval
    if (lastUpdateCheck && (now - lastUpdateCheck) < UPDATE_CHECK_INTERVAL_MS) {
      // Still return cached update info if available
      const { latestVersion, latestDownloadUrl } = await chrome.storage.local.get(['latestVersion', 'latestDownloadUrl']);
      if (latestVersion) {
        const localVersion = chrome.runtime.getManifest().version;
        if (compareVersions(latestVersion, localVersion) > 0) {
          return { hasUpdate: true, version: latestVersion, downloadUrl: latestDownloadUrl };
        }
      }
      return { hasUpdate: false };
    }

    const response = await fetch(GITHUB_API_URL, {
      headers: { 'Accept': 'application/vnd.github.v3+json' }
    });

    if (!response.ok) {
      console.log('[TwitchAdBlocker BG] GitHub API error:', response.status);
      bgDebugLog('warn', `[TwitchAdBlocker BG] GitHub API error: ${response.status}`);
      return { hasUpdate: false };
    }

    const release = await response.json();
    const remoteVersion = release.tag_name || '';
    const localVersion = chrome.runtime.getManifest().version;

    // Find Chrome zip asset or fallback
    let downloadUrl = release.zipball_url;
    if (release.assets && release.assets.length > 0) {
      const zipAsset = release.assets.find(a => a.name.endsWith('.zip'));
      if (zipAsset) downloadUrl = zipAsset.browser_download_url;
    }

    await chrome.storage.local.set({
      lastUpdateCheck: now,
      latestVersion: remoteVersion.replace(/^v/, ''),
      latestDownloadUrl: downloadUrl
    });

    if (compareVersions(remoteVersion, localVersion) > 0) {
      console.log('[TwitchAdBlocker BG] Update available:', remoteVersion, '(current:', localVersion + ')');
      bgDebugLog('info', `[TwitchAdBlocker BG] Update available: ${remoteVersion} (current: ${localVersion})`);
      return { hasUpdate: true, version: remoteVersion.replace(/^v/, ''), downloadUrl };
    }

    return { hasUpdate: false };
  } catch (e) {
    console.log('[TwitchAdBlocker BG] Update check failed:', e.message);
    bgDebugLog('warn', `[TwitchAdBlocker BG] Update check failed: ${e.message}`);
    return { hasUpdate: false };
  }
}

async function openUpdatePopup() {
  const { updatePopupShownToday } = await chrome.storage.local.get(['updatePopupShownToday']);
  const now = Date.now();

  // Only show once per day
  if (updatePopupShownToday && (now - updatePopupShownToday) < UPDATE_CHECK_INTERVAL_MS) {
    return;
  }

  await chrome.storage.local.set({ updatePopupShownToday: now });

  // Open popup.html in a small centered window
  const popupUrl = chrome.runtime.getURL('popup/popup.html?update=true');
  chrome.windows.create({
    url: popupUrl,
    type: 'popup',
    width: 340,
    height: 560,
    focused: true
  });
}

// --- Extension Init ---

chrome.runtime.onInstalled.addListener((details) => {
  chrome.storage.local.get(STATE_KEYS, (result) => {
    const updates = {};
    if (result.adBlockEnabled === undefined) updates.adBlockEnabled = true;
    if (result.vodUnlockEnabled === undefined) updates.vodUnlockEnabled = true;
    if (result.dvrEnabled === undefined) updates.dvrEnabled = true;
    if (result.donationIconEnabled === undefined) updates.donationIconEnabled = true;
    if (result.debugEnabled === undefined) updates.debugEnabled = false;
    if (result.lang === undefined) updates.lang = 'fr';

    if (result.adsBlocked === undefined) updates.adsBlocked = 0;
    if (result.vodsUnlocked === undefined) updates.vodsUnlocked = 0;

    if (Object.keys(updates).length > 0) {
      chrome.storage.local.set(updates);
    }

    debugEnabledCache = result.debugEnabled === true;
    debugEnabledLoaded = true;

    console.log('[TwitchAdBlocker BG] Installed/Updated - Lifetime stats:', {
      adsBlocked: result.adsBlocked || 0,
      vodsUnlocked: result.vodsUnlocked || 0
    });
    bgDebugLog('info', `[TwitchAdBlocker BG] onInstalled (${details?.reason || 'unknown'}) - adsBlocked=${result.adsBlocked || 0}, vodsUnlocked=${result.vodsUnlocked || 0}`);
  });
});

// --- Message Handler ---

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {

  if (message.type === 'getState') {
    chrome.storage.local.get(STATE_KEYS, (result) => {
      debugEnabledCache = result.debugEnabled === true;
      debugEnabledLoaded = true;
      debugStore.getStats().then((stats) => {
        sendResponse({
          adBlockEnabled: result.adBlockEnabled !== false,
          vodUnlockEnabled: result.vodUnlockEnabled !== false,
          dvrEnabled: result.dvrEnabled !== false,
          donationIconEnabled: result.donationIconEnabled !== false,
          debugEnabled: result.debugEnabled === true,
          debugLogCount: stats.count || 0,
          debugLogDropped: stats.dropped || 0,
          debugUnexportedCount: stats.unexportedCount || 0,
          lang: result.lang || 'fr',
          adsBlocked: result.adsBlocked || 0,
          vodsUnlocked: result.vodsUnlocked || 0
        });
      }).catch(() => {
        sendResponse({
          adBlockEnabled: result.adBlockEnabled !== false,
          vodUnlockEnabled: result.vodUnlockEnabled !== false,
          dvrEnabled: result.dvrEnabled !== false,
          donationIconEnabled: result.donationIconEnabled !== false,
          debugEnabled: result.debugEnabled === true,
          debugLogCount: 0,
          debugLogDropped: 0,
          debugUnexportedCount: 0,
          lang: result.lang || 'fr',
          adsBlocked: result.adsBlocked || 0,
          vodsUnlocked: result.vodsUnlocked || 0
        });
      });
    });
    return true;
  }

  if (message.type === 'setState') {
    (async () => {
      const prev = await chrome.storage.local.get(STATE_KEYS);
      const prevDebug = prev.debugEnabled === true;
      const updates = {};
      if (message.adBlockEnabled !== undefined) updates.adBlockEnabled = message.adBlockEnabled;
      if (message.vodUnlockEnabled !== undefined) updates.vodUnlockEnabled = message.vodUnlockEnabled;
      if (message.dvrEnabled !== undefined) updates.dvrEnabled = message.dvrEnabled;
      if (message.donationIconEnabled !== undefined) updates.donationIconEnabled = message.donationIconEnabled;
      if (message.debugEnabled !== undefined) updates.debugEnabled = message.debugEnabled === true;
      if (message.lang !== undefined) updates.lang = message.lang;

      await chrome.storage.local.set(updates);

      const nextDebug = updates.debugEnabled !== undefined ? updates.debugEnabled : prevDebug;
      debugEnabledCache = nextDebug;
      debugEnabledLoaded = true;

      if (!prevDebug && nextDebug) {
        const snapshot = {
          adBlock: (updates.adBlockEnabled ?? prev.adBlockEnabled) !== false,
          vodUnlock: (updates.vodUnlockEnabled ?? prev.vodUnlockEnabled) !== false,
          dvr: (updates.dvrEnabled ?? prev.dvrEnabled) !== false,
          donationIcon: (updates.donationIconEnabled ?? prev.donationIconEnabled) !== false
        };
        await debugStore.appendNow({
          ts: Date.now(),
          level: 'info',
          source: 'background',
          msg: `[TwitchAdBlocker BG] Debug mode enabled (v${chrome.runtime.getManifest().version}, settings=${JSON.stringify(snapshot)})`
        });
      } else if (prevDebug && !nextDebug) {
        await debugStore.appendNow({
          ts: Date.now(),
          level: 'info',
          source: 'background',
          msg: '[TwitchAdBlocker BG] Debug mode disabled'
        });
      } else if (nextDebug && Object.keys(updates).length > 0) {
        debugStore.enqueue({
          ts: Date.now(),
          level: 'info',
          source: 'background',
          msg: `[TwitchAdBlocker BG] Settings updated: ${JSON.stringify(updates)}`
        });
      }

      const stats = await debugStore.getStats();
      sendResponse({
        success: true,
        debugEnabled: nextDebug,
        debugLogCount: stats.count || 0,
        debugUnexportedCount: stats.unexportedCount || 0
      });
    })().catch((err) => {
      sendResponse({ success: false, error: err && err.message ? err.message : String(err) });
    });
    return true;
  }

  if (message.type === 'appendDebugLogs') {
    ensureDebugEnabledLoaded().then((enabled) => {
      if (!enabled || !Array.isArray(message.entries) || message.entries.length === 0) {
        sendResponse({ success: false, ignored: true });
        return;
      }
      debugStore.enqueue(message.entries, {
        tabId: sender && sender.tab ? sender.tab.id : null,
        url: sender && sender.tab ? sender.tab.url : ''
      });
      sendResponse({ success: true });
    }).catch((err) => {
      sendResponse({ success: false, error: err && err.message ? err.message : String(err) });
    });
    return true;
  }

  if (message.type === 'exportDebugLogs') {
    (async () => {
      const state = await chrome.storage.local.get(STATE_KEYS);
      const settingsSnapshot = {
        adBlockEnabled: state.adBlockEnabled !== false,
        vodUnlockEnabled: state.vodUnlockEnabled !== false,
        dvrEnabled: state.dvrEnabled !== false,
        donationIconEnabled: state.donationIconEnabled !== false,
        debugEnabled: state.debugEnabled === true
      };
      const payload = await debugStore.getExportPayload(settingsSnapshot);
      if (payload.count === 0 && !message.allowEmpty) {
        sendResponse({ success: false, empty: true, count: 0 });
        return;
      }

      chrome.downloads.download({
        url: payload.dataUrl,
        filename: payload.filename,
        saveAs: false,
        conflictAction: 'uniquify'
      }, (downloadId) => {
        if (chrome.runtime.lastError) {
          const errMsg = chrome.runtime.lastError.message;
          console.log('[TwitchAdBlocker BG] Debug log download error:', errMsg);
          sendResponse({
            success: false,
            error: errMsg,
            filename: payload.filename,
            fallbackText: payload.text,
            count: payload.count,
            dropped: payload.dropped
          });
          return;
        }
        debugStore.markExported().then(() => {
          sendResponse({
            success: true,
            downloadId,
            filename: payload.filename,
            count: payload.count,
            dropped: payload.dropped
          });
        }).catch(() => {
          sendResponse({
            success: true,
            downloadId,
            filename: payload.filename,
            count: payload.count,
            dropped: payload.dropped
          });
        });
      });
    })().catch((err) => {
      sendResponse({ success: false, error: err && err.message ? err.message : String(err) });
    });
    return true;
  }

  if (message.type === 'clearDebugLogs') {
    debugStore.clear().then(() => {
      sendResponse({ success: true, debugLogCount: 0, debugUnexportedCount: 0 });
    }).catch((err) => {
      sendResponse({ success: false, error: err && err.message ? err.message : String(err) });
    });
    return true;
  }

  if (message.type === 'checkUpdate') {
    checkForUpdate().then(result => {
      if (result.hasUpdate) {
        openUpdatePopup();
      }
      sendResponse(result);
    });
    return true;
  }

  if (message.type === 'getUpdateInfo') {
    checkForUpdate().then(result => {
      sendResponse(result);
    });
    return true;
  }

  if (message.type === 'downloadUpdate') {
    if (message.url) {
      chrome.downloads.download({ url: message.url }, (downloadId) => {
        if (chrome.runtime.lastError) {
          console.log('[TwitchAdBlocker BG] Download error:', chrome.runtime.lastError.message);
          bgDebugLog('error', `[TwitchAdBlocker BG] Update download error: ${chrome.runtime.lastError.message}`);
          sendResponse({ success: false, error: chrome.runtime.lastError.message });
        } else {
          console.log('[TwitchAdBlocker BG] Download started, ID:', downloadId);
          bgDebugLog('info', `[TwitchAdBlocker BG] Update download started, ID: ${downloadId}`);
          sendResponse({ success: true, downloadId });
        }
      });
    } else {
      sendResponse({ success: false, error: 'No URL provided' });
    }
    return true;
  }

  if (message.type === 'adBlocked') {
    chrome.storage.local.get(['adsBlocked'], (result) => {
      const newCount = (result.adsBlocked || 0) + 1;
      chrome.storage.local.set({ adsBlocked: newCount }, () => {
        bgDebugLog('info', `[TwitchAdBlocker BG] Ad blocked (lifetime total=${newCount})`, {
          tabId: sender && sender.tab ? sender.tab.id : null,
          url: sender && sender.tab ? sender.tab.url : ''
        });
        sendResponse({ adsBlocked: newCount });
      });
    });
    return true;
  }

  if (message.type === 'vodUnlocked') {
    chrome.storage.local.get(['vodsUnlocked'], (result) => {
      const newCount = (result.vodsUnlocked || 0) + 1;
      chrome.storage.local.set({ vodsUnlocked: newCount }, () => {
        bgDebugLog('info', `[TwitchAdBlocker BG] VOD unlocked (lifetime total=${newCount})`, {
          tabId: sender && sender.tab ? sender.tab.id : null,
          url: sender && sender.tab ? sender.tab.url : ''
        });
        sendResponse({ vodsUnlocked: newCount });
      });
    });
    return true;
  }

  return false;
});
