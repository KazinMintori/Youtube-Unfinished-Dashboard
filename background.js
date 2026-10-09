const HISTORY_URL = "https://www.youtube.com/feed/history";
const WATCHDOG_ALARM = "youtube-unfinished-watchdog";
const STOP_HARD_TIMEOUT_MS = 5000;
const STOP_ALARM = "youtube-unfinished-stop";
let runningIndicator = null;
let controlQueue = Promise.resolve();
const serialized = (work) => {
  const result = controlQueue.then(work);
  controlQueue = result.catch(() => {});
  return result;
};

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
  let timer;
  try {
    return await Promise.race([
      chrome.tabs.sendMessage(tabId, message).catch(() => null),
      new Promise((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); })
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function protectTab(tabId, autoDiscardable) {
  try { await chrome.tabs.update(tabId, { autoDiscardable }); } catch {}
}

async function markRunning(active) {
  if (runningIndicator === active) return;
  // "system" allows the screen to turn off while the requested scan continues.
  try {
    if (active) chrome.power.requestKeepAwake("system");
    else chrome.power.releaseKeepAwake();
  } catch {}
  try {
    await chrome.action.setBadgeBackgroundColor({ color: "#d91818" });
    await chrome.action.setBadgeText({ text: active ? "SCAN" : "" });
    await chrome.action.setTitle({ title: active ? "Unfinished: scanning in background" : "Unfinished YouTube videos" });
  } catch {}
  runningIndicator = active;
}

async function recoverTab(control) {
  if ((control.recoveries || 0) >= 3) {
    await forceStop(control, "scannerUnavailable");
    return;
  }
  const mode = await chooseMode();
  await chrome.storage.local.set({ scanControl: {
    ...control, sessionId: crypto.randomUUID(), mode,
    recoveries: (control.recoveries || 0) + 1, lastHeartbeatAt: Date.now()
  } });
  await markRunning(true);
  await protectTab(control.tabId, false);
  await patchState({ phase: "recovering" });
  await chrome.tabs.reload(control.tabId);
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
  await markRunning(false);
  await commitLiveFallback().catch(() => {});
  await protectTab(control.tabId, control.previousAutoDiscardable !== false);
  await chrome.alarms.clear(WATCHDOG_ALARM);
  await chrome.alarms.clear(STOP_ALARM);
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
  await markRunning(true);
  await chrome.alarms.create(WATCHDOG_ALARM, { periodInMinutes: 0.5 });

  if (tab.status === "complete") {
    const response = await sendToTab(tab.id, {
      type: "START_SCAN",
      sessionId: control.sessionId,
      mode
    });
    if (!response?.ok) await chrome.tabs.reload(tab.id);
  }
  return { ok: true, mode };
}

async function beginScan() {
  const current = await getControl();
  if (current?.active) {
    const response = await sendToTab(current.tabId, { type: "SCAN_PULSE", sessionId: current.sessionId });
    if (response?.scanning !== false && response) return { ok: true, alreadyRunning: true };
    await forceStop(current, "scannerUnavailable");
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
  if (!control?.active) {
    await markRunning(false);
    await patchState({ scanning: false, phase: "stopped" });
    return { ok: true, alreadyStopped: true };
  }
  if (control.stopRequestedAt) {
    await forceStop(control, "stopTimeout");
    return { ok: true, forced: true };
  }
  const stopRequestedAt = Date.now();
  await chrome.storage.local.set({
    scanControl: { ...control, stopRequestedAt }
  });
  await patchState({ scanning: true, phase: "stopping" });
  await chrome.alarms.create(STOP_ALARM, { when: stopRequestedAt + STOP_HARD_TIMEOUT_MS });

  const response = await sendToTab(control.tabId, {
    type: "STOP_SCAN",
    sessionId: control.sessionId
  });
  if (!response || response.scanning === false) {
    await forceStop(control, "scannerUnavailable");
    return { ok: true, forced: true };
  }

  setTimeout(() => serialized(async () => {
    const latest = await getControl();
    if (!latest?.active || latest.sessionId !== control.sessionId || latest.stopRequestedAt !== stopRequestedAt) return;
    await forceStop(latest, "stopTimeout");
  }).catch(() => {}), STOP_HARD_TIMEOUT_MS);
  return { ok: true };
}

async function forceStop(control, error) {
  // Revoke ownership first: a delayed content-script write must not revive the scan.
  await chrome.storage.local.set({ scanControl: { ...control, active: false } });
  await markRunning(false);
  await commitLiveFallback().catch(() => {});
  await chrome.alarms.clear(WATCHDOG_ALARM);
  await chrome.alarms.clear(STOP_ALARM);
  await protectTab(control.tabId, control.previousAutoDiscardable !== false);
  try { await chrome.tabs.reload(control.tabId); } catch {}
  await patchState({ scanning: false, phase: "stopped", reason: "stopped", forcedStop: true, error });
}

async function resetExtension() {
  const control = await getControl();
  await chrome.storage.local.set({ scanControl: null });
  await markRunning(false);
  await chrome.alarms.clear(WATCHDOG_ALARM);
  await chrome.alarms.clear(STOP_ALARM);
  if (control?.tabId) await protectTab(control.tabId, control.previousAutoDiscardable !== false);
  const tabs = await chrome.tabs.query({ url: `${HISTORY_URL}*` });
  await Promise.allSettled(tabs.map(async (tab) => {
    await sendToTab(tab.id, { type: "RESET_SCANNER" }, 500);
    await chrome.tabs.reload(tab.id);
  }));
  await chrome.storage.local.clear();
  await chrome.storage.local.set({
    videos: [], dismissedIds: [], settings: { minProgress: 1, maxProgress: 97, language: "en" },
    scanControl: null, scanState: { scanning: false, phase: "reset", updatedAt: new Date().toISOString() }
  });
  return { ok: true };
}

async function recoverPersistedScan() {
  const control = await getControl();
  if (!control?.active) return;
  if (control.stopRequestedAt) {
    await forceStop(control, "stopTimeout");
    return;
  }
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
  await markRunning(true);
  await chrome.alarms.create(WATCHDOG_ALARM, { periodInMinutes: 0.5 });
  if (tab.status === "complete") {
    const response = await sendToTab(tab.id, {
      type: "START_SCAN",
      sessionId: recovered.sessionId,
      mode: recoveredMode
    });
    if (!response?.ok) await chrome.tabs.reload(tab.id);
  }
}

chrome.runtime.onInstalled.addListener(() => serialized(async () => {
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
      minProgress: settings.minProgress ?? 1,
      maxProgress: settings.maxProgress ?? 97,
      language: settings.language || "en"
    },
    ...migration
  });
  if (scanAutoCheckpoint) await chrome.storage.local.remove("scanAutoCheckpoint");
  await recoverPersistedScan();
}).catch(console.error));

