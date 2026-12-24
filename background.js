const HISTORY_URL = "https://www.youtube.com/feed/history";
const WATCHDOG_ALARM = "youtube-unfinished-watchdog";
const STOP_HARD_TIMEOUT_MS = 5000;
const STOP_ALARM = "youtube-unfinished-stop";
const WATCHDOG_TIMEOUT_MS = 90000;
const MAX_RECOVERIES = 3;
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

function isHistoryTab(url) {
  return /^https:\/\/www\.youtube\.com\/feed\/history(?:[?#]|$)/.test(url || "");
}

async function markRunning(active, waiting = false) {
  const indicator = !active ? "" : waiting ? "WAIT" : "SCAN";
  if (runningIndicator === indicator) return;
  // "system" allows the screen to turn off while the requested scan continues.
  try {
    if (indicator === "SCAN") chrome.power.requestKeepAwake("system");
    else chrome.power.releaseKeepAwake();
  } catch {}
  try {
    await chrome.action.setBadgeBackgroundColor({ color: waiting ? "#875100" : "#d91818" });
    await chrome.action.setBadgeText({ text: indicator });
    await chrome.action.setTitle({ title: waiting ? "Unfinished: waiting for YouTube History"
      : active ? "Unfinished: scanning in background" : "Unfinished YouTube videos" });
  } catch {}
  runningIndicator = indicator;
}

async function waitForActivation(control) {
  if (control.waitingForActivation) return;
  const { scanState = {} } = await getStored("scanState");
  await chrome.storage.local.set({
    scanControl: { ...control, waitingForActivation: true },
    scanState: { ...scanState, scanning: true, phase: "waitingForHistoryTab", updatedAt: new Date().toISOString() }
  });
  await markRunning(true, true);
}

async function recoverTab(control, tab) {
  if ((control.recoveries || 0) >= MAX_RECOVERIES) {
    if (tab.active === false) await waitForActivation(control);
    else await finishControl("interrupted", { error: "scannerUnavailable" });
    return;
  }
  const { scanState = {} } = await getStored("scanState");
  const mode = await chooseMode(control);
  await chrome.storage.local.set({ scanControl: {
    ...control, sessionId: crypto.randomUUID(), mode,
    waitingForActivation: false,
    lastProgressScanned: Math.max(control.lastProgressScanned || 0, scanState.scanned || 0),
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

async function chooseMode(control) {
  if (control.mode === "recent") return "recent";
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

async function launchScanner(tab, control, reloadHistory = false) {
  if (tab.status !== "complete") return true;
  if (!reloadHistory) {
    const response = await sendToTab(tab.id, {
      type: "START_SCAN",
      sessionId: control.sessionId,
      mode: control.mode
    });
    if (response?.ok) return true;
  }
  try {
    await chrome.tabs.reload(tab.id);
    return true;
  } catch {
    await finishControl("interrupted", { error: "scannerUnavailable" });
    return false;
  }
}

async function startInTab(tab, mode, reloadHistory = false) {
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
    phase: tab.status === "complete" && !reloadHistory ? "starting" : "openingHistory",
    reason: null,
    error: null,
    progressReadFailed: false
  });
  await protectTab(tab.id, false);
  await markRunning(true);
  await chrome.alarms.create(WATCHDOG_ALARM, { periodInMinutes: 0.5 });

  if (await launchScanner(tab, control, reloadHistory)) return { ok: true, mode };
  return { ok: false, error: "scannerUnavailable" };
}

async function beginScan(requestedMode) {
  const current = await getControl();
  if (current?.active) return { ok: true, alreadyRunning: true };

  const mode = requestedMode === "recent" ? "recent" : "fresh";
  // Dismissals only apply to the current scan. A full scan also starts a new
  // completed-history marker once it reaches the bottom.
  await chrome.storage.local.set({
    dismissedIds: [],
    scanRecoveryCheckpoint: null,
    ...(mode === "fresh" ? { scanCompletedMarker: null } : {}),
    scanLiveResults: null
  });

  const tabs = await chrome.tabs.query({ url: `${HISTORY_URL}*` });
  const historyTabs = tabs.filter((item) => isHistoryTab(item.pendingUrl || item.url));
  let tab = historyTabs.find((item) => !item.discarded) || historyTabs[0];
  if (!tab) return startInTab(await chrome.tabs.create({ url: HISTORY_URL, active: false }), mode);
  if (tab.discarded) {
    await chrome.tabs.reload(tab.id);
    tab = await chrome.tabs.get(tab.id);
  }
  if ((tab.pendingUrl || tab.url) !== HISTORY_URL) tab = await chrome.tabs.update(tab.id, { url: HISTORY_URL });
  // A History tab from a full scan can still hold thousands of loaded cards.
  return startInTab(tab, mode, mode === "recent");
}

async function focusHistory() {
  const control = await getControl();
  if (!control?.active || control.stopRequestedAt) return { ok: false };
  const tab = await chrome.tabs.get(control.tabId).catch(() => null);
  if (!tab || !isHistoryTab(tab.pendingUrl || tab.url)) return { ok: false };
  await chrome.tabs.update(tab.id, { active: true });
  if (Number.isInteger(tab.windowId)) await chrome.windows.update(tab.windowId, { focused: true });
  if (control.waitingForActivation) await recoverTab({ ...control, recoveries: 0 }, { ...tab, active: true });
  return { ok: true };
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

function libraryCounts(videos) {
  return { unfinished: videos.length, membersOnly: videos.filter((video) => video.membersOnly === true).length };
}

async function dismissVideo(videoId) {
  if (typeof videoId !== "string" || !videoId) return { ok: false };

  const { videos = [], dismissedIds = [], scanState = {} } = await getStored("videos", "dismissedIds", "scanState");
  const dismissed = new Set(dismissedIds);
  dismissed.add(videoId);
  const remaining = videos.filter((video) => !dismissed.has(video.id));
  await chrome.storage.local.set({
    videos: remaining,
    dismissedIds: [...dismissed],
    scanState: { ...scanState, ...libraryCounts(remaining), updatedAt: new Date().toISOString() }
  });
  return { ok: true };
}

async function restoreVideos(backup) {
  const control = await getControl();
  if (control?.active) return { ok: false, error: "scanActive" };
  if (backup?.format !== "youtube-unfinished-dashboard" || backup.version !== 1 ||
      !Array.isArray(backup.videos) || backup.videos.length > 50000) return { ok: false };

  const { videos = [], dismissedIds = [], scanState = {} } = await getStored("videos", "dismissedIds", "scanState");
  const merged = new Map(videos.map((video) => [video.id, video]));
  const dismissed = new Set(dismissedIds);
  for (const video of backup.videos) {
    if (typeof video?.id !== "string" || !/^[\w-]{11}$/.test(video.id) ||
        typeof video.title !== "string" || !Number.isFinite(video.progress) ||
        video.progress <= 0 || video.progress >= 100) return { ok: false };
    if (merged.has(video.id) || dismissed.has(video.id)) continue;
    const id = video.id;
    merged.set(id, {
      id, title: video.title.slice(0, 1000),
      channel: typeof video.channel === "string" ? video.channel.slice(0, 300) : "",
      url: video.url === `https://www.youtube.com/shorts/${id}`
        ? video.url : `https://www.youtube.com/watch?v=${id}`,
      thumbnail: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
      progress: video.progress,
      ...(video.membersOnly === true ? { membersOnly: true } : {}),
      discoveredAt: typeof video.discoveredAt === "string" && Number.isFinite(Date.parse(video.discoveredAt))
        ? new Date(video.discoveredAt).toISOString() : ""
    });
  }
  const restored = merged.size - videos.length;
  if (restored > 0) {
    const updated = [...merged.values()];
    await chrome.storage.local.set({
      videos: updated,
      scanState: { ...scanState, ...libraryCounts(updated), updatedAt: new Date().toISOString() }
    });
  }
  return { ok: true, restored };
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
  if (!isHistoryTab(tab?.pendingUrl || tab?.url)) {
    const tabs = await chrome.tabs.query({ url: `${HISTORY_URL}*` });
    tab = tabs.find((item) => isHistoryTab(item.pendingUrl || item.url)) ||
      await chrome.tabs.create({ url: HISTORY_URL, active: false });
  }
  const recoveredMode = await chooseMode(control);
  const recovered = {
    ...control,
    tabId: tab.id,
    mode: recoveredMode,
    waitingForActivation: false,
    previousAutoDiscardable: tab.id === control.tabId ? control.previousAutoDiscardable : tab.autoDiscardable !== false,
    stopRequestedAt: null,
    lastHeartbeatAt: Date.now()
  };
  await chrome.storage.local.set({ scanControl: recovered });
  await protectTab(tab.id, false);
  await markRunning(true);
  await chrome.alarms.create(WATCHDOG_ALARM, { periodInMinutes: 0.5 });
  await launchScanner(tab, recovered, recoveredMode === "recent");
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
      const delay = Math.max(0, Math.min(2400, Number(message.delayMs) || 0));
      setTimeout(() => {
        owner().then((valid) => sendResponse(valid ? { ok: true } : { ok: false, cancelled: true }))
          .catch(() => sendResponse({ ok: false }));
      }, delay);
    }).catch(() => sendResponse({ ok: false }));
    return true;
  }
  serialized(async () => {
    if (message?.type === "START_SCAN_REQUEST") sendResponse(await beginScan(message.mode));
    else if (message?.type === "STOP_SCAN_REQUEST") sendResponse(await stopScan());
    else if (message?.type === "FOCUS_HISTORY_REQUEST") sendResponse(await focusHistory());
    else if (message?.type === "RESET_EXTENSION_REQUEST") sendResponse(await resetExtension());
    else if (message?.type === "DISMISS_VIDEO_REQUEST") sendResponse(await dismissVideo(message.videoId));
    else if (message?.type === "RESTORE_VIDEOS_REQUEST") sendResponse(await restoreVideos(message.backup));
    else if (message?.type === "SCAN_STORE_REQUEST") {
      const { scanControl: control, dismissedIds = [], scanState: currentState = {} } =
        await getStored("scanControl", "dismissedIds", "scanState");
      const allowed = new Set(["videos", "scanState", "scanLiveResults", "scanRecoveryCheckpoint", "scanCompletedMarker", "lastScanAt"]);
      if (!control?.active || control.sessionId !== message.sessionId || sender.tab?.id !== control.tabId ||
          !message.values || Object.keys(message.values).some((key) => !allowed.has(key))) {
        sendResponse({ ok: false, cancelled: true });
        return;
      }
      const values = { ...message.values };
      if (values.scanState && typeof currentState.membersOnly === "number") {
        values.scanState = { ...values.scanState, membersOnly: currentState.membersOnly };
      }
      if (control.stopRequestedAt && values.scanState?.scanning && values.scanState.phase !== "saving") {
        values.scanState = { ...values.scanState, phase: "stopping" };
      }
      if (Array.isArray(values.videos)) {
        if (dismissedIds.length) {
          const dismissed = new Set(dismissedIds);
          values.videos = values.videos.filter((video) => !dismissed.has(video.id));
        }
        values.scanState = { ...(values.scanState || currentState), ...libraryCounts(values.videos) };
      }
      await chrome.storage.local.set(values);
      if (values.scanState?.scanning === false && values.scanLiveResults?.active === false) {
        await finishControl(values.scanState.reason || "interrupted");
      } else if (values.scanState?.scanning) {
        await markRunning(true, values.scanState.phase === "waitingForHistoryTab");
      }
      sendResponse(Array.isArray(values.videos) ? { ok: true, unfinished: values.videos.length } : { ok: true });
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
        const advanced = Number.isSafeInteger(message.scanned) && message.scanned > (control.lastProgressScanned || 0);
        await chrome.storage.local.set({
          scanControl: { ...control, lastHeartbeatAt: Date.now(),
            ...(advanced ? { lastProgressScanned: message.scanned, recoveries: 0 } : {}) }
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
  const { scanControl: control, scanState = {} } = await getStored("scanControl", "scanState");
  if (!control?.active || control.tabId !== tabId) return;
  if (changeInfo.url && !isHistoryTab(changeInfo.url)) {
    await finishControl("pageChanged", { error: "historyTabNavigatedAway" });
    return;
  }
  if (changeInfo.frozen === true) {
    if (control.stopRequestedAt) await forceStop(control, "stopTimeout");
    else if (scanState.phase !== "waitingForHistoryTab") await patchState({ phase: "pausedByBrowser" });
    return;
  }
  if (control.stopRequestedAt) {
    return;
  }
  if (changeInfo.autoDiscardable === true) {
    await protectTab(tabId, false);
    return;
  }
  if (changeInfo.status === "complete" && isHistoryTab(tab.url)) {
    await sendToTab(tabId, {
      type: "START_SCAN",
      sessionId: control.sessionId,
      mode: control.mode
    });
  }
}).catch(console.error));

chrome.tabs.onActivated.addListener(({ tabId }) => serialized(async () => {
  const { scanControl: control, scanState = {} } = await getStored("scanControl", "scanState");
  if (!control?.active || control.stopRequestedAt) return;
  await protectTab(control.tabId, false);
  if (control.tabId === tabId && control.waitingForActivation) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (isHistoryTab(tab?.pendingUrl || tab?.url)) await recoverTab({ ...control, recoveries: 0 }, tab);
  } else {
    await markRunning(true, scanState.phase === "waitingForHistoryTab");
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
  const { scanControl: control, scanState = {} } = await getStored("scanControl", "scanState");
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
  if (!isHistoryTab(tab.pendingUrl || tab.url)) {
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

  if (control.waitingForActivation) return;
  const waiting = scanState.phase === "waitingForHistoryTab";
  if (waiting && tab.active === false && !tab.discarded) return;
  if (tab.frozen || tab.discarded) {
    await recoverTab(control, tab);
    return;
  }
  await markRunning(true, waiting);
  if (tab.autoDiscardable !== false) await protectTab(control.tabId, false);

  const staleFor = Date.now() - Number(control.lastHeartbeatAt || 0);
  if (!waiting && staleFor > WATCHDOG_TIMEOUT_MS) {
    await recoverTab(control, tab);
    return;
  }
  const response = await sendToTab(control.tabId, { type: "SCAN_PULSE", sessionId: control.sessionId });
  if (response?.scanning === false && tab.status === "complete") {
    await recoverTab(control, tab);
  } else if (waiting && !response && staleFor > WATCHDOG_TIMEOUT_MS) {
    await recoverTab(control, tab);
  }
}).catch(console.error));

// An MV3 worker can restart without onStartup firing. Restore the active mark
// and tab protection from durable state without starting a second scan loop.
serialized(async () => {
  const { scanControl: control, scanState = {}, scanLiveResults } = await getStored("scanControl", "scanState", "scanLiveResults");
  if (control?.active && scanState.scanning === false && scanLiveResults?.active === false &&
      scanLiveResults.sessionId === control.sessionId) {
    await finishControl(scanState.reason || "interrupted");
    return;
  }
  if (control?.active && control.stopRequestedAt) {
    await forceStop(control, "stopTimeout");
    return;
  }
  await markRunning(Boolean(control?.active), scanState.phase === "waitingForHistoryTab");
  if (control?.active) {
    await protectTab(control.tabId, false);
    await chrome.alarms.create(WATCHDOG_ALARM, { periodInMinutes: 0.5 });
  }
}).catch(console.error);
