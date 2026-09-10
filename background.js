const HISTORY_URL = "https://www.youtube.com/feed/history";
const WATCHDOG_ALARM = "youtube-unfinished-watchdog";
const STOP_HARD_TIMEOUT_MS = 20000;

async function getStored(...keys) {
  return chrome.storage.local.get(keys);
}

async function getControl() {
  return (await getStored("scanControl")).scanControl || null;
}

async function patchState(patch) {
  const { scanState = {} } = await getStored("scanState");
  await chrome.storage.local.set({
    scanState: { ...scanState, ...patch, updatedAt: new Date().toISOString() }
  });
}

async function sendToTab(tabId, message, timeoutMs = 2500) {
  try {
    return await Promise.race([
      chrome.tabs.sendMessage(tabId, message).catch(() => null),
      new Promise((resolve) => setTimeout(() => resolve(null), timeoutMs))
    ]);
  } catch {
    return null;
  }
}

async function protectTab(tabId, autoDiscardable) {
  try { await chrome.tabs.update(tabId, { autoDiscardable }); } catch {}
}

async function commitLiveFallback() {
  const {
    scanLiveResults,
    videos: existing = [],
    settings = {},
    dismissedIds = []
  } = await getStored("scanLiveResults", "videos", "settings", "dismissedIds");
  if (!scanLiveResults?.active || !Array.isArray(scanLiveResults.candidates)) return;
  const min = Number(settings.minProgress) || 1;
  const max = Number(settings.maxProgress) || 97;
  const dismissed = new Set(dismissedIds);
  const merged = new Map(existing.map((video) => [video.id, video]));
  scanLiveResults.candidates
    .filter((video) => video.progress >= min && video.progress <= max && !dismissed.has(video.id))
    .forEach((video) => merged.set(video.id, video));
  await chrome.storage.local.set({
    videos: Array.from(merged.values()),
    scanLiveResults: { ...scanLiveResults, active: false, candidates: [] },
    lastPartialScanAt: new Date().toISOString()
  });
}

async function chooseMode() {
  const { scanRecoveryCheckpoint, scanCompletedMarker } = await getStored(
    "scanRecoveryCheckpoint",
    "scanCompletedMarker"
  );
  if (scanRecoveryCheckpoint?.seenIds?.length || scanRecoveryCheckpoint?.headAnchorIds?.length) {
    return "continue";
  }
  if (scanCompletedMarker?.headAnchorIds?.length) return "headOnly";
  return "fresh";
}

async function finishControl(reason, details = {}) {
  const control = await getControl();
  if (!control?.active) return;
  await commitLiveFallback().catch(() => {});
  await protectTab(control.tabId, control.previousAutoDiscardable !== false);
  await chrome.alarms.clear(WATCHDOG_ALARM);
  await chrome.storage.local.set({
    scanControl: { ...control, active: false, reason, finishedAt: new Date().toISOString() }
  });
  await patchState({ scanning: false, phase: reason, reason, ...details });
}

async function startInTab(tab, mode = "fresh") {
  const control = {
    active: true,
    tabId: tab.id,
    sessionId: crypto.randomUUID(),
    mode,
    startedAt: new Date().toISOString(),
    lastHeartbeatAt: Date.now(),
    recoveries: 0,
    previousAutoDiscardable: tab.autoDiscardable !== false
  };
  await chrome.storage.local.set({ scanControl: control });
  await patchState({
    scanning: true,
    phase: tab.status === "complete" ? "starting" : "openingHistory",
    reason: null,
    error: null,
    progressReadFailed: false
  });
  await protectTab(tab.id, false);
  await chrome.alarms.create(WATCHDOG_ALARM, { periodInMinutes: 0.5 });

  if (tab.status === "complete") {
    const response = await sendToTab(tab.id, {
      type: "START_SCAN",
      sessionId: control.sessionId,
      mode
    });
    if (!response) await chrome.tabs.reload(tab.id);
  }
  return { ok: true, mode };
}