chrome.runtime.onStartup.addListener(() => serialized(async () => {
  await recoverPersistedScan();
}).catch(console.error));

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "SCAN_WAIT_REQUEST") {
    // Background timers aren't subject to the History page's hidden-tab timer
    // throttling. Don't put waits on the mutation queue: Stop must stay free.
    const owner = async () => {
      const control = await getControl();
      return control?.active && control.sessionId === message.sessionId && sender.tab?.id === control.tabId;
    };
    owner().then((valid) => {
      if (!valid) { sendResponse({ ok: false, cancelled: true }); return; }
      const delay = Math.max(0, Math.min(2000, Number(message.delayMs) || 0));
      setTimeout(() => {
        owner().then((valid) => sendResponse(valid ? { ok: true } : { ok: false, cancelled: true }))
          .catch(() => sendResponse({ ok: false, cancelled: true }));
      }, delay);
    }).catch(() => sendResponse({ ok: false, cancelled: true }));
    return true;
  }
  serialized(async () => {
    if (message?.type === "START_SCAN_REQUEST") sendResponse(await beginScan());
    else if (message?.type === "STOP_SCAN_REQUEST") sendResponse(await stopScan());
    else if (message?.type === "RESET_EXTENSION_REQUEST") sendResponse(await resetExtension());
    else if (message?.type === "SCAN_STORE_REQUEST") {
      const control = await getControl();
      const allowed = new Set(["videos", "scanState", "scanLiveResults", "scanRecoveryCheckpoint", "scanCompletedMarker", "lastScanAt"]);
      if (!control?.active || control.sessionId !== message.sessionId || sender.tab?.id !== control.tabId ||
          !message.values || Object.keys(message.values).some((key) => !allowed.has(key))) {
        sendResponse({ ok: false, cancelled: true });
        return;
      }
      await chrome.storage.local.set(message.values);
      sendResponse({ ok: true });
    }
    else if (message?.type === "SCANNER_READY") {
      const control = await getControl();
      sendResponse(control?.active && !control.stopRequestedAt && sender.tab?.id === control.tabId
        ? { ok: true, sessionId: control.sessionId, mode: control.mode } : { ok: false });
    }
    else if (message?.type === "OPEN_DASHBOARD") {
      await chrome.tabs.create({ url: chrome.runtime.getURL("dashboard.html") });
      sendResponse({ ok: true });
    } else if (message?.type === "SCAN_HEARTBEAT") {
      const control = await getControl();
      if (control?.active && control.sessionId === message.sessionId && sender.tab?.id === control.tabId) {
        await chrome.storage.local.set({
          scanControl: { ...control, lastHeartbeatAt: Date.now() }
        });
      }
      sendResponse({ ok: true });
    } else if (message?.type === "SCAN_FINISHED") {
      const control = await getControl();
      if (control?.sessionId === message.sessionId && sender.tab?.id === control.tabId) {
        await finishControl(message.reason || "completed", message.details || {});
      }
      sendResponse({ ok: true });
    }
  }).catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
  return true;
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => serialized(async () => {
  const control = await getControl();
  if (!control?.active || control.tabId !== tabId) return;
  if (changeInfo.url && !changeInfo.url.startsWith(HISTORY_URL)) {
    await finishControl("pageChanged", { error: "historyTabNavigatedAway" });
    return;
  }
  if (changeInfo.frozen === true) {
    if (control.stopRequestedAt) await forceStop(control, "stopTimeout");
    else await recoverTab(control);
    return;
  }
  if (control.stopRequestedAt) {
    return;
  }
  if (changeInfo.autoDiscardable === true) {
    await protectTab(tabId, false);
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
}).catch(console.error));