async function beginScan() {
  const current = await getControl();
  if (current?.active) {
    await sendToTab(current.tabId, { type: "SCAN_PULSE", sessionId: current.sessionId });
    return { ok: true, alreadyRunning: true };
  }

  // A user-initiated scan is always a complete scan from the top. Dismissed IDs
  // only hide cards for the current scan; clearing them here lets a later scan
  // rediscover videos that are still unfinished.
  await chrome.storage.local.set({
    dismissedIds: [],
    scanRecoveryCheckpoint: null,
    scanCompletedMarker: null,
    scanLiveResults: null
  });

  const tabs = await chrome.tabs.query({ url: `${HISTORY_URL}*` });
  let tab = tabs.find((item) => !item.discarded) || tabs[0];
  if (!tab) tab = await chrome.tabs.create({ url: HISTORY_URL, active: true });
  else if (tab.discarded) {
    await chrome.tabs.reload(tab.id);
    tab = await chrome.tabs.get(tab.id);
  }
  if (tab.url !== HISTORY_URL) tab = await chrome.tabs.update(tab.id, { url: HISTORY_URL });
  return startInTab(tab, "fresh");
}

async function stopScan() {
  const control = await getControl();
  if (!control?.active) return { ok: true, alreadyStopped: true };
  const stopRequestedAt = Date.now();
  await chrome.storage.local.set({
    scanControl: { ...control, stopRequestedAt }
  });
  await patchState({ scanning: true, phase: "stopping" });

  const response = await sendToTab(control.tabId, {
    type: "STOP_SCAN",
    sessionId: control.sessionId
  });
  if (!response) {
    await finishControl("stopped", { forcedStop: true, error: "scannerUnavailable" });
    try { await chrome.tabs.reload(control.tabId); } catch {}
    return { ok: true, forced: true };
  }

  setTimeout(async () => {
    const latest = await getControl();
    if (!latest?.active || latest.stopRequestedAt !== stopRequestedAt) return;
    await finishControl("stopped", { forcedStop: true, error: "stopTimeout" });
    try { await chrome.tabs.reload(latest.tabId); } catch {}
  }, STOP_HARD_TIMEOUT_MS);
  return { ok: true };
}

async function recoverPersistedScan() {
  const control = await getControl();
  if (!control?.active) return;
  let tab;
  try { tab = await chrome.tabs.get(control.tabId); } catch {}
  if (!tab) {
    const tabs = await chrome.tabs.query({ url: `${HISTORY_URL}*` });
    tab = tabs[0] || await chrome.tabs.create({ url: HISTORY_URL, active: false });
  }
  if (!tab.url?.startsWith(HISTORY_URL)) {
    tab = await chrome.tabs.update(tab.id, { url: HISTORY_URL });
  }
  const recoveredMode = await chooseMode();
  const recovered = {
    ...control,
    tabId: tab.id,
    mode: recoveredMode,
    stopRequestedAt: null,
    lastHeartbeatAt: Date.now()
  };
  await chrome.storage.local.set({ scanControl: recovered });
  await protectTab(tab.id, false);
  await chrome.alarms.create(WATCHDOG_ALARM, { periodInMinutes: 0.5 });
  if (tab.status === "complete") {
    const response = await sendToTab(tab.id, {
      type: "START_SCAN",
      sessionId: recovered.sessionId,
      mode: recoveredMode
    });
    if (!response) await chrome.tabs.reload(tab.id);
  }
}

chrome.runtime.onInstalled.addListener(async () => {
  const {
    videos,
    settings = {},
    dismissedIds = [],
    scanAutoCheckpoint = null
  } = await getStored("videos", "settings", "dismissedIds", "scanAutoCheckpoint");
  const migration = {};
  if (scanAutoCheckpoint) {
    if (scanAutoCheckpoint.completed) {
      migration.scanCompletedMarker = {
        hidden: true,
        completedAt: scanAutoCheckpoint.savedAt || new Date().toISOString(),
        headAnchorIds: scanAutoCheckpoint.headAnchorIds || []
      };
    } else {
      migration.scanRecoveryCheckpoint = { ...scanAutoCheckpoint, hidden: true };
    }
  }
  await chrome.storage.local.set({
    videos: Array.isArray(videos) ? videos : [],
    dismissedIds: Array.isArray(dismissedIds) ? dismissedIds : [],
    settings: {
      minProgress: 1,
      maxProgress: 97,
      language: settings.language || "en"
    },
    ...migration
  });
  if (scanAutoCheckpoint) await chrome.storage.local.remove("scanAutoCheckpoint");
  await recoverPersistedScan();
});

chrome.runtime.onStartup.addListener(async () => {
  await recoverPersistedScan();
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    if (message?.type === "START_SCAN_REQUEST") sendResponse(await beginScan());
    else if (message?.type === "STOP_SCAN_REQUEST") sendResponse(await stopScan());
    else if (message?.type === "OPEN_DASHBOARD") {
      await chrome.tabs.create({ url: chrome.runtime.getURL("dashboard.html") });
      sendResponse({ ok: true });
    } else if (message?.type === "SCAN_HEARTBEAT") {
      const control = await getControl();
      if (control?.active && control.sessionId === message.sessionId) {
        await chrome.storage.local.set({
          scanControl: { ...control, lastHeartbeatAt: Date.now(), recoveries: 0 }
        });
      }
      sendResponse({ ok: true });
    } else if (message?.type === "SCAN_FINISHED") {
      const control = await getControl();
      if (control?.sessionId === message.sessionId) {
        await finishControl(message.reason || "completed", message.details || {});
      }
      sendResponse({ ok: true });
    }
  })().catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
  return true;
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  const control = await getControl();
  if (!control?.active || control.tabId !== tabId) return;
  if (changeInfo.url && !changeInfo.url.startsWith(HISTORY_URL)) {
    await finishControl("pageChanged", { error: "historyTabNavigatedAway" });
    return;
  }
  if (changeInfo.frozen === true) {
    await patchState({ scanning: true, phase: "pausedByBrowser" });
    return;
  }
  if (changeInfo.frozen === false && tab.url?.startsWith(HISTORY_URL)) {
    await patchState({ scanning: true, phase: "recovering" });
    await sendToTab(tabId, { type: "WAKE_SCAN", sessionId: control.sessionId });
  }
  if (changeInfo.status === "complete" && tab.url?.startsWith(HISTORY_URL)) {
    await sendToTab(tabId, {
      type: "START_SCAN",
      sessionId: control.sessionId,
      mode: control.mode
    });
  }
});

chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  const control = await getControl();
  if (control?.active && control.tabId === tabId) {
    await patchState({ scanning: true, phase: "recovering" });
    await sendToTab(tabId, { type: "WAKE_SCAN", sessionId: control.sessionId });
  }
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const control = await getControl();
  if (control?.active && control.tabId === tabId) {
    await finishControl("tabClosed", { error: "historyTabClosed" });
  }
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== WATCHDOG_ALARM) return;
  const control = await getControl();
  if (!control?.active) {
    await chrome.alarms.clear(WATCHDOG_ALARM);
    return;
  }

  let tab;
  try { tab = await chrome.tabs.get(control.tabId); } catch {
    await finishControl("tabClosed", { error: "historyTabClosed" });
    return;
  }
  if (!tab.url?.startsWith(HISTORY_URL)) {
    await finishControl("pageChanged", { error: "historyTabNavigatedAway" });
    return;
  }

  if (control.stopRequestedAt) {
    const response = await sendToTab(control.tabId, {
      type: "STOP_SCAN",
      sessionId: control.sessionId
    });
    if (!response || Date.now() - control.stopRequestedAt > STOP_HARD_TIMEOUT_MS) {
      await finishControl("stopped", { forcedStop: true, error: "stopTimeout" });
      try { await chrome.tabs.reload(control.tabId); } catch {}
    }
    return;
  }

  if (tab.frozen) {
    await patchState({ scanning: true, phase: "pausedByBrowser" });
    return;
  }

  const staleFor = Date.now() - Number(control.lastHeartbeatAt || 0);
  if (tab.discarded || (staleFor > 90000 && !tab.active && control.recoveries < 3)) {
    const recoveryMode = await chooseMode();
    await chrome.storage.local.set({
      scanControl: {
        ...control,
        mode: recoveryMode,
        recoveries: control.recoveries + 1,
        lastHeartbeatAt: Date.now()
      }
    });
    await patchState({ phase: "recovering" });
    await chrome.tabs.reload(control.tabId);
    return;
  }
  await sendToTab(control.tabId, { type: "SCAN_PULSE", sessionId: control.sessionId });
});