chrome.tabs.onActivated.addListener(({ tabId }) => serialized(async () => {
  const control = await getControl();
  if (control?.active) {
    await markRunning(true);
    await protectTab(control.tabId, false);
  }
  if (control?.active && control.tabId === tabId) {
    await patchState({ scanning: true, phase: "recovering" });
    await sendToTab(tabId, { type: "WAKE_SCAN", sessionId: control.sessionId });
  }
}).catch(console.error));

chrome.tabs.onRemoved.addListener((tabId) => serialized(async () => {
  const control = await getControl();
  if (control?.active && control.tabId === tabId) {
    await finishControl("tabClosed", { error: "historyTabClosed" });
  }
}).catch(console.error));

chrome.alarms.onAlarm.addListener((alarm) => serialized(async () => {
  if (alarm.name === STOP_ALARM) {
    const control = await getControl();
    if (control?.active && control.stopRequestedAt) await forceStop(control, "stopTimeout");
    return;
  }
  if (alarm.name !== WATCHDOG_ALARM) return;
  const control = await getControl();
  if (!control?.active) {
    await markRunning(false);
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
      await forceStop(control, "stopTimeout");
    }
    return;
  }

  if (tab.frozen) {
    await recoverTab(control);
    return;
  }
  await markRunning(true);
  if (tab.autoDiscardable !== false) await protectTab(control.tabId, false);

  const staleFor = Date.now() - Number(control.lastHeartbeatAt || 0);
  if (staleFor > 90000 && control.recoveries >= 3) {
    await forceStop(control, "scannerUnavailable");
    return;
  }
  if (tab.discarded || staleFor > 90000) {
    await recoverTab(control);
    return;
  }
  const response = await sendToTab(control.tabId, { type: "SCAN_PULSE", sessionId: control.sessionId });
  if (response?.scanning === false && tab.status === "complete") {
    const restarted = await sendToTab(control.tabId, {
      type: "START_SCAN", sessionId: control.sessionId, mode: await chooseMode()
    });
    if (!restarted?.ok) await forceStop(control, "scannerUnavailable");
  }
}).catch(console.error));

// An MV3 worker can restart without onStartup firing. Restore the active mark
// and tab protection from durable state without starting a second scan loop.
serialized(async () => {
  const control = await getControl();
  if (control?.active && control.stopRequestedAt) {
    await forceStop(control, "stopTimeout");
    return;
  }
  await markRunning(Boolean(control?.active));
  if (control?.active) {
    await protectTab(control.tabId, false);
    await chrome.alarms.create(WATCHDOG_ALARM, { periodInMinutes: 0.5 });
  }
}).catch(console.error);
